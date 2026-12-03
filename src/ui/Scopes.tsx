// Live instruments: VU meters, goniometer with phase correlation, spectrum analyser.
// They read the audio that is actually being played (engine.peek).
import { useEffect, useRef } from 'react';
import { engine } from '../state/store';

const N = 4096; // analysis window (frames)

// ---------------------------------------------------------------- FFT (radix-2, in place)
const COS = new Float32Array(N / 2), SIN = new Float32Array(N / 2), HANN = new Float32Array(N), REV = new Uint16Array(N);
for (let i = 0; i < N / 2; i++) { COS[i] = Math.cos((2 * Math.PI * i) / N); SIN[i] = Math.sin((2 * Math.PI * i) / N); }
for (let i = 0; i < N; i++) {
  HANN[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  let r = 0;
  for (let b = 0, v = i; b < 12; b++, v >>= 1) r = (r << 1) | (v & 1);
  REV[i] = r;
}
function fft(re: Float32Array, im: Float32Array) {
  for (let i = 0; i < N; i++) { const j = REV[i]; if (j > i) { const t = re[i]; re[i] = re[j]; re[j] = t; } }
  im.fill(0);
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1, step = N / size;
    for (let i = 0; i < N; i += size) {
      for (let k = 0; k < half; k++) {
        const c = COS[k * step], s = SIN[k * step], a = i + k, b = a + half;
        const tr = re[b] * c + im[b] * s, ti = im[b] * c - re[b] * s;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
}

interface Theme { face: string; face2: string; ink: string; red: string; trace: string; grid: string; text: string; bg: string; needle: string }
function readTheme(el: HTMLElement): Theme {
  const cs = getComputedStyle(el), v = (n: string) => cs.getPropertyValue(n).trim();
  return { face: v('--dial-face'), face2: v('--dial-face2'), ink: v('--dial-ink'), red: v('--dial-red'), trace: v('--trace'), grid: v('--scope-grid'), text: v('--scope-text'), bg: v('--scope-bg'), needle: v('--dial-needle') };
}

function setup(c: HTMLCanvasElement) {
  const r = c.getBoundingClientRect(), d = Math.min(3, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(r.width * d)), h = Math.max(1, Math.round(r.height * d));
  const resized = c.width !== w || c.height !== h;
  if (resized) { c.width = w; c.height = h; }
  const g = c.getContext('2d')!;
  g.setTransform(d, 0, 0, d, 0, 0);
  return { g, w: r.width, h: r.height, resized };
}

const VU_MARKS = [-20, -10, -7, -5, -3, -2, -1, 0, 1, 2, 3];
/** Needle travel is proportional to voltage, as on a real VU meter. */
const vuFrac = (db: number) => Math.max(0, Math.min(1.06, Math.pow(10, db / 20) / Math.pow(10, 3 / 20)));

function drawVu(c: HTMLCanvasElement, t: Theme, db: number, label: string, peak: boolean, ref: number) {
  const { g, w, h } = setup(c);
  g.clearRect(0, 0, w, h);
  // Face
  const face = g.createLinearGradient(0, 0, 0, h);
  face.addColorStop(0, t.face); face.addColorStop(1, t.face2);
  g.fillStyle = face; g.beginPath(); g.roundRect(0, 0, w, h, 12); g.fill();
  const cx = w / 2, cy = h * 1.18, R = Math.min(h * 0.98, w * 0.62);
  const A0 = (-128 * Math.PI) / 180, A1 = (-52 * Math.PI) / 180;
  const ang = (f: number) => A0 + (A1 - A0) * f;
  g.save();
  g.beginPath(); g.roundRect(0, 0, w, h, 12); g.clip();
  // Scale arcs
  g.lineWidth = 1.5; g.strokeStyle = t.ink;
  g.beginPath(); g.arc(cx, cy, R, ang(0), ang(vuFrac(0))); g.stroke();
  g.strokeStyle = t.red; g.lineWidth = 4;
  g.beginPath(); g.arc(cx, cy, R - 1.5, ang(vuFrac(0)), ang(1)); g.stroke();
  g.font = `600 ${Math.max(8, h * 0.085)}px 'Geist Mono Variable', ui-monospace, monospace`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const m of VU_MARKS) {
    const a = ang(vuFrac(m)), major = m === -20 || m === -10 || m === -5 || m === 0 || m === 3 || m === -3;
    const r0 = R + (major ? 9 : 5);
    g.strokeStyle = m > 0 ? t.red : t.ink; g.lineWidth = major ? 1.6 : 1;
    g.beginPath(); g.moveTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); g.lineTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); g.stroke();
    if (major) { g.fillStyle = m > 0 ? t.red : t.ink; g.fillText(String(Math.abs(m)), cx + Math.cos(a) * (R + 19), cy + Math.sin(a) * (R + 19)); }
  }
  g.fillStyle = t.ink; g.font = `600 ${Math.max(9, h * 0.1)}px 'Geist Variable', system-ui, sans-serif`;
  g.fillText('VU', cx, h * 0.62);
  g.textAlign = 'left'; g.font = `600 ${Math.max(9, h * 0.085)}px 'Geist Mono Variable', ui-monospace, monospace`;
  g.fillText(label, 10, h - 12);
  g.textAlign = 'center'; g.globalAlpha = 0.6; g.font = `${Math.max(8, h * 0.07)}px 'Geist Mono Variable', ui-monospace, monospace`;
  g.fillText(`0 VU = ${ref} dBFS`, cx, h - 12); g.globalAlpha = 1;
  // Peak lamp
  g.beginPath(); g.arc(w - 15, h - 13, 4, 0, Math.PI * 2);
  g.fillStyle = peak ? t.red : 'rgba(0,0,0,0.14)'; g.fill();
  if (peak) { g.shadowColor = t.red; g.shadowBlur = 10; g.fill(); g.shadowBlur = 0; }
  // Needle
  const a = ang(vuFrac(db));
  g.shadowColor = 'rgba(0,0,0,0.35)'; g.shadowBlur = 5; g.shadowOffsetY = 2;
  g.strokeStyle = t.needle; g.lineWidth = 1.6; g.lineCap = 'round';
  g.beginPath(); g.moveTo(cx + Math.cos(a) * (R * 0.2), cy + Math.sin(a) * (R * 0.2)); g.lineTo(cx + Math.cos(a) * (R + 6), cy + Math.sin(a) * (R + 6)); g.stroke();
  g.restore();
  // Glass highlight
  const gl = g.createLinearGradient(0, 0, 0, h * 0.6);
  gl.addColorStop(0, 'rgba(255,255,255,0.16)'); gl.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gl; g.beginPath(); g.roundRect(0, 0, w, h * 0.6, 12); g.fill();
}

