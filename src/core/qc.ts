// Master QC: profiles and evaluation.
import type { Master } from './types';
import { dB, measure, type Measurement } from './analysis';
import { eanValid, fmtDb, fmtRate, isrcValid, msf } from './util';

export type Severity = 'mandatory' | 'recommended';
export type Requirement = Severity | 'off';
export type Status = 'pass' | 'fail' | 'warn' | 'info' | 'unverifiable';
export type MetricId = 'integrated' | 'truePeak' | 'samplePeak' | 'lra' | 'maxMomentary' | 'maxShortTerm' | 'clipEvents';

export const METRICS: Record<MetricId, { label: string; unit: string }> = {
  integrated: { label: 'Integrated loudness', unit: 'LUFS' },
  truePeak: { label: 'Maximum true peak', unit: 'dBTP' },
  samplePeak: { label: 'Maximum sample peak', unit: 'dBFS' },
  lra: { label: 'Loudness range', unit: 'LU' },
  maxMomentary: { label: 'Maximum momentary loudness', unit: 'LUFS' },
  maxShortTerm: { label: 'Maximum short-term loudness', unit: 'LUFS' },
  clipEvents: { label: 'Clipping events', unit: '' },
};

export interface MetricRule {
  metric: MetricId;
  scope: 'album' | 'track';
  min?: number;
  max?: number;
  severity: Severity;
}

export interface Profile {
  id: string;
  name: string;
  description: string;
  builtin?: boolean;
  /** Red Book / DDP structural checks. */
  ddpStructure: boolean;
  metadata: { isrc: Requirement; upc: Requirement; cdText: Requirement; titles: Requirement };
  audioIntegrity: boolean;
  format?: { sampleRates?: number[]; minSampleRate?: number; minBitDepth?: number; exactBitDepth?: number; severity: Severity };
  rules: MetricRule[];
  /** Loudness-normalisation targets shown as information. */
  normalization?: { name: string; target: number; downOnly?: boolean }[];
  /** Criteria that software cannot verify. */
  unverifiable: string[];
}

export interface QcResult {
  category: string;
  label: string;
  severity: Severity | 'info';
  status: Status;
  value?: string;
  expected?: string;
  detail?: string;
}

export interface QcReport {
  profile: Profile;
  results: QcResult[];
  unverifiable: string[];
  verdict: 'pass' | 'warn' | 'fail';
  counts: { pass: number; fail: number; warn: number; info: number; unverifiable: number };
  album?: Measurement;
  tracks: (Measurement | undefined)[];
}

const COMMON_UNVERIFIABLE = [
  'Subjective audio quality: clicks, dropouts, distortion or noise that is not full-scale clipping must be checked by listening.',
];

