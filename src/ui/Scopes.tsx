// Live instruments: vertical peak / loudness meters, goniometer with phase
// correlation, spectrum analyser. They read the audio actually being played.
import { useEffect, useRef } from 'react';
import { activeMaster, engine, transport, useStore } from '../state/store';
import { integratedLoudness, momentaryAt, shortTermAt } from '../core/analysis';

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
  light: boolean;
  trace: string; grid: string; text: string; bg: string; good: string; warn: string; bad: string; accent: string;
}
function readTheme(el: HTMLElement): Theme {
  const cs = getComputedStyle(el), v = (n: string) => cs.getPropertyValue(n).trim();
  return {
    light: v('--scheme') === 'light',
    trace: v('--trace'), grid: v('--scope-grid'), text: v('--scope-text'), bg: v('--scope-bg'), good: v('--good'), warn: v('--warn'), bad: v('--bad'), accent: v('--accent'),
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

// ---------------------------------------------------------------- vertical bargraphs (peak L/R, loudness M/S)
interface Bar { label: string; value: number; hold?: number; text: string; over?: boolean }
interface Pair { title: string; lo: number; hi: number; ticks: number[]; bars: [Bar, Bar]; color: (db: number) => string; mark?: number }

function drawMeters(c: HTMLCanvasElement, t: Theme, pairs: Pair[]) {
  const { g, w, h } = setup(c);
  g.clearRect(0, 0, w, h);
  g.fillStyle = t.bg; g.beginPath(); g.roundRect(0, 0, w, h, 4); g.fill();
  const pad = 9, gap = 12, pw = (w - pad * 2 - gap * (pairs.length - 1)) / pairs.length;
  const top = 40, bottom = h - 38, SEG = 3, STEP = 4;
  const count = Math.max(1, Math.floor((bottom - top) / STEP));
  g.textBaseline = 'middle';
  pairs.forEach((pr, pi) => {
    const x0 = pad + pi * (pw + gap), scaleW = 26, bw = Math.max(8, Math.min(20, (pw - scaleW) / 2));
    const xa = x0 + (pw - scaleW) / 2 - bw, xb = x0 + (pw + scaleW) / 2, mid = x0 + pw / 2;
    const Y = (db: number) => bottom - Math.max(0, Math.min(1, (db - pr.lo) / (pr.hi - pr.lo))) * (bottom - top);
    g.fillStyle = t.text; g.textAlign = 'center'; g.font = `600 11px ${FONT}`;
    g.fillText(pr.title, mid, 11);
    // Engraved scale between the two bars
    const dense = bottom - top > 190;
    pr.ticks.forEach((tk, i) => {
      const y = Y(tk);
      g.globalAlpha = 0.55; g.fillStyle = t.text; g.fillRect(mid - scaleW / 2 + 2, y, 3, 1); g.fillRect(mid + scaleW / 2 - 5, y, 3, 1); g.globalAlpha = 1;
      if (!dense && i % 2 === 1) return;
      g.font = `500 11px ${FONT}`; g.fillText(String(Math.abs(tk)), mid, y + 0.5);
    });
    pr.bars.forEach((bar, bi) => {
      const x = bi === 0 ? xa : xb, cxb = x + bw / 2;
      // Over lamp
      g.fillStyle = bar.over ? t.bad : t.text; g.globalAlpha = bar.over ? 1 : 0.14;
      if (bar.over) { g.shadowColor = t.bad; g.shadowBlur = 8; }
      g.fillRect(x, top - 12, bw, 6); g.shadowBlur = 0; g.globalAlpha = 1;
      // Segments
      for (let i = 0; i < count; i++) {
        const y = bottom - (i + 1) * STEP + 1, db = pr.lo + ((i + 0.5) / count) * (pr.hi - pr.lo), lit = db <= bar.value;
        g.globalAlpha = lit ? 1 : 0.12; g.fillStyle = lit ? pr.color(db) : t.text; g.fillRect(x, y, bw, SEG);
      }
      g.globalAlpha = 1;
      if (bar.hold !== undefined && bar.hold > pr.lo) { g.fillStyle = pr.color(bar.hold); g.fillRect(x - 1, Math.max(top, Y(bar.hold)) - 1, bw + 2, 2); }
      g.fillStyle = t.text; g.font = `700 11px ${FONT}`; g.fillText(bar.label, cxb, bottom + 13);
      g.fillStyle = bar.over ? t.bad : t.trace; g.font = `600 11px ${FONT}`;
      g.fillText(bar.text, Math.max(x0 + 13, Math.min(x0 + pw - 13, cxb + (bi === 0 ? -3 : 3))), bottom + 28);
    });
    if (pr.mark !== undefined && Number.isFinite(pr.mark) && pr.mark > pr.lo) {
      const y = Y(pr.mark);
      g.fillStyle = t.accent; g.fillRect(xa - 3, y - 0.75, bw + 3, 1.5); g.fillRect(xb, y - 0.75, bw + 3, 1.5);
    }
  });
}
const dbOf = (v: number) => (v > 1e-7 ? 20 * Math.log10(v) : -120);
const fmt1 = (v: number) => (v < -99 ? '-∞' : v.toFixed(1));

const BANDS = 84;

export function Scopes({ levels }: { levels?: React.ReactNode }) {
  const meters = useRef<HTMLCanvasElement>(null);
  const gon = useRef<HTMLCanvasElement>(null), spec = useRef<HTMLCanvasElement>(null);
  const corrPin = useRef<HTMLSpanElement>(null), corrVal = useRef<HTMLSpanElement>(null);
  const resetRef = useRef(false);

  useEffect(() => {
    let raf = 0, last = performance.now();
    const buf = new Float32Array(N * 2), re = new Float32Array(N), im = new Float32Array(N);
    let corr = 0, gain = 1, wasLive = false;
    let ppmL = 0, ppmR = 0, holdL = -120, holdR = -120, holdTL = 0, holdTR = 0, maxL = -120, maxR = -120, overL = false, overR = false;
    const band = new Float32Array(BANDS).fill(-120), hold = new Float32Array(BANDS).fill(-120);
    let theme = readTheme(document.documentElement), themeKey = '';
    let integOf: unknown = null, integ = NaN;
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
      let pl = 0, pr = 0, slr = 0, sll = 0, srr = 0;
      if (live) {
        for (let i = N - recent; i < N; i++) { const a = Math.abs(buf[2 * i]), b = Math.abs(buf[2 * i + 1]); if (a > pl) pl = a; if (b > pr) pr = b; }
        for (let i = N - 2048; i < N; i++) { const l = buf[2 * i], r = buf[2 * i + 1]; slr += l * r; sll += l * l; srr += r * r; }
      }
      // Peak: instant attack, 20 dB/s release, 2 s hold line; maximum and over lamps stay until reset
      if (resetRef.current || (live && !wasLive)) { resetRef.current = false; maxL = maxR = -120; overL = overR = false; }
      wasLive = live;
      const fall = Math.pow(10, (-20 * dt) / 20);
      ppmL = Math.max(pl, ppmL * fall); ppmR = Math.max(pr, ppmR * fall);
      const dl = dbOf(ppmL), dr = dbOf(ppmR);
      if (dl >= holdL) { holdL = dl; holdTL = now; } else if (now - holdTL > 2000) holdL = Math.max(dl, holdL - 30 * dt);
      if (dr >= holdR) { holdR = dr; holdTR = now; } else if (now - holdTR > 2000) holdR = Math.max(dr, holdR - 30 * dt);
      if (dl > maxL) maxL = dl; if (dr > maxR) maxR = dr;
      if (pl >= 0.9999) overL = true; if (pr >= 0.9999) overR = true;
      if (meters.current) {
        const st0 = useStore.getState(), an = st0.metering ? activeMaster(st0)?.analysis : undefined;
        const ok = !!an?.loudness, pos = transport.pos;
        const mo = ok && live ? momentaryAt(an!, pos) : -120, st = ok && live ? shortTermAt(an!, pos) : -120;
        if (ok && an !== integOf) { integOf = an; integ = integratedLoudness(an!, 0, an!.frames); }
        const album = ok ? integ : NaN;
        const peakColor = (db: number) => (db >= -3 ? theme.bad : db >= -12 ? theme.warn : theme.good);
        const loudColor = (db: number) => (Number.isFinite(album) && db > album ? theme.accent : theme.trace);
        drawMeters(meters.current, theme, [
          { title: 'PEAK dBFS', lo: -54, hi: 0, ticks: [0, -3, -6, -12, -18, -24, -36, -48], color: peakColor,
            bars: [{ label: 'L', value: dl, hold: holdL, text: fmt1(maxL), over: overL }, { label: 'R', value: dr, hold: holdR, text: fmt1(maxR), over: overR }] },
          { title: 'LUFS', lo: -54, hi: 0, ticks: [0, -6, -12, -18, -24, -30, -36, -48], color: loudColor, mark: album,
            bars: [{ label: 'M', value: mo, text: ok && live ? fmt1(mo) : '—' }, { label: 'S', value: st, text: ok && live ? fmt1(st) : '—' }] },
        ]);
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
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <>
      <aside className="tool tool-left" aria-label="Loudness">
        <div className="rk-mod loud">{levels}</div>
      </aside>
      <aside className="tool tool-right" aria-label="Level, phase and spectrum">
        <div className="viz-top">
          <div className="rk-mod lvl">
            <header><span className="rk-label">Level</span></header>
            <button className="lvl-bars" onClick={() => { resetRef.current = true; }} title="Peak per channel (maximum below each bar) and loudness: M = momentary, S = short-term. The line marks the album loudness. Click to reset the maximums.">
              <canvas ref={meters} aria-label="Peak and loudness meters" />
            </button>
          </div>
          <div className="rk-mod rk-phase" title="Stereo image. Near +1: mono compatible. Around 0: very wide. Below 0 for long: phase problem.">
            <header><span className="rk-label">Phase</span><span ref={corrVal} className="c-val">+0.00</span></header>
            <div className="rk-screen"><canvas ref={gon} aria-label="Goniometer (stereo phase scope)" /></div>
            <div className="corr2">
              <span className="c-track"><span ref={corrPin} className="c-pin" /></span>
              <span className="c-scale"><i>−1</i><i>0</i><i>+1</i></span>
            </div>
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