export function Scopes({ layout }: { layout: 'strip' | 'stack' }) {
  const root = useRef<HTMLDivElement>(null);
  const vuL = useRef<HTMLCanvasElement>(null), vuR = useRef<HTMLCanvasElement>(null);
  const gon = useRef<HTMLCanvasElement>(null), spec = useRef<HTMLCanvasElement>(null);
  const corrBar = useRef<HTMLSpanElement>(null), corrVal = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let raf = 0, last = performance.now();
    const buf = new Float32Array(N * 2), re = new Float32Array(N), im = new Float32Array(N);
    let vl = 0, vr = 0, corr = 0, gain = 1, peakL = 0, peakR = 0;
    let bands: Float32Array | null = null, hold: Float32Array | null = null;
    let theme = readTheme(root.current!), themeKey = '';
    const refs = [-18, -14, -12, -10, -8, -6];
    let ref = Number(localStorage.getItem('ddp-pocket-vu-ref') ?? -10);
    if (!refs.includes(ref)) ref = -10;
    const cycle = () => { ref = refs[(refs.indexOf(ref) + 1) % refs.length]; try { localStorage.setItem('ddp-pocket-vu-ref', String(ref)); } catch { /* ignore */ } };
    const vuBox = vuL.current!.parentElement!;
    vuBox.addEventListener('click', cycle);

    const frame = () => {
      raf = requestAnimationFrame(frame);
      const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const key = document.documentElement.dataset.theme ?? '';
      if (key !== themeKey) { themeKey = key; theme = readTheme(root.current!); }
      const live = engine.peek(buf);
      const sr = engine.sampleRate;
      const recent = Math.min(N, Math.max(256, Math.round(sr * dt)));

      // ---- VU (300 ms ballistics, 0 VU = -18 dBFS sine)
      let al = 0, ar = 0, pl = 0, pr = 0, slr = 0, sll = 0, srr = 0;
      if (live) {
        for (let i = N - recent; i < N; i++) {
          const l = buf[2 * i], r = buf[2 * i + 1], a = Math.abs(l), b = Math.abs(r);
          al += a; ar += b; if (a > pl) pl = a; if (b > pr) pr = b;
        }
        al /= recent; ar /= recent;
        for (let i = N - 2048; i < N; i++) { const l = buf[2 * i], r = buf[2 * i + 1]; slr += l * r; sll += l * l; srr += r * r; }
      }
      const k = 1 - Math.exp(-dt / 0.065);
      vl += (al - vl) * k; vr += (ar - vr) * k;
      peakL = pl >= 0.999 ? 0.5 : Math.max(0, peakL - dt); peakR = pr >= 0.999 ? 0.5 : Math.max(0, peakR - dt);
      const toVu = (v: number) => (v > 1e-6 ? 20 * Math.log10((v * Math.PI) / 2) - ref : -60);
      if (vuL.current) drawVu(vuL.current, theme, toVu(vl), 'L', peakL > 0, ref);
      if (vuR.current) drawVu(vuR.current, theme, toVu(vr), 'R', peakR > 0, ref);

      // ---- Goniometer (M vertical, S horizontal) with persistence
      if (gon.current) {
        const { g, w, h, resized } = setup(gon.current);
        if (resized) { g.fillStyle = theme.bg; g.fillRect(0, 0, w, h); }
        g.globalCompositeOperation = 'source-over';
        g.globalAlpha = live ? 0.22 : 0.4; g.fillStyle = theme.bg; g.fillRect(0, 0, w, h); g.globalAlpha = 1;
        const cx = w / 2, cy = h / 2, rad = Math.min(w, h) / 2 - 6;
        g.strokeStyle = theme.grid; g.lineWidth = 1;
        g.beginPath();
        g.moveTo(cx - rad, cy); g.lineTo(cx + rad, cy); g.moveTo(cx, cy - rad); g.lineTo(cx, cy + rad);
        g.moveTo(cx - rad * 0.7, cy - rad * 0.7); g.lineTo(cx + rad * 0.7, cy + rad * 0.7);
        g.moveTo(cx + rad * 0.7, cy - rad * 0.7); g.lineTo(cx - rad * 0.7, cy + rad * 0.7);
        g.stroke();
        g.fillStyle = theme.text; g.font = "9px 'Geist Mono Variable', ui-monospace, monospace"; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText('L', cx - rad * 0.7 - 6, cy - rad * 0.7 - 5); g.fillText('R', cx + rad * 0.7 + 6, cy - rad * 0.7 - 5);
        g.fillText('M', cx, 7); g.fillText('S', w - 8, cy);
        if (live) {
          const pk = Math.max(pl, pr, 1e-4);
          gain += (Math.min(40, 0.62 / pk) - gain) * Math.min(1, dt * 2.5);
          g.globalCompositeOperation = 'lighter'; g.fillStyle = theme.trace; g.globalAlpha = 0.28;
          const s = rad * gain * Math.SQRT1_2;
          for (let i = N - Math.min(N, recent * 2); i < N; i++) {
            const l = buf[2 * i], r = buf[2 * i + 1];
            g.fillRect(cx + (r - l) * s - 0.5, cy - (l + r) * s - 0.5, 1, 1);
          }
          g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
        }
      }
      const c0 = sll > 1e-9 && srr > 1e-9 ? slr / Math.sqrt(sll * srr) : 0;
      corr += ((live ? c0 : 0) - corr) * Math.min(1, dt * 6);
      if (corrBar.current) {
        const lo = Math.min(50, 50 + corr * 50), wd = Math.abs(corr) * 50;
        corrBar.current.style.left = `${lo}%`; corrBar.current.style.width = `${wd}%`;
        corrBar.current.dataset.neg = corr < 0 ? '1' : '';
      }
      if (corrVal.current) corrVal.current.textContent = (corr >= 0 ? '+' : '−') + Math.abs(corr).toFixed(2);

      // ---- Spectrum (log frequency, fast attack, slow release, peak hold)
      if (spec.current) {
        const { g, w, h } = setup(spec.current);
        const W = Math.max(8, Math.floor(w));
        if (!bands || bands.length !== W) { bands = new Float32Array(W).fill(-120); hold = new Float32Array(W).fill(-120); }
        const F0 = 20, F1 = Math.min(20000, sr / 2), LO = -84, HI = 0;
        if (live) {
          for (let i = 0; i < N; i++) re[i] = 0.5 * (buf[2 * i] + buf[2 * i + 1]) * HANN[i];
          fft(re, im);
        }
        for (let x = 0; x < W; x++) {
          let db = -120;
          if (live) {
            const fa = F0 * Math.pow(F1 / F0, x / W), fb = F0 * Math.pow(F1 / F0, (x + 1) / W);
            const b0 = Math.max(1, Math.floor((fa * N) / sr)), b1 = Math.min(N / 2 - 1, Math.max(b0, Math.ceil((fb * N) / sr)));
            let m = 0;
            for (let b = b0; b <= b1; b++) { const p = re[b] * re[b] + im[b] * im[b]; if (p > m) m = p; }
            // Hann window coherent gain 0.5, N/2 scaling; tilt +3 dB/oct so music reads flat-ish.
            db = 10 * Math.log10(m / ((N / 4) * (N / 4)) + 1e-12) + 3 * Math.log2(Math.max(fa, 20) / 1000);
          }
          bands[x] = db > bands[x] ? db : Math.max(db, bands[x] - 26 * dt);
          hold![x] = bands[x] > hold![x] ? bands[x] : hold![x] - 7 * dt;
        }
        g.clearRect(0, 0, w, h);
        g.fillStyle = theme.bg; g.beginPath(); g.roundRect(0, 0, w, h, 12); g.fill();
        g.font = "9px 'Geist Mono Variable', ui-monospace, monospace"; g.textBaseline = 'alphabetic'; g.textAlign = 'center';
        for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
          if (f > F1) continue;
          const x = (Math.log(f / F0) / Math.log(F1 / F0)) * w;
          g.fillStyle = theme.grid; g.fillRect(x, 0, 1, h - 12);
          g.fillStyle = theme.text; g.fillText(f >= 1000 ? `${f / 1000}k` : String(f), x, h - 3);
        }
        const Y = (db: number) => (1 - Math.max(0, Math.min(1, (db - LO) / (HI - LO)))) * (h - 14);
        for (const db of [-60, -36, -12]) { g.fillStyle = theme.grid; g.fillRect(0, Y(db), w, 1); }
        const sx = w / W;
        g.beginPath(); g.moveTo(0, h - 14);
        for (let x = 0; x < W; x++) g.lineTo(x * sx, Y(bands[x]));
        g.lineTo(w, h - 14); g.closePath();
        const fill = g.createLinearGradient(0, 0, 0, h);
        fill.addColorStop(0, theme.trace); fill.addColorStop(1, 'rgba(0,0,0,0)');
        g.globalAlpha = 0.5; g.fillStyle = fill; g.fill(); g.globalAlpha = 1;
        g.beginPath();
        for (let x = 0; x < W; x++) { if (x === 0) g.moveTo(0, Y(bands[0])); else g.lineTo(x * sx, Y(bands[x])); }
        g.strokeStyle = theme.trace; g.lineWidth = 1.4; g.stroke();
        g.beginPath();
        for (let x = 0; x < W; x++) { if (x === 0) g.moveTo(0, Y(hold![0])); else g.lineTo(x * sx, Y(hold![x])); }
        g.globalAlpha = 0.4; g.lineWidth = 1; g.stroke(); g.globalAlpha = 1;
      }
    };
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); vuBox.removeEventListener('click', cycle); };
  }, []);

  return (
    <div ref={root} className={'scopes ' + layout}>
      <div className="scope vu" title="VU meters (300 ms). Click to change the reference level."><canvas ref={vuL} aria-label="VU meter, left channel" /><canvas ref={vuR} aria-label="VU meter, right channel" /></div>
      <div className="scope gonio">
        <canvas ref={gon} aria-label="Goniometer (stereo phase scope)" />
        <div className="corr" title="Phase correlation: +1 mono compatible, 0 wide, negative = out of phase">
          <span className="c-l mono">−1</span>
          <span className="c-track"><span ref={corrBar} className="c-bar" /><i /></span>
          <span className="c-l mono">+1</span>
          <span ref={corrVal} className="c-val mono">+0.00</span>
        </div>
      </div>
      <div className="scope spectrum"><canvas ref={spec} aria-label="Spectrum analyser" /></div>
    </div>
  );
}
