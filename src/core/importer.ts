// Import pipeline: ZIP archives, DDP folders and loose audio files.
import { Unzip, UnzipInflate } from 'fflate';
import { findDdpDir, parseDdp, ddpFileBlobs, type NamedBlob } from './ddp';
import { AUDIO_EXT, parseAudioFile } from './formats/audiofile';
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
      if (final) out.push({ name: file.name, blob: new Blob(blobs) });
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

async function importGroup(label: string, files: NamedBlob[], res: ImportResult, progress: Progress, archive?: NamedBlob) {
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
  for (const f of audio.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
    try {
      progress(`Reading ${base(f.name)}`);
      const m = await parseAudioFile(base(f.name), f.blob, (p) => progress(`Decoding ${base(f.name)}`, p));
      res.masters.push(m);
      res.origins.set(m.id, [audio.length === 1 && archive ? archive : { name: base(f.name), blob: f.blob }]);
    } catch (e) {
      res.errors.push(`${base(f.name)}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

export async function importFiles(files: NamedBlob[], progress: Progress = () => {}): Promise<ImportResult> {
  const res: ImportResult = { masters: [], ddpFiles: new Map(), origins: new Map(), errors: [] };
  const loose: NamedBlob[] = [];
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      try { await importGroup(base(f.name), await unzip(base(f.name), f.blob, progress), res, progress, f); }
      catch (e) { res.errors.push(e instanceof Error ? e.message : String(e)); }
    } else loose.push(f);
  }
  if (loose.length) {
    try { await importGroup(loose.length === 1 ? base(loose[0].name) : 'Selected files', loose, res, progress); }
    catch (e) { res.errors.push(e instanceof Error ? e.message : String(e)); }
  }
  return res;
}
