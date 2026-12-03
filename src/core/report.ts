// PDF QC report.
import type { Master } from './types';
import type { QcReport, QcResult } from './qc';
import logoUrl from '../assets/logo-black.png';
import { clock, fmtDb, fmtRate, isrcPretty, msf, trackLength } from './util';

/** jsPDF core fonts are Latin-1 only. */
const clean = (s: string) =>
  s.replace(/≤/g, '<=').replace(/≥/g, '>=').replace(/…/g, '...').replace(/[–—−]/g, '-').replace(/∞/g, 'inf')
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/×/g, 'x').replace(/[^\x09\x0a\x20-\x7e\xa0-\xff]/g, '?');

export async function buildReport(master: Master, rep: QcReport, appVersion: string): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = 210, H = 297, M = 16, CW = W - 2 * M;
  let y = M;
  const sr = master.source.sampleRate;
  const abs = master.ddp ? master.ddp.imageStartSector * 588 : 0;
  const ink: [number, number, number] = [24, 26, 30], grey: [number, number, number] = [110, 116, 124];
  const tones: Record<string, [number, number, number]> = { pass: [34, 139, 84], fail: [200, 48, 44], warn: [196, 128, 16], info: [70, 110, 170], unverifiable: [120, 120, 128] };
  const font = (size: number, style: 'normal' | 'bold' = 'normal', color = ink) => { doc.setFont('helvetica', style); doc.setFontSize(size); doc.setTextColor(...color); };
  const need = (h: number) => { if (y + h > H - 18) { doc.addPage(); y = M; } };
  const text = (s: string, x: number, yy: number, opt?: { align?: 'right' | 'left'; maxWidth?: number }) => doc.text(clean(s), x, yy, opt);
  const heading = (s: string) => {
    need(16); y += 4; font(11, 'bold'); text(s, M, y); y += 2;
    doc.setDrawColor(200, 204, 210); doc.setLineWidth(0.2); doc.line(M, y, W - M, y); y += 5;
  };
  const kv = (rows: [string, string][]) => {
    for (const [k, v] of rows) {
      const lines = doc.splitTextToSize(clean(v || '-'), CW - 46) as string[];
      need(lines.length * 4.4 + 1);
      font(8.5, 'normal', grey); text(k, M, y);
      font(8.5); doc.text(lines, M + 46, y);
      y += lines.length * 4.4;
    }
  };

  // Logo (top right)
  try {
    const buf = new Uint8Array(await (await fetch(logoUrl)).arrayBuffer());
    doc.addImage(buf, 'PNG', W - M - 24, M + 4, 24, 23.2);
  } catch { /* report works without the logo */ }

  // Header
  font(8, 'bold', grey); text('DDP POCKET  ·  MASTER QC REPORT', M, y);
  font(8, 'normal', grey); text(new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC', W - M, y, { align: 'right' });
  y += 9;
  font(18, 'bold'); text(master.album.title || master.name, M, y, { maxWidth: CW - 30 }); y += 6;
  if (master.album.performer) { font(11, 'normal', grey); text(master.album.performer, M, y); y += 6; }
  y = Math.max(y + 2, M + 31);

  // Verdict
  const v = rep.verdict;
  const vText = v === 'pass' ? 'PASS' : v === 'warn' ? 'PASS WITH WARNINGS' : 'FAIL';
  doc.setFillColor(...tones[v === 'pass' ? 'pass' : v]);
  doc.roundedRect(M, y, CW, 14, 1.5, 1.5, 'F');
  font(13, 'bold', [255, 255, 255]); text(vText, M + 5, y + 9);
  font(9, 'normal', [255, 255, 255]);
  text(`Profile: ${rep.profile.name}   ·   ${rep.counts.fail} failed   ·   ${rep.counts.warn} warnings   ·   ${rep.counts.pass} passed`, W - M - 5, y + 9, { align: 'right' });
  y += 20;

  heading('Master');
  const s = master.source;
  kv([
    ['Type', master.kind === 'ddp' ? `DDP fileset (${master.ddp!.level || 'unknown level'})` : `${master.file!.container} · ${master.file!.codec}`],
    ['Audio', `${fmtRate(s.sampleRate)} · ${s.bitDepth}-bit${s.isFloat ? ' float' : ''} · stereo`],
    ['Duration', `${clock(s.frames / sr)}  (${master.tracks.length} track${master.tracks.length === 1 ? '' : 's'})`],
    ['UPC / EAN', master.album.upc ?? '-'],
    ...(master.ddp?.masterId ? [['Master ID', master.ddp.masterId] as [string, string]] : []),
  ]);

  if (rep.album) {
    heading('Programme measurements');
    const a = rep.album, loud = !Number.isNaN(a.truePeak);
    kv([
      ['Integrated loudness', loud ? `${fmtDb(a.integrated)} LUFS` : 'not measured (metering off)'],
      ['Loudness range', loud ? `${a.lra.toFixed(1)} LU` : '-'],
      ['Max momentary / short-term', loud ? `${fmtDb(a.maxMomentary)} LUFS / ${fmtDb(a.maxShortTerm)} LUFS` : '-'],
      ['Maximum true peak', loud ? `${fmtDb(a.truePeak, 2)} dBTP at ${msf(a.truePeakFrame + abs, sr)}` : '-'],
      ['Maximum sample peak', `${fmtDb(a.samplePeak, 2)} dBFS at ${msf(a.samplePeakFrame + abs, sr)}`],
      ['Clipping events', String(a.clipEvents)],
    ]);
  }

  // Track table
  heading('Tracks');
  const cols: [string, number, 'left' | 'right'][] = [['#', 0, 'left'], ['Title', 8, 'left'], ['Start', 82, 'left'], ['Length', 100, 'left'], ['ISRC', 116, 'left'], ['LUFS-I', 152, 'right'], ['LRA', 163, 'right'], ['dBTP', 178, 'right']];
  const rowAt = (cells: string[], bold = false) => {
    need(5.2);
    font(7.8, bold ? 'bold' : 'normal', bold ? grey : ink);
    cells.forEach((c, i) => {
      const [, x, al] = cols[i];
      let t = clean(c);
      if (i === 1) while (doc.getTextWidth(t) > 70 && t.length > 4) t = t.slice(0, -2);
      text(t, M + x + (al === 'right' ? 0 : 0), y, { align: al });
    });
    y += 4.8;
  };
  rowAt(cols.map((c) => c[0]), true);
  master.tracks.forEach((t, i) => {
    const m = rep.tracks[i];
    const loud = m && !Number.isNaN(m.truePeak);
    rowAt([
      String(t.number).padStart(2, '0'), t.title || `Track ${t.number}`, msf(t.index1 + abs, sr), clock(trackLength(master.tracks, i) / sr),
      t.isrc ? isrcPretty(t.isrc) : '-', loud ? fmtDb(m.integrated) : '-', loud ? m.lra.toFixed(1) : '-', loud ? fmtDb(m.truePeak, 2) : '-',
    ]);
  });

  // Results
  const section = (title: string, rows: QcResult[], empty?: string) => {
    if (!rows.length && !empty) return;
    heading(title);
    if (!rows.length) { font(8.5, 'normal', grey); text(empty!, M, y); y += 5; return; }
    for (const r of rows) {
      const label = `${r.label}`;
      const right = [r.value, r.expected ? `(required: ${r.expected})` : ''].filter(Boolean).join('  ');
      const detail = r.detail ? (doc.splitTextToSize(clean(r.detail), CW - 26) as string[]) : [];
      need(5 + detail.length * 4);
      font(7, 'bold', tones[r.status]); text(r.status === 'unverifiable' ? 'N/V' : r.status.toUpperCase(), M, y);
      font(8.5); text(label, M + 14, y, { maxWidth: 104 });
      font(8, 'normal', grey); text(right, W - M, y, { align: 'right' });
      y += 4.6;
      if (detail.length) { font(7.8, 'normal', grey); doc.text(detail, M + 14, y); y += detail.length * 3.9 + 0.8; }
    }
  };
  const res = rep.results;
  section('Mandatory requirements', res.filter((r) => r.severity === 'mandatory' && r.status !== 'unverifiable'), 'This profile defines no mandatory requirement applicable to this master.');
  section('Recommendations', res.filter((r) => r.severity === 'recommended' && r.status !== 'unverifiable'));
  section('Information', res.filter((r) => r.severity === 'info' && r.status !== 'unverifiable'));
  const nv = res.filter((r) => r.status === 'unverifiable');
  heading('Not verifiable');
  font(8, 'normal', grey);
  const intro = doc.splitTextToSize('The following criteria could not be verified by this software and must be checked by other means.', CW) as string[];
  doc.text(intro, M, y); y += intro.length * 4 + 2;
  for (const r of nv) {
    const lines = doc.splitTextToSize(clean(`${r.label}${r.detail ? ' - ' + r.detail : ''}`), CW - 6) as string[];
    need(lines.length * 4.2); font(8.5); text('-', M, y); doc.text(lines, M + 5, y); y += lines.length * 4.2 + 0.6;
  }
  for (const u of rep.unverifiable) {
    const lines = doc.splitTextToSize(clean(u), CW - 6) as string[];
    need(lines.length * 4.2); font(8.5); text('-', M, y); doc.text(lines, M + 5, y); y += lines.length * 4.2 + 0.6;
  }

  heading('Method');
  font(7.8, 'normal', grey);
  const method = doc.splitTextToSize(clean(
    'Loudness: ITU-R BS.1770-4 K-weighting with EBU R128 gating (absolute -70 LUFS, relative -10 LU). Loudness range: EBU Tech 3342. ' +
    `True peak: ${master.analysis?.oversampling ?? 4}x oversampled inter-sample estimate. Clipping: 3 or more consecutive full-scale samples on one channel. ` +
    'Per-track values are measured from INDEX 01 to the next INDEX 01. Times are absolute disc times (MM:SS:FF). ' +
    'This report is a technical aid and does not replace the acceptance checks of a replication plant, broadcaster or distributor.'), CW) as string[];
  need(method.length * 3.8); doc.text(method, M, y);

  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p); font(7, 'normal', grey);
    text(`DDP Pocket ${appVersion}`, M, H - 9); text(`Page ${p} / ${pages}`, W - M, H - 9, { align: 'right' });
  }
  return doc.output('blob');
}
