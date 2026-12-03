// Audio analysis: ITU-R BS.1770-4 / EBU R128 loudness, EBU Tech 3342 loudness
// range, true peak (oversampled), sample peak, clipping detection, DC offset
// and waveform overview. Pure code: runs in a worker, in tests, or inline.

export interface ClipEvent { frame: number; length: number; channel: 0 | 1 }
export interface PeakSegment { start: number; end: number; tp: number; tpFrame: number; sp: number; spFrame: number }
export interface Wave { bucket: number; minL: Int16Array; maxL: Int16Array; minR: Int16Array; maxR: Int16Array }

export interface Analysis {
  sampleRate: number;
  frames: number;
  /** Frames per 100 ms sub-block. */
  hop: number;
  /** Whether loudness / true-peak data was computed. */
  loudness: boolean;
  /** K-weighted mean-square energy (both channels summed) per sub-block. */
  energy: Float32Array;
  /** Number of complete sub-blocks. */
  nSub: number;
  /** Sample peak (linear) per sub-block. */
  subPeak: Float32Array;
  wave: Wave;
  clips: ClipEvent[];
  clipCount: number;
  segments: PeakSegment[];
  oversampling: number;
  dc: [number, number];
  md5?: Record<string, string>;
}

export interface AnalyzerOptions {
  loudness: boolean;
  /** Frame positions where peak segments start (track / index boundaries). */
  boundaries: number[];
  bitDepth: number;
  isFloat: boolean;
}

export const dB = (lin: number) => (lin > 0 ? 20 * Math.log10(lin) : -Infinity);
export const lufs = (energy: number) => (energy > 0 ? -0.691 + 10 * Math.log10(energy) : -Infinity);

/** K-weighting biquad coefficients for any sample rate (two cascaded stages). */
export function kWeighting(fs: number) {
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / fs);
  const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const s1 = {
    b0: (Vh + (Vb * K) / Q + K * K) / a0, b1: (2 * (K * K - Vh)) / a0, b2: (Vh - (Vb * K) / Q + K * K) / a0,
    a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q + K * K) / a0,
  };
  f0 = 38.13547087602444; Q = 0.5003270373238773;
  K = Math.tan((Math.PI * f0) / fs);
  a0 = 1 + K / Q + K * K;
  const s2 = { b0: 1, b1: -2, b2: 1, a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q + K * K) / a0 };
  return { s1, s2 };
}

const TAPS = 12;

function bessel0(x: number): number {
  let sum = 1, term = 1;
  for (let k = 1; k < 30; k++) { term *= (x / (2 * k)) ** 2; sum += term; }
  return sum;
}

/** Polyphase interpolation filter for true-peak estimation. */
export function truePeakFilter(os: number): { phases: Float32Array[]; gain: number } {
  const len = TAPS * os;
  const proto = new Float64Array(len);
  const c = (len - 1) / 2, beta = 8;
  for (let n = 0; n < len; n++) {
    const t = (n - c) / os;
    const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
    const w = bessel0(beta * Math.sqrt(1 - ((n - c) / (c + 0.5)) ** 2)) / bessel0(beta);
    proto[n] = sinc * w;
  }
  const phases: Float32Array[] = [];
  let gain = 1;
  for (let p = 0; p < os; p++) {
    const h = new Float32Array(TAPS);
    let sum = 0;
    for (let k = 0; k < TAPS; k++) { h[k] = proto[k * os + p]; sum += h[k]; }
    let abs = 0;
    for (let k = 0; k < TAPS; k++) { h[k] /= sum; abs += Math.abs(h[k]); }
    gain = Math.max(gain, abs);
    phases.push(h);
  }
  return { phases, gain };
}

export function waveBucket(sampleRate: number): number {
  return sampleRate <= 48000 ? 512 : sampleRate <= 96000 ? 1024 : 2048;
}

export class Analyzer {
  private sr: number; private frames: number; private o: AnalyzerOptions;
  private hop: number;
  private energy: Float32Array; private subPeak: Float32Array;
  private sub = 0; private subCount = 0; private subSum = 0; private subPk = 0;
  private wave: Wave; private wb = 0; private wbCount = 0;
  private wMinL = 0; private wMaxL = 0; private wMinR = 0; private wMaxR = 0;
  private pos = 0;
  private k: ReturnType<typeof kWeighting>;
  // filter states: [stage1 z1,z2, stage2 z1,z2] per channel
  private zl = new Float64Array(4); private zr = new Float64Array(4);
  private clipThr: number;
  private runL = 0; private runR = 0;
  private clips: ClipEvent[] = []; private clipCount = 0;
  private dcL = 0; private dcR = 0;
  private segs: PeakSegment[];
  private seg = 0;
  private os: number; private phases: Float32Array[]; private G: number;
  private histL = new Float32Array(TAPS - 1); private histR = new Float32Array(TAPS - 1);
  private prevM = 0;

