// Import pipeline: ZIP archives, DDP folders and loose audio files.
import { Unzip, UnzipInflate } from 'fflate';
import { findDdpDir, parseDdp, ddpFileBlobs, type NamedBlob } from './ddp';
import { AUDIO_EXT, parseAudioFile, repairText } from './formats/audiofile';
import type { Master } from './types';

export interface ImportResult {
  masters: Master[];
  /** For DDP masters: every file of the set, for checksum verification. */
  ddpFiles: Map<string, Map<string, Blob>>;
  /** The files each master was imported from (for sharing). */
  origins: Map<string, NamedBlob[]>;
  errors: string[];
}
export type Progress = (label: string, fraction?: number) => void;

async function unzip(name: string, blob: Blob, progress: Progress): Promise<NamedBlob[]> {
  const out: NamedBlob[] = [];
  let failure: unknown = null;
  const unz = new Unzip();
  unz.register(UnzipInflate);
  unz.onfile = (file) => {
    if (file.name.endsWith('/') || file.name.includes('__MACOSX/')) return;
    const blobs: Blob[] = [];
    let pending: Uint8Array[] = [], bytes = 0;
    file.ondata = (err, chunk, final) => {
      if (err) { failure = err; return; }
      if (chunk?.length) { pending.push(chunk.slice()); bytes += chunk.length; }
      if (bytes > 16 << 20 || final) { blobs.push(new Blob(pending as BlobPart[])); pending = []; bytes = 0; }
      if (final) out.push({ name: repairText(file.name), blob: new Blob(blobs) });
    };
    file.start();
  };
  const step = 4 << 20;
  for (let o = 0; o < blob.size; o += step) {
    const chunk = new Uint8Array(await blob.slice(o, o + step).arrayBuffer());
    unz.push(chunk, o + step >= blob.size);
    if (failure) break;
    progress(`Extracting ${name}`, Math.min(1, (o + step) / blob.size));
  }
  if (failure) throw new Error(`Could not read ${name}: ${failure instanceof Error ? failure.message : String(failure)}`);
  if (!out.length) throw new Error(`${name} is empty or not a valid ZIP archive.`);
  return out;
}

const base = (p: string) => p.replace(/\\/g, '/').split('/').pop()!;

/** Several audio files of the same format, joined into one album: one track per file, in name order. */
function buildAlbum(label: string, parts: { m: Master; f: NamedBlob }[]): Master {
  const names = parts.map((p) => base(p.f.name).replace(/\.[^.]+$/, ''));
  // "01 Title", "02 - Title"… : the running number is dropped only when every file carries one and they count
  // up from 0 or 1 without a gap. Anything else ("1979", "99 Luftballons") is part of the title and is kept.
  const nums = names.map((n) => /^(\d{1,3})[\s._-]+(?=\S)/.exec(n));
  const numbered = nums.every(Boolean) && +nums[0]![1] <= 1 && nums.every((m, i) => +m![1] === +nums[0]![1] + i);
  const shared = (key: string) => { const v = parts[0].m.file?.tags[key]; return v && parts.every((p) => p.m.file?.tags[key] === v) ? v : undefined; };
  const dirs = parts.map((p) => p.f.name.replace(/\\/g, '/').split('/').slice(0, -1).join('/'));
  const dir = dirs.every((d) => d === dirs[0]) ? dirs[0].split('/').pop() ?? '' : '';
  const name = shared('album') || dir || (/\.zip$/i.test(label) ? label.replace(/\.zip$/i, '') : 'Untitled album');
  const first = parts[0].m.source;
  let pos = 0;
  const tracks = parts.map(({ m }, i) => {
    const t = m.tracks[0], start = pos;
    pos += m.source.frames;
    return {
      ...t, number: i + 1, index1: start, end: pos, indexes: [{ index: 1, frame: start }],
      title: m.file?.tags.title || (numbered ? names[i].slice(nums[i]![0].length) : names[i]),
    };
  });
  const containers = [...new Set(parts.map((p) => p.m.file?.container ?? 'Audio'))];
  return {
    id: crypto.randomUUID(), name, kind: 'file',
    source: { ...first, segments: parts.flatMap((p) => p.m.source.segments), frames: pos, bitDepth: Math.max(...parts.map((p) => p.m.source.bitDepth)) },
    tracks,
    album: { title: name, performer: shared('artist'), upc: shared('upc'), genre: shared('genre') },
    file: { container: containers.join(' / '), codec: parts[0].m.file?.codec ?? 'Linear PCM', size: parts.reduce((n, p) => n + p.f.blob.size, 0), tags: {} },
  };
}

async function importGroup(label: string, files: NamedBlob[], res: ImportResult, progress: Progress, archive?: NamedBlob, album = true) {
  if (findDdpDir(files) !== null) {
    progress(`Reading DDP ${label}`);
    const dir = findDdpDir(files)!;
    const m = await parseDdp(files, base(dir) || label.replace(/\.zip$/i, ''));
    res.masters.push(m);
    res.ddpFiles.set(m.id, ddpFileBlobs(files));
    res.origins.set(m.id, archive ? [archive] : [...ddpFileBlobs(files)].map(([name, blob]) => ({ name, blob })));
    return;
  }
  const audio = files.filter((f) => AUDIO_EXT.test(f.name) && !base(f.name).startsWith('._'));
  if (!audio.length) {
    res.errors.push(`${label}: no DDP fileset (DDPMS) or supported audio file found.`);
    return;
  }
  const parts: { m: Master; f: NamedBlob }[] = [];
  for (const f of audio.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
    try {
      progress(`Reading ${base(f.name)}`);
      parts.push({ m: await parseAudioFile(base(f.name), f.blob, (p) => progress(`Decoding ${base(f.name)}`, p)), f });
    } catch (e) {
      res.errors.push(`${base(f.name)}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const s0 = parts[0]?.m.source;
  const same = parts.every((p) => p.m.source.sampleRate === s0.sampleRate && p.m.source.format === s0.format && p.m.source.channels === s0.channels);
  if (album && parts.length > 1 && same) {
    const m = buildAlbum(label, parts);
    res.masters.push(m);
    res.origins.set(m.id, archive ? [archive] : parts.map((p) => ({ name: base(p.f.name), blob: p.f.blob })));
    return;
  }
  if (album && parts.length > 1) res.errors.push('These files do not all have the same sample rate and bit depth, so they were opened one by one instead of as a single album.');
  for (const { m, f } of parts) {
    res.masters.push(m);
    res.origins.set(m.id, [parts.length === 1 && archive ? archive : { name: base(f.name), blob: f.blob }]);
  }
}

/** `album`: join several audio files of the same format into one album (one track per file). */
export async function importFiles(files: NamedBlob[], progress: Progress = () => {}, album = true): Promise<ImportResult> {
  const res: ImportResult = { masters: [], ddpFiles: new Map(), origins: new Map(), errors: [] };
  const loose: NamedBlob[] = [];
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      try { await importGroup(base(f.name), await unzip(base(f.name), f.blob, progress), res, progress, f, album); }
      catch (e) { res.errors.push(e instanceof Error ? e.message : String(e)); }
    } else loose.push(f);
  }
  if (loose.length) {
    try { await importGroup(loose.length === 1 ? base(loose[0].name) : 'Selected files', loose, res, progress, undefined, album); }
    catch (e) { res.errors.push(e instanceof Error ? e.message : String(e)); }
  }
  return res;
}
