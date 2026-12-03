import { useMemo, useRef } from 'react';
import { actions, transport, useStore } from '../state/store';
import type { Master } from '../core/types';
import { measure } from '../core/analysis';
import { clock, fmtDb, isrcPretty, msf, trackLength } from '../core/util';
import { Icon } from './Icon';
import { useRaf } from './hooks';

export function TrackList({ master }: { master: Master }) {
  const trackIndex = useStore((s) => s.trackIndex);
  const inPause = useStore((s) => s.inPause);
  const metering = useStore((s) => s.metering);
  const a = master.analysis;
  const sr = master.source.sampleRate;
  const meas = useMemo(() => (a ? master.tracks.map((t) => measure(a, t.index1, t.end)) : null), [a, master.tracks]);
  const bar = useRef<HTMLDivElement>(null);
  const abs = master.ddp ? master.ddp.imageStartSector * 588 : 0;
  useRaf(() => {
    const t = master.tracks[trackIndex];
    if (!bar.current || !t) return;
    const p = Math.max(0, Math.min(1, (transport.pos - t.index1) / Math.max(1, t.end - t.index1)));
    bar.current.style.transform = `scaleX(${p})`;
  });
  const showLoud = metering && !!a?.loudness;
  const ddp = master.kind === 'ddp';
  return (
    <div className={'tracks' + (showLoud ? ' with-loud' : '') + (ddp ? ' is-ddp' : '')} role="list">
      <div className="thead" aria-hidden="true">
        <span>#</span><span>Title</span>
        {ddp && <><span>ISRC</span><span>Start</span><span>Gap</span></>}
        {showLoud && <><span className="r">LUFS</span><span className="r">dBTP</span></>}
        <span className="r">Length</span><span />
      </div>
      {master.tracks.map((t, i) => {
        const active = i === trackIndex;
        const m = meas?.[i];
        const artist = t.performer && t.performer !== master.album.performer ? t.performer : undefined;
        return (
          <div key={t.number} role="listitem" tabIndex={0} className={'track' + (active ? ' active' : '')} onClick={() => actions.playTrack(i)}
            onKeyDown={(e) => { if (e.key === 'Enter') actions.playTrack(i); }}>
            <span className="t-num">{String(t.number).padStart(2, '0')}</span>
            <span className="t-main">
              <span className="t-title">{t.title || (ddp ? `Track ${t.number}` : master.name)}{artist && <i> · {artist}</i>}</span>
              <span className="t-sub">
                {ddp && <span className="mono">{msf(t.index1 + abs, sr)}</span>}
                {t.isrc && <span className="mono">{isrcPretty(t.isrc)}</span>}
                {t.pregapFrames > 0 && <span className={'chip' + (active && inPause ? ' on' : '')}>pause {msf(t.pregapFrames, sr)}</span>}
                {t.preEmphasis && <span className="chip warn">pre-emphasis</span>}
              </span>
            </span>
            {ddp && (
              <>
                <span className="t-cell mono">{t.isrc ? isrcPretty(t.isrc) : '—'}</span>
                <span className="t-cell mono">{msf(t.index1 + abs, sr)}</span>
                <span className="t-cell mono">{t.pregapFrames > 0 ? <span className={'chip' + (active && inPause ? ' on' : '')}>{msf(t.pregapFrames, sr)}</span> : '—'}{t.preEmphasis && <span className="chip warn">PRE</span>}</span>
              </>
            )}
            {showLoud && (
              <>
                <span className="t-cell r mono">{m ? fmtDb(m.integrated) : '…'}</span>
                <span className={'t-cell r mono' + (m && m.truePeak > 0 ? ' bad' : '')}>{m ? fmtDb(m.truePeak) : '…'}</span>
              </>
            )}
            <span className="t-dur mono">{clock(trackLength(master.tracks, i) / sr)}</span>
            {i > 0
              ? <button className="t-trans" onClick={(e) => { e.stopPropagation(); actions.playTransition(i); }} title="Play the last 5 seconds before this track, to check the transition" aria-label={`Check the transition into track ${t.number}`}><Icon name="transition" size={15} /></button>
              : <span className="t-trans" />}
            {active && <span className="t-bar"><span ref={bar} /></span>}
          </div>
        );
      })}
    </div>
  );
}
