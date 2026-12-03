// Live instruments: VU / peak / loudness meters, goniometer with phase
// correlation, spectrum analyser. They read the audio actually being played.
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
const FONT = "'Instrument Sans Variable', system-ui, sans-serif";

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

interface Theme {
  light: boolean; face: string; face2: string; ink: string; red: string; needle: string;
  trace: string; grid: string; text: string; bg: string; warn: string; bad: string; accent: string;
}
function readTheme(el: HTMLElement): Theme {
  const cs = getComputedStyle(el), v = (n: string) => cs.getPropertyValue(n).trim();
  return {
    light: v('--scheme') === 'light', face: v('--dial-face'), face2: v('--dial-face2'), ink: v('--dial-ink'), red: v('--dial-red'), needle: v('--dial-needle'),
    trace: v('--trace'), grid: v('--scope-grid'), text: v('--scope-text'), bg: v('--scope-bg'), warn: v('--warn'), bad: v('--bad'), accent: v('--accent'),
  };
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

// ---------------------------------------------------------------- VU meter
const VU_MAJOR = [-20, -10, -7, -5, -3, -2, -1, 0, 1, 2, 3];
const VU_MINOR = [-15, -9, -8, -6, -4, -2.5, -1.5, -0.5, 0.5, 1.5, 2.5];
/** Needle travel is proportional to voltage, as on a real VU meter. */
const vuFrac = (db: number) => Math.max(0, Math.min(1.05, Math.pow(10, db / 20) / Math.pow(10, 3 / 20)));

function drawVu(c: HTMLCanvasElement, t: Theme, db: number, label: string, peak: boolean, ref: number) {
  const { g, w, h } = setup(c);
  g.clearRect(0, 0, w, h);
  const rr = 5;
  // Face, with a soft vignette
  const face = g.createLinearGradient(0, 0, 0, h);
  face.addColorStop(0, t.face); face.addColorStop(1, t.face2);
  g.fillStyle = face; g.beginPath(); g.roundRect(0, 0, w, h, rr); g.fill();
  g.save(); g.beginPath(); g.roundRect(0, 0, w, h, rr); g.clip();
  const vg = g.createRadialGradient(w / 2, h * 0.55, Math.min(w, h) * 0.3, w / 2, h * 0.55, Math.max(w, h) * 0.75);
  vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.13)');
  g.fillStyle = vg; g.fillRect(0, 0, w, h);

  // Geometry: pivot below the face, a wide shallow arc
  const SPAN = (43 * Math.PI) / 180;
  const Rw = (w * 0.5 - 25) / Math.sin(SPAN), narrow = Rw < h * 0.86;
  // Narrow faces: the whole movement (scale, needle, pivot) sits inside the face.
  const R = Math.min(h * 0.86, Rw), cx = w / 2, cy = narrow ? Math.round(h * 0.5 + R * 0.56) : Math.min(h * 1.07, h * 0.3 + R);
  const ang = (f: number) => -Math.PI / 2 - SPAN + 2 * SPAN * f;
  const P = (f: number, r: number): [number, number] => [cx + Math.cos(ang(f)) * r, cy + Math.sin(ang(f)) * r];
  const f0 = vuFrac(0), small = R * 2 * SPAN < 165;

  // Scale: fine black arc up to 0 VU, a red band above it
  g.lineCap = 'butt';
  g.strokeStyle = t.ink; g.lineWidth = 1.1;
  g.beginPath(); g.arc(cx, cy, R, ang(vuFrac(-20)), ang(f0)); g.stroke();
  g.strokeStyle = t.red; g.lineWidth = 4.5;
  g.beginPath(); g.arc(cx, cy, R + 1.7, ang(f0), ang(1)); g.stroke();
  // Percent scale underneath (100 % = 0 VU)
  g.strokeStyle = t.ink; g.globalAlpha = 0.45; g.lineWidth = 0.8;
  g.beginPath(); g.arc(cx, cy, R - 9, ang(0), ang(f0)); g.stroke();
  for (let p = 0; p <= 100; p += 10) {
    const f = (p / 100) * f0, [x0, y0] = P(f, R - 9), [x1, y1] = P(f, R - (p % 50 === 0 ? 14 : 12));
    g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
  }
  g.globalAlpha = 1;
  // Ticks
  for (const m of VU_MINOR) {
    const [x0, y0] = P(vuFrac(m), R), [x1, y1] = P(vuFrac(m), R + 4);
    g.strokeStyle = m > 0 ? t.red : t.ink; g.lineWidth = 0.8; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
  }
  const fs = Math.max(11, Math.min(13.5, h * 0.09));
  g.font = `600 ${fs}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const m of VU_MAJOR) {
    const f = vuFrac(m), [x0, y0] = P(f, R), [x1, y1] = P(f, R + 7);
    g.strokeStyle = m > 0 ? t.red : t.ink; g.lineWidth = 1.3; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
    if (small && (m === -10 || m === -7 || m === -3 || m === -2 || m === -1 || m === 1 || m === 2)) continue;
    const [tx, ty] = P(f, R + 15);
    g.fillStyle = m > 0 ? t.red : t.ink; g.fillText(m > 0 ? `+${m}` : String(Math.abs(m)), tx, ty);
  }
  // Legends
  g.fillStyle = t.ink; g.font = `700 ${Math.max(12, h * 0.095)}px ${FONT}`;
  g.fillText('VU', cx, cy - R * (small ? 0.5 : 0.56));
  g.textAlign = 'left'; g.font = `700 11px ${FONT}`;
  g.fillText(label, 10, h - 12);
  g.textAlign = 'right'; g.globalAlpha = 0.82; g.font = `500 10.5px ${FONT}`;
  g.fillText(w > 230 ? `0 VU = ${ref} dBFS` : `${ref} dBFS`, w - 10, h - 12); g.globalAlpha = 1;
  // Peak lamp
  g.beginPath(); g.arc(w - 13, 13, 3.4, 0, Math.PI * 2);
  g.fillStyle = peak ? t.red : 'rgba(0,0,0,0.16)';
  if (peak) { g.shadowColor = t.red; g.shadowBlur = 9; }
  g.fill(); g.shadowBlur = 0;
  if (w > 200) { g.fillStyle = t.ink; g.globalAlpha = 0.78; g.font = `600 9.5px ${FONT}`; g.fillText('PEAK', w - 21, 13.5); g.globalAlpha = 1; }
  // Needle and its hub
  const a = ang(vuFrac(db));
  g.shadowColor = 'rgba(0,0,0,0.3)'; g.shadowBlur = 4; g.shadowOffsetX = 1.5; g.shadowOffsetY = 2;
  g.strokeStyle = t.needle; g.lineWidth = 1.25; g.lineCap = 'round';
  g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a) * (R + 9), cy + Math.sin(a) * (R + 9)); g.stroke();
  g.shadowColor = 'transparent'; g.shadowBlur = 0; g.shadowOffsetX = 0; g.shadowOffsetY = 0;
  const hub = g.createLinearGradient(0, h - h * 0.2, 0, h);
  hub.addColorStop(0, '#2c2722'); hub.addColorStop(1, '#0e0c0a');
  g.fillStyle = hub; g.beginPath();
  if (narrow) g.arc(cx, cy, 6.5, 0, Math.PI * 2); else g.ellipse(cx, h + 2, Math.min(w * 0.11, 30), Math.min(h * 0.12, 24), 0, Math.PI, 0);
  g.fill();
  // Glass
  const gl = g.createLinearGradient(0, 0, 0, h * 0.5);
  gl.addColorStop(0, 'rgba(255,255,255,0.12)'); gl.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gl; g.fillRect(0, 0, w, h * 0.5);
  g.restore();
  g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 1; g.beginPath(); g.roundRect(0.5, 0.5, w - 1, h - 1, rr); g.stroke();
}

// ---------------------------------------------------------------- segmented bar meters (peak / loudness)
interface BarRow { label: string; value: number; hold?: number; inner?: number; text: string }
interface BarScale { lo: number; hi: number; ticks: number[]; warn: number; red: number; unit: string; mark?: number; markLabel?: string }

function drawBars(c: HTMLCanvasElement, t: Theme, rows: BarRow[], sc: BarScale) {
  const { g, w, h } = setup(c);
  g.clearRect(0, 0, w, h);
  g.fillStyle = t.bg; g.beginPath(); g.roundRect(0, 0, w, h, 5); g.fill();
  const x0 = 30, x1 = w - 64, top = 22, bottom = h - 26;
  const X = (db: number) => x0 + Math.max(0, Math.min(1, (db - sc.lo) / (sc.hi - sc.lo))) * (x1 - x0);
  const rowH = (bottom - top) / rows.length, barH = Math.min(22, rowH * 0.56), SEG = 4, GAP = 1.5;
  const zone = (db: number) => (db >= sc.red ? t.bad : db >= sc.warn ? t.warn : t.trace);
  g.textBaseline = 'middle';
  rows.forEach((r, i) => {
    const cy = top + rowH * (i + 0.5), y = cy - barH / 2;
    g.fillStyle = t.text; g.textAlign = 'left'; g.font = `700 12px ${FONT}`;
    g.fillText(r.label, 10, cy);
    for (let x = x0; x < x1 - 1; x += SEG + GAP) {
      const db = sc.lo + ((x - x0) / (x1 - x0)) * (sc.hi - sc.lo), lit = db <= r.value;
      g.globalAlpha = lit ? 1 : 0.13; g.fillStyle = lit ? zone(db) : t.text;
      g.fillRect(x, y, SEG, barH);
    }
    g.globalAlpha = 1;
    if (r.inner !== undefined && X(r.inner) > x0 + 2) { g.fillStyle = t.bg; g.globalAlpha = 0.55; g.fillRect(x0, cy - 1.5, X(r.inner) - x0, 3); g.globalAlpha = 1; }
    if (r.hold !== undefined && r.hold > sc.lo) { g.fillStyle = zone(r.hold); g.fillRect(Math.min(x1 - 2, X(r.hold)) - 1, y - 2, 2.5, barH + 4); }
    g.fillStyle = r.hold !== undefined && r.hold >= sc.red ? t.bad : t.trace; g.textAlign = 'right'; g.font = `600 14px ${FONT}`;
    g.fillText(r.text, w - 10, cy);
  });
  // Scale
  g.font = `500 11px ${FONT}`; g.textAlign = 'center';
  for (const tk of sc.ticks) {
    const x = X(tk);
    g.fillStyle = t.text; g.globalAlpha = 0.5; g.fillRect(x, bottom - 2, 1, 5); g.globalAlpha = 1;
    g.fillStyle = tk >= sc.red ? t.bad : t.text; g.fillText(String(tk), x, h - 11);
  }
  g.textAlign = 'right'; g.fillStyle = t.text; g.fillText(sc.unit, w - 10, h - 11);
  if (sc.mark !== undefined && Number.isFinite(sc.mark)) {
    const x = X(sc.mark);
    g.fillStyle = t.accent; g.fillRect(x - 0.75, top - 6, 1.5, bottom - top + 6);
    g.beginPath(); g.moveTo(x - 4, top - 10); g.lineTo(x + 4, top - 10); g.lineTo(x, top - 4); g.closePath(); g.fill();
    g.font = `600 11px ${FONT}`; g.textAlign = x > w * 0.6 ? 'right' : 'left'; g.fillText(sc.markLabel ?? '', x + (x > w * 0.6 ? -8 : 8), top - 9);
  }
}
const dbOf = (v: number) => (v > 1e-7 ? 20 * Math.log10(v) : -120);
const fmt1 = (v: number) => (v < -99 ? '-∞' : v.toFixed(1));

const BANDS = 84;

export function Scopes({ levels }: { levels?: React.ReactNode }) {
  const faces = useRef<HTMLDivElement>(null);
  const vuL = useRef<HTMLCanvasElement>(null), vuR = useRef<HTMLCanvasElement>(null);
  const gon = useRef<HTMLCanvasElement>(null), spec = useRef<HTMLCanvasElement>(null);
  const corrPin = useRef<HTMLSpanElement>(null), corrVal = useRef<HTMLSpanElement>(null);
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
    const band = new Float32Array(BANDS).fill(-120), hold = new Float32Array(BANDS).fill(-120);
    let theme = readTheme(document.documentElement), themeKey = '';
    const refs = [-18, -14, -12, -10, -8, -6];
    let ref = Number(localStorage.getItem('ddp-pocket-vu-ref') ?? -10);
    if (!refs.includes(ref)) ref = -10;
    const cycle = () => { ref = refs[(refs.indexOf(ref) + 1) % refs.length]; try { localStorage.setItem('ddp-pocket-vu-ref', String(ref)); } catch { /* ignore */ } };
    const vuBox = faces.current!;
    const onFace = () => { if (modeRef.current === 'vu') cycle(); };
    vuBox.addEventListener('click', onFace);

    const frame = () => {
      raf = requestAnimationFrame(frame);
      const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const key = document.documentElement.dataset.theme ?? '';
      if (key !== themeKey) { themeKey = key; theme = readTheme(document.documentElement); }
      const live = engine.peek(buf);
      const sr = engine.sampleRate;
      const recent = Math.min(N, Math.max(256, Math.round(sr * dt)));

      // ---- levels
      let al = 0, ar = 0, pl = 0, pr = 0, slr = 0, sll = 0, srr = 0, sql = 0, sqr = 0;
      if (live) {
        for (let i = N - recent; i < N; i++) {
          const l = buf[2 * i], r = buf[2 * i + 1], a = Math.abs(l), b = Math.abs(r);
          al += a; ar += b; if (a > pl) pl = a; if (b > pr) pr = b; sql += l * l; sqr += r * r;
        }
        al /= recent; ar /= recent;
        for (let i = N - 2048; i < N; i++) { const l = buf[2 * i], r = buf[2 * i + 1]; slr += l * r; sll += l * l; srr += r * r; }
      }
      // VU: 300 ms ballistics; 0 VU = `ref` dBFS for a sine
      const k = 1 - Math.exp(-dt / 0.065);
      vl += (al - vl) * k; vr += (ar - vr) * k;
      peakL = pl >= 0.999 ? 0.5 : Math.max(0, peakL - dt); peakR = pr >= 0.999 ? 0.5 : Math.max(0, peakR - dt);
      const toVu = (v: number) => (v > 1e-6 ? 20 * Math.log10((v * Math.PI) / 2) - ref : -60);
      if (vuL.current) drawVu(vuL.current, theme, toVu(vl), 'LEFT', peakL > 0, ref);
      if (vuR.current) drawVu(vuR.current, theme, toVu(vr), 'RIGHT', peakR > 0, ref);
      // Peak / RMS: fast attack, 20 dB/s release, 2 s hold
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
        ], { lo: -48, hi: 0, ticks: [-42, -36, -30, -24, -18, -12, -6, -3, 0], warn: -6, red: -1, unit: 'dBFS' });
      }
      if (bars.current && modeRef.current === 'lufs') {
        const an = activeMaster(useStore.getState())?.analysis;
        const ok = !!an?.loudness, pos = transport.pos;
        const mo = ok && live ? momentaryAt(an!, pos) : -120, st = ok && live ? shortTermAt(an!, pos) : -120;
        const integ = ok ? integratedLoudness(an!, 0, an!.frames) : NaN;
        drawBars(bars.current, theme, [
          { label: 'M', value: mo, text: ok ? fmt1(mo) : '—' },
          { label: 'S', value: st, text: ok ? fmt1(st) : '—' },
        ], { lo: -42, hi: 0, ticks: [-36, -30, -24, -18, -14, -9, -6, -3, 0], warn: -9, red: -5, unit: 'LUFS', mark: integ, markLabel: Number.isFinite(integ) ? `Album ${integ.toFixed(1)}` : '' });
      }

      // ---- goniometer (M up, S sideways) with phosphor decay
      if (gon.current) {
        const { g, w, h, resized } = setup(gon.current);
        if (resized) { g.fillStyle = theme.bg; g.fillRect(0, 0, w, h); }
        g.globalCompositeOperation = 'source-over';
        g.globalAlpha = live ? 0.2 : 0.45; g.fillStyle = theme.bg; g.fillRect(0, 0, w, h); g.globalAlpha = 1;
        const cx = w / 2, cy = h / 2 + 3, rad = Math.min(w / 2 - 26, h / 2 - 17), d = rad * Math.SQRT1_2;
        g.strokeStyle = theme.grid; g.lineWidth = 1;
        g.beginPath(); g.arc(cx, cy, rad, 0, Math.PI * 2); g.stroke();
        g.beginPath(); g.arc(cx, cy, rad / 2, 0, Math.PI * 2); g.stroke();
        g.beginPath(); g.moveTo(cx - rad, cy); g.lineTo(cx + rad, cy); g.moveTo(cx, cy - rad); g.lineTo(cx, cy + rad); g.stroke();
        g.setLineDash([2, 3]);
        g.beginPath(); g.moveTo(cx - d, cy - d); g.lineTo(cx + d, cy + d); g.moveTo(cx + d, cy - d); g.lineTo(cx - d, cy + d); g.stroke();
        g.setLineDash([]);
        g.fillStyle = theme.text; g.font = `600 11.5px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText('M', cx, cy - rad - 8); g.fillText('L', cx - d - 8, cy - d - 7); g.fillText('R', cx + d + 8, cy - d - 7);
        g.fillText('+S', cx + rad + 13, cy); g.fillText('−S', cx - rad - 13, cy);
        if (live) {
          const pk = Math.max(pl, pr, 1e-4);
          gain += (Math.min(40, 0.7 / pk) - gain) * Math.min(1, dt * 2.5);
          g.save(); g.beginPath(); g.arc(cx, cy, rad, 0, Math.PI * 2); g.clip();
          g.globalCompositeOperation = theme.light ? 'source-over' : 'lighter'; g.fillStyle = theme.trace; g.globalAlpha = theme.light ? 0.38 : 0.15;
          const s = rad * gain * Math.SQRT1_2;
          for (let i = N - Math.min(N, recent * 2); i < N; i++) {
            const l = buf[2 * i], r = buf[2 * i + 1];
            g.fillRect(cx + (r - l) * s - 0.5, cy - (l + r) * s - 0.5, 1, 1);
          }
          g.restore(); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
        }
      }
      const c0 = sll > 1e-9 && srr > 1e-9 ? slr / Math.sqrt(sll * srr) : 0;
      corr += ((live ? c0 : 0) - corr) * Math.min(1, dt * 6);
      if (corrPin.current) { corrPin.current.style.left = `${(corr + 1) * 50}%`; corrPin.current.dataset.neg = corr < -0.02 ? '1' : ''; }
      if (corrVal.current) { corrVal.current.textContent = (corr >= 0 ? '+' : '−') + Math.abs(corr).toFixed(2); corrVal.current.dataset.neg = corr < -0.02 ? '1' : ''; }

      // ---- spectrum: 1/8-octave bands, fast attack, slow release, peak hold
      if (spec.current) {
        const { g, w, h } = setup(spec.current);
        const F0 = 20, F1 = Math.min(20000, sr / 2), LO = -84, HI = 0, padL = 34, padB = 21, padT = 9, pw = w - padL - 8, ph = h - padB - padT;
        if (live) {
          for (let i = 0; i < N; i++) re[i] = 0.5 * (buf[2 * i] + buf[2 * i + 1]) * HANN[i];
          fft(re, im);
        }
        for (let b = 0; b < BANDS; b++) {
          let db = -120;
          if (live) {
            const fa = F0 * Math.pow(F1 / F0, b / BANDS), fb = F0 * Math.pow(F1 / F0, (b + 1) / BANDS);
            const b0 = Math.max(1, Math.floor((fa * N) / sr)), b1 = Math.min(N / 2 - 1, Math.max(b0, Math.ceil((fb * N) / sr)));
            let m = 0;
            for (let i = b0; i <= b1; i++) { const p = re[i] * re[i] + im[i] * im[i]; if (p > m) m = p; }
            // Hann coherent gain; +3 dB/octave tilt so that music reads roughly level
            db = 10 * Math.log10(m / ((N / 4) * (N / 4)) + 1e-12) + 3 * Math.log2(Math.max(Math.sqrt(fa * fb), 20) / 1000);
          }
          band[b] = db > band[b] ? band[b] + (db - band[b]) * Math.min(1, dt * 30) : Math.max(db, band[b] - 24 * dt);
          hold[b] = band[b] > hold[b] ? band[b] : hold[b] - 6 * dt;
        }
        g.clearRect(0, 0, w, h);
        g.fillStyle = theme.bg; g.beginPath(); g.roundRect(0, 0, w, h, 5); g.fill();
        const X = (f: number) => padL + (Math.log(f / F0) / Math.log(F1 / F0)) * pw;
        const Y = (db: number) => padT + (1 - Math.max(0, Math.min(1, (db - LO) / (HI - LO)))) * ph;
        g.font = `500 11px ${FONT}`; g.textBaseline = 'middle';
        for (const db of [0, -24, -48, -72]) {
          g.fillStyle = theme.grid; g.fillRect(padL, Y(db), pw, 1);
          g.fillStyle = theme.text; g.textAlign = 'right'; g.fillText(String(db), padL - 6, Y(db) + (db === 0 ? 4 : 0));
        }
        g.textAlign = 'center';
        for (const f of [20, 30, 40, 50, 60, 70, 80, 90, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 20000]) {
          if (f > F1) continue;
          const major = f === 100 || f === 1000 || f === 10000, x = X(f);
          g.globalAlpha = major ? 1 : 0.45; g.fillStyle = theme.grid; g.fillRect(x, padT, 1, ph); g.globalAlpha = 1;
          if (major || f === 20 || f === 20000) { g.fillStyle = theme.text; g.fillText(f >= 1000 ? `${f / 1000}k` : String(f), Math.max(padL + 8, Math.min(w - 15, x)), h - 9); }
        }
        const pts = (arr: Float32Array) => { const out: [number, number][] = []; for (let b = 0; b < BANDS; b++) out.push([padL + ((b + 0.5) / BANDS) * pw, Y(arr[b])]); return out; };
        const curve = (p: [number, number][]) => {
          g.moveTo(padL, p[0][1]);
          for (let i = 0; i < p.length - 1; i++) { const mx = (p[i][0] + p[i + 1][0]) / 2, my = (p[i][1] + p[i + 1][1]) / 2; g.quadraticCurveTo(p[i][0], p[i][1], mx, my); }
          g.lineTo(padL + pw, p[p.length - 1][1]);
        };
        g.save(); g.beginPath(); g.rect(padL, padT, pw, ph); g.clip();
        const p = pts(band);
        g.beginPath(); curve(p); g.lineTo(padL + pw, padT + ph); g.lineTo(padL, padT + ph); g.closePath();
        const fill = g.createLinearGradient(0, padT, 0, padT + ph);
        fill.addColorStop(0, theme.trace); fill.addColorStop(1, 'rgba(0,0,0,0)');
        g.globalAlpha = theme.light ? 0.22 : 0.3; g.fillStyle = fill; g.fill(); g.globalAlpha = 1;
        g.beginPath(); curve(pts(hold)); g.strokeStyle = theme.accent; g.lineWidth = 1.2; g.lineJoin = 'round'; g.stroke();
        g.beginPath(); curve(p); g.strokeStyle = theme.trace; g.lineWidth = 1.6; g.stroke();
        g.restore();
      }
    };
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); vuBox.removeEventListener('click', onFace); };
  }, []);

  return (
    <>
      <aside className="tool tool-left" aria-label="Level meters">
        <div className="rk-mod rk-meter">
          <header><span className="rk-label">Level</span>
            <div className="meter-switch" role="group" aria-label="Meter type">
              {MODES.map((m) => <button key={m.id} className={mode === m.id ? 'on' : ''} title={m.title} onClick={() => pick(m.id)}>{m.label}</button>)}
            </div>
          </header>
          <div ref={faces} className={'vu-faces' + (mode === 'vu' ? '' : ' single')} title={mode === 'vu' ? 'Click to change the reference level' : undefined}>
            {mode === 'vu'
              ? <><canvas ref={vuL} aria-label="VU meter, left channel" /><canvas ref={vuR} aria-label="VU meter, right channel" /></>
              : <canvas ref={bars} aria-label={mode === 'peak' ? 'Peak and RMS meters' : 'Loudness meters'} />}
          </div>
        </div>
        <div className="rk-strip">{levels}</div>
      </aside>
      <aside className="tool tool-right" aria-label="Phase and spectrum">
        <div className="rk-mod rk-phase" title="Stereo image. Near +1: mono compatible. Around 0: very wide. Below 0 for long: phase problem.">
          <header><span className="rk-label">Phase</span><span ref={corrVal} className="c-val">+0.00</span></header>
          <div className="rk-screen"><canvas ref={gon} aria-label="Goniometer (stereo phase scope)" /></div>
          <div className="corr2">
            <span className="c-track"><span ref={corrPin} className="c-pin" /></span>
            <span className="c-scale"><i>−1</i><i>0</i><i>+1</i></span>
          </div>
        </div>
        <div className="rk-mod rk-spectrum">
          <header><span className="rk-label">Spectrum</span><span className="rk-note">dB · Hz</span></header>
          <div className="rk-screen"><canvas ref={spec} aria-label="Spectrum analyser" /></div>
        </div>
      </aside>
    </>
  );
}