  constructor(sampleRate: number, frames: number, o: AnalyzerOptions) {
    this.sr = sampleRate; this.frames = frames; this.o = o;
    this.hop = Math.round(sampleRate / 10);
    const nSub = Math.ceil(frames / this.hop);
    this.energy = new Float32Array(o.loudness ? nSub : 0);
    this.subPeak = new Float32Array(nSub);
    const bucket = waveBucket(sampleRate);
    const nb = Math.ceil(frames / bucket);
    this.wave = { bucket, minL: new Int16Array(nb), maxL: new Int16Array(nb), minR: new Int16Array(nb), maxR: new Int16Array(nb) };
    this.resetBucket();
    this.k = kWeighting(sampleRate);
    this.clipThr = o.isFloat ? 1 : (Math.pow(2, o.bitDepth - 1) - 1) / Math.pow(2, o.bitDepth - 1) - 1e-9;
    const b = [...new Set([0, ...o.boundaries.filter((x) => x > 0 && x < frames)])].sort((x, y) => x - y);
    this.segs = b.map((s, i) => ({ start: s, end: i + 1 < b.length ? b[i + 1] : frames, tp: 0, tpFrame: s, sp: 0, spFrame: s }));
    this.os = sampleRate < 96000 ? 4 : sampleRate < 192000 ? 2 : 1;
    const f = truePeakFilter(this.os);
    this.phases = f.phases; this.G = f.gain;
  }

  private resetBucket() { this.wMinL = 2; this.wMaxL = -2; this.wMinR = 2; this.wMaxR = -2; this.wbCount = 0; }
  private flushBucket() {
    const q = (v: number) => Math.max(-32767, Math.min(32767, Math.round(v * 32767)));
    const w = this.wave;
    if (this.wb < w.minL.length) {
      w.minL[this.wb] = q(this.wMinL); w.maxL[this.wb] = q(this.wMaxL);
      w.minR[this.wb] = q(this.wMinR); w.maxR[this.wb] = q(this.wMaxR);
    }
    this.wb++; this.resetBucket();
  }
  private flushSub() {
    if (this.sub < this.subPeak.length) {
      this.subPeak[this.sub] = this.subPk;
      if (this.o.loudness) this.energy[this.sub] = this.subSum / Math.max(1, this.subCount);
    }
    this.sub++; this.subCount = 0; this.subSum = 0; this.subPk = 0;
  }
  private clipEnd(run: number, channel: 0 | 1, endFrame: number) {
    if (run >= 3) {
      this.clipCount++;
      if (this.clips.length < 5000) this.clips.push({ frame: endFrame - run, length: run, channel });
    }
  }

  /** Feed interleaved stereo samples. */
  process(x: Float32Array) {
    const n = x.length >> 1;
    const { s1, s2 } = this.k;
    const zl = this.zl, zr = this.zr;
    let zl0 = zl[0], zl1 = zl[1], zl2 = zl[2], zl3 = zl[3];
    let zr0 = zr[0], zr1 = zr[1], zr2 = zr[2], zr3 = zr[3];
    const loud = this.o.loudness, hop = this.hop, bucket = this.wave.bucket, thr = this.clipThr;
    let seg = this.segs[this.seg];
    for (let i = 0; i < n; i++) {
      const l = x[2 * i], r = x[2 * i + 1];
      const al = l < 0 ? -l : l, ar = r < 0 ? -r : r;
      const frame = this.pos + i;
      const pk = al > ar ? al : ar;
      if (pk > this.subPk) this.subPk = pk;
      while (frame >= seg.end && this.seg + 1 < this.segs.length) seg = this.segs[++this.seg];
      if (pk > seg.sp) { seg.sp = pk; seg.spFrame = frame; }
      if (l < this.wMinL) this.wMinL = l;
      if (l > this.wMaxL) this.wMaxL = l;
      if (r < this.wMinR) this.wMinR = r;
      if (r > this.wMaxR) this.wMaxR = r;
      if (al >= thr) this.runL++; else if (this.runL) { this.clipEnd(this.runL, 0, frame); this.runL = 0; }
      if (ar >= thr) this.runR++; else if (this.runR) { this.clipEnd(this.runR, 1, frame); this.runR = 0; }
      this.dcL += l; this.dcR += r;
      if (loud) {
        let y = s1.b0 * l + zl0; zl0 = s1.b1 * l - s1.a1 * y + zl1; zl1 = s1.b2 * l - s1.a2 * y;
        let w = y + zl2; zl2 = -2 * y - s2.a1 * w + zl3; zl3 = y - s2.a2 * w;
        this.subSum += w * w;
        y = s1.b0 * r + zr0; zr0 = s1.b1 * r - s1.a1 * y + zr1; zr1 = s1.b2 * r - s1.a2 * y;
        w = y + zr2; zr2 = -2 * y - s2.a1 * w + zr3; zr3 = y - s2.a2 * w;
        this.subSum += w * w;
      }
      if (++this.subCount === hop) this.flushSub();
      if (++this.wbCount === bucket) this.flushBucket();
    }
    // Flush denormals.
    const dn = (v: number) => (Math.abs(v) < 1e-30 ? 0 : v);
    zl[0] = dn(zl0); zl[1] = dn(zl1); zl[2] = dn(zl2); zl[3] = dn(zl3);
    zr[0] = dn(zr0); zr[1] = dn(zr1); zr[2] = dn(zr2); zr[3] = dn(zr3);
    if (loud) this.truePeak(x, n);
    this.pos += n;
  }

