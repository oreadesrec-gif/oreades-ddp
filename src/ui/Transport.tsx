import { useRef } from 'react';
import { actions, transport, useStore } from '../state/store';
import type { Master } from '../core/types';
import type { MonitorMode } from '../audio/engine';
import { clock, msf, trackLength } from '../core/util';
import { Icon } from './Icon';
import { useRaf } from './hooks';

const MODES: { id: MonitorMode; label: string; title: string; pro?: boolean }[] = [
  { id: 'stereo', label: 'Stereo', title: 'Normal listening' },
  { id: 'mono', label: 'Mono', title: 'Both channels summed (L+R): how it sounds on a single speaker' },
  { id: 'left', label: 'Left', title: 'Left channel only', pro: true },
  { id: 'right', label: 'Right', title: 'Right channel only', pro: true },
  { id: 'side', label: 'Side', title: 'Only what differs between left and right (L−R)', pro: true },
];

export function Transport({ master }: { master: Master }) {
  const playing = useStore((s) => s.playing);
  const trackIndex = useStore((s) => s.trackIndex);
  const inPause = useStore((s) => s.inPause);
  const monitor = useStore((s) => s.monitor);
  const volume = useStore((s) => s.volume);
  const hasB = useStore((s) => !!s.compareId);
  const side = useStore((s) => s.side);
  const artist = useStore((s) => s.artist);
  const canReview = useStore((s) => s.artist && !!s.shared[master.id]);
  const reviewOpen = useStore((s) => s.reviewOpen);
  const timeRef = useRef<HTMLSpanElement>(null);
  const absRef = useRef<HTMLSpanElement>(null);
  const progRef = useRef<HTMLSpanElement>(null);
  const t = master.tracks[trackIndex] ?? master.tracks[0];
  const sr = master.source.sampleRate;
  const ddp = master.kind === 'ddp';
  const abs = master.ddp ? master.ddp.imageStartSector * 588 : 0;
  // Artists read plain minutes:seconds; the producer of a DDP also gets CD frames.
  const frames = ddp && !artist;
  const fmt = (f: number) => (frames ? msf(f, sr) : clock(f / sr));
  const many = master.tracks.length > 1, len = trackLength(master.tracks, trackIndex);
  const nn = (n: number) => String(n).padStart(2, '0');
  useRaf(() => {
    const rel = transport.pos - t.index1;
    if (timeRef.current) timeRef.current.textContent = (rel < 0 ? '−' : '') + fmt(Math.abs(rel));
    if (progRef.current) progRef.current.style.transform = `scaleX(${Math.max(0, Math.min(1, transport.pos / Math.max(1, master.source.frames)))})`;
    if (absRef.current) absRef.current.textContent = `${fmt(transport.pos + (frames ? abs : 0))} of ${fmt(master.source.frames + (frames ? abs : 0))}`;
  });
  return (
    <footer className="transport">
      <div className="tp-progress" aria-hidden="true"><span ref={progRef} /></div>
      <div className="tp-info">
        <div className="tp-track">
          <span className="tp-label">{many ? `Track ${nn(t.number)} of ${nn(master.tracks.length)}` : 'Now playing'}{frames ? ` · Index ${inPause ? '00' : '01'}` : ''}</span>
          <span className="tp-title">{t.title || master.name}</span>
        </div>
        <div className="tp-time" title={frames ? 'Minutes : seconds : frames (75 frames per second)' : 'Minutes : seconds'}>
          <span className="tp-label">{inPause ? 'Pause before the track' : many ? <><span className="tp-mini">Track {nn(t.number)} · </span>Time in this track</> : 'Time'}</span>
          <span className="tp-clockrow"><span ref={timeRef} className={'tp-clock mono' + (inPause ? ' pause' : '')}>0:00</span><span className="tp-len mono">/ {fmt(len)}</span></span>
          {many && <span className="tp-abs">{master.kind === 'ddp' ? 'Disc' : 'Album'} <span ref={absRef} className="mono" /></span>}
        </div>
      </div>
      <div className="tp-main">
        <button className="tp-btn" onClick={actions.prev} aria-label="Previous track" title="Previous track (↑)"><Icon name="prev" size={22} /></button>
        <button className="tp-btn tp-play" onClick={actions.toggle} aria-label={playing ? 'Pause' : 'Play'} title="Play / Pause (Space)">
          <Icon name={playing ? 'pause' : 'play'} size={26} />
        </button>
        <button className="tp-btn" onClick={actions.next} aria-label="Next track" title="Next track (↓)"><Icon name="next" size={22} /></button>
      </div>
      <div className="tp-side">
        {canReview && <button className="btn solid tp-review" onClick={() => actions.setReview(!reviewOpen)}><Icon name="check" size={16} /> {reviewOpen ? 'Close approval' : 'Approve or comment'}</button>}
        {hasB && (
          <div className="seg ab" role="group" aria-label="A/B">
            <button className={side === 'A' ? 'on' : ''} onClick={() => actions.setSide('A')}>A</button>
            <button className={side === 'B' ? 'on' : ''} onClick={() => actions.setSide('B')}>B</button>
          </div>
        )}
        <div className="tp-ctl">
          <span className="tp-label">Listen in</span>
          <div className="seg" role="group" aria-label="Listen in">
            {MODES.filter((m) => !(artist && m.pro)).map((m) => (
              <button key={m.id} className={monitor === m.id ? 'on' : ''} title={m.title} onClick={() => actions.setMonitor(m.id)}>{m.label}</button>
            ))}
          </div>
        </div>
        <label className="tp-ctl tp-vol">
          <span className="tp-label">Volume <b className="mono">{Math.round(volume * 100)}%</b></span>
          <span className="tp-volrow"><Icon name="volume" size={16} />
            <input type="range" min={0} max={1} step={0.01} value={volume} onChange={(e) => actions.setVolume(+e.target.value)} aria-label="Volume" /></span>
        </label>
      </div>
    </footer>
  );
}
