import { useRef } from 'react';
import { actions, transport, useStore } from '../state/store';
import type { Master } from '../core/types';
import { clock, isrcPretty, msf, trackLength } from '../core/util';
import { Icon } from './Icon';
import { useRaf } from './hooks';

export function TrackList({ master }: { master: Master }) {
  const trackIndex = useStore((s) => s.trackIndex);
  const inPause = useStore((s) => s.inPause);
  const playing = useStore((s) => s.playing);
  const sr = master.source.sampleRate;
  const bar = useRef<HTMLDivElement>(null);
  const abs = master.ddp ? master.ddp.imageStartSector * 588 : 0;
  useRaf(() => {
    const t = master.tracks[trackIndex];
    if (!bar.current || !t) return;
    const p = Math.max(0, Math.min(1, (transport.pos - t.index1) / Math.max(1, t.end - t.index1)));
    bar.current.style.transform = `scaleX(${p})`;
  });
  const ddp = master.kind === 'ddp';
  return (
    <ol className={'liner' + (playing ? ' playing-now' : '')}>
      {master.tracks.map((t, i) => {
        const active = i === trackIndex;
        const artist = t.performer && t.performer !== master.album.performer ? t.performer : undefined;
        return (
          <li key={t.number} tabIndex={0} className={'ln' + (active ? ' active' : '')} onClick={() => actions.playTrack(i)}
            onKeyDown={(e) => { if (e.key === 'Enter') actions.playTrack(i); }}>
            <span className="ln-num">{active ? <span className="eq" aria-label="Current track"><i /><i /><i /></span> : String(t.number).padStart(2, '0')}</span>
            <span className="ln-main">
              <span className="ln-title">{t.title || (ddp ? `Track ${t.number}` : master.name)}{artist && <i> — {artist}</i>}</span>
              <span className="ln-sub mono">
                {ddp && <span title="Start time on the disc (min:sec:frames)">{msf(t.index1 + abs, sr)}</span>}
                {t.isrc && <span title="ISRC">{isrcPretty(t.isrc)}</span>}
                {t.pregapFrames > 0 && <span className={active && inPause ? 'on' : ''} title="Silence before this track">gap {(t.pregapFrames / sr).toFixed(t.pregapFrames % sr ? 2 : 0)} s</span>}
                {t.preEmphasis && <span className="warn">pre-emphasis</span>}
                {i > 0 && <button className="ln-trans" onClick={(e) => { e.stopPropagation(); actions.playTransition(i); }} title={`Plays the last 5 seconds of track ${master.tracks[i - 1].number}, then continues into this one`}>
                  <Icon name="play" size={9} /> hear the transition from {String(master.tracks[i - 1].number).padStart(2, '0')}</button>}
              </span>
            </span>
            <span className="ln-lead" aria-hidden="true" />
            <span className="ln-dur mono">{clock(trackLength(master.tracks, i) / sr)}</span>
            {active && <span className="t-bar"><span ref={bar} /></span>}
          </li>
        );
      })}
    </ol>
  );
}