  private truePeak(x: Float32Array, n: number) {
    const H = TAPS - 1;
    const xl = new Float32Array(n + H), xr = new Float32Array(n + H);
    xl.set(this.histL); xr.set(this.histR);
    for (let i = 0; i < n; i++) { xl[H + i] = x[2 * i]; xr[H + i] = x[2 * i + 1]; }
    const phases = this.phases, os = this.os, G = this.G;
    const MB = 32;
    let segIdx = 0;
    // Find the segment of the first frame of this chunk.
    while (segIdx + 1 < this.segs.length && this.pos >= this.segs[segIdx].end) segIdx++;
    for (let b = 0; b < n; b += MB) {
      const e = Math.min(n, b + MB);
      const frame = this.pos + b;
      while (segIdx + 1 < this.segs.length && frame >= this.segs[segIdx].end) { segIdx++; this.prevM = 1e9; }
      const seg = this.segs[segIdx];
      let m = 0;
      for (let i = b; i < e; i++) {
        const a = Math.abs(xl[H + i]), c = Math.abs(xr[H + i]);
        if (a > m) m = a;
        if (c > m) m = c;
      }
      const bound = G * Math.max(m, this.prevM === 1e9 ? m * 4 + 1 : this.prevM);
      this.prevM = m;
      if (m > seg.tp) { seg.tp = m; seg.tpFrame = frame; }
      if (os === 1 || bound <= seg.tp) continue;
      for (let i = b; i < e; i++) {
        for (let p = 0; p < os; p++) {
          const h = phases[p];
          let sl = 0, sr = 0;
          for (let k = 0; k < TAPS; k++) { sl += h[k] * xl[i + k]; sr += h[k] * xr[i + k]; }
          if (sl < 0) sl = -sl;
          if (sr < 0) sr = -sr;
          const v = sl > sr ? sl : sr;
          if (v > seg.tp) { seg.tp = v; seg.tpFrame = this.pos + i; }
        }
      }
    }
    this.histL.set(xl.subarray(n)); this.histR.set(xr.subarray(n));
  }

  finish(): Analysis {
    const nSub = this.sub; // complete sub-blocks
    if (this.subCount > 0) this.flushSub();
    if (this.wbCount > 0) this.flushBucket();
    this.clipEnd(this.runL, 0, this.pos); this.clipEnd(this.runR, 1, this.pos);
    if (!this.o.loudness) for (const s of this.segs) { s.tp = s.sp; s.tpFrame = s.spFrame; }
    const f = Math.max(1, this.pos);
    return {
      sampleRate: this.sr, frames: this.frames, hop: this.hop, loudness: this.o.loudness,
      energy: this.energy, nSub, subPeak: this.subPeak, wave: this.wave,
      clips: this.clips, clipCount: this.clipCount, segments: this.segs,
      oversampling: this.os, dc: [this.dcL / f, this.dcR / f],
    };
  }
}

// ---------------------------------------------------------------- derived

export interface Measurement {
  integrated: number; lra: number; maxMomentary: number; maxShortTerm: number;
  truePeak: number; samplePeak: number; clipEvents: number;
  truePeakFrame: number; samplePeakFrame: number;
}

function subRange(a: Analysis, start: number, end: number): [number, number] {
  return [Math.max(0, Math.ceil(start / a.hop)), Math.min(a.nSub, Math.floor(end / a.hop))];
}

