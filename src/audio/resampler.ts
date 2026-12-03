// Streaming windowed-sinc resampler, used only when the audio device cannot
// run at the master's native sample rate (or during A/B at different rates).
function bessel0(x: number): number {
  let sum = 1, term = 1;
  for (let k = 1; k < 30; k++) { term *= (x / (2 * k)) ** 2; sum += term; }
  return sum;
}

export class Resampler {
  /** Input frames advanced per output frame. */
  readonly step: number;
  private half: number;
  private table: Float32Array;
  private readonly PH = 256;
  private hist: Float32Array;
  private t = 0; // fractional read position relative to hist start + half

  constructor(inRate: number, outRate: number) {
    this.step = inRate / outRate;
    const fc = Math.min(1, outRate / inRate) * 0.96;
    this.half = Math.ceil(16 / Math.min(1, outRate / inRate));
    const N = this.half * 2, PH = this.PH;
    this.table = new Float32Array((PH + 1) * N);
    const beta = 9;
    for (let p = 0; p <= PH; p++) {
      const frac = p / PH;
      let sum = 0;
      for (let k = 0; k < N; k++) {
        const x = k - this.half + 1 - frac; // distance from the interpolation point
        const s = x === 0 ? 1 : Math.sin(Math.PI * fc * x) / (Math.PI * fc * x);
        const w = Math.abs(x) >= this.half ? 0 : bessel0(beta * Math.sqrt(1 - (x / this.half) ** 2)) / bessel0(beta);
        const v = fc * s * w;
        this.table[p * N + k] = v; sum += v;
      }
      for (let k = 0; k < N; k++) this.table[p * N + k] /= sum;
    }
    this.hist = new Float32Array(N * 2);
  }

  reset() { this.hist.fill(0); this.t = 0; }

  /** Resample an interleaved stereo block. */
  process(input: Float32Array): Float32Array {
    const N = this.half * 2, PH = this.PH, tb = this.table;
    const inFrames = input.length >> 1;
    const buf = new Float32Array(this.hist.length + input.length);
    buf.set(this.hist); buf.set(input, this.hist.length);
    const avail = inFrames; // positions [0, inFrames) are computable
    const outMax = Math.max(0, Math.ceil((avail - this.t) / this.step));
    const out = new Float32Array(outMax * 2);
    let o = 0, t = this.t;
    for (; t < avail && o < outMax; o++, t += this.step) {
      const i = Math.floor(t), f = (t - i) * PH, p = Math.floor(f), a = f - p;
      const r0 = p * N, r1 = r0 + N;
      let l = 0, r = 0;
      for (let k = 0; k < N; k++) {
        const c = tb[r0 + k] + (tb[r1 + k] - tb[r0 + k]) * a;
        l += c * buf[2 * (i + k)]; r += c * buf[2 * (i + k) + 1];
      }
      out[2 * o] = l; out[2 * o + 1] = r;
    }
    this.t = t - avail;
    this.hist.set(buf.subarray(buf.length - this.hist.length));
    return o === outMax ? out : out.subarray(0, o * 2);
  }
}
