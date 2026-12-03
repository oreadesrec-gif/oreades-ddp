import { useMemo, useRef } from 'react';
import { actions, transport, useStore } from '../state/store';
import type { Master } from '../core/types';
import { lufs, measure, momentaryAt, shortTermAt } from '../core/analysis';
import { fmtDb } from '../core/util';
import { useRaf } from './hooks';

const LO = -42, HI = 0;
const pct = (v: number) => `${Math.max(0, Math.min(1, (v - LO) / (HI - LO))) * 100}%`;

function Readout({ label, value, unit, hint, tone }: { label: string; value: string; unit: string; hint?: string; tone?: string }) {
  return (
    <div className={'readout' + (tone ? ' ' + tone : '')} title={hint}>
      <span className="r-label">{label}</span>
      <span className="r-value mono">{value}</span>
      <span className="r-unit">{unit}</span>
    </div>
  );
}

export function MetersPanel({ master, compact, rack }: { master: Master; compact?: boolean; rack?: boolean }) {
  const metering = useStore((s) => s.metering);
  const scope = useStore((s) => s.meterScope);
  const trackIndex = useStore((s) => s.trackIndex);
  const a = master.analysis;
  const t = master.tracks[trackIndex] ?? master.tracks[0];
  const multi = master.tracks.length > 1;
  const [start, end] = scope === 'track' && multi ? [t.index1, t.end] : [0, master.source.frames];
  const m = useMemo(() => (a ? measure(a, start, end) : null), [a, start, end]);
  const all = useMemo(() => (a && multi ? master.tracks.map((x) => measure(a, x.index1, x.end)) : null), [a, multi, master.tracks]);
  const mBar = useRef<HTMLSpanElement>(null), sBar = useRef<HTMLSpanElement>(null);
  const mVal = useRef<HTMLSpanElement>(null), sVal = useRef<HTMLSpanElement>(null);
  const head = useRef<HTMLDivElement>(null);

  // Short-term loudness history across the selected range.
  const graph = useMemo(() => {
    if (!a?.loudness) return null;
    const N = 240, s0 = Math.floor(start / a.hop), s1 = Math.min(a.nSub, Math.ceil(end / a.hop));
    const pts: string[] = [];
    for (let i = 0; i < N; i++) {
      const c = s0 + Math.round(((i + 0.5) / N) * (s1 - s0));
      const from = Math.max(0, c - 30);
      let acc = 0;
      for (let k = from; k < c; k++) acc += a.energy[k];
      const v = c > from ? lufs(acc / 30) : -Infinity;
      const y = 100 - Math.max(0, Math.min(1, (v - LO) / (HI - LO))) * 100;
      pts.push(`${((i + 0.5) / N) * 100},${y.toFixed(2)}`);
    }
    return pts.join(' ');
  }, [a, start, end]);

  useRaf(() => {
    if (!a?.loudness || !metering) return;
    const mo = momentaryAt(a, transport.pos), st = shortTermAt(a, transport.pos);
    if (mBar.current) mBar.current.style.width = pct(mo);
    if (sBar.current) sBar.current.style.width = pct(st);
    if (mVal.current) mVal.current.textContent = fmtDb(mo);
    if (sVal.current) sVal.current.textContent = fmtDb(st);
    if (head.current) {
      const p = (transport.pos - start) / Math.max(1, end - start);
      head.current.style.left = `${Math.max(0, Math.min(1, p)) * 100}%`;
      head.current.style.opacity = p < 0 || p > 1 ? '0' : '1';
    }
  });

  return (
    <div className="panel-body meters">
      <div className="row between">
        <label className="switch">
          <input type="checkbox" checked={metering} onChange={(e) => actions.setMetering(e.target.checked)} />
          <span className="sw" /> <span>{rack ? 'Loudness' : 'Metering'}</span>
        </label>
        {metering && multi && (
          <div className="seg small" role="group" aria-label="Measurement scope">
            <button className={scope === 'album' ? 'on' : ''} onClick={() => actions.setMeterScope('album')}>Album</button>
            <button className={scope === 'track' ? 'on' : ''} onClick={() => actions.setMeterScope('track')}>Track {t.number}</button>
          </div>
        )}
      </div>
      {!metering ? (
        <p className="muted">Metering is switched off. Loudness and true-peak analysis is skipped, which makes opening large masters faster. Sample peak and clipping detection stay active for QC.</p>
      ) : !a?.loudness || !m ? (
        <div className="progress-block">
          <span>{master.analysisError ? 'Analysis failed: ' + master.analysisError : 'Measuring loudness and true peak…'}</span>
          {!master.analysisError && <div className="progress"><span style={{ width: `${(master.analysisProgress ?? 0) * 100}%` }} /></div>}
        </div>
      ) : (
        <>
          <div className="readouts">
            <Readout label="Integrated" value={fmtDb(m.integrated)} unit="LUFS" hint="Programme loudness, ITU-R BS.1770-4 gated" tone="hero" />
            <Readout label="Loudness range" value={m.lra.toFixed(1)} unit="LU" hint="LRA, EBU Tech 3342" />
            <Readout label="True peak" value={fmtDb(m.truePeak, 2)} unit="dBTP" hint={`Maximum inter-sample peak, ${a.oversampling}× oversampling`} tone={m.truePeak > 0 ? 'bad' : undefined} />
            <Readout label="Sample peak" value={fmtDb(m.samplePeak, 2)} unit="dBFS" />
            <Readout label="Max momentary" value={fmtDb(m.maxMomentary)} unit="LUFS" hint="400 ms window" />
            <Readout label="Max short-term" value={fmtDb(m.maxShortTerm)} unit="LUFS" hint="3 s window" />
            <Readout label="PLR" value={Number.isFinite(m.integrated) ? (m.truePeak - m.integrated).toFixed(1) : '—'} unit="LU" hint="Peak-to-loudness ratio: true peak minus integrated loudness. Higher means more dynamic." />
          </div>
          {!compact && <div className="live">
            <div className="bar-row"><span className="b-label">Momentary</span><span className="bar"><span ref={mBar} /></span><span className="b-val mono"><span ref={mVal}>-∞</span> <i>LUFS</i></span></div>
            <div className="bar-row"><span className="b-label">Short-term</span><span className="bar"><span ref={sBar} /></span><span className="b-val mono"><span ref={sVal}>-∞</span> <i>LUFS</i></span></div>
            <div className="bar-scale mono">{[-36, -24, -18, -12, -6, 0].map((v) => <span key={v} style={{ left: pct(v) }}>{v}</span>)}</div>
          </div>}
          {graph && !rack && (
            <div className="graph" title="Short-term loudness over time">
              <svg viewBox="0 0 100 100" preserveAspectRatio="none">
                {[-36, -24, -12].map((v) => <line key={v} x1="0" x2="100" y1={100 - ((v - LO) / (HI - LO)) * 100} y2={100 - ((v - LO) / (HI - LO)) * 100} className="g-grid" />)}
                {Number.isFinite(m.integrated) && <line x1="0" x2="100" y1={100 - ((m.integrated - LO) / (HI - LO)) * 100} y2={100 - ((m.integrated - LO) / (HI - LO)) * 100} className="g-int" />}
                <polyline points={graph} className="g-line" />
              </svg>
              <div ref={head} className="g-head" />
              <span className="g-cap">Short-term loudness · dashed line = integrated</span>
            </div>
          )}
          {all && !compact && (
            <table className="mtable mono">
              <thead><tr><th>#</th><th>LUFS-I</th><th>LRA</th><th>dBTP</th><th>dBFS</th></tr></thead>
              <tbody>
                {all.map((x, i) => (
                  <tr key={i} className={i === trackIndex ? 'on' : ''} onClick={() => actions.playTrack(i)}>
                    <td>{String(master.tracks[i].number).padStart(2, '0')}</td><td>{fmtDb(x.integrated)}</td><td>{x.lra.toFixed(1)}</td>
                    <td className={x.truePeak > 0 ? 'bad' : ''}>{fmtDb(x.truePeak, 2)}</td><td>{fmtDb(x.samplePeak, 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {!rack && <p className="fine">ITU-R BS.1770-4 / EBU R128. Track values cover INDEX 01 to the next INDEX 01.</p>}
        </>
      )}
    </div>
  );
}

/** Per-track levels as a chart: how loud each track is, next to the album average. */
export function TrackMeasures({ master }: { master: Master }) {
  const metering = useStore((s) => s.metering);
  const trackIndex = useStore((s) => s.trackIndex);
  const a = master.analysis;
  const rows = useMemo(() => (a ? master.tracks.map((x) => measure(a, x.index1, x.end)) : null), [a, master.tracks]);
  const album = useMemo(() => (a ? measure(a, 0, a.frames) : null), [a]);
  if (!metering) return <p className="muted">Loudness measurement is switched off (switch it on in the instrument panel).</p>;
  if (!rows || !album || !a?.loudness) return <p className="muted">Measuring…</p>;
  const finite = rows.map((r) => r.integrated).filter(Number.isFinite);
  const hi = Math.ceil((Math.max(...finite, album.integrated) + 2) / 2) * 2, lo = Math.min(hi - 12, Math.floor((Math.min(...finite) - 3) / 2) * 2);
  const pos = (v: number) => `${Math.max(0, Math.min(1, (v - lo) / (hi - lo))) * 100}%`;
  const loudest = rows.reduce((b, r, i) => (r.integrated > rows[b].integrated ? i : b), 0);
  const quietest = rows.reduce((b, r, i) => (r.integrated < rows[b].integrated ? i : b), 0);
  const peakMax = rows.reduce((b, r, i) => (r.truePeak > rows[b].truePeak ? i : b), 0);
  const num = (i: number) => String(master.tracks[i].number).padStart(2, '0');
  return (
    <div className="lv">
      <p className="lv-sum">
        The album averages <b className="mono">{fmtDb(album.integrated)} LUFS</b>.
        {rows.length > 1 && <> Loudest: track {num(loudest)} (<span className="mono">{fmtDb(rows[loudest].integrated)}</span>). Quietest: track {num(quietest)} (<span className="mono">{fmtDb(rows[quietest].integrated)}</span>).</>}
        {' '}Highest peak: <b className="mono">{fmtDb(rows[peakMax].truePeak, 1)} dBTP</b>{rows.length > 1 && <> on track {num(peakMax)}</>}.
      </p>
      <div className="lv-head">
        <span /><span>Loudness <i>LUFS · longer bar = louder</i></span><span className="r">Peak <i>dBTP</i></span><span className="r">Range <i>LU</i></span>
      </div>
      {rows.map((r, i) => (
        <button key={i} className={'lv-row' + (i === trackIndex ? ' on' : '')} onClick={() => actions.playTrack(i)}>
          <span className="lv-name"><i>{num(i)}</i>{master.tracks[i].title || `Track ${master.tracks[i].number}`}</span>
          <span className="lv-bar">
            <span className="lv-track"><span className="lv-fill" style={{ width: pos(r.integrated) }} /><span className="lv-avg" style={{ left: pos(album.integrated) }} /></span>
            <span className="lv-val mono">{fmtDb(r.integrated)}</span>
          </span>
          <span className={'r mono' + (r.truePeak > 0 ? ' bad' : '')}>{fmtDb(r.truePeak, 1)}</span>
          <span className="r mono">{r.lra.toFixed(1)}</span>
        </button>
      ))}
      <p className="fine">The thin vertical line marks the album average. Loudness is the integrated loudness of each track (EBU R128). Peak is the highest true peak; above 0 dBTP the track can distort after conversion. Range is how much the loudness moves within the track.</p>
    </div>
  );
}

/** The numbers under the instruments: one line of read-outs. */
export function RackNumbers({ master }: { master: Master }) {
  const metering = useStore((s) => s.metering);
  const scope = useStore((s) => s.meterScope);
  const trackIndex = useStore((s) => s.trackIndex);
  const a = master.analysis;
  const t = master.tracks[trackIndex] ?? master.tracks[0];
  const multi = master.tracks.length > 1;
  const [start, end] = scope === 'track' && multi ? [t.index1, t.end] : [0, master.source.frames];
  const m = useMemo(() => (a ? measure(a, start, end) : null), [a, start, end]);
  const ok = metering && !!a?.loudness && !!m;
  const cell = (label: string, value: string, unit: string, cls = '', hint?: string) => (
    <div className={'mx-num ' + cls} title={hint}><span className="n-label">{label}</span><span className="n-value">{value}<i>{unit}</i></span></div>
  );
  return (
    <>
      <div className="mx-ctl">
        <label className="switch"><input type="checkbox" checked={metering} onChange={(e) => actions.setMetering(e.target.checked)} /><span className="sw" /><span>Loudness</span></label>
        {metering && multi && (
          <div className="seg small" role="group" aria-label="Measurement scope">
            <button className={scope === 'album' ? 'on' : ''} onClick={() => actions.setMeterScope('album')}>Album</button>
            <button className={scope === 'track' ? 'on' : ''} onClick={() => actions.setMeterScope('track')}>Track {t.number}</button>
          </div>
        )}
      </div>
      {!metering ? <p className="mx-msg">Loudness measurement is off.</p>
        : !ok ? <p className="mx-msg">{master.analysisError ? 'Analysis failed.' : `Measuring… ${Math.round((master.analysisProgress ?? 0) * 100)}%`}</p>
        : (
          <div className="mx-nums">
            {cell('Integrated', fmtDb(m!.integrated), 'LUFS', 'lead', 'Programme loudness (ITU-R BS.1770-4, gated)')}
            {cell('Range', m!.lra.toFixed(1), 'LU', '', 'Loudness range (EBU Tech 3342)')}
            {cell('True peak', fmtDb(m!.truePeak, 1), 'dBTP', m!.truePeak > 0 ? 'bad' : '', 'Highest inter-sample peak')}
            {cell('Sample peak', fmtDb(m!.samplePeak, 1), 'dBFS')}
            {cell('Max momentary', fmtDb(m!.maxMomentary), 'LUFS', '', '400 ms window')}
            {cell('Max short-term', fmtDb(m!.maxShortTerm), 'LUFS', '', '3 s window')}
            {cell('PLR', Number.isFinite(m!.integrated) ? (m!.truePeak - m!.integrated).toFixed(1) : '—', 'LU', '', 'Peak-to-loudness ratio')}
          </div>
        )}
    </>
  );
}
