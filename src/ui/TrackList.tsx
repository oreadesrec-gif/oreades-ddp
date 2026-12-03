import { useRef } from 'react';
import { actions, transport, useStore } from '../state/store';
import type { Master } from '../core/types';
import { clock, isrcPretty, msf, trackLength } from '../core/util';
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
  const anyIsrc = master.tracks.some((t) => t.isrc);
  const fileAlbum = !ddp && master.tracks.length > 1;
  const pause = (f: number) => `${(f / sr).toFixed(f % sr ? 2 : 0)} s`;
  return (
    <ol className={'liner' + (playing ? ' playing-now' : '') + (ddp ? ' is-ddp' : '') + (fileAlbum ? ' is-album' : '') + (anyIsrc ? ' has-isrc' : '')}>
      <li className="ln-head" aria-hidden="true">
        <span>No.</span><span>Title</span>
        {anyIsrc && <span>ISRC</span>}
        {ddp && <><span title="Position of the track on the disc (INDEX 01), in minutes:seconds:frames">Starts at</span><span title="Silence before the track (INDEX 00 to INDEX 01)">Pause</span></>}
        {fileAlbum && <span title="Position of the track in the album">Starts at</span>}
        <span className="r">Length</span>
      </li>
      {master.tracks.map((t, i) => {
        const active = i === trackIndex;
        const artist = t.performer && t.performer !== master.album.performer ? t.performer : undefined;
        return (
          <li key={t.number} tabIndex={0} className={'ln' + (active ? ' active' : '')} onClick={() => actions.playTrack(i)}
            onKeyDown={(e) => { if (e.key === 'Enter') actions.playTrack(i); }}>
            <span className="ln-num">{active ? <span className="eq" aria-label="Current track"><i /><i /><i /></span> : String(t.number).padStart(2, '0')}</span>
            <span className="ln-title">{t.title || (ddp ? `Track ${t.number}` : master.name)}{artist && <i> — {artist}</i>}{t.preEmphasis && <em className="warn"> pre-emphasis</em>}</span>
            {anyIsrc && <span className="ln-f mono" data-label="ISRC">{t.isrc ? isrcPretty(t.isrc) : <i className="none">missing</i>}</span>}
            {ddp && (
              <>
                <span className="ln-f mono" data-label="Starts at">{msf(t.index1 + abs, sr)}</span>
                <span className={'ln-f mono' + (active && inPause ? ' on' : '')} data-label="Pause before">{t.pregapFrames > 0 ? pause(t.pregapFrames) : <i className="none">none</i>}</span>
              </>
            )}
            {fileAlbum && <span className="ln-f mono" data-label="Starts at">{clock(t.index1 / sr)}</span>}
            <span className="ln-dur mono" data-label="Length">{clock(trackLength(master.tracks, i) / sr)}</span>
            {active && <span className="t-bar"><span ref={bar} /></span>}
          </li>
        );
      })}
    </ol>
  );
}
