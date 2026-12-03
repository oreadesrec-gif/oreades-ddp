// The timeline: a mastering-style waveform editor view.
// Time ruler with minor ticks, one clip per track with a clickable header,
// hatched pauses, an amplitude ruler in dB, peak envelope with a loudness body,
// the true reconstructed curve when zoomed to the samples, comments as pins.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { actions, transport, useStore } from '../state/store';
import type { Wave } from '../core/analysis';
import { PcmReader } from '../core/source';
import type { Master } from '../core/types';
import { clock } from '../core/util';
import { Icon } from './Icon';
import { useMedia } from './hooks';
import { useComments, type Comment } from './comments';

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

const C = { bg: '', env: '', body: '', pEnv: '', pBody: '', head: '', edge: '', pause: '', hatch: '', grid: '', text: '', clip: '', flag: '', flagInk: '', accent: '', accentInk: '', alt: '', gut: '' };
function readColors() {
  const cs = getComputedStyle(document.documentElement), v = (n: string) => cs.getPropertyValue(n).trim();
  C.bg = v('--tl-bg'); C.env = v('--tl-wave'); C.body = v('--tl-wave-body'); C.pEnv = v('--tl-played'); C.pBody = v('--tl-played-body');
  C.head = v('--text'); C.edge = v('--edge'); C.grid = v('--tl-grid'); C.pause = v('--tl-pause'); C.hatch = v('--tl-hatch'); C.text = v('--tl-text');
  C.clip = v('--bad'); C.flag = v('--sel'); C.flagInk = v('--sel-ink'); C.accent = v('--accent'); C.accentInk = v('--accent-ink');
  C.alt = v('--tl-alt'); C.gut = v('--tl-gut');
}
const SANS = "'Instrument Sans Variable', system-ui, sans-serif";
const STEPS = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200];
/** How many minor ticks divide one labelled step of the ruler (5 unless listed). */
const MINOR: Record<number, number> = { 0.002: 4, 0.02: 4, 0.2: 4, 2: 4, 15: 3, 30: 3, 60: 6, 120: 4, 1200: 4 };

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

/** Vertical scale of the waveform: fitted to what is in view, linear with a fixed magnification, or decibels. */
type Scale = 'auto' | 1 | 2 | 4 | 8 | 'db';
/** The scale actually drawn: a linear magnification, or decibels. */
type Drawn = number | 'db';
const SCALES: { id: Scale; label: string; short: string }[] = [
  { id: 'auto', label: 'Auto', short: 'Auto' }, { id: 1, label: 'Linear', short: 'Lin' }, { id: 2, label: 'Linear ×2', short: '×2' },
  { id: 4, label: 'Linear ×4', short: '×4' }, { id: 8, label: 'Linear ×8', short: '×8' }, { id: 'db', label: 'Decibels', short: 'dB' },
];
const toScale = (v: string | null): Scale => (v === 'db' ? 'db' : v === '1' ? 1 : v === '2' ? 2 : v === '4' ? 4 : v === '8' ? 8 : 'auto');
const SCALE_KEY = 'ddp-pocket-scale';
const DB_FLOOR = 60;
/** Amplitude (−1…1) to height (−1…1) on the chosen scale. */
function amap(a: number, sc: Drawn): number {
  if (sc === 'db') {
    const m = a < 0 ? -a : a;
    if (m <= 0.001) return 0;
    const n = Math.min(1, 1 + (20 * Math.log10(m)) / DB_FLOOR);
    return a < 0 ? -n : n;
  }
  const n = a * sc;
  return n > 1 ? 1 : n < -1 ? -1 : n;
}
/** The dB lines worth drawing on a lane of this half-height: far enough apart to be labelled. */
function levelLines(sc: Drawn, half: number): { db: number; n: number }[] {
  const out: { db: number; n: number }[] = [];
  let last = Infinity;
  for (const db of sc === 'db' ? [0, -12, -24, -36, -48] : [0, -6, -12, -18, -24, -30, -36, -42, -48, -54, -60, -66, -72]) {
    const a = Math.pow(10, db / 20);
    if (sc !== 'db' && a * sc > 1.02) continue; // above the top of the lane at this magnification
    const n = amap(a, sc), y = n * half;
    if (y < 10) break;
    if (last - y < 14) continue;
    out.push({ db, n }); last = y;
  }
  return out;
}

interface Geo { gut: number; W: number; H: number; rulerH: number; headH: number; top: number; laneH: number; laneY: [number, number] }
/** Rows of the timeline: time ruler, track headers, then the two channels. A gutter on the left holds the level ruler. */
function geometry(Wt: number, H: number): Geo {
  const gut = Wt >= 620 ? 40 : 0;
  const roomy = H > 170;
  const rulerH = roomy ? 22 : 18, headH = roomy ? 22 : 18, top = rulerH + headH;
  const laneH = Math.max(8, (H - top - 1) / 2);
  return { gut, W: Math.max(10, Wt - gut), H, rulerH, headH, top, laneH, laneY: [top, top + laneH + 1] };
}

interface Clip { a: number; b: number; p: number | null }
/** One clip per track: its music (a → b) and the pause that leads into it, if any. */
function clipsOf(m: Master): Clip[] {
  return m.tracks.map((t, i) => {
    const nx = m.tracks[i + 1];
    return { a: t.index1, b: nx ? nx.index0 ?? nx.index1 : t.end, p: t.index0 !== undefined && t.index0 < t.index1 ? t.index0 : null };
  });
}

const TAPS = 8;
/** Band-limited (Lanczos) interpolation at a fractional frame: the curve a converter would output between the samples. */
function interp(data: Float32Array, base: number, count: number, t: number, ch: number): number {
  const n = Math.floor(t), u = t - n;
  if (u < 1e-9) { const i = n - base; return i >= 0 && i < count ? data[2 * i + ch] : 0; }
  const su = Math.sin(Math.PI * u);
  let acc = 0;
  for (let k = -TAPS + 1; k <= TAPS; k++) {
    const i = n + k - base;
    if (i < 0 || i >= count) continue;
    const d = u - k, pd = Math.PI * d;
    // sin(π(u−k)) = ±sin(πu): one sine per column instead of one per tap
    acc += data[2 * i + ch] * ((k & 1 ? -su : su) / pd) * (Math.sin(pd / TAPS) / (pd / TAPS));
  }
  return acc;
}

function elide(g: CanvasRenderingContext2D, text: string, room: number): string {
  if (g.measureText(text).width <= room) return text;
  let t = text;
  while (t.length > 1 && g.measureText(t + '…').width > room) t = t.slice(0, -1);
  return t + '…';
}

