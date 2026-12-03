import { useEffect, useMemo, useRef, useState } from 'react';
import { actions, transport, useStore } from '../state/store';
import type { Wave } from '../core/analysis';
import { PcmReader } from '../core/source';
import type { Master } from '../core/types';
import { createPortal } from 'react-dom';
import { clock } from '../core/util';
import { Icon } from './Icon';

export interface Mip { bucket: number; minL: Int16Array; maxL: Int16Array; minR: Int16Array; maxR: Int16Array }

export function buildMips(w: Wave): Mip[] {
  const mips: Mip[] = [w];
  let cur: Mip = w;
  while (cur.minL.length > 1024) {
    const n = Math.ceil(cur.minL.length / 4);
    const nx: Mip = { bucket: cur.bucket * 4, minL: new Int16Array(n), maxL: new Int16Array(n), minR: new Int16Array(n), maxR: new Int16Array(n) };
    for (let i = 0; i < n; i++) {
      let a = 32767, b = -32767, c = 32767, d = -32767;
      for (let k = i * 4; k < Math.min(cur.minL.length, i * 4 + 4); k++) {
        if (cur.minL[k] < a) a = cur.minL[k];
        if (cur.maxL[k] > b) b = cur.maxL[k];
        if (cur.minR[k] < c) c = cur.minR[k];
        if (cur.maxR[k] > d) d = cur.maxR[k];
      }
      nx.minL[i] = a; nx.maxL[i] = b; nx.minR[i] = c; nx.maxR[i] = d;
    }
    mips.push(nx); cur = nx;
  }
  return mips;
}

const C = { bg: '', env: '', body: '', pEnv: '', pBody: '', head: '', edge: '', pause: '', grid: '', text: '', clip: '', flag: '', flagInk: '', accent: '', accentInk: '' };
function readColors() {
  const cs = getComputedStyle(document.documentElement), v = (n: string) => cs.getPropertyValue(n).trim();
  C.bg = v('--tl-bg'); C.env = v('--tl-wave'); C.body = v('--tl-wave-body'); C.pEnv = v('--tl-played'); C.pBody = v('--tl-played-body');
  C.head = v('--text'); C.edge = v('--edge'); C.grid = v('--tl-grid'); C.pause = v('--tl-pause'); C.text = v('--tl-text');
  C.clip = v('--bad'); C.flag = v('--sel'); C.flagInk = v('--sel-ink'); C.accent = v('--accent'); C.accentInk = v('--accent-ink');
}
const STEPS = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200];

function timeLabel(sec: number, step: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60), r = s - m * 60;
  if (step >= 1) return `${m}:${String(Math.round(r)).padStart(2, '0')}`;
  const digits = step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;
  return `${m}:${r.toFixed(digits).padStart(3 + digits, '0')}`;
}

/** "Track 03 · 1:24" for a position in seconds from the start of the master. */
export function placeLabel(master: Master, t: number): string {
  const f = t * master.source.sampleRate;
  let i = 0;
  master.tracks.forEach((tr, k) => { if (f >= (tr.index0 ?? tr.index1)) i = k; });
  const tr = master.tracks[i], rel = (f - tr.index1) / master.source.sampleRate;
  const tm = `${rel < 0 ? '−' : ''}${clock(Math.abs(rel))}`;
  return master.tracks.length > 1 ? `Track ${String(tr.number).padStart(2, '0')} · ${tm}` : tm;
}