export const BUILTIN_PROFILES: Profile[] = [
  {
    id: 'cd', builtin: true, name: 'CD Audio / DDP',
    description: 'Red Book compliance of a DDP 2.00 fileset for CD replication.',
    ddpStructure: true,
    metadata: { isrc: 'recommended', upc: 'recommended', cdText: 'recommended', titles: 'recommended' },
    audioIntegrity: true,
    format: { sampleRates: [44100], exactBitDepth: 16, severity: 'mandatory' },
    rules: [{ metric: 'truePeak', scope: 'album', max: 0, severity: 'recommended' }],
    unverifiable: [
      'Physical replication quality (BLER, C1/C2 error rates, jitter): requires measuring the manufactured disc.',
      'Registration and ownership of ISRC and UPC/EAN codes with the issuing agencies.',
      'Spelling and editorial accuracy of CD-Text against the label copy.',
      'Pre-emphasis: the flag is reported, but whether the audio was actually pre-emphasised cannot be verified.',
      ...COMMON_UNVERIFIABLE,
    ],
  },
  {
    id: 'r128', builtin: true, name: 'EBU R128',
    description: 'European broadcast delivery: -23 LUFS programme loudness, -1 dBTP maximum true peak.',
    ddpStructure: false,
    metadata: { isrc: 'off', upc: 'off', cdText: 'off', titles: 'off' },
    audioIntegrity: true,
    rules: [
      { metric: 'integrated', scope: 'album', min: -23.5, max: -22.5, severity: 'mandatory' },
      { metric: 'truePeak', scope: 'album', max: -1, severity: 'mandatory' },
    ],
    unverifiable: [
      'Broadcaster-specific delivery specifications (file format, channel layout, loudness range limits).',
      'Short-form content rules (R128 s1) apply only to adverts, promos and trailers.',
      'Dialogue intelligibility and mix balance.',
      ...COMMON_UNVERIFIABLE,
    ],
  },
  {
    id: 'a85', builtin: true, name: 'ATSC A/85',
    description: 'US broadcast delivery: -24 LKFS (±2 dB) programme loudness, -2 dBTP maximum true peak.',
    ddpStructure: false,
    metadata: { isrc: 'off', upc: 'off', cdText: 'off', titles: 'off' },
    audioIntegrity: true,
    rules: [
      { metric: 'integrated', scope: 'album', min: -26, max: -22, severity: 'mandatory' },
      { metric: 'truePeak', scope: 'album', max: -2, severity: 'mandatory' },
    ],
    unverifiable: [
      'Anchor-element (dialogue) loudness: A/85 measures long-form content on dialogue, which requires dialogue-gated metering. The full-programme measurement is reported instead.',
      'dialnorm metadata carried by the delivery codec.',
      'Network-specific delivery specifications.',
      ...COMMON_UNVERIFIABLE,
    ],
  },
  {
    id: 'streaming', builtin: true, name: 'Streaming platforms',
    description: 'Published guidance of the main music streaming services. These are recommendations, not delivery requirements.',
    ddpStructure: false,
    metadata: { isrc: 'recommended', upc: 'off', cdText: 'off', titles: 'off' },
    audioIntegrity: true,
    format: { minSampleRate: 44100, minBitDepth: 16, severity: 'recommended' },
    rules: [
      { metric: 'truePeak', scope: 'track', max: -1, severity: 'recommended' },
    ],
    normalization: [
      { name: 'Spotify', target: -14 },
      { name: 'Apple Music (Sound Check)', target: -16 },
      { name: 'YouTube Music', target: -14, downOnly: true },
      { name: 'Amazon Music', target: -14 },
      { name: 'TIDAL', target: -14, downOnly: true },
      { name: 'Deezer', target: -15 },
    ],
    unverifiable: [
      'Platform targets change over time: the values shown reflect published guidance and should be confirmed against each service\'s current documentation.',
      'True-peak overshoot introduced by lossy encoding (AAC, Ogg Vorbis, Opus) depends on each platform\'s encoder.',
      'Whether a platform normalises per track or per album depends on the listener\'s playback context.',
      'Distributor / aggregator specific delivery requirements.',
      ...COMMON_UNVERIFIABLE,
    ],
  },
];

export function newCustomProfile(): Profile {
  return {
    id: 'custom-' + crypto.randomUUID().slice(0, 8), name: 'Custom profile',
    description: 'Label or broadcaster delivery specification.',
    ddpStructure: false,
    metadata: { isrc: 'recommended', upc: 'off', cdText: 'off', titles: 'off' },
    audioIntegrity: true,
    rules: [
      { metric: 'integrated', scope: 'album', min: -16, max: -9, severity: 'recommended' },
      { metric: 'truePeak', scope: 'track', max: -1, severity: 'mandatory' },
    ],
    unverifiable: [...COMMON_UNVERIFIABLE],
  };
}

const metricValue = (m: Measurement, id: MetricId): number => m[id];
const fmtMetric = (id: MetricId, v: number) =>
  id === 'clipEvents' ? String(v) : id === 'lra' ? `${v.toFixed(1)} LU` : `${fmtDb(v)} ${METRICS[id].unit}`;
