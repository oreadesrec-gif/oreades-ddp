import { useMemo } from 'react';
import { abGains, actions, transport, useStore } from '../state/store';
import type { Master } from '../core/types';
import { integratedLoudness } from '../core/analysis';
import { fmtDb, fmtRate } from '../core/util';

const desc = (m: Master) => `${fmtRate(m.source.sampleRate)} · ${m.source.bitDepth}-bit${m.source.isFloat ? ' float' : ''}`;
const loud = (m: Master) => (m.analysis?.loudness ? integratedLoudness(m.analysis, 0, m.analysis.frames) : NaN);

export function AbPanel({ master, onOpen }: { master: Master; onOpen?: () => void }) {
  const masters = useStore((s) => s.masters);
  const compareId = useStore((s) => s.compareId);
  const side = useStore((s) => s.side);
  const abMatch = useStore((s) => s.abMatch);
  const trim = useStore((s) => s.abTrimDb);
  const offset = useStore((s) => s.abOffsetSec);
  const resampling = useStore((s) => s.resampling);
  const outputRate = useStore((s) => s.outputRate);
  const b = masters.find((m) => m.id === compareId) ?? null;
  const others = masters.filter((m) => m.id !== master.id);
  const gains = useMemo(() => abGains(), [masters, compareId, abMatch, trim]); // eslint-disable-line react-hooks/exhaustive-deps
  const alignToTrack = () => {
    const t = master.tracks[useStore.getState().trackIndex];
    if (t) actions.setAb({ abOffsetSec: -t.index1 / master.source.sampleRate });
  };
  return (
    <div className="panel-body ab">
      <p className="muted">Compare two masters at the same position, with their levels matched so that the louder one does not win by default.</p>
      <label className="select">
        <span className="fine">Master B</span>
        <select value={compareId ?? ''} onChange={(e) => void actions.setCompare(e.target.value || null)}>
          <option value="">None</option>
          {others.map((m) => <option key={m.id} value={m.id}>{m.name} — {desc(m)}</option>)}
        </select>
      </label>
      {onOpen && <button className="btn ghost" onClick={onOpen}>Open another master…</button>}
      {b && (
        <>
          <div className="ab-cards">
            {([['A', master, gains.a], ['B', b, gains.b]] as const).map(([k, m, g]) => (
              <button key={k} className={'ab-card' + (side === k ? ' on' : '')} onClick={() => void actions.setSide(k)}>
                <span className="ab-k">{k}</span>
                <span className="ab-name">{m.name}</span>
                <span className="fine">{desc(m)}</span>
                <span className="mono fine">{Number.isNaN(loud(m)) ? 'loudness pending' : `${fmtDb(loud(m))} LUFS`} · gain {fmtDb(g)} dB</span>
              </button>
            ))}
          </div>
          <label className="switch">
            <input type="checkbox" checked={abMatch} onChange={(e) => actions.setAb({ abMatch: e.target.checked })} />
            <span className="sw" /> <span>Match loudness (integrated LUFS)</span>
          </label>
          {abMatch && !gains.matched && <p className="fine">Level matching starts once both masters are measured. Metering must be switched on.</p>}
          <label className="field"><span>Trim B: {fmtDb(trim)} dB</span>
            <input type="range" min={-12} max={12} step={0.1} value={trim} onChange={(e) => actions.setAb({ abTrimDb: +e.target.value })} onDoubleClick={() => actions.setAb({ abTrimDb: 0 })} />
          </label>
          <div className="field"><span>Time offset of B: {(offset * 1000).toFixed(0)} ms</span>
            <div className="row">
              {[-100, -10, -1, 1, 10, 100].map((d) => <button key={d} className="btn ghost tiny" onClick={() => actions.setAb({ abOffsetSec: offset + d / 1000 })}>{d > 0 ? '+' : ''}{d}</button>)}
              <button className="btn ghost tiny" onClick={() => actions.setAb({ abOffsetSec: 0 })}>Reset</button>
            </div>
          </div>
          {master.tracks.length > 1 && <button className="btn ghost" onClick={alignToTrack}>Align start of B with current track of A</button>}
          <button className="btn ghost" onClick={() => actions.seek(transport.pos)}>Resync</button>
          {outputRate && <p className="fine">Output device runs at {fmtRate(outputRate)}.{resampling ? ' The master you are listening to is being resampled to that rate for monitoring; measurements always use the original samples.' : ''}</p>}
          <p className="fine">Shortcut: press B to switch between A and B.</p>
        </>
      )}
    </div>
  );
}