/** Diagonal hatching, as CD mastering tools mark a pause. */
function hatch(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, W: number) {
  const xa = Math.max(x, 0), xb = Math.min(x + w, W);
  if (xb - xa < 4) return;
  g.save(); g.beginPath(); g.rect(xa, y, xb - xa, h); g.clip();
  g.strokeStyle = C.hatch; g.lineWidth = 1; g.beginPath();
  for (let k = x + Math.floor((xa - h - x) / 7) * 7; k < xb; k += 7) { g.moveTo(k, y + h); g.lineTo(k + h, y); }
  g.stroke(); g.restore();
}

const when = (at: number) => new Date(at * 1000).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });

/** What a pin says: the comment, who left it, whether the studio has dealt with it. */
function PinCard({ c, master, shareId, style, onClose }: { c: Comment; master: Master; shareId: string; style: React.CSSProperties; onClose: () => void }) {
  const artist = useStore((s) => s.artist);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(c.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sr = master.source.sampleRate;
  const tick = async (done: boolean) => {
    if (!c.ref) return;
    setBusy(true); setError(null);
    try { await actions.setNoteDone(c.ref.shareId, c.ref.at, c.ref.index, done); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return createPortal(
    <div className="wave-note pin-card" style={style} role="dialog" aria-label="Comment">
      <header><span className="eyebrow">{placeLabel(master, c.t)}</span><button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={14} /></button></header>
      <span className="fine">{c.kind === 'draft' ? 'Your comment · not sent yet' : [c.kind === 'earlier' ? `On version ${c.version}` : null, c.by, c.at ? when(c.at) : null].filter(Boolean).join(' · ')}</span>
      {editing ? (
        <form onSubmit={(e) => { e.preventDefault(); if (text.trim() && c.draft !== undefined) { actions.updateNote(shareId, c.draft, text); setEditing(false); } }}>
          <textarea autoFocus rows={3} value={text} maxLength={600} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') setEditing(false); if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit(); }} />
          <div className="row"><button className="btn solid small" disabled={!text.trim()}>Save</button><button type="button" className="btn ghost small" onClick={() => { setText(c.text); setEditing(false); }}>Cancel</button></div>
        </form>
      ) : <p className="pin-text">{c.text}</p>}
      {error && <div className="inline-error" role="alert">{error}</div>}
      {c.kind !== 'draft' && (artist
        ? <span className={'badge b-' + (c.done ? 'approved' : 'waiting')}>{c.done ? 'Done by the studio' : 'Not marked as done yet'}</span>
        : <label className="pin-done"><input type="checkbox" checked={c.done} disabled={busy} onChange={(e) => void tick(e.target.checked)} /><span>Done</span><i className="fine">the artist sees this mark</i></label>)}
      {!editing && (
        <div className="row">
          <button className="btn ghost small" onClick={() => { actions.seek(c.t * sr); actions.play(); }}><Icon name="play" size={13} /> Listen from here</button>
          {c.kind === 'draft' && c.draft !== undefined && <>
            <button className="btn ghost small" onClick={() => { setText(c.text); setEditing(true); }}><Icon name="edit" size={13} /> Edit</button>
            <button className="btn ghost small danger" onClick={() => { actions.removeNote(shareId, c.draft!); onClose(); }}><Icon name="trash" size={13} /> Delete</button>
          </>}
        </div>
      )}
    </div>, document.body,
  );
}

/** On small screens the pinned timeline can shrink to its overview strip. */
export interface Fold { mini: boolean; stuck: boolean; set: (mini: boolean) => void }

export function Waveform({ master, fold }: { master: Master; fold?: Fold }) {
  const mainRef = useRef<HTMLCanvasElement>(null);
  const overRef = useRef<HTMLCanvasElement>(null);
  const view = useRef({ fpp: 1000, left: 0, follow: true, w: 800 });
  const geo = useRef<Geo | null>(null);
  const tween = useRef<{ a0: number; b0: number; a1: number; b1: number; t0: number; ms: number } | null>(null);
  const hover = useRef<{ x: number; y: number } | null>(null);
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
  const comments = useComments(shareId);
  const drafts = comments.filter((c) => c.kind === 'draft').length;
  const commentRef = useRef(commentMode);
  commentRef.current = commentMode;
  const [draft, setDraft] = useState<{ frame: number; left: number; top: number } | null>(null);
  const [text, setText] = useState('');
  const [openPin, setOpenPin] = useState<{ key: string; style: React.CSSProperties } | null>(null);
  const pinsRef = useRef<HTMLDivElement>(null);
  const phone = useMedia('(max-width: 899px)');
  useEffect(() => { if (!commentMode) setDraft(null); }, [commentMode]);
  const wave = master.analysis?.wave;
  const mips = useMemo(() => (wave ? buildMips(wave) : null), [wave]);
  const mipsRef = useRef(mips);
  mipsRef.current = mips;
  const clips = useMemo(() => clipsOf(master), [master]);
  const clipsRef = useRef(clips);
  clipsRef.current = clips;
  const reader = useMemo(() => new PcmReader(master.source), [master.source]);
  const frames = master.source.frames, sr = master.source.sampleRate;

  const [scale, setScaleState] = useState<Scale>(() => { try { return toScale(localStorage.getItem(SCALE_KEY)); } catch { return 'auto'; } });
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const pickScale = (v: string) => {
    const sc = toScale(v);
    setScaleState(sc);
    try { localStorage.setItem(SCALE_KEY, String(sc)); } catch { /* private mode */ }
  };

  const clampView = () => {
    const v = view.current;
    const maxFpp = Math.max(1, frames / Math.max(50, v.w));
    v.fpp = Math.min(maxFpp, Math.max(0.05, v.fpp));
    v.left = Math.min(Math.max(0, frames - v.w * v.fpp), Math.max(0, v.left));
  };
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
  /** Run a change of view and glide to it instead of jumping, as an editor does. */
  const glide = (change: () => void) => {
    const v = view.current, a0 = v.left, b0 = v.left + v.w * v.fpp;
    tween.current = null;
    change();
    const a1 = v.left, b1 = v.left + v.w * v.fpp;
    if ((Math.abs(a0 - a1) < 1 && Math.abs(b0 - b1) < 1) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    v.left = a0; v.fpp = (b0 - a0) / v.w;
    tween.current = { a0, b0, a1, b1, t0: performance.now(), ms: 220 };
  };
  const fitTrack = () => { glide(() => frameTrack(useStore.getState().trackIndex)); setMode('track'); };

  // Reset the view when another master is opened.
  useEffect(() => { tween.current = null; fitAll(); raw.current.start = raw.current.end = 0; /* eslint-disable-next-line */ }, [master.id]);

  useEffect(() => {
    const main = mainRef.current!, over = overRef.current!;
    let rafId = 0, lastSig = '', lastTheme = '?', lastLayer = '', lastOver = '';
    const layerA = document.createElement('canvas'), layerB = document.createElement('canvas');
    const dpr = () => Math.min(3, window.devicePixelRatio || 1);
    // What the track headers cover, for clicks: the labels first (they may overflow a narrow clip), then the clips themselves.
    let segHits: { i: number; x0: number; x1: number }[] = [], labelHits: { i: number; x: number; w: number }[] = [];
    const trackAt = (x: number) => {
      for (const l of labelHits) if (x >= l.x - 3 && x <= l.x + l.w + 3) return l.i;
      for (const h of segHits) if (x >= h.x0 && x < h.x1) return h.i;
      return -1;
    };

    // The samples themselves are read once the view has settled, so a zoom in several steps
    // (or a streamed master on a slow connection) fetches only the part that ends up on screen.
    // rawSince: when the view last moved. rawWait: since when samples have been wanted (0: not waiting).
    let rawKey = '', rawSince = 0, rawWait = 0;
    const ensureRaw = () => {
      const v = view.current, r = raw.current, m = masterRef.current;
      const bucket = m.analysis?.wave.bucket ?? 512;
      if (v.fpp >= bucket / 2 && mipsRef.current) { rawWait = 0; return false; }
      const a = Math.floor(v.left), b = Math.ceil(v.left + v.w * v.fpp);
      if (a >= r.start && b <= r.end) { rawWait = 0; return true; }
      if (b - a > 6_000_000) return false; // no overview yet and zoomed far out
      const now = performance.now(), key = `${v.left}|${v.fpp}`;
      if (key !== rawKey) { rawKey = key; rawSince = now; }
      if (!rawWait) rawWait = now;
      // Settled for a moment, or moving for so long that something should be shown anyway
      if (!r.pending && (now - rawSince >= 140 || now - rawWait >= 900)) {
        rawWait = 0;
        r.pending = true;
        const token = ++r.token, span = Math.max(b - a, 64);
        const s = Math.max(0, a - span), e = Math.min(frames, b + span);
        reader.read(s, e - s).then((data) => {
          r.pending = false;
          if (token !== r.token) return;
          r.start = s; r.end = s + (data.length >> 1); r.data = data; r.version++;
        }).catch(() => { r.pending = false; });
      }
      return false;
    };

    /** Highest peak between two frames, from the same data the waveform is drawn with. */
    const peakAt = (f0: number, f1: number): number | null => {
      const r = raw.current, mp = mipsRef.current;
      if (f0 >= r.start && f1 <= r.end && f1 - f0 <= 8192 && r.data.length) {
        let pk = 0;
        for (let f = Math.floor(f0); f < Math.max(Math.floor(f0) + 1, Math.ceil(f1)) && f < r.end; f++) pk = Math.max(pk, Math.abs(r.data[2 * (f - r.start)]), Math.abs(r.data[2 * (f - r.start) + 1]));
        return pk;
      }
      if (!mp) return null;
      let lv = 0;
      while (lv + 1 < mp.length && mp[lv + 1].bucket <= f1 - f0) lv++;
      const L = mp[lv], b0 = Math.floor(f0 / L.bucket), b1 = Math.min(L.minL.length, Math.max(b0 + 1, Math.ceil(f1 / L.bucket)));
      let pk = 0;
      for (let k = b0; k < b1; k++) pk = Math.max(pk, -L.minL[k], L.maxL[k], -L.minR[k], L.maxR[k]);
      return pk / 32767;
    };

    /** "Auto" scale: the largest magnification (in steps of two, up to ×64) that keeps the loudest peak in view inside the lane. */
    let fitKey = '', fitGain = 1;
    const fitted = () => {
      const v = view.current, r = raw.current, mp = mipsRef.current;
      const f0 = Math.max(0, v.left), f1 = Math.min(frames, v.left + v.w * v.fpp);
      const key = `${f0}|${f1}|${r.version}|${mp ? 1 : 0}`;
      if (key === fitKey) return fitGain;
      fitKey = key;
      let pk = 0;
      if (r.data.length && f0 >= r.start && f1 <= r.end && f1 - f0 <= 131072) {
        for (let f = Math.floor(f0); f < Math.ceil(f1) && f < r.end; f++) { const a = Math.abs(r.data[2 * (f - r.start)]), b = Math.abs(r.data[2 * (f - r.start) + 1]); if (a > pk) pk = a; if (b > pk) pk = b; }
      } else if (mp) {
        let lv = 0;
        while (lv + 1 < mp.length && mp[lv + 1].bucket <= (f1 - f0) / 64) lv++;
        const L = mp[lv], b0 = Math.floor(f0 / L.bucket), b1 = Math.min(L.minL.length, Math.max(b0 + 1, Math.ceil(f1 / L.bucket)));
        let q = 0;
        for (let k = b0; k < b1; k++) q = Math.max(q, -L.minL[k], L.maxL[k], -L.minR[k], L.maxR[k]);
        pk = q / 32767;
      } else return (fitGain = 1);
      fitGain = pk > 0 ? Math.max(1, Math.min(64, Math.pow(2, Math.floor(Math.log2(0.98 / pk))))) : 1;
      return fitGain;
    };

    const draw = () => {
      const m = masterRef.current, v = view.current, mp = mipsRef.current, st = useStore.getState();
      const themeKey = document.documentElement.dataset.theme ?? '';
      if (themeKey !== lastTheme) { lastTheme = themeKey; readColors(); }
      const d = dpr(), pos = transport.pos;
      const box = main.getBoundingClientRect();
      const visible = box.width > 4 && box.height > 4; // hidden while the timeline is folded to its overview strip
      if (visible) {
        const Wt = box.width, H = box.height;
        const cw = Math.max(1, Math.round(Wt * d)), chh = Math.max(1, Math.round(H * d));
        if (main.width !== cw || main.height !== chh) { main.width = cw; main.height = chh; }
        const G = geometry(Wt, H);
        geo.current = G;
        const { gut, W, rulerH, headH, top, laneH, laneY } = G;
        if (Math.abs(W - v.w) > 0.5) { const fit = v.fpp >= (frames / Math.max(50, v.w)) * 0.999; v.w = W; tween.current = null; if (fit) fitAll(); clampView(); }
        const tw = tween.current;
        if (tw) {
          const k = Math.min(1, (performance.now() - tw.t0) / tw.ms), e = 1 - Math.pow(1 - k, 3);
          const a = tw.a0 + (tw.a1 - tw.a0) * e, b = tw.b0 + (tw.b1 - tw.b0) * e;
          v.left = a; v.fpp = Math.max(0.05, (b - a) / v.w);
          if (k >= 1) tween.current = null;
        } else if (st.playing && v.follow) {
          const x = (pos - v.left) / v.fpp;
          if (x > W * 0.9 || x < 0) { v.left = pos - W * 0.1 * v.fpp; clampView(); }
        }
        const useRaw = ensureRaw();
        // Zoomed past what the stored outline can show, and the samples have not arrived yet
        const loading = !!mp && !useRaw && v.fpp < (m.analysis?.wave.bucket ?? 512) / 2;
        const picked = scaleRef.current, sc: Drawn = picked === 'auto' ? fitted() : picked, hv = hover.current;
        const hvRow = !hv ? '' : hv.y < rulerH ? 'r' : hv.y < top ? 'h' : 'l';
        const hvTrack = hv && hvRow === 'h' ? trackAt(hv.x) : -1;
        const sig = [themeKey, st.trackIndex, st.artist, m.analysis?.loudness ? 1 : 0, pos | 0, v.left, v.fpp, Wt, H, mp ? 1 : 0, m.analysisProgress ?? -1, raw.current.version, useRaw, m.id, m.analysis?.clipCount, sc, picked, hv ? `${Math.round(hv.x)}${hvRow}${hvTrack}` : '', d].join('|');
        if (sig !== lastSig) {
          lastSig = sig;
          const g = main.getContext('2d')!;
          g.setTransform(d, 0, 0, d, 0, 0);
          g.textAlign = 'start'; g.textBaseline = 'middle';
          g.fillStyle = C.bg; g.fillRect(0, 0, Wt, H);
          const X = (f: number) => (f - v.left) / v.fpp;
          const right = v.left + W * v.fpp;
          const half = laneH / 2 - 2, cys = [laneY[0] + laneH / 2, laneY[1] + laneH / 2];
          const px = 1 / d, snap = (y: number) => Math.round(y * d) / d;
          const cl = clipsRef.current, lines = levelLines(sc, half);
          const abs = m.ddp && !st.artist ? (m.ddp.imageStartSector * 588) / sr : 0;
          const step = STEPS.find((s) => (s * sr) / v.fpp >= 92) ?? 1200;
          const an = m.analysis;
          const headX = X(pos);

          g.save(); g.translate(gut, 0); g.beginPath(); g.rect(0, 0, W, H); g.clip();

          // Clips: every other track on a slightly lighter ground, so the album reads as a sequence
          g.fillStyle = C.alt;
          cl.forEach((c, i) => {
            if (i % 2 === 0 || c.b < v.left || c.a > right) return;
            const x0 = Math.max(0, X(c.a)), x1 = Math.min(W, X(c.b));
            g.fillRect(x0, top, x1 - x0, H - top);
          });
          // Time grid at the labelled ticks, level grid at the labelled dB values (both behind the audio)
          g.fillStyle = C.grid;
          for (let t = Math.ceil((v.left / sr + abs) / step) * step; ; t += step) {
            const x = Math.round(X((t - abs) * sr));
            if (x > W) break;
            g.fillRect(x, top, 1, H - top);
          }
          for (const cy of cys) for (const l of lines) { g.fillRect(0, snap(cy - l.n * half), W, 1); g.fillRect(0, snap(cy + l.n * half), W, 1); }
          // Pauses (INDEX 00 → INDEX 01)
          for (const c of cl) {
            if (c.p === null || c.a < v.left || c.p > right) continue;
            const x0 = X(c.p), x1 = X(c.a);
            g.fillStyle = C.pause; g.fillRect(x0, top, Math.max(1, x1 - x0), H - top);
            hatch(g, x0, top, x1 - x0, H - top, W);
          }

          // The audio. Drawn once per view into two layers (still to play / already played); each frame only composites them.
          const hop = an?.hop ?? 0, energy = an?.loudness ? an.energy : null;
          const twoTone = !!energy && hop > 0 && v.fpp >= hop / 64;
          const lw = Math.max(1, Math.round(W * d));
          const layerSig = [themeKey, v.left, v.fpp, W, H, mp ? 1 : 0, energy ? 1 : 0, m.analysisProgress ?? -1, raw.current.version, useRaw, m.id, sc, lw, chh].join('|');
          if (layerSig !== lastLayer) {
            lastLayer = layerSig;
            for (const layer of [layerA, layerB]) if (layer.width !== lw || layer.height !== chh) { layer.width = lw; layer.height = chh; }
            const sA = layerA.getContext('2d')!, sB = layerB.getContext('2d')!;
            for (const c of [sA, sB]) { c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, lw, chh); c.setTransform(d, 0, 0, d, 0, 0); }
            const env = new Path2D(), body = new Path2D(), edge = new Path2D();
            const tline = new Path2D(), tfill = new Path2D(), dots = new Path2D(), stems = new Path2D();
            let traced = false;
            // One column per device pixel, snapped to the pixel grid: no soft edges
            const column = (x: number, lane: number, mn: number, mx: number, path: Path2D, outline: boolean) => {
              const cy = cys[lane];
              const y0 = snap(cy - amap(mx, sc) * half), h = Math.max(px, snap(cy - amap(mn, sc) * half) - y0);
              path.rect(x, y0, px, h);
              if (outline && h > 3 * px) { edge.rect(x, y0, px, px); edge.rect(x, y0 + h - px, px, px); }
            };
            // Mean K-weighted level between two frames. Zoomed in, it is interpolated between the 100 ms measurements so the body stays smooth.
            const rmsAt = (f0: number, f1: number) => {
              const en = energy!;
              if (f1 - f0 >= hop) {
                const i0 = Math.floor(f0 / hop), i1 = Math.min(en.length, Math.max(i0 + 1, Math.ceil(f1 / hop)));
                let sum = 0;
                for (let k = i0; k < i1; k++) sum += en[k];
                return i1 > i0 ? Math.sqrt(sum / (i1 - i0) / 2) : 0;
              }
              const c = (f0 + f1) / 2 / hop - 0.5, i = Math.floor(c), u = c - i, last = en.length - 1;
              const e0 = en[Math.max(0, Math.min(last, i))] ?? 0, e1 = en[Math.max(0, Math.min(last, i + 1))] ?? 0;
              return Math.sqrt(Math.max(0, e0 + (e1 - e0) * u) / 2);
            };
            // One column of both channels: the peak envelope with a crisp outline and, inside it, the loudness body
            const emit = (x: number, a: number, b: number, c: number, e: number, f0: number, f1: number) => {
              if (!twoTone) { column(x, 0, a, b, body, false); column(x, 1, c, e, body, false); return; }
              column(x, 0, a, b, env, true); column(x, 1, c, e, env, true);
              const rms = rmsAt(f0, f1);
              const l0 = Math.max(a, -rms), l1 = Math.min(b, rms), r0 = Math.max(c, -rms), r1 = Math.min(e, rms);
              if (l1 - l0 > 0.004) column(x, 0, l0, l1, body, false);
              if (r1 - r0 > 0.004) column(x, 1, r0, r1, body, false);
            };
            const r = raw.current;
            if (useRaw && r.data.length) {
              if (v.fpp >= 4) {
                for (let x = 0; x < W; x += px) {
                  const f0 = Math.max(r.start, Math.floor(v.left + x * v.fpp)), f1 = Math.min(r.end, Math.max(f0 + 1, Math.floor(v.left + (x + px) * v.fpp)));
                  if (f0 >= frames) break;
                  let a = 2, b = -2, c = 2, e = -2;
                  for (let f = f0; f < f1; f++) {
                    const l = r.data[2 * (f - r.start)], rr = r.data[2 * (f - r.start) + 1];
                    if (l < a) a = l; if (l > b) b = l; if (rr < c) c = rr; if (rr > e) e = rr;
                  }
                  if (b >= a) emit(x, a, b, c, e, v.left + x * v.fpp, v.left + (x + px) * v.fpp);
                }
              } else {
                // Close to the samples: a continuous trace. Below one frame per pixel it is the reconstructed curve
                // (what the converter outputs between the samples), with the samples themselves as dots.
                traced = true;
                const count = r.data.length >> 1, spacing = 1 / v.fpp;
                const f0 = Math.max(r.start, Math.floor(v.left) - 1), f1 = Math.min(r.end, Math.ceil(right) + 2, frames);
                for (let lane = 0; lane < 2; lane++) {
                  const cy = cys[lane], Y = (s: number) => cy - amap(s, sc) * half;
                  let first = true, xl = 0;
                  const point = (x: number, y: number) => {
                    if (first) { tline.moveTo(x, y); tfill.moveTo(x, cy); tfill.lineTo(x, y); first = false; } else { tline.lineTo(x, y); tfill.lineTo(x, y); }
                    xl = x;
                  };
                  if (v.fpp < 1) {
                    for (let x = Math.max(0, X(f0)); x <= Math.min(W, X(f1 - 1)); x += px) point(x, Y(interp(r.data, r.start, count, v.left + x * v.fpp, lane)));
                  } else {
                    for (let f = f0; f < f1; f++) point(X(f), Y(r.data[2 * (f - r.start) + lane]));
                  }
                  if (!first) { tfill.lineTo(xl, cy); tfill.closePath(); }
                  if (spacing >= 5) {
                    const rad = spacing >= 12 ? 2.6 : 2;
                    for (let f = f0; f < f1; f++) {
                      const x = X(f), y = Y(r.data[2 * (f - r.start) + lane]);
                      dots.moveTo(x + rad, y); dots.arc(x, y, rad, 0, Math.PI * 2);
                      if (spacing >= 12) { stems.moveTo(x, cy); stems.lineTo(x, y); }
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
                emit(x, a / 32767, b / 32767, c / 32767, e / 32767, v.left + x * v.fpp, v.left + (x + px) * v.fpp);
              }
            }
            const paint = (c: CanvasRenderingContext2D, cEnv: string, cBody: string) => {
              c.fillStyle = cEnv; c.fill(env);
              c.fillStyle = cBody; c.fill(body); c.fill(edge);
              if (!traced) return;
              c.globalAlpha = 0.16; c.fill(tfill); c.globalAlpha = 1;
              c.strokeStyle = cBody; c.lineWidth = 1.5; c.lineJoin = 'round'; c.stroke(tline);
              c.globalAlpha = 0.45; c.lineWidth = 1; c.stroke(stems); c.globalAlpha = 1;
              c.fillStyle = C.head; c.fill(dots);
            };
            sA.globalAlpha = sB.globalAlpha = loading ? 0.35 : 1;
            paint(sA, C.env, C.body); paint(sB, C.pEnv, C.pBody);
            sA.globalAlpha = sB.globalAlpha = 1;
          }
          // Composite pixel for pixel (no resampling)
          const blit = (layer: HTMLCanvasElement, upTo?: number) => {
            g.save(); g.setTransform(1, 0, 0, 1, 0, 0);
            const ox = Math.round(gut * d);
            if (upTo !== undefined) { g.beginPath(); g.rect(ox, 0, Math.max(0, Math.round(upTo * d)), chh); g.clip(); }
            g.drawImage(layer, ox, 0);
            g.restore();
          };
          blit(layerA);
          if (headX > 0) blit(layerB, Math.min(W, headX));

          // Zero lines, the line between the channels, the start of each track
          g.fillStyle = C.grid;
          for (const cy of cys) g.fillRect(0, snap(cy), W, 1);
          g.fillStyle = C.edge; g.fillRect(0, laneY[1] - 1, W, 1);
          for (const c of cl) { const x = Math.round(X(c.a)); if (x >= 0 && x <= W) g.fillRect(x, top, 1, H - top); }

          // Clipping markers
          if (an?.clips.length) {
            for (const c of an.clips) {
              if (c.frame + c.length < v.left || c.frame > right) continue;
              const cw2 = Math.max(3, c.length / v.fpp);
              g.fillStyle = C.head; g.fillRect(X(c.frame) - 1.5, laneY[c.channel], cw2 + 2, 7);
              g.fillStyle = C.clip; g.fillRect(X(c.frame) - 0.5, laneY[c.channel] + 1, cw2, 5);
            }
          }

          // Time ruler: labelled ticks and minor ticks between them
          g.fillStyle = C.gut; g.fillRect(0, 0, W, rulerH);
          g.fillStyle = C.edge; g.fillRect(0, rulerH - 1, W, 1);
          g.font = `500 11.5px ${SANS}`;
          const minor = MINOR[step] ?? 5, ms = step / minor;
          for (let k = Math.ceil((v.left / sr + abs) / ms - 1e-6); ; k++) {
            const t = k * ms, x = Math.round(X((t - abs) * sr));
            if (x > W) break;
            const major = k % minor === 0;
            g.fillStyle = C.text; g.globalAlpha = major ? 0.7 : 0.4;
            const mh = rulerH > 20 ? 5 : 3;
            g.fillRect(x, major ? 3 : rulerH - 1 - mh, 1, major ? rulerH - 4 : mh);
            g.globalAlpha = 1;
            if (major) g.fillText(timeLabel(t, step), x + 5, rulerH / 2);
          }

          // Track headers: one bar per track, like the clips of an editing montage. A click plays the track.
          const hy = rulerH, cur = st.trackIndex;
          const numFont = `700 11.5px ${SANS}`, titleFont = `500 12px ${SANS}`;
          segHits = []; labelHits = [];
          cl.forEach((c, i) => {
            const x0 = X(c.a), x1 = X(c.b);
            if (x1 < 0 || x0 > W) return;
            segHits.push({ i, x0, x1 });
            const sx = Math.max(-6, x0) + 0.5, sw = Math.min(W + 6, x1) - 1 - sx;
            g.fillStyle = i === cur ? C.accent : C.flag;
            g.globalAlpha = i === cur ? 1 : i === hvTrack ? 0.95 : 0.6;
            g.beginPath(); g.roundRect(sx, hy + 2, Math.max(1, sw), headH - 4, 2); g.fill();
            g.globalAlpha = 1;
          });
          g.font = `500 11px ${SANS}`; g.fillStyle = C.text; g.textAlign = 'center';
          for (const c of cl) {
            if (c.p === null) continue;
            const pa = Math.max(0, X(c.p)), pb = Math.min(W, X(c.a));
            if (pb - pa < 64) continue;
            const sec = (c.a - c.p) / sr;
            g.fillText(`pause ${sec >= 10 || Math.abs(sec - Math.round(sec)) < 0.05 ? Math.round(sec) : sec.toFixed(1)} s`, (pa + pb) / 2, hy + headH / 2 + 0.5);
          }
          g.textAlign = 'start';
          // Labels. A number may run past a narrow clip, so they are placed left to right and only where free;
          // the current track always shows. A clip that starts off-screen keeps its label at the left edge.
          let curBox: [number, number] | null = null;
          const label = (i: number, lead: boolean, minX: number): number => {
            const c = cl[i], t = m.tracks[i];
            const x0 = X(c.a), x1 = X(c.b);
            if (x1 < (lead ? 0 : 14) || x0 > W) return minX;
            g.font = numFont;
            const num = String(t.number).padStart(2, '0'), nw = g.measureText(num).width;
            const cx0 = Math.max(x0, 0), cx1 = Math.min(W, x1);
            let lx = cx0 + 6, pill = false;
            if (lead) {
              // The current track always shows its number: on its own accent ground when its clip is too narrow to hold it
              lx = Math.max(6, Math.min(lx, W - nw - 6));
              pill = cx1 - cx0 < nw + 12;
              if (pill) { g.fillStyle = C.accent; g.beginPath(); g.roundRect(lx - 5.5, hy + 2, nw + 11, headH - 4, 2); g.fill(); }
            } else {
              // Place taken by the label before: move right when this clip has the room, otherwise leave this number out
              if (lx < minX) { if (minX + nw + 8 <= cx1) lx = minX; else return minX; }
              if (curBox && lx < curBox[1] + 5 && lx + nw > curBox[0] - 5) {
                const after = curBox[1] + 7;
                if (after >= minX && after + nw + 8 <= cx1) lx = after; else return minX;
              }
            }
            g.fillStyle = lead ? C.accentInk : C.flagInk;
            g.fillText(num, lx, hy + headH / 2 + 0.5);
            let end = lx + nw;
            const room = cx1 - end - 14;
            if (t.title && room > 34) {
              g.font = lead ? `600 12px ${SANS}` : titleFont;
              const shown = elide(g, t.title, room);
              g.fillText(shown, end + 7, hy + headH / 2 + 0.5);
              end += 7 + g.measureText(shown).width;
            }
            labelHits.push({ i, x: lx, w: end - lx });
            if (lead) curBox = pill ? [lx - 5.5, lx + nw + 5.5] : [lx, end];
            return end + 6;
          };
          if (cl[cur]) label(cur, true, -Infinity);
          let free0 = -Infinity;
          for (let i = 0; i < cl.length; i++) if (i !== cur) free0 = label(i, false, free0);
          g.fillStyle = C.edge; g.fillRect(0, top - 1, W, 1);

          if (loading) {
            g.font = `600 11.5px ${SANS}`;
            const txt = 'Loading detail…', bw = g.measureText(txt).width + 16;
            g.fillStyle = C.flag; g.beginPath(); g.roundRect(W - bw - 8, top + 8, bw, 22, 3); g.fill();
            g.fillStyle = C.flagInk; g.fillText(txt, W - bw, top + 19.5);
          }

          // Pointer: a hairline with the time and the peak level under it
          if (hv && hv.x >= 0 && hv.x <= W) {
            const hx = Math.round(hv.x);
            g.fillStyle = C.head; g.globalAlpha = 0.4; g.fillRect(hx, rulerH, 1, H - rulerH); g.globalAlpha = 1;
            const f = v.left + hv.x * v.fpp, pk = peakAt(f, f + Math.max(1, v.fpp));
            const span = v.fpp / sr;
            const tm = timeLabel(f / sr + abs, span >= 0.25 ? 1 : span >= 0.025 ? 0.1 : span >= 0.0025 ? 0.01 : 0.001);
            const txt = pk === null ? tm : `${tm}   ${pk < 1e-5 ? '−∞' : (20 * Math.log10(pk)).toFixed(1).replace('-', '−')} dB`;
            g.font = `600 11px ${SANS}`;
            const bw = g.measureText(txt).width + 12, bx = hx + 8 + bw > W ? hx - 8 - bw : hx + 8;
            g.fillStyle = C.flag; g.beginPath(); g.roundRect(bx, 2, bw, rulerH - 5, 3); g.fill();
            g.fillStyle = C.flagInk; g.fillText(txt, bx + 6, rulerH / 2);
          }

          // Playhead
          if (headX >= -2 && headX <= W + 2) {
            const hx = Math.round(headX);
            g.globalAlpha = 0.16; g.fillStyle = C.head; g.fillRect(hx - 3, top, 8, H - top); g.globalAlpha = 1;
            g.fillStyle = C.head; g.fillRect(hx, 0, 2, H);
            g.beginPath(); g.moveTo(hx - 5, 0); g.lineTo(hx + 7, 0); g.lineTo(hx + 1, 9); g.closePath(); g.fill();
          }
          g.restore();

          // Level ruler: dB at each grid line, for both channels
          if (gut) {
            g.fillStyle = C.gut; g.fillRect(0, 0, gut, H);
            g.fillStyle = C.edge; g.fillRect(gut - 1, 0, 1, H); g.fillRect(0, top - 1, gut, 1); g.fillRect(0, laneY[1] - 1, gut, 1);
            // What the ruler below is in: dB, and the magnification when there is one (in the accent colour when it was chosen automatically)
            g.font = `600 11px ${SANS}`; g.textAlign = 'center'; g.fillStyle = picked === 'auto' && sc !== 1 ? C.accent : C.text;
            g.fillText(sc === 'db' || sc === 1 ? 'dB' : `×${sc}`, gut / 2, rulerH + headH / 2);
            cys.forEach((cy, lane) => {
              g.font = `500 11px ${SANS}`; g.textAlign = 'right'; g.fillStyle = C.text;
              for (const l of lines) {
                const txt = l.db === 0 ? '0' : `−${-l.db}`;
                const yT = snap(cy - l.n * half), yB = snap(cy + l.n * half);
                g.globalAlpha = 0.6; g.fillRect(gut - 4, yT, 3, 1); g.fillRect(gut - 4, yB, 3, 1); g.globalAlpha = 1;
                g.fillText(txt, gut - 7, Math.max(laneY[lane] + 7, yT));
                g.fillText(txt, gut - 7, Math.min(laneY[lane] + laneH - 7, yB));
              }
              g.font = `700 11.5px ${SANS}`; g.textAlign = 'left'; g.fillStyle = C.head;
              g.fillText(lane ? 'R' : 'L', 7, cy + 0.5);
            });
            g.textAlign = 'start';
          } else {
            g.font = `700 11px ${SANS}`; g.fillStyle = C.head; g.globalAlpha = 0.75;
            g.fillText('L', 5, laneY[0] + 9); g.fillText('R', 5, laneY[1] + 9);
            g.globalAlpha = 1;
          }

          if (!mp && !(useRaw && raw.current.data.length)) {
            g.fillStyle = C.text; g.font = `13px ${SANS}`; g.textAlign = 'center';
            const p = m.analysisProgress;
            g.fillText(m.analysisError ? 'Analysis failed' : `Analysing audio${p !== undefined ? ` · ${Math.round(p * 100)}%` : '…'}`, gut + W / 2, laneY[1]);
            g.textAlign = 'start';
          }
        }
      }

      // ---- Overview: the whole album, the part in view, the playhead
      const ob = over.getBoundingClientRect();
      if (ob.width < 4 || ob.height < 4) return;
      const OW = ob.width, OH = ob.height;
      const osig = [themeKey, OW, OH, d, mp ? 1 : 0, m.id, Math.round((pos / frames) * OW * d), visible ? `${v.left}|${v.fpp}|${v.w}` : 'mini'].join('|');
      if (osig === lastOver) return;
      lastOver = osig;
      const ow = Math.max(1, Math.round(OW * d)), oh = Math.max(1, Math.round(OH * d));
      if (over.width !== ow || over.height !== oh) { over.width = ow; over.height = oh; }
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
      if (visible) {
        const vx = (v.left / frames) * OW, vw = Math.max(3, ((v.w * v.fpp) / frames) * OW);
        if (vw < OW - 1) {
          o.globalAlpha = 0.12; o.fillStyle = C.head; o.fillRect(vx, 0, vw, OH); o.globalAlpha = 1;
          o.strokeStyle = C.text; o.lineWidth = 1; o.strokeRect(vx + 0.5, 0.5, vw - 1, OH - 1);
        }
      }
      o.fillStyle = C.head; o.fillRect((pos / frames) * OW, 0, 2, OH);
    };

    const place = () => {
      const box = pinsRef.current, v = view.current, G = geo.current;
      if (!box || !G) return;
      box.style.top = G.top + 'px'; // pins and their lines stay within the audio, below the ruler and the track headers
      for (const el of box.children as HTMLCollectionOf<HTMLElement>) {
        const x = (Number(el.dataset.t) * sr - v.left) / v.fpp;
        el.style.display = x < 0 || x > v.w ? 'none' : '';
        el.style.transform = `translateX(${G.gut + x}px)`;
      }
    };
    const loop = () => { draw(); place(); rafId = requestAnimationFrame(loop); };
    rafId = requestAnimationFrame(loop);

    // ---- Interaction: tap to seek (or play a track from its header), drag to scroll, pinch / wheel to zoom.
    const pts = new Map<number, { x: number; y: number }>();
    let moved = false, startX = 0, pinchDist = 0, pinchMid = 0;
    const rel = (e: PointerEvent | WheelEvent) => e.clientX - main.getBoundingClientRect().left - (geo.current?.gut ?? 0);
    const relY = (e: PointerEvent) => e.clientY - main.getBoundingClientRect().top;
    const down = (e: PointerEvent) => {
      if (rel(e) < 0) return; // the level ruler
      main.setPointerCapture(e.pointerId);
      tween.current = null;
      pts.set(e.pointerId, { x: rel(e), y: e.clientY });
      if (pts.size === 1) { moved = false; startX = rel(e); }
      if (pts.size === 2) { const [a, b] = [...pts.values()]; pinchDist = Math.abs(a.x - b.x) || 1; pinchMid = (a.x + b.x) / 2; moved = true; }
    };
    const move = (e: PointerEvent) => {
      const p = pts.get(e.pointerId);
      const x = rel(e), v = view.current;
      if (!p) {
        // Mouse resting over the timeline: hairline, read-out, and a hand over the track headers
        if (e.pointerType !== 'mouse') return;
        const G = geo.current, y = relY(e);
        hover.current = x >= 0 ? { x, y } : null;
        main.style.cursor = G && x >= 0 && y >= G.rulerH && y < G.top && trackAt(x) >= 0 ? 'pointer' : '';
        return;
      }
      if (pts.size === 1) {
        if (!moved && Math.abs(x - startX) > 6) moved = true;
        if (moved) { v.left -= (x - p.x) * v.fpp; v.follow = false; clampView(); free(); hover.current = null; }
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
        const v = view.current, G = geo.current, x = rel(e), y = relY(e);
        // A track header: play that track from its start
        if (G && y >= G.rulerH && y < G.top) {
          const i = trackAt(x);
          if (i >= 0) { v.follow = true; actions.playTrack(i); return; }
        }
        if (commentRef.current) { setText(''); const r = main.getBoundingClientRect();
          setDraft({ frame: Math.max(0, Math.min(frames - 1, v.left + x * v.fpp)), left: Math.max(8, Math.min(window.innerWidth - 296, e.clientX - 140)), top: Math.max(8, Math.min(window.innerHeight - 330, r.top + 30)) }); return; }
        v.follow = true;
        actions.seek(v.left + x * v.fpp);
      }
    };
    const leave = () => { hover.current = null; main.style.cursor = ''; };
    const wheel = (e: WheelEvent) => {
      const v = view.current;
      if (e.ctrlKey || e.metaKey) {            // pinch on a trackpad, or Ctrl/Cmd + wheel: zoom
        e.preventDefault(); tween.current = null; zoomAt(Math.exp(e.deltaY * 0.01), Math.max(0, rel(e))); v.follow = false; free();
      } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) { // sideways: scroll the waveform
        e.preventDefault(); tween.current = null; v.left += (e.deltaX || e.deltaY) * v.fpp; v.follow = false; clampView(); free();
      }                                        // plain vertical wheel: let the page scroll
    };
    main.addEventListener('pointerdown', down); main.addEventListener('pointermove', move);
    main.addEventListener('pointerup', up); main.addEventListener('pointercancel', up);
    main.addEventListener('pointerleave', leave);
    main.addEventListener('wheel', wheel, { passive: false });

    let oDown = false, oMoved = false, oStart = 0;
    const oSet = (e: PointerEvent) => {
      const r = over.getBoundingClientRect(), v = view.current;
      const f = ((e.clientX - r.left) / r.width) * frames;
      tween.current = null;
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
      if ((e.target as HTMLElement)?.closest?.('input, textarea, select') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '+' || e.key === '=') { glide(() => zoomAt(0.5)); free(); }
      else if (e.key === '-') { glide(() => zoomAt(2)); free(); }
      else if (e.key === '0') glide(fitAll);
    };
    window.addEventListener('keydown', key);

    return () => {
      cancelAnimationFrame(rafId);
      main.removeEventListener('pointerdown', down); main.removeEventListener('pointermove', move);
      main.removeEventListener('pointerup', up); main.removeEventListener('pointercancel', up);
      main.removeEventListener('pointerleave', leave);
      main.removeEventListener('wheel', wheel);
      over.removeEventListener('pointerdown', od); over.removeEventListener('pointermove', om);
      over.removeEventListener('pointerup', ou); over.removeEventListener('pointercancel', ou);
      window.removeEventListener('keydown', key);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [master.id, reader]);

  // Track view: stay framed on whichever track is current (next, previous, a click in the list, or playback moving on).
  const trackIndex = useStore((s) => s.trackIndex);
  useEffect(() => { if (mode === 'track') glide(() => frameTrack(trackIndex)); /* eslint-disable-next-line */ }, [trackIndex, mode, master.id]);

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

  // The open comment closes on Escape or a click elsewhere.
  useEffect(() => {
    if (!openPin) return;
    const away = (e: PointerEvent) => { if (!(e.target as HTMLElement)?.closest?.('.pin-card, .wave-pin')) setOpenPin(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpenPin(null); };
    document.addEventListener('pointerdown', away); window.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); window.removeEventListener('keydown', esc); };
  }, [openPin]);
  const shownPin = openPin ? comments.find((c) => c.key === openPin.key) : undefined;
  const showPin = (c: Comment, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - 308, r.left + r.width / 2 - 150));
    // Above the pin when there is room, otherwise below it
    setOpenPin({ key: c.key, style: r.top > 250 ? { left, bottom: window.innerHeight - r.top + 10 } : { left, top: r.bottom + 10 } });
  };

  return (
    <section ref={rootRef} className={'wave size-' + size + (commentMode ? ' commenting' : '') + (fold?.mini ? ' is-mini' : '')}>
      <header className="wave-bar">
        <span className="eyebrow">Timeline</span>
        <span className="fine hide-s wave-hint">{commentMode ? 'Comment mode: click where you want to leave a note' : 'Click to move · click a track number to play it · drag to scroll · Ctrl + wheel to zoom'}</span>
        <span className="grow" />
        {artist && shareId && (
          <button className={'btn small wave-comment ' + (commentMode ? 'solid' : 'ghost')} aria-pressed={commentMode} onClick={() => actions.setCommentMode(!commentMode)}
            title={commentMode ? 'Back to listening: a click moves the playhead again' : 'Leave comments at precise places: turn this on, then click on the timeline'}>
            <Icon name="edit" size={15} /><span>{commentMode ? 'Done' : 'Comment'}</span>{!commentMode && drafts > 0 && <b>{drafts}</b>}
          </button>
        )}
        <div className="wave-tools">
          <button className="hide-s" onClick={() => { glide(() => zoomAt(2)); free(); }} title="Zoom out (−)" aria-label="Zoom out"><Icon name="minus" /></button>
          <button className="hide-s" onClick={() => { glide(() => zoomAt(0.5)); free(); }} title="Zoom in (+)" aria-label="Zoom in"><Icon name="plus" /></button>
          <button onClick={fitTrack} title="Show one track at a time: the view follows the current track" className={'txt' + (mode === 'track' ? ' on' : '')} aria-pressed={mode === 'track'}>Track</button>
          <button onClick={() => glide(fitAll)} title="Show the whole album (0)" className={'txt' + (mode === 'album' ? ' on' : '')} aria-pressed={mode === 'album'}>Album</button>
        </div>
        {phone ? (
          <div className="wave-tools">
            <button className={'txt' + (scale !== 'auto' && scale !== 1 ? ' on' : '')} onClick={() => pickScale(String(SCALES[(SCALES.findIndex((o) => o.id === scale) + 1) % SCALES.length].id))}
              title="Vertical scale of the waveform (display only)" aria-label={`Vertical scale: ${SCALES.find((o) => o.id === scale)!.label}. Tap to change.`}>{SCALES.find((o) => o.id === scale)!.short}</button>
          </div>
        ) : (
          <label className={'wave-tools wave-scale' + (scale !== 'auto' && scale !== 1 ? ' on' : '')} title="Vertical scale of the waveform. Auto fits it to what is in view, so quiet passages stay readable (the ruler on the left shows the magnification). Linear keeps one fixed scale; Decibels compresses loud and quiet. Display only: the sound does not change.">
            <select value={String(scale)} onChange={(e) => pickScale(e.target.value)} aria-label="Vertical scale of the waveform">
              {SCALES.map((o) => <option key={String(o.id)} value={String(o.id)}>{o.label}</option>)}
            </select>
          </label>
        )}
        <div className="wave-tools" role="group" aria-label="Timeline height">
          {(['s', 'm', 'l'] as const).map((k) => <button key={k} className={'txt' + (size === k ? ' on' : '')} onClick={() => actions.setWaveSize(k)} title={{ s: 'Compact', m: 'Standard', l: 'Tall' }[k] + ' timeline'}>{k.toUpperCase()}</button>)}
        </div>
        {fold?.stuck && !fold.mini && <button className="icon-btn wave-fold" onClick={() => fold.set(true)} aria-label="Hide the timeline" title="Hide the timeline"><Icon name="chevron" size={18} /></button>}
      </header>
      <div className="wave-main">
        <canvas ref={mainRef} className="wave-canvas" aria-label="Timeline. Tap to seek, tap a track header to play it, drag to scroll, pinch or Ctrl + wheel to zoom." />
        {hasB && <div className={'wave-side side-' + side}>Listening to {side}</div>}
        <div ref={pinsRef} className="wave-pins">
          {comments.map((c, i) => (
            <button key={c.key} data-t={c.t} className={'wave-pin k-' + c.kind + (c.done ? ' done' : '')} aria-label={`Comment at ${where(c.t)}: ${c.text}`} aria-expanded={openPin?.key === c.key}
              onClick={(e) => { view.current.follow = true; actions.seek(c.t * sr); showPin(c, e.currentTarget); }}><i>{c.done ? '✓' : i + 1}</i></button>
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
        {shownPin && openPin && shareId && <PinCard key={shownPin.key} c={shownPin} master={master} shareId={shareId} style={openPin.style} onClose={() => setOpenPin(null)} />}
      </div>
      <div className="wave-foot">
        <canvas ref={overRef} className="wave-overview" aria-label="Whole album. Tap to move the playhead, drag to move the view." />
        {fold?.mini && <button className="wave-unfold" onClick={() => fold.set(false)} aria-label="Show the timeline"><Icon name="chevron" size={18} /><span>Timeline</span></button>}
      </div>
    </section>
  );
}