const rangeText = (r: MetricRule) => {
  const u = METRICS[r.metric].unit ? ' ' + METRICS[r.metric].unit : '';
  if (r.min !== undefined && r.max !== undefined) return `${r.min} to ${r.max}${u}`;
  if (r.max !== undefined) return `≤ ${r.max}${u}`;
  if (r.min !== undefined) return `≥ ${r.min}${u}`;
  return '';
};

export function evaluate(master: Master, profile: Profile, metering: boolean): QcReport {
  const results: QcResult[] = [];
  const a = master.analysis;
  const sr = master.source.sampleRate;
  const add = (category: string, label: string, severity: QcResult['severity'], ok: boolean | 'info' | 'unverifiable', extra: Partial<QcResult> = {}) => {
    const status: Status = ok === 'info' ? 'info' : ok === 'unverifiable' ? 'unverifiable' : ok ? 'pass' : severity === 'mandatory' ? 'fail' : 'warn';
    results.push({ category, label, severity, status, ...extra });
  };
  const tname = (i: number) => `Track ${master.tracks[i].number}`;

  // ------------------------------------------------------------ format
  if (profile.format) {
    const f = profile.format, s = master.source;
    const C = 'Audio format';
    if (f.sampleRates) add(C, 'Sample rate', f.severity, f.sampleRates.includes(s.sampleRate), { value: fmtRate(s.sampleRate), expected: f.sampleRates.map(fmtRate).join(' / ') });
    if (f.minSampleRate) add(C, 'Sample rate', f.severity, s.sampleRate >= f.minSampleRate, { value: fmtRate(s.sampleRate), expected: `≥ ${fmtRate(f.minSampleRate)}` });
    if (f.exactBitDepth) add(C, 'Bit depth', f.severity, s.bitDepth === f.exactBitDepth && !s.isFloat, { value: `${s.bitDepth}-bit${s.isFloat ? ' float' : ''}`, expected: `${f.exactBitDepth}-bit PCM` });
    if (f.minBitDepth) add(C, 'Bit depth', f.severity, s.bitDepth >= f.minBitDepth, { value: `${s.bitDepth}-bit${s.isFloat ? ' float' : ''}`, expected: `≥ ${f.minBitDepth}-bit` });
  }

  // ------------------------------------------------------------ DDP structure
  if (profile.ddpStructure) {
    const C = 'DDP structure';
    const d = master.ddp;
    if (!d) {
      add(C, 'DDP fileset', 'mandatory', false, { value: 'Not a DDP', detail: 'This master is an audio file, not a DDP fileset: CD structure cannot be checked.' });
    } else {
      add(C, 'DDP identifier (DDPID)', 'mandatory', /^DDP \d\.\d\d$/.test(d.level), { value: d.level || 'missing', expected: 'DDP 2.00' });
      add(C, 'All files referenced by the map stream are present', 'mandatory', d.missingFiles.length === 0, { detail: d.missingFiles.length ? 'Missing: ' + d.missingFiles.join(', ') : undefined });
      for (const p of d.problems) add(C, 'Fileset consistency', 'mandatory', false, { detail: p });
      add(C, 'Audio image is a whole number of CD sectors', 'mandatory', d.imageByteRemainder === 0, { value: `${d.imageSectors} sectors`, detail: d.imageByteRemainder ? `${d.imageByteRemainder} stray bytes at the end of the image.` : undefined });
      if (d.declaredSectors !== undefined) add(C, 'Image length matches the map stream', 'mandatory', d.declaredSectors === d.imageSectors, { value: `${d.imageSectors} sectors`, expected: `${d.declaredSectors} sectors` });
      add(C, 'PQ descriptor present', 'mandatory', d.hasPq);
      if (d.hasPq) {
        const lo = d.leadOutSectors;
        add(C, 'Lead-out matches the end of the audio image', 'mandatory', lo !== undefined && lo - d.imageStartSector === d.imageSectors, { value: lo === undefined ? 'no lead-out entry' : msf(lo * 588), expected: msf((d.imageSectors + d.imageStartSector) * 588) });
        const n = master.tracks.length;
        add(C, 'Track count', 'mandatory', n >= 1 && n <= 99, { value: String(n), expected: '1 – 99' });
        const t1 = d.pq.find((p) => +p.track === 1 && p.index === 1);
        add(C, 'Track 1 starts after a pause of at least 2 seconds', 'mandatory', !!t1 && t1.sector >= 150, { value: t1 ? msf(t1.sector * 588) : '—', expected: '≥ 00:02:00' });
        const ordered = d.pq.filter((p) => /^\d+$/.test(p.track) && +p.track > 0);
        let asc = true;
        for (let i = 1; i < ordered.length; i++) {
          const p = ordered[i - 1], q = ordered[i];
          if (q.sector < p.sector || +q.track < +p.track || (+q.track === +p.track && q.index <= p.index)) asc = false;
        }
        const nums = master.tracks.map((t) => t.number);
        const contiguous = nums.every((v, i) => i === 0 || v === nums[i - 1] + 1);
        add(C, 'Tracks and index points are in ascending order', 'mandatory', asc && contiguous);
        const short = master.tracks.filter((t) => (t.end - t.index1) / sr < 4);
        add(C, 'Every track is at least 4 seconds long', 'mandatory', short.length === 0, { detail: short.length ? 'Too short: ' + short.map((t) => `track ${t.number}`).join(', ') : undefined });
        const total = (lo ?? d.imageSectors + 150) / 75;
        add(C, 'Total playing time', 'mandatory', total <= 80 * 60, { value: msf((lo ?? 0) * 588), expected: '≤ 80:00:00' });
        if (total > 74 * 60 && total <= 80 * 60) add(C, 'Extended playing time', 'info', 'info', { detail: 'Longer than the 74-minute Red Book nominal capacity: confirm with the replication plant.' });
      }
      if (d.hasCdText) add(C, 'CD-Text packs pass CRC verification', 'mandatory', d.cdTextCrcErrors === 0, { value: `${d.cdTextPacks} packs`, detail: d.cdTextCrcErrors ? `${d.cdTextCrcErrors} packs with CRC errors.` : undefined });
      if (d.checksums.length) {
        if (!a?.md5) add(C, 'Checksum verification (MD5)', 'mandatory', 'unverifiable', { detail: 'Analysis pending.' });
        else {
          const bad = d.checksums.filter((c) => a.md5![c.file.toUpperCase()] !== c.expected);
          add(C, 'Checksum verification (MD5)', 'mandatory', bad.length === 0, { value: `${d.checksums.length - bad.length} / ${d.checksums.length} files match`, detail: bad.length ? 'Mismatch or missing: ' + bad.map((c) => c.file).join(', ') : undefined });
        }
      } else add(C, 'Checksum file', 'info', 'info', { detail: 'No MD5 checksum file in the set: transfer integrity cannot be confirmed.' });
      const pre = master.tracks.filter((t) => t.preEmphasis);
      if (pre.length) add(C, 'Pre-emphasis flag', 'recommended', false, { detail: 'Pre-emphasis flag set on ' + pre.map((t) => `track ${t.number}`).join(', ') + '. This is rarely intended.' });
    }
  }

  // ------------------------------------------------------------ metadata
  {
    const C = 'Metadata';
    const md = profile.metadata;
    const isrcs = master.tracks.map((t) => t.isrc?.replace(/-/g, '').toUpperCase());
    if (md.isrc !== 'off') {
      const missing = master.tracks.filter((t) => !t.isrc);
      add(C, 'ISRC present on every track', md.isrc, missing.length === 0, { value: `${master.tracks.length - missing.length} / ${master.tracks.length}`, detail: missing.length ? 'Missing on ' + missing.map((t) => `track ${t.number}`).join(', ') : undefined });
    }
    if (md.isrc !== 'off' || profile.ddpStructure) {
      const invalid = master.tracks.filter((t) => t.isrc && !isrcValid(t.isrc));
      if (isrcs.some(Boolean)) {
        add(C, 'ISRC codes are well-formed', 'mandatory', invalid.length === 0, { detail: invalid.length ? invalid.map((t) => `track ${t.number}: "${t.isrc}"`).join(', ') : undefined });
        const seen = new Map<string, number>(); const dup: string[] = [];
        isrcs.forEach((c, i) => { if (!c) return; if (seen.has(c)) dup.push(`${tname(seen.get(c)!)} / ${tname(i)}`); else seen.set(c, i); });
        add(C, 'ISRC codes are unique', 'recommended', dup.length === 0, { detail: dup.length ? 'Duplicated: ' + dup.join(', ') : undefined });
      }
    }
    if (md.upc !== 'off') add(C, 'UPC / EAN present', md.upc, !!master.album.upc, { value: master.album.upc });
    if ((md.upc !== 'off' || profile.ddpStructure) && master.album.upc) {
      add(C, 'UPC / EAN check digit', 'mandatory', eanValid(master.album.upc), { value: master.album.upc });
      const d = master.ddp;
      if (d) {
        const norm = (s?: string) => s?.replace(/\D/g, '').padStart(13, '0');
        const all = [d.ddpidUpc, d.pqUpc, d.cdTextUpc].filter(Boolean).map(norm);
        if (all.length > 1) add(C, 'UPC / EAN is consistent across DDPID, PQ and CD-Text', 'recommended', new Set(all).size === 1, { detail: new Set(all).size > 1 ? `DDPID: ${d.ddpidUpc ?? '—'}, PQ: ${d.pqUpc ?? '—'}, CD-Text: ${d.cdTextUpc ?? '—'}` : undefined });
      }
    }
    if (master.kind === 'ddp') {
      if (md.cdText !== 'off') add(C, 'CD-Text present', md.cdText, !!master.ddp?.hasCdText);
      if (md.titles !== 'off' && master.ddp?.hasCdText) {
        const missing = master.tracks.filter((t) => !t.title);
        add(C, 'CD-Text album title and performer', md.titles, !!master.album.title && !!master.album.performer, { value: master.album.title });
        add(C, 'CD-Text title on every track', md.titles, missing.length === 0, { detail: missing.length ? 'Missing on ' + missing.map((t) => `track ${t.number}`).join(', ') : undefined });
      }
    }
  }

  // ------------------------------------------------------------ measurements
  const album = a ? measure(a, 0, a.frames) : undefined;
  const tracks = master.tracks.map((t) => (a ? measure(a, t.index1, t.end) : undefined));

  if (profile.audioIntegrity) {
    const C = 'Audio integrity';
    if (!a || !album) add(C, 'Clipping and signal checks', 'recommended', 'unverifiable', { detail: 'Analysis pending.' });
    else {
      const first = a.clips.slice(0, 4).map((c) => msf(c.frame + (master.ddp ? master.ddp.imageStartSector * 588 : 0), sr)).join(', ');
      add(C, 'No clipping (3 or more consecutive full-scale samples)', 'recommended', a.clipCount === 0, { value: `${a.clipCount} event${a.clipCount === 1 ? '' : 's'}`, detail: a.clipCount ? `First at ${first}${a.clipCount > 4 ? ', …' : ''}` : undefined });
      const dc = Math.max(Math.abs(a.dc[0]), Math.abs(a.dc[1]));
      add(C, 'DC offset', 'recommended', dc < 0.001, { value: `${fmtDb(dB(dc))} dBFS`, expected: '< -60 dBFS' });
      add(C, 'Programme is not silent', 'mandatory', album.samplePeak > -90, { value: `${fmtDb(album.samplePeak)} dBFS peak` });
      const silent = master.tracks.filter((_, i) => tracks[i] && tracks[i]!.samplePeak < -90);
      if (master.tracks.length > 1) add(C, 'No silent tracks', 'recommended', silent.length === 0, { detail: silent.length ? 'Silent: ' + silent.map((t) => `track ${t.number}`).join(', ') : undefined });
      const noisy = master.tracks.filter((t) => {
        if (t.index0 === undefined || t.index1 - t.index0 < a.hop * 2) return false;
        for (let i = Math.ceil(t.index0 / a.hop); i < Math.floor(t.index1 / a.hop); i++) if (a.subPeak[i] > 0.001) return true;
        return false;
      });
      if (noisy.length) add(C, 'Audio in pauses (INDEX 00)', 'info', 'info', { detail: 'Audio is present in the pause before ' + noisy.map((t) => `track ${t.number}`).join(', ') + ' (normal for live or segued material).' });
    }
  }

  if (profile.rules.length || profile.normalization) {
    const C = 'Loudness and peaks';
    for (const r of profile.rules) {
      const label = `${METRICS[r.metric].label} (${r.scope === 'album' ? 'whole programme' : 'each track'})`;
      const needsLoud = r.metric !== 'samplePeak' && r.metric !== 'clipEvents';
      if (!a || !album) { add(C, label, r.severity, 'unverifiable', { expected: rangeText(r), detail: 'Analysis pending.' }); continue; }
      if (needsLoud && !a.loudness) { add(C, label, r.severity, 'unverifiable', { expected: rangeText(r), detail: metering ? 'Analysis pending.' : 'Metering is switched off.' }); continue; }
      const ok = (v: number) => (r.min === undefined || v >= r.min) && (r.max === undefined || v <= r.max);
      if (r.scope === 'album') {
        const v = metricValue(album, r.metric);
        add(C, label, r.severity, ok(v), { value: fmtMetric(r.metric, v), expected: rangeText(r) });
      } else {
        const bad: string[] = []; let worst = -Infinity, best = Infinity;
        tracks.forEach((m, i) => {
          const v = metricValue(m!, r.metric);
          worst = Math.max(worst, v); best = Math.min(best, v);
          if (!ok(v)) bad.push(`${tname(i)}: ${fmtMetric(r.metric, v)}`);
        });
        const value = tracks.length === 1 || worst === best ? fmtMetric(r.metric, worst) : `${fmtMetric(r.metric, best)} … ${fmtMetric(r.metric, worst)}`;
        add(C, label, r.severity, bad.length === 0, { value, expected: rangeText(r), detail: bad.length ? bad.join(' · ') : undefined });
      }
    }
    if (profile.normalization) {
      if (!a?.loudness || !album) add(C, 'Streaming loudness normalisation', 'info', 'unverifiable', { detail: metering ? 'Analysis pending.' : 'Metering is switched off.' });
      else for (const n of profile.normalization) {
        const gain = n.target - album.integrated;
        const applied = n.downOnly ? Math.min(0, gain) : gain;
        const limited = applied > 0 && album.truePeak + applied > -1;
        add(C, `${n.name} (${n.target} LUFS)`, 'info', 'info', {
          value: `${fmtDb(applied)} dB`,
          detail: Math.abs(applied) < 0.05 ? 'Plays at its mastered level.'
            : applied < 0 ? `Turned down by ${Math.abs(applied).toFixed(1)} dB when normalisation is on.`
            : `Turned up by ${applied.toFixed(1)} dB${limited ? ', limited by available peak headroom' : ''}.`,
        });
      }
    }
  }

  const counts = { pass: 0, fail: 0, warn: 0, info: 0, unverifiable: 0 };
  for (const r of results) counts[r.status]++;
  return {
    profile, results, unverifiable: profile.unverifiable, album, tracks, counts,
    verdict: counts.fail ? 'fail' : counts.warn ? 'warn' : 'pass',
  };
}