function windowEnergies(a: Analysis, s0: number, s1: number, len: number): Float64Array {
  const n = Math.max(0, s1 - s0 - len + 1);
  const out = new Float64Array(n);
  if (!n) return out;
  let acc = 0;
  for (let i = 0; i < len; i++) acc += a.energy[s0 + i];
  out[0] = acc / len;
  for (let j = 1; j < n; j++) {
    acc += a.energy[s0 + j + len - 1] - a.energy[s0 + j - 1];
    out[j] = Math.max(0, acc) / len;
  }
  return out;
}

export function integratedLoudness(a: Analysis, start: number, end: number): number {
  const [s0, s1] = subRange(a, start, end);
  const z = windowEnergies(a, s0, s1, 4);
  const absGate = Math.pow(10, (-70 + 0.691) / 10);
  let sum = 0, cnt = 0;
  for (const v of z) if (v > absGate) { sum += v; cnt++; }
  if (!cnt) return -Infinity;
  const rel = (sum / cnt) * Math.pow(10, -10 / 10);
  let sum2 = 0, cnt2 = 0;
  for (const v of z) if (v > absGate && v > rel) { sum2 += v; cnt2++; }
  return cnt2 ? lufs(sum2 / cnt2) : -Infinity;
}

export function loudnessRange(a: Analysis, start: number, end: number): number {
  const [s0, s1] = subRange(a, start, end);
  const z = windowEnergies(a, s0, s1, 30);
  const absGate = Math.pow(10, (-70 + 0.691) / 10);
  let sum = 0, cnt = 0;
  for (const v of z) if (v > absGate) { sum += v; cnt++; }
  if (!cnt) return 0;
  const rel = (sum / cnt) * Math.pow(10, -20 / 10);
  const vals: number[] = [];
  for (const v of z) if (v > absGate && v >= rel) vals.push(v);
  if (vals.length < 2) return 0;
  vals.sort((x, y) => x - y);
  const lo = vals[Math.round((vals.length - 1) * 0.1)], hi = vals[Math.round((vals.length - 1) * 0.95)];
  return lufs(hi) - lufs(lo);
}

/** Loudness of the window of `len` sub-blocks ending at `frame`. */
function windowAt(a: Analysis, frame: number, len: number): number {
  const e = Math.min(a.nSub, Math.floor(frame / a.hop));
  const s = e - len;
  if (!a.loudness || e <= 0) return -Infinity;
  let acc = 0;
  const s0 = Math.max(0, s);
  for (let i = s0; i < e; i++) acc += a.energy[i];
  return lufs(acc / len);
}
export const momentaryAt = (a: Analysis, frame: number) => windowAt(a, frame, 4);
export const shortTermAt = (a: Analysis, frame: number) => windowAt(a, frame, 30);

export function measure(a: Analysis, start: number, end: number): Measurement {
  const [s0, s1] = subRange(a, start, end);
  let maxM = -Infinity, maxS = -Infinity, integrated = -Infinity, lra = 0;
  if (a.loudness) {
    for (const v of windowEnergies(a, s0, s1, 4)) if (v > maxM) maxM = v;
    for (const v of windowEnergies(a, s0, s1, 30)) if (v > maxS) maxS = v;
    maxM = lufs(maxM); maxS = lufs(maxS);
    integrated = integratedLoudness(a, start, end);
    lra = loudnessRange(a, start, end);
  }
  let tp = 0, sp = 0, tpFrame = start, spFrame = start, aligned = false;
  for (const g of a.segments) {
    if (g.start >= start && g.end <= end) {
      aligned = true;
      if (g.tp > tp) { tp = g.tp; tpFrame = g.tpFrame; }
      if (g.sp > sp) { sp = g.sp; spFrame = g.spFrame; }
    }
  }
  if (!aligned) {
    // Range not aligned to analysed segments: fall back to 100 ms resolution.
    for (let i = Math.floor(start / a.hop); i < Math.min(a.subPeak.length, Math.ceil(end / a.hop)); i++) {
      if (a.subPeak[i] > sp) { sp = a.subPeak[i]; spFrame = i * a.hop; }
    }
    tp = sp; tpFrame = spFrame;
    for (const g of a.segments) if (g.tpFrame >= start && g.tpFrame < end && g.tp > tp) { tp = g.tp; tpFrame = g.tpFrame; }
  }
  let clipEvents = 0;
  if (start <= 0 && end >= a.frames) clipEvents = a.clipCount;
  else for (const c of a.clips) if (c.frame >= start && c.frame < end) clipEvents++;
  return {
    integrated, lra, maxMomentary: maxM, maxShortTerm: maxS,
    truePeak: a.loudness ? dB(tp) : NaN, samplePeak: dB(sp), clipEvents,
    truePeakFrame: tpFrame, samplePeakFrame: spFrame,
  };
}
