// DDP 2.00 fileset parser: DDPID, DDPMS (map stream), PQ descriptor, CD-Text.
import type { AlbumInfo, DdpFileEntry, DdpInfo, Master, PqEntry, Track } from './types';
import type { Segment } from './source';
import { parseCdText, type CdTextResult } from './cdtext';

export const SECTOR_BYTES = 2352;
export const SECTOR_FRAMES = 588;

export interface NamedBlob { name: string; blob: Blob }

const latin1 = (u8: Uint8Array, a: number, n: number): string => {
  let s = '';
  for (let i = a; i < a + n && i < u8.length; i++) s += String.fromCharCode(u8[i]);
  return s;
};
const num = (s: string): number | undefined => {
  const t = s.trim();
  return /^\d+$/.test(t) ? parseInt(t, 10) : undefined;
};

export interface MapEntry {
  dst: string; dsp?: number; dsl?: number; dss?: number; sub: string; cdm: string;
  ssm: string; pre1?: number; pre2?: number; pst?: number; trk: string; idx: string;
  isrc: string; dsi: string;
}

export function parseDdpms(u8: Uint8Array): MapEntry[] {
  const out: MapEntry[] = [];
  for (let o = 0; o + 128 <= u8.length; o += 128) {
    if (latin1(u8, o, 4) !== 'VVVM') continue;
    const f = (a: number, n: number) => latin1(u8, o + a, n);
    out.push({
      dst: f(4, 2), dsp: num(f(6, 8)), dsl: num(f(14, 8)), dss: num(f(22, 8)),
      sub: f(30, 8).trim(), cdm: f(38, 2).trim(), ssm: f(40, 1), pre1: num(f(42, 4)),
      pre2: num(f(46, 4)), pst: num(f(50, 4)), trk: f(55, 2).trim(), idx: f(57, 2).trim(),
      isrc: f(59, 12).trim(), dsi: f(74, 17).trim(),
    });
  }
  return out;
}

export function parsePq(u8: Uint8Array): PqEntry[] {
  const out: PqEntry[] = [];
  for (let o = 0; o + 64 <= u8.length; o += 64) {
    if (latin1(u8, o, 4) !== 'VVVS') continue;
    const f = (a: number, n: number) => latin1(u8, o + a, n);
    const h = num(f(8, 2)) ?? 0, m = num(f(10, 2)) ?? 0, s = num(f(12, 2)) ?? 0, fr = num(f(14, 2)) ?? 0;
    const cb1 = parseInt(f(16, 2).trim() || '0', 16) || 0;
    const isrc = f(20, 12).trim();
    const upc = f(32, 13).trim();
    out.push({
      track: f(4, 2).trim().toUpperCase(),
      index: num(f(6, 2)) ?? 0,
      sector: ((h * 60 + m) * 60 + s) * 75 + fr,
      control: cb1 >> 4,
      isrc: isrc || undefined,
      upc: /[1-9]/.test(upc) ? upc : undefined,
    });
  }
  return out;
}

const baseName = (p: string) => p.replace(/\\/g, '/').split('/').pop()!;
const dirName = (p: string) => { const s = p.replace(/\\/g, '/'); const i = s.lastIndexOf('/'); return i < 0 ? '' : s.slice(0, i); };

/** Does this set of files contain a DDP fileset? Returns the folder holding it. */
export function findDdpDir(files: NamedBlob[]): string | null {
  const ms = files.find((f) => baseName(f.name).toUpperCase() === 'DDPMS' && !f.name.includes('__MACOSX'));
  return ms ? dirName(ms.name) : null;
}

