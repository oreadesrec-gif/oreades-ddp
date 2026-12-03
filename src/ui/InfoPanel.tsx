import { actions, LOOKS, useStore } from '../state/store';
import type { Master } from '../core/types';
import { clock, fmtBytes, fmtRate, isrcPretty, msf } from '../core/util';

function KV({ k, v }: { k: string; v?: string | number | null }) {
  if (v === undefined || v === null || v === '') return null;
  return <div className="kv"><span>{k}</span><span>{v}</span></div>;
}

export function InfoPanel({ master }: { master: Master }) {
  const outputRate = useStore((s) => s.outputRate);
  const resampling = useStore((s) => s.resampling);
  const look = useStore((st) => st.look);
  const s = master.source, d = master.ddp, al = master.album, an = master.analysis;
  return (
    <div className="panel-body info">
      <h4>Look</h4>
      <div className="looks">
        {LOOKS.map((l) => <button key={l.id} className={'look' + (look === l.id ? ' on' : '')} onClick={() => actions.setLook(l.id)}><i style={{ background: l.swatch }} />{l.name}</button>)}
      </div>
      <h4>Album</h4>
      <KV k="Title" v={al.title ?? master.name} /><KV k="Performer" v={al.performer} /><KV k="Songwriter" v={al.songwriter} />
      <KV k="Composer" v={al.composer} /><KV k="Arranger" v={al.arranger} /><KV k="Genre" v={al.genre} />
      <KV k="UPC / EAN" v={al.upc} /><KV k="Disc ID" v={al.discId} /><KV k="Message" v={al.message} />

      <h4>Audio</h4>
      <KV k="Format" v={d ? `DDP · PCM` : `${master.file?.container} · ${master.file?.codec}`} />
      <KV k="Resolution" v={`${fmtRate(s.sampleRate)} · ${s.bitDepth}-bit${s.isFloat ? ' float' : ''} · stereo`} />
      <KV k="Duration" v={clock(s.frames / s.sampleRate)} />
      <KV k="Samples" v={s.frames.toLocaleString('en')} />
      <KV k="Output" v={outputRate ? `${fmtRate(outputRate)}${resampling ? ' (resampled for monitoring)' : ' (native rate)'}` : 'starts on first playback'} />
      {an && <KV k="DC offset L / R" v={`${(an.dc[0] * 100).toFixed(4)} % / ${(an.dc[1] * 100).toFixed(4)} %`} />}
      {master.file && Object.entries(master.file.tags).map(([k, v]) => <KV key={k} k={k} v={v} />)}

      {d && (
        <>
          <h4>DDP fileset</h4>
          <KV k="Level" v={d.level} /><KV k="Master ID" v={d.masterId} />
          <KV k="Image" v={`${d.imageSectors.toLocaleString('en')} sectors`} />
          <KV k="CD-Text" v={d.hasCdText ? `${d.cdTextPacks} packs, ${d.cdTextLanguageBlocks} language block${d.cdTextLanguageBlocks === 1 ? '' : 's'}` : 'none'} />
          <table className="mtable">
            <thead><tr><th>File</th><th>Role</th><th>Size</th></tr></thead>
            <tbody>{d.files.map((f) => <tr key={f.name}><td className="mono">{f.name}</td><td>{f.role}</td><td className="mono">{fmtBytes(f.size)}</td></tr>)}</tbody>
          </table>
          {d.checksums.length > 0 && (
            <>
              <h4>Checksums (MD5)</h4>
              <table className="mtable">
                <tbody>{d.checksums.map((c) => {
                  const got = an?.md5?.[c.file.toUpperCase()];
                  return <tr key={c.file}><td className="mono">{c.file}</td><td className={got === undefined ? '' : got === c.expected ? 'good' : 'bad'}>{got === undefined ? (an ? 'file missing' : 'pending') : got === c.expected ? 'match' : 'MISMATCH'}</td></tr>;
                })}</tbody>
              </table>
            </>
          )}
          {d.problems.length > 0 && (<><h4>Problems</h4><ul className="problems">{d.problems.map((p, i) => <li key={i}>{p}</li>)}</ul></>)}

          <h4>PQ sheet</h4>
          <table className="mtable mono">
            <thead><tr><th>Trk</th><th>Idx</th><th>Time</th><th>ISRC</th><th>Flags</th></tr></thead>
            <tbody>
              {d.pq.map((p, i) => (
                <tr key={i}>
                  <td>{p.track === 'AA' ? 'Out' : p.track === '00' || p.track === '0' ? 'In' : p.track}</td>
                  <td>{String(p.index).padStart(2, '0')}</td><td>{msf(p.sector * 588)}</td>
                  <td>{p.isrc ? isrcPretty(p.isrc) : ''}</td>
                  <td>{[p.control & 1 ? 'PRE' : '', p.control & 2 ? 'DCP' : ''].filter(Boolean).join(' ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <p className="fine">DDP Pocket {__APP_VERSION__} · Everything is processed on this device. No audio leaves it.</p>
    </div>
  );
}
