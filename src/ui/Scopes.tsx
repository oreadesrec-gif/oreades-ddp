// Live instruments: VU meters, goniometer with phase correlation, spectrum analyser.
// They read the audio that is actually being played (engine.peek).
import { useEffect, useRef, useState } from 'react';
import { activeMaster, engine, transport, useStore } from '../state/store';
import { integratedLoudness, momentaryAt, shortTermAt } from '../core/analysis';

type MeterMode = 'vu' | 'peak' | 'lufs';
const MODES: { id: MeterMode; label: string; title: string }[] = [
  { id: 'vu', label: 'VU', title: 'VU meters: average level, 300 ms' },
  { id: 'peak', label: 'Peak', title: 'Peak and RMS level per channel, in dBFS' },
  { id: 'lufs', label: 'LUFS', title: 'Momentary and short-term loudness' },
];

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

interface Theme { light: boolean; display: string; face: string; face2: string; ink: string; red: string; trace: string; grid: string; text: string; bg: string; needle: string }
function readTheme(el: HTMLElement): Theme {
  const cs = getComputedStyle(el), v = (n: string) => cs.getPropertyValue(n).trim();
  return { light: v('--scheme') === 'light', display: v('--display') || 'sans-serif', face: v('--dial-face'), face2: v('--dial-face2'), ink: v('--dial-ink'), red: v('--dial-red'), trace: v('--trace'), grid: v('--scope-grid'), text: v('--scope-text'), bg: v('--scope-bg'), needle: v('--dial-needle') };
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
  const cx = w / 2, cy = h * 1.2, R = Math.min(h * 0.82, w * 0.6);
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
  // Lamp glow behind the scale, and the legend
  const lamp = g.createRadialGradient(cx, h * 1.05, 0, cx, h * 1.05, h * 1.1);
  lamp.addColorStop(0, 'rgba(255,255,255,0.28)'); lamp.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = lamp; g.fillRect(0, 0, w, h);
  g.fillStyle = t.ink; g.font = `italic 600 ${Math.max(11, h * 0.13)}px ${t.display}`;
  g.fillText('VU', cx, h * 0.6);
  g.globalAlpha = 0.35;
  for (const sx of [9, w - 9]) { g.beginPath(); g.arc(sx, 9, 2.2, 0, Math.PI * 2); g.fill(); }
  g.globalAlpha = 1;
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

interface BarRow { label: string; value: number; hold?: number; inner?: number; text: string }
interface BarScale { lo: number; hi: number; ticks: number[]; red: number; unit: string; mark?: number; markLabel?: string }

/** Horizontal bar meters drawn on an instrument face (peak / loudness modes). */
function drawBars(c: HTMLCanvasElement, t: Theme, rows: BarRow[], sc: BarScale) {
  const { g, w, h } = setup(c);
  g.clearRect(0, 0, w, h);
  const face = g.createLinearGradient(0, 0, 0, h);
  face.addColorStop(0, t.face); face.addColorStop(1, t.face2);
  g.fillStyle = face; g.beginPath(); g.roundRect(0, 0, w, h, 12); g.fill();
  const x0 = 34, x1 = w - 62, top = 14, bottom = h - 22;
  const X = (db: number) => x0 + Math.max(0, Math.min(1, (db - sc.lo) / (sc.hi - sc.lo))) * (x1 - x0);
  const rowH = (bottom - top) / rows.length, barH = Math.min(16, rowH * 0.46);
  g.textBaseline = 'middle';
  g.font = `${Math.max(8, Math.min(10, h * 0.075))}px 'Geist Mono Variable', ui-monospace, monospace`;
  // Scale
  g.textAlign = 'center';
  for (const tk of sc.ticks) {
    const x = X(tk);
    g.globalAlpha = 0.28; g.fillStyle = tk >= sc.red ? t.red : t.ink; g.fillRect(x, top - 4, 1, bottom - top + 6); g.globalAlpha = 1;
    g.fillStyle = tk >= sc.red ? t.red : t.ink; g.fillText(String(tk), x, h - 10);
  }
  g.textAlign = 'right'; g.globalAlpha = 0.6; g.fillStyle = t.ink; g.fillText(sc.unit, w - 8, h - 10); g.globalAlpha = 1;
  rows.forEach((r, i) => {
    const cy = top + rowH * (i + 0.5), y = cy - barH / 2;
    g.fillStyle = t.ink; g.textAlign = 'left'; g.font = `600 ${Math.max(9, h * 0.085)}px 'Geist Mono Variable', ui-monospace, monospace`;
    g.fillText(r.label, 10, cy);
    g.globalAlpha = 0.14; g.fillStyle = t.ink; g.beginPath(); g.roundRect(x0, y, x1 - x0, barH, 3); g.fill(); g.globalAlpha = 1;
    const xv = X(r.value), xr = X(sc.red);
    if (xv > x0) {
      g.fillStyle = t.ink; g.beginPath(); g.roundRect(x0, y, Math.min(xv, xr) - x0, barH, 3); g.fill();
      if (xv > xr) { g.fillStyle = t.red; g.fillRect(xr, y, xv - xr, barH); }
    }
    if (r.inner !== undefined && X(r.inner) > x0) { g.globalAlpha = 0.45; g.fillStyle = t.face; g.fillRect(x0 + 1, cy - 1.5, X(r.inner) - x0 - 1, 3); g.globalAlpha = 1; }
    if (r.hold !== undefined && r.hold > sc.lo) { g.fillStyle = r.hold >= sc.red ? t.red : t.ink; g.fillRect(X(r.hold) - 1, y - 2, 2, barH + 4); }
    g.fillStyle = t.ink; g.textAlign = 'right'; g.font = `600 ${Math.max(10, h * 0.095)}px 'Geist Mono Variable', ui-monospace, monospace`;
    g.fillText(r.text, w - 8, cy);
  });
  if (sc.mark !== undefined && Number.isFinite(sc.mark)) {
    const x = X(sc.mark);
    g.fillStyle = t.red; g.fillRect(x - 0.75, top - 6, 1.5, bottom - top + 8);
    g.font = "600 8px 'Geist Mono Variable', ui-monospace, monospace"; g.textAlign = 'center'; g.fillText(sc.markLabel ?? '', x, 6);
  }
  const gl = g.createLinearGradient(0, 0, 0, h * 0.6);
  gl.addColorStop(0, 'rgba(255,255,255,0.14)'); gl.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gl; g.beginPath(); g.roundRect(0, 0, w, h * 0.6, 12); g.fill();
}
const dbOf = (v: number) => (v > 1e-7 ? 20 * Math.log10(v) : -120);
const fmt1 = (v: number) => (v < -99 ? '-∞' : v.toFixed(1));

export function Scopes({ levels }: { levels?: React.ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const vuL = useRef<HTMLCanvasElement>(null), vuR = useRef<HTMLCanvasElement>(null);
  const gon = useRef<HTMLCanvasElement>(null), spec = useRef<HTMLCanvasElement>(null);
  const corrBar = useRef<HTMLSpanElement>(null), corrVal = useRef<HTMLSpanElement>(null);
  const bars = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState<MeterMode>(() => { const m = localStorage.getItem('ddp-pocket-meter'); return m === 'peak' || m === 'lufs' ? m : 'vu'; });
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const pick = (m: MeterMode) => { setMode(m); try { localStorage.setItem('ddp-pocket-meter', m); } catch { /* ignore */ } };

  useEffect(() => {
    let raf = 0, last = performance.now();
    const buf = new Float32Array(N * 2), re = new Float32Array(N), im = new Float32Array(N);
    let vl = 0, vr = 0, corr = 0, gain = 1, peakL = 0, peakR = 0;
    let ppmL = 0, ppmR = 0, holdL = -120, holdR = -120, holdTL = 0, holdTR = 0, rmsL = 0, rmsR = 0;
    let bands: Float32Array | null = null, hold: Float32Array | null = null;
    let theme = readTheme(root.current!), themeKey = '';
    const refs = [-18, -14, -12, -10, -8, -6];
    let ref = Number(localStorage.getItem('ddp-pocket-vu-ref') ?? -10);
    if (!refs.includes(ref)) ref = -10;
    const cycle = () => { ref = refs[(refs.indexOf(ref) + 1) % refs.length]; try { localStorage.setItem('ddp-pocket-vu-ref', String(ref)); } catch { /* ignore */ } };
    const vuBox = root.current!.querySelector('.vu-faces') as HTMLElement;
    const onFace = () => { if (modeRef.current === 'vu') cycle(); };
    vuBox.addEventListener('click', onFace);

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

      // ---- Peak / RMS bars (fast attack, 20 dB/s release, 2 s peak hold)
      let sql = 0, sqr = 0;
      if (live) for (let i = N - recent; i < N; i++) { sql += buf[2 * i] * buf[2 * i]; sqr += buf[2 * i + 1] * buf[2 * i + 1]; }
      const fall = Math.pow(10, (-20 * dt) / 20);
      ppmL = Math.max(pl, ppmL * fall); ppmR = Math.max(pr, ppmR * fall);
      const kr = 1 - Math.exp(-dt / 0.3);
      rmsL += (Math.sqrt(sql / recent) - rmsL) * kr; rmsR += (Math.sqrt(sqr / recent) - rmsR) * kr;
      const dl = dbOf(ppmL), dr = dbOf(ppmR);
      if (dl >= holdL) { holdL = dl; holdTL = now; } else if (now - holdTL > 2000) holdL = Math.max(dl, holdL - 30 * dt);
      if (dr >= holdR) { holdR = dr; holdTR = now; } else if (now - holdTR > 2000) holdR = Math.max(dr, holdR - 30 * dt);
      if (bars.current && modeRef.current === 'peak') {
        drawBars(bars.current, theme, [
          { label: 'L', value: dl, hold: holdL, inner: dbOf(rmsL) + 3, text: fmt1(holdL) },
          { label: 'R', value: dr, hold: holdR, inner: dbOf(rmsR) + 3, text: fmt1(holdR) },
        ], { lo: -48, hi: 0, ticks: [-42, -36, -30, -24, -18, -12, -6, -3, 0], red: -1, unit: 'dBFS' });
      }
      if (bars.current && modeRef.current === 'lufs') {
        const an = activeMaster(useStore.getState())?.analysis;
        const ok = !!an?.loudness, pos = transport.pos;
        const mo = ok && live ? momentaryAt(an!, pos) : -120, st = ok && live ? shortTermAt(an!, pos) : -120;
        const integ = ok ? integratedLoudness(an!, 0, an!.frames) : NaN;
        drawBars(bars.current, theme, [
          { label: 'M', value: mo, text: ok ? fmt1(mo) : '—' },
          { label: 'S', value: st, text: ok ? fmt1(st) : '—' },
        ], { lo: -42, hi: 0, ticks: [-36, -30, -24, -18, -14, -9, -6, -3, 0], red: -6, unit: 'LUFS', mark: integ, markLabel: Number.isFinite(integ) ? `I ${integ.toFixed(1)}` : '' });
      }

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
          g.globalCompositeOperation = theme.light ? 'source-over' : 'lighter'; g.fillStyle = theme.trace; g.globalAlpha = theme.light ? 0.5 : 0.28;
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
    return () => { cancelAnimationFrame(raf); vuBox.removeEventListener('click', onFace); };
  }, []);

  return (
    <div ref={root} className="pcol right">
      <section className="card pcard o-levels">
        <header><h3>Levels</h3>
          <div className="meter-switch" role="group" aria-label="Meter type">
            {MODES.map((m) => <button key={m.id} className={mode === m.id ? 'on' : ''} title={m.title} onClick={() => pick(m.id)}>{m.label}</button>)}
          </div>
        </header>
        <div className={'vu-faces' + (mode === 'vu' ? '' : ' single')} title={mode === 'vu' ? 'Click to change the reference level' : undefined}>
          {mode === 'vu'
            ? <><canvas ref={vuL} aria-label="VU meter, left channel" /><canvas ref={vuR} aria-label="VU meter, right channel" /></>
            : <canvas ref={bars} aria-label={mode === 'peak' ? 'Peak and RMS meters' : 'Loudness meters'} />}
        </div>
        {levels}
      </section>
      <section className="card pcard o-phase">
        <header><h3>Phase</h3><span className="fine">stereo image and mono compatibility</span></header>
        <div className="gonio-box"><canvas ref={gon} aria-label="Goniometer (stereo phase scope)" /></div>
        <div className="corr" title="Phase correlation: +1 mono compatible, 0 wide, negative = out of phase">
          <span className="c-l mono">−1</span>
          <span className="c-track"><span ref={corrBar} className="c-bar" /><i /></span>
          <span className="c-l mono">+1</span>
          <span ref={corrVal} className="c-val mono">+0.00</span>
        </div>
        <p className="fine pad">Near +1: mono compatible. Around 0: very wide. Below 0 for long: phase problem.</p>
      </section>
      <section className="card pcard o-spectrum">
        <header><h3>Spectrum</h3><span className="fine">20 Hz – 20 kHz</span></header>
        <div className="spectrum-box"><canvas ref={spec} aria-label="Spectrum analyser" /></div>
      </section>
    </div>
  );
}
