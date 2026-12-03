import { useMemo, useRef, useState } from 'react';
import { actions, activeProfile, allProfiles, useStore } from '../state/store';
import type { Master } from '../core/types';
import { BUILTIN_PROFILES, evaluate, METRICS, newCustomProfile, type MetricId, type MetricRule, type Profile, type QcResult, type Requirement, type Severity } from '../core/qc';
import { Icon } from './Icon';

const ICON: Record<string, string> = { pass: 'check', fail: 'fail', warn: 'warn', info: 'info', unverifiable: 'question' };

function Row({ r }: { r: QcResult }) {
  return (
    <li className={'qc-row s-' + r.status}>
      <span className="qc-ico"><Icon name={ICON[r.status]} size={16} /></span>
      <span className="qc-text">
        <span className="qc-label">{r.label}</span>
        {r.detail && <span className="qc-detail">{r.detail}</span>}
      </span>
      {(r.value || r.expected) && (
        <span className="qc-val mono">
          {r.value && <b>{r.value}</b>}
          {r.expected && <i>{r.expected}</i>}
        </span>
      )}
    </li>
  );
}

function Group({ title, rows, note }: { title: string; rows: QcResult[]; note?: string }) {
  if (!rows.length) return null;
  return (
    <section className="qc-group">
      <h4>{title}<span>{rows.length}</span></h4>
      {note && <p className="fine">{note}</p>}
      <ul>{rows.map((r, i) => <Row key={i} r={r} />)}</ul>
    </section>
  );
}

