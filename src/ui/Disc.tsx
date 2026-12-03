// The album drawn as a disc: one turn is the whole programme, the music is
// wrapped around it (left channel outwards, right channel inwards), tracks are
// sectors. Click or drag on the ring to move through the album.
import { useEffect, useMemo, useRef, useState } from 'react';
import { actions, locate, transport, useStore } from '../state/store';
import type { Master } from '../core/types';
import { clockMs, msf } from '../core/util';
import { buildMips } from './Waveform';

const STEPS = 900;

export function Disc({ master, cover }: { master: Master; cover?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const trackIndex = useStore((s) => s.trackIndex);
  const inPause = useStore((s) => s.inPause);
  const playing = useStore((s) => s.playing);
  const [hover, setHover] = useState<number | null>(null);
  const wave = master.analysis?.wave;
  const frames = master.source.frames, sr = master.source.sampleRate;

  // Peak per angular step, per channel.
  const ring = useMemo(() => {
    if (!wave) return null;
    const mips = buildMips(wave), per = frames / STEPS;
    let lv = 0;
    while (lv + 1 < mips.length && mips[lv + 1].bucket <= per) lv++;
    const m = mips[lv], L = new Float32Array(STEPS), R = new Float32Array(STEPS);
    for (let i = 0; i < STEPS; i++) {
      const b0 = Math.floor((i * per) / m.bucket), b1 = Math.min(m.minL.length, Math.max(b0 + 1, Math.ceil(((i + 1) * per) / m.bucket)));
      let l = 0, r = 0;
      for (let k = b0; k < b1; k++) { l = Math.max(l, -m.minL[k], m.maxL[k]); r = Math.max(r, -m.minR[k], m.maxR[k]); }
      L[i] = l / 32767; R[i] = r / 32767;
    }
    return { L, R };
  }, [wave, frames]);

  useEffect(() => {
    const c = canvas.current!;
    let raf = 0, sig = '', layers: { dim: HTMLCanvasElement; lit: HTMLCanvasElement } | null = null, layerKey = '';
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const rect = c.getBoundingClientRect(), d = Math.min(3, window.devicePixelRatio || 1);
      const size = Math.max(10, Math.round(Math.min(rect.width, rect.height)));
      if (c.width !== size * d) { c.width = size * d; c.height = size * d; }
      const theme = document.documentElement.dataset.theme ?? '';
      const pos = transport.pos;
      const key = [size, d, theme, ring ? 1 : 0, master.id, master.analysisProgress ?? -1].join('|');
      const s2 = key + '|' + Math.round((pos / frames) * 20000);
      if (s2 === sig) return;
      sig = s2;
      const cs = getComputedStyle(document.documentElement), v = (n: string) => cs.getPropertyValue(n).trim();
      const cx = size / 2, R1 = size / 2 - 26, R0 = R1 * 0.46, Rm = (R0 + R1) / 2, half = (R1 - R0) / 2 - 3;
      const A = (f: number) => -Math.PI / 2 + (f / frames) * Math.PI * 2;

      if (key !== layerKey) {
        layerKey = key;
        const make = (color: string) => {
          const o = document.createElement('canvas'); o.width = size * d; o.height = size * d;
          const g = o.getContext('2d')!; g.setTransform(d, 0, 0, d, 0, 0);
          if (ring) {
            g.strokeStyle = color; g.lineWidth = Math.max(1, ((Math.PI * 2 * Rm) / STEPS) * 0.78); g.lineCap = 'butt';
            g.beginPath();
            for (let i = 0; i < STEPS; i++) {
              const a = -Math.PI / 2 + ((i + 0.5) / STEPS) * Math.PI * 2, co = Math.cos(a), si = Math.sin(a);
              const ro = Rm + Math.max(0.6, ring.L[i] * half), ri = Rm - Math.max(0.6, ring.R[i] * half);
              g.moveTo(cx + co * ri, cx + si * ri); g.lineTo(cx + co * ro, cx + si * ro);
            }
            g.stroke();
          }
          return o;
        };
        layers = { dim: make(v('--ring')), lit: make(v('--played-body')) };
      }

      const g = c.getContext('2d')!;
      g.setTransform(d, 0, 0, d, 0, 0);
      g.clearRect(0, 0, size, size);
      // Disc body
      g.beginPath(); g.arc(cx, cx, R1 + 6, 0, Math.PI * 2); g.fillStyle = v('--disc'); g.fill();
      g.lineWidth = 1; g.strokeStyle = v('--edge'); g.stroke();
      g.beginPath(); g.arc(cx, cx, R0 - 6, 0, Math.PI * 2); g.stroke();
      // Pauses
      g.fillStyle = v('--scope-grid');
      for (const t of master.tracks) {
        if (t.index0 === undefined || t.index1 <= t.index0) continue;
        g.beginPath(); g.arc(cx, cx, R1 + 2, A(t.index0), A(t.index1)); g.arc(cx, cx, R0 - 2, A(t.index1), A(t.index0), true); g.closePath(); g.fill();
      }
      if (layers) {
        g.drawImage(layers.dim, 0, 0, size, size);
        g.save(); g.beginPath(); g.moveTo(cx, cx); g.arc(cx, cx, R1 + 8, -Math.PI / 2, A(pos)); g.closePath(); g.clip();
        g.drawImage(layers.lit, 0, 0, size, size); g.restore();
      }
      // Track boundaries and numbers
      const n = master.tracks.length, every = n > 60 ? 5 : 1;
      g.font = `500 ${n > 30 ? 9 : 10.5}px 'Instrument Sans Variable', system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      const activeIdx = locate(master.tracks, pos).index;
      const minGap = 19 / (R1 + 17); // radians between two labels
      const labelAt = (i: number) => { const t = master.tracks[i]; return A((t.index1 + t.end) / 2); };
      const shown = new Set<number>([activeIdx]);
      let lastA = -Infinity;
      master.tracks.forEach((_, i) => {
        const la = labelAt(i);
        if (i === activeIdx) { lastA = la; return; }
        const next = Math.abs(labelAt(activeIdx) - la);
        if (la - lastA >= minGap && Math.min(next, Math.PI * 2 - next) >= minGap && (i % every === 0 || i === n - 1)) { shown.add(i); lastA = la; }
      });
      master.tracks.forEach((t, i) => {
        const a = A(t.index1), co = Math.cos(a), si = Math.sin(a);
        g.strokeStyle = v('--edge'); g.lineWidth = 1;
        g.beginPath(); g.moveTo(cx + co * (R0 - 2), cx + si * (R0 - 2)); g.lineTo(cx + co * (R1 + 6), cx + si * (R1 + 6)); g.stroke();
        if (shown.has(i)) {
          const la = labelAt(i), active = i === activeIdx;
          g.fillStyle = active ? v('--accent') : v('--scope-text');
          g.font = `${active ? 700 : 500} ${active ? 13.5 : 12}px 'Instrument Sans Variable', system-ui, sans-serif`;
          g.fillText(String(t.number).padStart(2, '0'), cx + Math.cos(la) * (R1 + 17), cx + Math.sin(la) * (R1 + 17));
        }
      });
      // Playhead
      const a = A(pos);
      g.strokeStyle = v('--text'); g.lineWidth = 2; g.lineCap = 'round';
      g.beginPath(); g.moveTo(cx + Math.cos(a) * (R0 - 8), cx + Math.sin(a) * (R0 - 8)); g.lineTo(cx + Math.cos(a) * (R1 + 8), cx + Math.sin(a) * (R1 + 8)); g.stroke();
      g.beginPath(); g.arc(cx + Math.cos(a) * (R1 + 8), cx + Math.sin(a) * (R1 + 8), 3.5, 0, Math.PI * 2); g.fillStyle = v('--text'); g.fill();

      if (timeRef.current) {
        const t = master.tracks[locate(master.tracks, pos).index];
        const rel = pos - t.index1;
        timeRef.current.textContent = (rel < 0 ? '−' : '') + (master.kind === 'ddp' ? msf(Math.abs(rel), sr) : clockMs(Math.abs(rel) / sr));
      }
    };
    raf = requestAnimationFrame(draw);

    // Seek by clicking or dragging on the ring.
    const at = (e: PointerEvent) => {
      const r = c.getBoundingClientRect(), x = e.clientX - r.left - r.width / 2, y = e.clientY - r.top - r.height / 2;
      const rad = Math.hypot(x, y) / (Math.min(r.width, r.height) / 2), R1n = 1 - 52 / Math.min(r.width, r.height);
      let ang = Math.atan2(y, x) + Math.PI / 2; if (ang < 0) ang += Math.PI * 2;
      return { inside: rad > R1n * 0.42 && rad < 1, frame: (ang / (Math.PI * 2)) * frames };
    };
    let down = false, last = 0;
    const pd = (e: PointerEvent) => { const p = at(e); if (!p.inside) return; down = true; c.setPointerCapture(e.pointerId); actions.seek(p.frame); };
    const pm = (e: PointerEvent) => {
      const p = at(e);
      setHover(p.inside ? locate(master.tracks, p.frame).index : null);
      if (down && performance.now() - last > 70) { last = performance.now(); actions.seek(p.frame); }
    };
    const pu = () => { down = false; };
    const pl = () => setHover(null);
    c.addEventListener('pointerdown', pd); c.addEventListener('pointermove', pm); c.addEventListener('pointerup', pu); c.addEventListener('pointercancel', pu); c.addEventListener('pointerleave', pl);
    return () => { cancelAnimationFrame(raf); c.removeEventListener('pointerdown', pd); c.removeEventListener('pointermove', pm); c.removeEventListener('pointerup', pu); c.removeEventListener('pointercancel', pu); c.removeEventListener('pointerleave', pl); };
  }, [master, ring, frames, sr]);

  const shown = master.tracks[hover ?? trackIndex] ?? master.tracks[0];
  return (
    <div className={'disc' + (playing ? ' playing' : '') + (cover ? ' has-cover' : '')}>
      <canvas ref={canvas} aria-label="Album disc. Click or drag on the ring to move through the album." />
      <div className="disc-sheen" aria-hidden="true" />
      {cover && <img className="disc-cover" src={cover} alt="" draggable={false} />}
      {cover ? (
        <div className="disc-center"><span className="dc-pill">
          <b>{hover !== null ? 'Go to ' : ''}{String(shown.number).padStart(2, '0')}</b>
          {hover === null && <span ref={timeRef} className="mono">00:00:00</span>}
        </span></div>
      ) : (
        <div className="disc-center">
          <span className="dc-k">{hover !== null ? 'Go to' : master.tracks.length > 1 ? (inPause ? 'Pause' : 'Track') : 'Playing'}</span>
          <strong>{String(shown.number).padStart(2, '0')}</strong>
          {hover !== null ? <span className="dc-t dc-title">{shown.title || `Track ${shown.number}`}</span> : <span ref={timeRef} className="dc-t mono">00:00:00</span>}
        </div>
      )}
    </div>
  );
}