export async function parseDdp(all: NamedBlob[], displayName: string): Promise<Master> {
  const dir = findDdpDir(all);
  if (dir === null) throw new Error('No DDPMS file found: this is not a DDP fileset.');
  const files = all.filter((f) => dirName(f.name) === dir && !baseName(f.name).startsWith('._'));
  const byName = new Map(files.map((f) => [baseName(f.name).toUpperCase(), f]));
  const find = (n: string) => byName.get(n.toUpperCase());
  const bytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
  const problems: string[] = [];
  const roles = new Map<string, string>();

  // --- DDPID
  let level = '', ddpidUpc: string | undefined, masterId: string | undefined;
  const idFile = find('DDPID');
  if (idFile) {
    roles.set(idFile.name, 'DDP identifier');
    const id = await bytes(idFile.blob);
    level = latin1(id, 0, 8).trim();
    const upc = latin1(id, 8, 13).trim();
    if (/[1-9]/.test(upc)) ddpidUpc = upc;
    masterId = latin1(id, 38, 48).trim() || undefined;
    if (id.length !== 128) problems.push(`DDPID is ${id.length} bytes (expected 128).`);
  } else problems.push('DDPID file is missing.');

  // --- DDPMS
  const msFile = find('DDPMS')!;
  roles.set(msFile.name, 'Map stream');
  const msBytes = await bytes(msFile.blob);
  const map = parseDdpms(msBytes);
  if (msBytes.length % 128 !== 0) problems.push('DDPMS length is not a multiple of 128 bytes.');
  if (!map.length) problems.push('DDPMS contains no valid map packets.');

  const missing: string[] = [];
  const audioEntries = map.filter((e) => e.dst[0] === 'D');
  const isCdText = (e: MapEntry) => /CD.?TEXT/i.test(e.sub) || /CD.?TEXT/i.test(e.dsi);
  const pqEntry = map.find((e) => e.dst[0] !== 'D' && !isCdText(e) && (/PQ/i.test(e.sub) || /PQ/i.test(e.dsi)));
  const textEntry = map.find((e) => e.dst[0] !== 'D' && isCdText(e));

  // --- Audio image (one or several DA streams, concatenated in map order)
  const segments: Segment[] = [];
  let imageBytes = 0, declared = 0, remainder = 0;
  let audioFiles = audioEntries.map((e) => ({ e, f: find(e.dsi) }));
  if (!audioEntries.length) {
    const guess = files.find((f) => /\.(DAT|IMG|BIN|PCM)$/i.test(f.name) && !/CD.?TEXT/i.test(f.name));
    if (guess) {
      problems.push('DDPMS declares no audio stream; using ' + baseName(guess.name) + '.');
      audioFiles = [{ e: { dsi: baseName(guess.name) } as MapEntry, f: guess }];
    }
  }
  for (const { e, f } of audioFiles) {
    if (!f) { missing.push(e.dsi || '(unnamed audio stream)'); continue; }
    roles.set(f.name, 'Audio image (PCM 16-bit / 44.1 kHz)');
    remainder += f.blob.size % SECTOR_BYTES;
    const usable = f.blob.size - (f.blob.size % 4);
    segments.push({ blob: f.blob, offset: 0, bytes: usable });
    imageBytes += usable;
    if (e.dsl !== undefined) declared += e.dsl;
  }
  if (!segments.length) throw new Error('The DDP audio image is missing' + (missing.length ? ` (${missing.join(', ')})` : '') + '.');
  const imageSectors = Math.floor(imageBytes / SECTOR_BYTES);
  const frames = Math.floor(imageBytes / 4);

  // --- PQ descriptor
  let pq: PqEntry[] = [];
  const pqFile = (pqEntry && find(pqEntry.dsi)) || files.find((f) => /^(PQ.?DESCR|PQ|SUBCODE|SD)(\..*)?$/i.test(baseName(f.name)) && !roles.has(f.name));
  if (pqEntry && !find(pqEntry.dsi)) missing.push(pqEntry.dsi);
  if (pqFile) {
    roles.set(pqFile.name, 'PQ descriptor');
    pq = parsePq(await bytes(pqFile.blob));
    if (!pq.length) problems.push('PQ descriptor contains no valid packets.');
  }

  // --- CD-Text
  let cdText: CdTextResult | undefined;
  const textFile = (textEntry && find(textEntry.dsi)) || files.find((f) => /CD.?TEXT/i.test(baseName(f.name)) && !roles.has(f.name));
  if (textEntry && !find(textEntry.dsi)) missing.push(textEntry.dsi);
  if (textFile) {
    roles.set(textFile.name, 'CD-Text');
    cdText = parseCdText(await bytes(textFile.blob));
  }

  // --- Timeline mapping. The image normally starts at absolute 00:02:00
  // (the first 2-second lead-in pause is not stored); detect the other layout.
  const leadOut = pq.find((p) => p.track === 'AA');
  let imageStart = 150;
  if (leadOut) {
    if (leadOut.sector === imageSectors + 150) imageStart = 150;
    else if (leadOut.sector === imageSectors) imageStart = 0;
    else {
      const dss = audioEntries[0]?.dss;
      if (dss === 0 && leadOut.sector < imageSectors + 150) imageStart = 0;
      problems.push(`Lead-out position (${leadOut.sector} sectors) does not match the image length (${imageSectors} sectors).`);
    }
  }
  const toFrame = (sector: number) => Math.max(0, Math.min(frames, (sector - imageStart) * SECTOR_FRAMES));

  // --- Tracks
  const tracks: Track[] = [];
  const nums = [...new Set(pq.filter((p) => /^\d\d?$/.test(p.track) && +p.track > 0).map((p) => +p.track))].sort((a, b) => a - b);
  for (const n of nums) {
    const es = pq.filter((p) => +p.track === n && /^\d/.test(p.track)).sort((a, b) => a.index - b.index);
    const i0 = es.find((e) => e.index === 0);
    const i1 = es.find((e) => e.index === 1) ?? es.find((e) => e.index > 0) ?? es[0];
    const control = i1.control;
    const ct = cdText?.tracks.get(n);
    tracks.push({
      number: n,
      index0: i0 ? toFrame(i0.sector) : undefined,
      index1: toFrame(i1.sector),
      end: frames,
      pregapFrames: i0 ? Math.max(0, i1.sector - i0.sector) * SECTOR_FRAMES : 0,
      indexes: es.map((e) => ({ index: e.index, frame: toFrame(e.sector) })),
      isrc: es.map((e) => e.isrc).find(Boolean) ?? ct?.isrc,
      preEmphasis: (control & 1) !== 0,
      copyPermitted: (control & 2) !== 0,
      title: ct?.title, performer: ct?.performer, songwriter: ct?.songwriter,
      composer: ct?.composer, arranger: ct?.arranger, message: ct?.message,
    });
  }
  const endOfAudio = leadOut ? toFrame(leadOut.sector) : frames;
  tracks.forEach((t, i) => { t.end = i + 1 < tracks.length ? tracks[i + 1].index1 : endOfAudio; });
  if (!tracks.length) {
    problems.push(pqFile ? 'No tracks found in the PQ descriptor.' : 'PQ descriptor is missing: track positions are unknown.');
    tracks.push({ number: 1, index1: 0, end: frames, pregapFrames: 0, indexes: [{ index: 1, frame: 0 }], preEmphasis: false, copyPermitted: false });
  }

  const pqUpc = pq.map((p) => p.upc).find(Boolean);
  const album: AlbumInfo = {
    title: cdText?.album.title, performer: cdText?.album.performer, songwriter: cdText?.album.songwriter,
    composer: cdText?.album.composer, arranger: cdText?.album.arranger, message: cdText?.album.message,
    genre: cdText?.album.genre, discId: cdText?.album.discId,
    upc: ddpidUpc ?? pqUpc ?? cdText?.album.upc,
  };

  // --- Checksum sidecars (md5sum format)
  const checksums: DdpInfo['checksums'] = [];
  for (const f of files) {
    if (!/\.md5$|^MD5|CHECKSUM/i.test(baseName(f.name)) || f.blob.size > 65536 || roles.has(f.name)) continue;
    const text = latin1(await bytes(f.blob), 0, 65536);
    let found = false;
    for (const line of text.split(/\r?\n/)) {
      const m = /^([0-9a-fA-F]{32})\s+\*?(.+?)\s*$/.exec(line) ?? /^MD5\s*\((.+)\)\s*=\s*([0-9a-fA-F]{32})/.exec(line);
      if (!m) continue;
      const hash = m[1].length === 32 ? m[1] : m[2];
      const name = m[1].length === 32 ? m[2] : m[1];
      checksums.push({ file: baseName(name), expected: hash.toLowerCase() });
      found = true;
    }
    if (found) roles.set(f.name, 'Checksums (MD5)');
  }

  const fileList: DdpFileEntry[] = files.map((f) => ({ name: baseName(f.name), size: f.blob.size, role: roles.get(f.name) ?? 'Other' }));

  const ddp: DdpInfo = {
    level, ddpidUpc, masterId, pqUpc, cdTextUpc: cdText?.album.upc,
    imageSectors, declaredSectors: declared || undefined, leadOutSectors: leadOut?.sector,
    imageStartSector: imageStart, hasPq: pq.length > 0, hasCdText: !!cdText && cdText.packs > 0,
    cdTextCrcErrors: cdText?.crcErrors ?? 0, cdTextPacks: cdText?.packs ?? 0,
    cdTextLanguageBlocks: cdText?.languageBlocks ?? 0,
    files: fileList, missingFiles: missing, problems, pq, checksums, imageByteRemainder: remainder,
  };

  return {
    id: crypto.randomUUID(),
    name: album.title || displayName,
    kind: 'ddp',
    source: { segments, format: 's16le', channels: 2, sampleRate: 44100, frames, bitDepth: 16, isFloat: false },
    tracks, album, ddp,
  };
}

/** All files of the DDP set, for checksum verification. */
export function ddpFileBlobs(all: NamedBlob[]): Map<string, Blob> {
  const dir = findDdpDir(all);
  const m = new Map<string, Blob>();
  for (const f of all) if (dirName(f.name) === dir) m.set(baseName(f.name).toUpperCase(), f.blob);
  return m;
}