export function QcPanel({ master }: { master: Master }) {
  const chosen = useStore(activeProfile);
  // The CD / DDP profile only applies to DDP filesets: audio files fall back to the streaming guidance.
  const profile = master.kind !== 'ddp' && chosen.id === 'cd' ? BUILTIN_PROFILES.find((p) => p.id === 'streaming')! : chosen;
  const customProfiles = useStore((s) => s.customProfiles);
  const metering = useStore((s) => s.metering);
  const profiles = useMemo(() => allProfiles(), [customProfiles]); // eslint-disable-line react-hooks/exhaustive-deps
  const [editing, setEditing] = useState<Profile | null>(null);
  const [exporting, setExporting] = useState(false);
  const importRef = useRef<HTMLInputElement>(null);
  const rep = useMemo(() => evaluate(master, profile, metering), [master, profile, metering]);
  const pending = master.analysisProgress !== undefined;
  const res = rep.results;
  const verdict = pending ? 'pending' : rep.verdict;

  const exportPdf = async () => {
    setExporting(true);
    try {
      const { buildReport } = await import('../core/report');
      const blob = await buildReport(master, rep, __APP_VERSION__);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${(master.album.title || master.name).replace(/[^\w\- ]+/g, '').trim() || 'master'} - QC report.pdf`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } finally { setExporting(false); }
  };
  const exportProfile = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ ...profile, builtin: undefined }, null, 2)], { type: 'application/json' }));
    a.download = `${profile.name}.ddpqc.json`; a.click();
  };
  const importProfile = async (f?: File) => {
    if (!f) return;
    try {
      const p = JSON.parse(await f.text()) as Profile;
      if (!p.name || !Array.isArray(p.rules) || !p.metadata) throw new Error();
      actions.saveProfile({ ...newCustomProfile(), ...p, id: newCustomProfile().id, builtin: false });
    } catch { useStore.setState({ errors: ['This file is not a valid DDP Pocket QC profile.'] }); }
  };

  return (
    <div className="panel-body qc">
      <div className="qc-profile">
        <label className="select">
          <span className="fine">QC profile</span>
          <select value={profile.id} onChange={(e) => actions.setProfile(e.target.value)}>
            <optgroup label="Standards">{profiles.filter((p) => p.builtin).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
            {customProfiles.length > 0 && <optgroup label="Custom">{customProfiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>}
          </select>
        </label>
        <div className="qc-actions">
          <button className="btn ghost" onClick={() => setEditing(newCustomProfile())}>New</button>
          <button className="btn ghost" onClick={() => setEditing(profile.builtin ? { ...structuredClone(profile), id: newCustomProfile().id, builtin: false, name: profile.name + ' (custom)' } : structuredClone(profile))}>{profile.builtin ? 'Customise' : 'Edit'}</button>
          <button className="btn ghost" onClick={() => importRef.current?.click()}>Import</button>
          <button className="btn ghost" onClick={exportProfile}>Export</button>
          <input ref={importRef} type="file" accept=".json,application/json" hidden onChange={(e) => { void importProfile(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
        <p className="fine">{profile.description}</p>
      </div>

      <div className={'verdict v-' + verdict}>
        <div>
          <strong>{verdict === 'pending' ? 'Analysing…' : verdict === 'pass' ? 'Pass' : verdict === 'warn' ? 'Pass with warnings' : 'Fail'}</strong>
          <span>{pending ? `${Math.round((master.analysisProgress ?? 0) * 100)}% · results will update` : `${rep.counts.fail} failed · ${rep.counts.warn} warnings · ${rep.counts.pass} passed`}</span>
        </div>
        <button className="btn solid" onClick={exportPdf} disabled={exporting || pending}><Icon name="download" size={16} /> {exporting ? 'Building…' : 'PDF report'}</button>
      </div>

      <Group title="Mandatory requirements" rows={res.filter((r) => r.severity === 'mandatory' && r.status !== 'unverifiable')} />
      <Group title="Recommendations" rows={res.filter((r) => r.severity === 'recommended' && r.status !== 'unverifiable')} />
      <Group title="Information" rows={res.filter((r) => r.severity === 'info' && r.status !== 'unverifiable')} />
      <section className="qc-group">
        <h4>Not verifiable<span>{res.filter((r) => r.status === 'unverifiable').length + rep.unverifiable.length}</span></h4>
        <p className="fine">Criteria this software cannot confirm. They must be checked by other means.</p>
        <ul>
          {res.filter((r) => r.status === 'unverifiable').map((r, i) => <Row key={i} r={r} />)}
          {rep.unverifiable.map((u, i) => (
            <li key={'u' + i} className="qc-row s-unverifiable"><span className="qc-ico"><Icon name="question" size={16} /></span><span className="qc-text"><span className="qc-detail">{u}</span></span></li>
          ))}
        </ul>
      </section>
      {editing && <ProfileEditor profile={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

const REQ: { v: Requirement; l: string }[] = [{ v: 'off', l: 'Not checked' }, { v: 'recommended', l: 'Recommended' }, { v: 'mandatory', l: 'Mandatory' }];

function ProfileEditor({ profile, onClose }: { profile: Profile; onClose: () => void }) {
  const [p, setP] = useState<Profile>(profile);
  const exists = useStore((s) => s.customProfiles.some((x) => x.id === profile.id));
  const up = (patch: Partial<Profile>) => setP((x) => ({ ...x, ...patch }));
  const rule = (i: number, patch: Partial<MetricRule>) => up({ rules: p.rules.map((r, k) => (k === i ? { ...r, ...patch } : r)) });
  const num = (s: string) => (s.trim() === '' || Number.isNaN(+s) ? undefined : +s);
  const fmt = p.format;
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Edit QC profile" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet">
        <header><h3>{exists ? 'Edit profile' : 'New profile'}</h3><button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" /></button></header>
        <div className="sheet-body">
          <label className="field"><span>Name</span><input value={p.name} onChange={(e) => up({ name: e.target.value })} /></label>
          <label className="field"><span>Description</span><input value={p.description} onChange={(e) => up({ description: e.target.value })} /></label>

          <h5>Checks</h5>
          <label className="check"><input type="checkbox" checked={p.ddpStructure} onChange={(e) => up({ ddpStructure: e.target.checked })} /> DDP / Red Book structure (fileset, PQ, timings, checksums)</label>
          <label className="check"><input type="checkbox" checked={p.audioIntegrity} onChange={(e) => up({ audioIntegrity: e.target.checked })} /> Audio integrity (clipping, DC offset, silent tracks)</label>

          <h5>Metadata</h5>
          <div className="grid2">
            {(['isrc', 'upc', 'cdText', 'titles'] as const).map((k) => (
              <label className="field" key={k}><span>{{ isrc: 'ISRC on every track', upc: 'UPC / EAN', cdText: 'CD-Text present', titles: 'CD-Text titles' }[k]}</span>
                <select value={p.metadata[k]} onChange={(e) => up({ metadata: { ...p.metadata, [k]: e.target.value as Requirement } })}>{REQ.map((r) => <option key={r.v} value={r.v}>{r.l}</option>)}</select>
              </label>
            ))}
          </div>

          <h5>Audio format</h5>
          <div className="grid3">
            <label className="field"><span>Min. sample rate (Hz)</span><input inputMode="numeric" value={fmt?.minSampleRate ?? ''} placeholder="any" onChange={(e) => up({ format: { severity: 'mandatory', ...fmt, sampleRates: undefined, minSampleRate: num(e.target.value) } })} /></label>
            <label className="field"><span>Min. bit depth</span><input inputMode="numeric" value={fmt?.minBitDepth ?? ''} placeholder="any" onChange={(e) => up({ format: { severity: 'mandatory', ...fmt, exactBitDepth: undefined, minBitDepth: num(e.target.value) } })} /></label>
            <label className="field"><span>Level</span>
              <select value={fmt?.severity ?? 'mandatory'} onChange={(e) => up({ format: { ...fmt, severity: e.target.value as Severity } })}><option value="mandatory">Mandatory</option><option value="recommended">Recommended</option></select>
            </label>
          </div>

          <h5>Loudness and peak limits</h5>
          {p.rules.map((r, i) => (
            <div className="rule" key={i}>
              <select value={r.metric} onChange={(e) => rule(i, { metric: e.target.value as MetricId })} aria-label="Measurement">
                {(Object.keys(METRICS) as MetricId[]).map((m) => <option key={m} value={m}>{METRICS[m].label}{METRICS[m].unit ? ` (${METRICS[m].unit})` : ''}</option>)}
              </select>
              <select value={r.scope} onChange={(e) => rule(i, { scope: e.target.value as 'album' | 'track' })} aria-label="Scope"><option value="album">Whole programme</option><option value="track">Each track</option></select>
              <input inputMode="decimal" placeholder="min" defaultValue={r.min ?? ''} onChange={(e) => rule(i, { min: num(e.target.value) })} aria-label="Minimum" />
              <input inputMode="decimal" placeholder="max" defaultValue={r.max ?? ''} onChange={(e) => rule(i, { max: num(e.target.value) })} aria-label="Maximum" />
              <select value={r.severity} onChange={(e) => rule(i, { severity: e.target.value as Severity })} aria-label="Level"><option value="mandatory">Mandatory</option><option value="recommended">Recommended</option></select>
              <button className="icon-btn" onClick={() => up({ rules: p.rules.filter((_, k) => k !== i) })} aria-label="Remove limit"><Icon name="trash" size={16} /></button>
            </div>
          ))}
          <button className="btn ghost" onClick={() => up({ rules: [...p.rules, { metric: 'truePeak', scope: 'album', max: -1, severity: 'mandatory' }] })}><Icon name="plus" size={14} /> Add limit</button>

          <h5>Not verifiable</h5>
          <label className="field"><span>Criteria of the specification that software cannot check (one per line). They are listed in the report.</span>
            <textarea rows={4} value={p.unverifiable.join('\n')} onChange={(e) => up({ unverifiable: e.target.value.split('\n') })} />
          </label>
        </div>
        <footer>
          {exists && <button className="btn ghost danger" onClick={() => { actions.deleteProfile(p.id); onClose(); }}>Delete</button>}
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn solid" onClick={() => { actions.saveProfile({ ...p, name: p.name.trim() || 'Custom profile', unverifiable: p.unverifiable.map((s) => s.trim()).filter(Boolean), builtin: false }); onClose(); }}>Save profile</button>
        </footer>
      </div>
    </div>
  );
}
