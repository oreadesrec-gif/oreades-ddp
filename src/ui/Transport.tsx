import { useRef } from 'react';
import { actions, transport, useStore } from '../state/store';
import type { Master } from '../core/types';
import type { MonitorMode } from '../audio/engine';
import { clockMs, msf } from '../core/util';
import { Icon } from './Icon';
import { useRaf } from './hooks';

const MODES: { id: MonitorMode; label: string; title: string }[] = [
  { id: 'stereo', label: 'ST', title: 'Stereo' },
  { id: 'mono', label: 'MONO', title: 'Mono (Mid): L+R' },
  { id: 'left', label: 'L', title: 'Left channel only' },
  { id: 'right', label: 'R', title: 'Right channel only' },
  { id: 'side', label: 'SIDE', title: 'Side: L−R' },
];

export function Transport({ master }: { master: Master }) {
  const playing = useStore((s) => s.playing);
  const trackIndex = useStore((s) => s.trackIndex);
  const inPause = useStore((s) => s.inPause);
  const monitor = useStore((s) => s.monitor);
  const volume = useStore((s) => s.volume);
  const hasB = useStore((s) => !!s.compareId);
  const side = useStore((s) => s.side);
  const canReview = useStore((s) => s.artist && !!s.shared[master.id]);
  const reviewOpen = useStore((s) => s.reviewOpen);
  const timeRef = useRef<HTMLSpanElement>(null);
  const absRef = useRef<HTMLSpanElement>(null);
  const progRef = useRef<HTMLSpanElement>(null);
  const t = master.tracks[trackIndex] ?? master.tracks[0];
  const sr = master.source.sampleRate;
  const ddp = master.kind === 'ddp';
  const abs = master.ddp ? master.ddp.imageStartSector * 588 : 0;
  const fmt = (f: number) => (ddp ? msf(f, sr) : clockMs(f / sr));
  useRaf(() => {
    const rel = transport.pos - t.index1;
    if (timeRef.current) timeRef.current.textContent = (rel < 0 ? '−' : '') + fmt(Math.abs(rel));
    if (progRef.current) progRef.current.style.transform = `scaleX(${Math.max(0, Math.min(1, transport.pos / Math.max(1, master.source.frames)))})`;
    if (absRef.current) absRef.current.textContent = `${fmt(transport.pos + abs)} / ${fmt(master.source.frames + abs)}`;
  });
  return (
    <footer className="transport">
      <div className="tp-progress" aria-hidden="true"><span ref={progRef} /></div>
      <div className="tp-info">
        <div className="tp-track">
          <span className="tp-label">
            {ddp ? `TRACK ${String(t.number).padStart(2, '0')} / ${String(master.tracks.length).padStart(2, '0')} · INDEX ${inPause ? '00' : '01'}` : master.tracks.length > 1 ? `TRACK ${String(t.number).padStart(2, '0')} / ${String(master.tracks.length).padStart(2, '0')}` : `${master.file?.container ?? 'FILE'}`}
          </span>
          <span className="tp-title">{t.title || master.name}</span>
        </div>
        <div className="tp-time">
          <span ref={timeRef} className={'tp-clock mono' + (inPause ? ' pause' : '')}>00:00:00</span>
          <span ref={absRef} className="tp-abs mono" />
        </div>
      </div>
      <div className="tp-main">
        <button className="tp-btn" onClick={actions.prev} aria-label="Previous track" title="Previous (↑)"><Icon name="prev" size={22} /></button>
        <button className="tp-btn tp-play" onClick={actions.toggle} aria-label={playing ? 'Pause' : 'Play'} title="Play / Pause (Space)">
          <Icon name={playing ? 'pause' : 'play'} size={26} />
        </button>
        <button className="tp-btn" onClick={actions.next} aria-label="Next track" title="Next (↓)"><Icon name="next" size={22} /></button>
      </div>
      <div className="tp-side">
        {canReview && <button className="btn solid tp-review" onClick={() => actions.setReview(!reviewOpen)}><Icon name="check" size={16} /> {reviewOpen ? 'Close approval' : 'Approve or comment'}</button>}
        {hasB && (
          <div className="seg ab" role="group" aria-label="A/B">
            <button className={side === 'A' ? 'on' : ''} onClick={() => actions.setSide('A')}>A</button>
            <button className={side === 'B' ? 'on' : ''} onClick={() => actions.setSide('B')}>B</button>
          </div>
        )}
        <div className="seg" role="group" aria-label="Monitoring">
          {MODES.map((m) => (
            <button key={m.id} className={monitor === m.id ? 'on' : ''} title={m.title} onClick={() => actions.setMonitor(m.id)}>{m.label}</button>
          ))}
        </div>
        <label className="tp-vol" title="Volume">
          <Icon name="volume" size={16} />
          <input type="range" min={0} max={1} step={0.01} value={volume} onChange={(e) => actions.setVolume(+e.target.value)} aria-label="Volume" />
        </label>
      </div>
    </footer>
  );
}