export function Waveform({ master }: { master: Master }) {
  const mainRef = useRef<HTMLCanvasElement>(null);
  const overRef = useRef<HTMLCanvasElement>(null);
  const view = useRef({ fpp: 1000, left: 0, follow: true, w: 800 });
  const raw = useRef<{ start: number; end: number; data: Float32Array; token: number; pending: boolean; version: number }>({ start: 0, end: 0, data: new Float32Array(0), token: 0, pending: false, version: 0 });
  const masterRef = useRef(master);
  masterRef.current = master;
  const playing = useStore((s) => s.playing);
  const side = useStore((s) => s.side);
  const hasB = useStore((s) => !!s.compareId);
  const size = useStore((s) => s.waveSize);
  const artist = useStore((s) => s.artist);
  const shareId = useStore((s) => s.shared[master.id]);
  const commentMode = useStore((s) => s.commentMode) && artist && !!shareId;
  const drafts = useStore((s) => (shareId ? s.notes[shareId] : undefined));
  const received = useStore((s) => (shareId && !s.artist ? s.producer.shares.find((x) => x.id === shareId)?.feedback : undefined));
  const pins = useMemo<{ t: number; text: string; by?: string }[]>(() => (artist ? drafts ?? [] : (received ?? []).flatMap((f) => (f.notes ?? []).map((n) => ({ ...n, by: f.name })))), [artist, drafts, received]);
  const commentRef = useRef(commentMode);
  commentRef.current = commentMode;
  const [draft, setDraft] = useState<{ frame: number; left: number; top: number } | null>(null);
  const [text, setText] = useState('');
  const pinsRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!commentMode) setDraft(null); }, [commentMode]);
  const wave = master.analysis?.wave;
  const mips = useMemo(() => (wave ? buildMips(wave) : null), [wave]);
  const mipsRef = useRef(mips);
  mipsRef.current = mips;
  const reader = useMemo(() => new PcmReader(master.source), [master.source]);
  const frames = master.source.frames, sr = master.source.sampleRate;
  const absOffset = master.ddp ? (master.ddp.imageStartSector * 588) / sr : 0;

  const clampView = () => {
    const v = view.current;
    const maxFpp = Math.max(1, frames / Math.max(50, v.w));
    v.fpp = Math.min(maxFpp, Math.max(0.05, v.fpp));
    v.left = Math.min(Math.max(0, frames - v.w * v.fpp), Math.max(0, v.left));
  };
  const [amp, setAmp] = useState(1);
  const ampRef = useRef(amp);
  ampRef.current = amp;
  const [mode, setMode] = useState<'album' | 'track' | 'free'>('album');
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const free = () => { if (modeRef.current !== 'free') setMode('free'); };
  const fitAll = () => { const v = view.current; v.fpp = frames / Math.max(50, v.w); v.left = 0; v.follow = true; clampView(); setMode('album'); };
  const zoomAt = (factor: number, x?: number) => {
    const v = view.current;
    const px = x ?? Math.min(v.w, Math.max(0, (transport.pos - v.left) / v.fpp));
    const anchor = v.left + px * v.fpp;
    v.fpp *= factor; clampView();
    v.left = anchor - px * v.fpp; clampView();
  };
  const frameTrack = (i: number) => {
    const m = masterRef.current, v = view.current;
    const t = m.tracks[i] ?? m.tracks[0];
    const a = t.index0 ?? t.index1, len = Math.max(sr, t.end - a);
    v.fpp = (len * 1.04) / v.w; v.left = a - len * 0.02; v.follow = false; clampView();
  };
  const fitTrack = () => { frameTrack(useStore.getState().trackIndex); setMode('track'); };

  // Reset the view when another master is opened.
  useEffect(() => { fitAll(); raw.current.start = raw.current.end = 0; /* eslint-disable-next-line */ }, [master.id]);

  useEffect(() => {
    const main = mainRef.current!, over = overRef.current!;
    let rafId = 0, lastSig = '', lastTheme = '?', lastLayer = '';
    const layerA = document.createElement('canvas'), layerB = document.createElement('canvas');
    const dpr = () => Math.min(3, window.devicePixelRatio || 1);
    const size = (c: HTMLCanvasElement) => {
      const r = c.getBoundingClientRect(), d = dpr();
      const w = Math.max(1, Math.round(r.width * d)), h = Math.max(1, Math.round(r.height * d));
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      return { w: r.width, h: r.height };
    };

    const ensureRaw = () => {
      const v = view.current, r = raw.current, m = masterRef.current;
      const bucket = m.analysis?.wave.bucket ?? 512;
      if (v.fpp >= bucket / 2 && mipsRef.current) return false;
      const a = Math.floor(v.left), b = Math.ceil(v.left + v.w * v.fpp);
      if (a >= r.start && b <= r.end) return true;
      if (b - a > 6_000_000) return false; // no overview yet and zoomed far out
      if (!r.pending) {
        r.pending = true;
        const token = ++r.token, span = b - a;
        const s = Math.max(0, a - span), e = Math.min(frames, b + span);
        reader.read(s, e - s).then((data) => {
          r.pending = false;
          if (token !== r.token) return;
          r.start = s; r.end = s + (data.length >> 1); r.data = data; r.version++;
        }).catch(() => { r.pending = false; });
      }
      return false;
    };

    const draw = () => {
      const m = masterRef.current, v = view.current, mp = mipsRef.current;
      const { w: W, h: H } = size(main);
      if (Math.abs(W - v.w) > 0.5) { const fit = v.fpp >= frames / Math.max(50, v.w) * 0.999; v.w = W; if (fit) fitAll(); clampView(); }
      const pos = transport.pos;
      const st = useStore.getState();
      if (st.playing && v.follow) {
        const x = (pos - v.left) / v.fpp;
        if (x > W * 0.9 || x < 0) { v.left = pos - W * 0.1 * v.fpp; clampView(); }
      }
      const useRaw = ensureRaw();
      const themeKey = document.documentElement.dataset.theme ?? '';
      if (themeKey !== lastTheme) { lastTheme = themeKey; readColors(); }
      const sig = [themeKey, st.trackIndex, m.analysis?.loudness ? 1 : 0, pos | 0, v.left, v.fpp, W, H, mp ? 1 : 0, m.analysisProgress ?? -1, raw.current.version, useRaw, m.id, m.analysis?.clipCount, ampRef.current].join('|');
      if (sig === lastSig) return;
      lastSig = sig;
      const g = main.getContext('2d')!, d = dpr();
      g.setTransform(d, 0, 0, d, 0, 0);
      g.fillStyle = C.bg; g.fillRect(0, 0, W, H);
      const roomy = H > 170, rulerH = roomy ? 48 : 31, laneGap = 1, laneH = (H - rulerH - laneGap) / 2;
      const laneY = [rulerH, rulerH + laneH + laneGap];
      const X = (f: number) => (f - v.left) / v.fpp;
      const right = v.left + W * v.fpp;

      // Pauses (INDEX 00 → INDEX 01)
      for (const t of m.tracks) {
        if (t.index0 === undefined || t.index1 <= t.index0 || t.index1 < v.left || t.index0 > right) continue;
        g.fillStyle = C.pause;
        g.fillRect(X(t.index0), rulerH, Math.max(1, X(t.index1) - X(t.index0)), H - rulerH);
      }

      // Waveform: the peak envelope, with a brighter loudness body inside it.
      // It is drawn once per view into two layers (still to play / already played); each frame only composites them.
      const headX = X(pos);
      // One column per device pixel: on a high-density screen that is two or three times the detail
      const px = 1 / dpr(), amp = ampRef.current;
      const half = laneH / 2 - 3;
      const an = m.analysis;
      const hop = an?.hop ?? 0, energy = an?.loudness ? an.energy : null;
      const twoTone = !!energy && hop > 0 && v.fpp >= hop / 4;
      const layerSig = [themeKey, v.left, v.fpp, W, H, mp ? 1 : 0, energy ? 1 : 0, m.analysisProgress ?? -1, raw.current.version, useRaw, m.id, amp, main.width].join('|');
      if (layerSig !== lastLayer) {
        lastLayer = layerSig;
        const env = new Path2D(), body = new Path2D();
        const col = (x: number, lane: number, mn: number, mx: number, isBody: boolean) => {
          const cy = laneY[lane] + laneH / 2;
          // Amplitude zoom: taller, but never outside the lane
          const y0 = cy - Math.min(1, mx * amp) * half, y1 = cy - Math.max(-1, mn * amp) * half;
          (isBody ? body : env).rect(x, y0, px, Math.max(px, y1 - y0));
        };
        for (const layer of [layerA, layerB]) {
          if (layer.width !== main.width || layer.height !== main.height) { layer.width = main.width; layer.height = main.height; }
        }
        const sg = layerA.getContext('2d')!, sgB = layerB.getContext('2d')!;
        for (const c of [sg, sgB]) { c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, main.width, main.height); c.setTransform(main.width / W, 0, 0, main.height / H, 0, 0); }
        if (useRaw && raw.current.data.length) {
          const r = raw.current;
          if (v.fpp >= 1) {
            for (let x = 0; x < W; x += px) {
              const f0 = Math.max(r.start, Math.floor(v.left + x * v.fpp)), f1 = Math.min(r.end, Math.max(f0 + 1, Math.floor(v.left + (x + px) * v.fpp)));
              if (f0 >= frames) break;
              let a = 2, b = -2, c = 2, e = -2;
              for (let f = f0; f < f1; f++) {
                const l = r.data[2 * (f - r.start)], rr = r.data[2 * (f - r.start) + 1];
                if (l < a) a = l; if (l > b) b = l; if (rr < c) c = rr; if (rr > e) e = rr;
              }
              if (b >= a) { col(x, 0, a, b, true); col(x, 1, c, e, true); }
            }
          } else {
            // Sample-level view: draw the actual sample points.
            for (let lane = 0; lane < 2; lane++) {
              const cy = laneY[lane] + laneH / 2;
              for (const [c2, colr] of [[sg, C.body], [sgB, C.pBody]] as const) {
              c2.beginPath();
              const f0 = Math.max(r.start, Math.floor(v.left) - 1), f1 = Math.min(r.end, Math.ceil(right) + 1, frames);
              for (let f = f0; f < f1; f++) {
                const y = cy - Math.max(-1, Math.min(1, r.data[2 * (f - r.start) + lane] * amp)) * half;
                if (f === f0) c2.moveTo(X(f), y); else c2.lineTo(X(f), y);
              }
              c2.strokeStyle = colr; c2.lineWidth = 1.5; c2.stroke();
              if (v.fpp < 0.25) {
                c2.fillStyle = C.head;
                for (let f = f0; f < f1; f++) c2.fillRect(X(f) - 1.5, cy - Math.max(-1, Math.min(1, r.data[2 * (f - r.start) + lane] * amp)) * half - 1.5, 3, 3);
              }
              }
            }
          }
        } else if (mp) {
          let lv = 0;
          while (lv + 1 < mp.length && mp[lv + 1].bucket <= v.fpp) lv++;
          const L = mp[lv], n = L.minL.length;
          for (let x = 0; x < W; x += px) {
            const b0 = Math.floor((v.left + x * v.fpp) / L.bucket);
            if (b0 >= n) break;
            const b1 = Math.min(n, Math.max(b0 + 1, Math.ceil((v.left + (x + px) * v.fpp) / L.bucket)));
            let a = 32767, b = -32767, c = 32767, e = -32767;
            for (let k = b0; k < b1; k++) {
              if (L.minL[k] < a) a = L.minL[k]; if (L.maxL[k] > b) b = L.maxL[k];
              if (L.minR[k] < c) c = L.minR[k]; if (L.maxR[k] > e) e = L.maxR[k];
            }
            if (twoTone) {
              col(x, 0, a / 32767, b / 32767, false); col(x, 1, c / 32767, e / 32767, false);
              // Loudness body: mean K-weighted level over this column, never taller than the peaks
              const i0 = Math.floor((v.left + x * v.fpp) / hop), i1 = Math.min(energy!.length, Math.max(i0 + 1, Math.ceil((v.left + (x + px) * v.fpp) / hop)));
              let sum = 0;
              for (let k = i0; k < i1; k++) sum += energy![k];
              const rms = i1 > i0 ? Math.sqrt(sum / (i1 - i0) / 2) : 0;
              const bl = Math.min(Math.max(-a, b) / 32767, rms), br = Math.min(Math.max(-c, e) / 32767, rms);
              if (bl > 0.003) col(x, 0, -bl, bl, true);
              if (br > 0.003) col(x, 1, -br, br, true);
            } else { col(x, 0, a / 32767, b / 32767, true); col(x, 1, c / 32767, e / 32767, true); }
          }
        }
        sg.fillStyle = C.env; sg.fill(env); sg.fillStyle = C.body; sg.fill(body);
        sgB.fillStyle = C.pEnv; sgB.fill(env); sgB.fillStyle = C.pBody; sgB.fill(body);
      }
      g.drawImage(layerA, 0, 0, W, H);
      if (headX > 0) { g.save(); g.beginPath(); g.rect(0, 0, Math.min(W, headX), H); g.clip(); g.drawImage(layerB, 0, 0, W, H); g.restore(); }
      g.fillStyle = C.grid;
      g.fillRect(0, laneY[0] + laneH / 2, W, 1); g.fillRect(0, laneY[1] + laneH / 2, W, 1);
      g.fillStyle = C.edge; g.fillRect(0, laneY[1] - laneGap, W, laneGap);

      // Clipping markers
      if (an?.clips.length) {
        g.fillStyle = C.clip;
        for (const c of an.clips) {
          if (c.frame + c.length < v.left || c.frame > right) continue;
          const cw = Math.max(3, c.length / v.fpp);
          g.fillStyle = C.head; g.fillRect(X(c.frame) - 1.5, laneY[c.channel], cw + 2, 7);
          g.fillStyle = C.clip; g.fillRect(X(c.frame) - 0.5, laneY[c.channel] + 1, cw, 5);
        }
      }

      // Ruler
      const SANS = "'Instrument Sans Variable', system-ui, sans-serif";
      g.font = `500 11.5px ${SANS}`;
      g.textBaseline = 'middle';
      const step = STEPS.find((s) => (s * sr) / v.fpp >= 92) ?? 1200;
      const t0 = Math.ceil((v.left / sr + absOffset) / step) * step;
      for (let t = t0; ; t += step) {
        const x = X((t - absOffset) * sr);
        if (x > W) break;
        g.fillStyle = C.grid; g.fillRect(x, 0, 1, H);
        g.fillStyle = C.text; g.fillText(timeLabel(t, step), x + 5, 9);
      }

      // Track markers: a numbered flag, and the title when there is room
      const fh = roomy ? 18 : 15, fy = rulerH - fh - 3;
      let lastEnd = -Infinity;
      const flag = (t: (typeof m.tracks)[number], current: boolean, x: number) => {
        const label = String(t.number).padStart(2, '0');
        g.font = `700 11.5px ${SANS}`;
        const tw = g.measureText(label).width + 10;
        g.fillStyle = current ? C.accent : C.flag; g.beginPath(); g.roundRect(x, fy, tw, fh, [0, 3, 3, 0]); g.fill();
        g.fillStyle = current ? C.accentInk : C.flagInk; g.fillText(label, x + 5, fy + fh / 2 + 0.5);
        return tw;
      };
      const tw0 = 26; // approximate flag width, to decide whether one fits
      m.tracks.forEach((t, ti) => {
        const x = X(t.index1);
        if (x < -60 || x > W) return;
        const current = ti === st.trackIndex;
        g.fillStyle = C.edge; g.fillRect(x, rulerH - 2, 1, H - rulerH + 2);
        // When tracks are too close together, only every flag that fits is drawn (the current one always is, below).
        if (current || x < lastEnd + 3) return;
        const cx = X(m.tracks[st.trackIndex]?.index1 ?? -1e9);
        if (cx > x - tw0 - 3 && cx < x + tw0 + 3) return;
        const tw = flag(t, false, x);
        lastEnd = x + tw;
        if (roomy && t.title) {
          const room = Math.min(W, X(t.end)) - (x + tw) - 14;
          if (room > 38) {
            let title = t.title;
            g.font = `500 12.5px ${SANS}`;
            if (g.measureText(title).width > room) { while (title.length > 1 && g.measureText(title + '…').width > room) title = title.slice(0, -1); title += '…'; }
            g.fillStyle = C.text; g.fillText(title, Math.max(x, 0) + tw + 7, fy + fh / 2 + 0.5);
          }
        }
      });
      const cur = m.tracks[st.trackIndex];
      if (cur) {
        const x = X(cur.index1);
        if (x > -60 && x <= W) {
          const tw = flag(cur, true, x);
          if (roomy && cur.title) {
            const room = Math.min(W, X(cur.end)) - (x + tw) - 14;
            if (room > 38) {
              let title = cur.title;
              g.font = `600 12.5px ${SANS}`;
              if (g.measureText(title).width > room) { while (title.length > 1 && g.measureText(title + '…').width > room) title = title.slice(0, -1); title += '…'; }
              g.fillStyle = C.head; g.fillText(title, Math.max(x, 0) + tw + 7, fy + fh / 2 + 0.5);
            }
          }
        }
      }

      // Playhead
      if (headX >= -2 && headX <= W + 2) {
        const hx = Math.round(headX);
        g.globalAlpha = 0.16; g.fillStyle = C.head; g.fillRect(hx - 3, rulerH, 8, H - rulerH); g.globalAlpha = 1;
        g.fillStyle = C.head; g.fillRect(hx, 0, 2, H);
        g.beginPath(); g.moveTo(hx - 5, 0); g.lineTo(hx + 7, 0); g.lineTo(hx + 1, 9); g.closePath(); g.fill();
      }

      if (!mp && !(useRaw && raw.current.data.length)) {
        g.fillStyle = C.text; g.font = "13px 'Instrument Sans Variable', system-ui, sans-serif"; g.textAlign = 'center';
        const p = m.analysisProgress;
        g.fillText(m.analysisError ? 'Analysis failed' : `Analysing audio${p !== undefined ? ` · ${Math.round(p * 100)}%` : '…'}`, W / 2, rulerH + laneH);
        g.textAlign = 'start';
      }

      // ---- Overview
      const { w: OW, h: OH } = size(over);
      const o = over.getContext('2d')!;
      o.setTransform(d, 0, 0, d, 0, 0);
      o.clearRect(0, 0, OW, OH);
      if (mp) {
        let lv = 0;
        const ofpp = frames / OW;
        while (lv + 1 < mp.length && mp[lv + 1].bucket <= ofpp) lv++;
        const L = mp[lv], n = L.minL.length, hx = (pos / frames) * OW;
        const p1 = new Path2D(), p2 = new Path2D();
        for (let x = 0; x < OW; x++) {
          const b0 = Math.floor((x * ofpp) / L.bucket), b1 = Math.min(n, Math.max(b0 + 1, Math.ceil(((x + 1) * ofpp) / L.bucket)));
          let pk = 0;
          for (let k = b0; k < b1; k++) pk = Math.max(pk, -L.minL[k], L.maxL[k], -L.minR[k], L.maxR[k]);
          const hgt = Math.max(1, (pk / 32767) * (OH - 6));
          (x < hx ? p1 : p2).rect(x, (OH - hgt) / 2, 1, hgt);
        }
        o.fillStyle = C.env; o.fill(p2); o.fillStyle = C.pBody; o.fill(p1);
      }
      for (const t of m.tracks) { o.fillStyle = C.edge; o.fillRect((t.index1 / frames) * OW, 0, 1, OH); }
      const vx = (v.left / frames) * OW, vw = Math.max(3, ((W * v.fpp) / frames) * OW);
      if (vw < OW - 1) {
        o.globalAlpha = 0.12; o.fillStyle = C.head; o.fillRect(vx, 0, vw, OH); o.globalAlpha = 1;
        o.strokeStyle = C.text; o.lineWidth = 1; o.strokeRect(vx + 0.5, 0.5, vw - 1, OH - 1);
      }
      o.fillStyle = C.head; o.fillRect((pos / frames) * OW, 0, 2, OH);
    };

    const place = () => {
      const box = pinsRef.current, v = view.current;
      if (!box) return;
      for (const el of box.children as HTMLCollectionOf<HTMLElement>) {
        const x = (Number(el.dataset.t) * sr - v.left) / v.fpp;
        el.style.display = x < 0 || x > v.w ? 'none' : '';
        el.style.transform = `translateX(${x}px)`;
      }
    };
    const loop = () => { draw(); place(); rafId = requestAnimationFrame(loop); };
    rafId = requestAnimationFrame(loop);

    // ---- Interaction: tap to seek, drag to scroll, pinch / wheel to zoom.
    const pts = new Map<number, { x: number; y: number }>();
    let moved = false, startX = 0, pinchDist = 0, pinchMid = 0;
    const rel = (e: PointerEvent | WheelEvent) => e.clientX - main.getBoundingClientRect().left;
    const down = (e: PointerEvent) => {
      main.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: rel(e), y: e.clientY });
      if (pts.size === 1) { moved = false; startX = rel(e); }
      if (pts.size === 2) { const [a, b] = [...pts.values()]; pinchDist = Math.abs(a.x - b.x) || 1; pinchMid = (a.x + b.x) / 2; moved = true; }
    };
    const move = (e: PointerEvent) => {
      const p = pts.get(e.pointerId);
      if (!p) return;
      const x = rel(e), v = view.current;
      if (pts.size === 1) {
        if (!moved && Math.abs(x - startX) > 6) moved = true;
        if (moved) { v.left -= (x - p.x) * v.fpp; v.follow = false; clampView(); free(); }
      }
      p.x = x;
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        const dist = Math.max(8, Math.abs(a.x - b.x)), mid = (a.x + b.x) / 2;
        const anchor = v.left + pinchMid * v.fpp;
        v.fpp *= pinchDist / dist; clampView();
        v.left = anchor - mid * v.fpp; v.follow = false; clampView(); free();
        pinchDist = dist; pinchMid = mid;
      }
    };
    const up = (e: PointerEvent) => {
      const had = pts.delete(e.pointerId);
      if (had && pts.size === 0 && !moved && e.type === 'pointerup') {
        const v = view.current;
        if (commentRef.current) { setText(''); const r = main.getBoundingClientRect();
          setDraft({ frame: Math.max(0, Math.min(frames - 1, v.left + rel(e) * v.fpp)), left: Math.max(8, Math.min(window.innerWidth - 296, e.clientX - 140)), top: Math.max(8, Math.min(window.innerHeight - 330, r.top + 30)) }); return; }
        v.follow = true;
        actions.seek(v.left + rel(e) * v.fpp);
      }
    };
    const wheel = (e: WheelEvent) => {
      const v = view.current;
      if (e.ctrlKey || e.metaKey) {            // pinch on a trackpad, or Ctrl/Cmd + wheel: zoom
        e.preventDefault(); zoomAt(Math.exp(e.deltaY * 0.01), rel(e)); v.follow = false; free();
      } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) { // sideways: scroll the waveform
        e.preventDefault(); v.left += (e.deltaX || e.deltaY) * v.fpp; v.follow = false; clampView(); free();
      }                                        // plain vertical wheel: let the page scroll
    };
    main.addEventListener('pointerdown', down); main.addEventListener('pointermove', move);
    main.addEventListener('pointerup', up); main.addEventListener('pointercancel', up);
    main.addEventListener('wheel', wheel, { passive: false });

    let oDown = false, oMoved = false, oStart = 0;
    const oSet = (e: PointerEvent) => {
      const r = over.getBoundingClientRect(), v = view.current;
      const f = ((e.clientX - r.left) / r.width) * frames;
      v.left = f - (v.w * v.fpp) / 2; v.follow = false; clampView(); free();
    };
    const od = (e: PointerEvent) => { over.setPointerCapture(e.pointerId); oDown = true; oMoved = false; oStart = e.clientX; };
    const om = (e: PointerEvent) => { if (!oDown) return; if (Math.abs(e.clientX - oStart) > 4) oMoved = true; if (oMoved) oSet(e); };
    const ou = (e: PointerEvent) => {
      if (!oDown) return; oDown = false;
      if (!oMoved && e.type === 'pointerup') {
        const r = over.getBoundingClientRect();
        actions.seek(((e.clientX - r.left) / r.width) * frames);
        oSet(e); view.current.follow = true;
      }
    };
    over.addEventListener('pointerdown', od); over.addEventListener('pointermove', om);
    over.addEventListener('pointerup', ou); over.addEventListener('pointercancel', ou);

    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input, textarea, select')) return;
      if (e.key === '+' || e.key === '=') { zoomAt(0.5); free(); }
      else if (e.key === '-') { zoomAt(2); free(); }
      else if (e.key === '0') fitAll();
    };
    window.addEventListener('keydown', key);

    return () => {
      cancelAnimationFrame(rafId);
      main.removeEventListener('pointerdown', down); main.removeEventListener('pointermove', move);
      main.removeEventListener('pointerup', up); main.removeEventListener('pointercancel', up);
      main.removeEventListener('wheel', wheel);
      over.removeEventListener('pointerdown', od); over.removeEventListener('pointermove', om);
      over.removeEventListener('pointerup', ou); over.removeEventListener('pointercancel', ou);
      window.removeEventListener('keydown', key);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [master.id, reader]);

  // Track view: stay framed on whichever track is current (next, previous, a click in the list, or playback moving on).
  const trackIndex = useStore((s) => s.trackIndex);
  useEffect(() => { if (mode === 'track') frameTrack(trackIndex); /* eslint-disable-next-line */ }, [trackIndex, mode, master.id]);

  // Publish the height of the pinned timeline, so the side tools can stick right below it.
  const rootRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = rootRef.current?.parentElement ?? rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty('--tl-h', Math.round(el.getBoundingClientRect().height) + 'px'));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const where = (t: number) => placeLabel(master, t);

  // Re-enable follow when playback starts.
  useEffect(() => { if (playing) view.current.follow = true; }, [playing]);

  return (
    <section ref={rootRef} className={'wave size-' + size + (commentMode ? ' commenting' : '')}>
      <header className="wave-bar">
        <span className="eyebrow">Timeline</span>
        <span className="fine hide-s wave-hint">{commentMode ? 'Comment mode: click where you want to leave a note' : 'Click to move · drag to scroll · Ctrl + wheel to zoom'}</span>
        <span className="grow" />
        {artist && shareId && (
          <button className={'btn small wave-comment ' + (commentMode ? 'solid' : 'ghost')} aria-pressed={commentMode} onClick={() => actions.setCommentMode(!commentMode)}
            title={commentMode ? 'Back to listening: a click moves the playhead again' : 'Leave comments at precise places: turn this on, then click on the timeline'}>
            <Icon name="edit" size={15} /><span>{commentMode ? 'Done' : 'Comment'}</span>{!commentMode && pins.length > 0 && <b>{pins.length}</b>}
          </button>
        )}
        <div className="wave-tools">
          <button className="hide-s" onClick={() => { zoomAt(2); free(); }} title="Zoom out (−)" aria-label="Zoom out"><Icon name="minus" /></button>
          <button className="hide-s" onClick={() => { zoomAt(0.5); free(); }} title="Zoom in (+)" aria-label="Zoom in"><Icon name="plus" /></button>
          <button onClick={fitTrack} title="Show one track at a time: the view follows the current track" className={'txt' + (mode === 'track' ? ' on' : '')} aria-pressed={mode === 'track'}>Track</button>
          <button onClick={fitAll} title="Show the whole album (0)" className={'txt' + (mode === 'album' ? ' on' : '')} aria-pressed={mode === 'album'}>Album</button>
        </div>
        <div className="wave-tools">
          <button className={'txt' + (amp > 1 ? ' on' : '')} onClick={() => setAmp(amp === 1 ? 2 : amp === 2 ? 4 : amp === 4 ? 8 : 1)}
            title="Magnify the waveform vertically to read quiet passages (display only: the sound does not change)" aria-label={`Waveform magnification: ${amp} times. Click to change.`}><span><span className="gain-word">Gain </span>×{amp}</span></button>
        </div>
        <div className="wave-tools" role="group" aria-label="Timeline height">
          {(['s', 'm', 'l'] as const).map((k) => <button key={k} className={'txt' + (size === k ? ' on' : '')} onClick={() => actions.setWaveSize(k)} title={{ s: 'Compact', m: 'Standard', l: 'Tall' }[k] + ' timeline'}>{k.toUpperCase()}</button>)}
        </div>
      </header>
      <div className="wave-main">
        <canvas ref={mainRef} className="wave-canvas" aria-label="Timeline. Tap to seek, drag to scroll, pinch or Ctrl + wheel to zoom." />
        <div className="wave-ch"><span>L</span><span>R</span></div>
        {hasB && <div className={'wave-side side-' + side}>Listening to {side}</div>}
        <div ref={pinsRef} className="wave-pins">
          {pins.map((n, i) => (
            <button key={i + ':' + n.t} data-t={n.t} className="wave-pin" title={`${where(n.t)}${n.by ? ' · ' + n.by : ''}\n${n.text}`} aria-label={`Comment at ${where(n.t)}: ${n.text}`}
              onClick={() => { view.current.follow = true; actions.seek(n.t * sr); }}><i>{i + 1}</i></button>
          ))}
        </div>
        {draft && shareId && createPortal(
          <form className="wave-note" style={{ left: draft.left, top: draft.top }}
            onSubmit={(e) => { e.preventDefault(); if (text.trim()) { actions.addNote(shareId, draft.frame / sr, text); setDraft(null); } }}>
            <span className="eyebrow">Comment at {where(draft.frame / sr)}</span>
            <textarea autoFocus rows={3} value={text} maxLength={600} placeholder="What should change here?" onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') setDraft(null); if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit(); }} />
            <div className="row"><button className="btn solid small" disabled={!text.trim()}>Add comment</button><button type="button" className="btn ghost small" onClick={() => setDraft(null)}>Cancel</button></div>
          </form>, document.body,
        )}
      </div>
      <canvas ref={overRef} className="wave-overview" aria-label="Whole album. Drag to move the view." />
    </section>
  );
}
