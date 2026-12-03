// Streamable shares. When a producer shares a master, the files are uploaded as
import { repairText } from './formats/audiofile';
// one plain bundle together with a manifest holding everything already computed
// on the producer's device (tracks, metadata, checksums, waveform, loudness).
// The artist's player then opens instantly and streams the audio by byte range,
// instead of downloading and re-analysing the whole master.
import type { Analysis } from './analysis';
import type { BlobLike } from './source';
import type { Master } from './types';

const BLOCK = 1024 * 1024;

/** A remote file read through HTTP range requests, with a small block cache. */
export class RemoteBlob implements BlobLike {
  private cache: Map<number, Promise<ArrayBuffer>>;
  constructor(private url: string, private start: number, readonly size: number, private total: number, cache?: Map<number, Promise<ArrayBuffer>>) {
    this.cache = cache ?? new Map();
  }
  slice(a: number, b: number): RemoteBlob {
    const s = Math.max(0, Math.min(this.size, a)), e = Math.max(s, Math.min(this.size, b));
    return new RemoteBlob(this.url, this.start + s, e - s, this.total, this.cache);
  }
  private block(i: number): Promise<ArrayBuffer> {
    let p = this.cache.get(i);
    if (!p) {
      const from = i * BLOCK, to = Math.min(this.total, from + BLOCK) - 1;
      p = (async () => {
        for (let attempt = 0; ; attempt++) {
          try {
            const res = await fetch(this.url, { headers: { Range: `bytes=${from}-${to}` } });
            if (res.status === 404) throw Object.assign(new Error('This master is no longer available.'), { fatal: true });
            if (!res.ok) throw new Error(`server answered ${res.status}`);
            const buf = await res.arrayBuffer();
            // A server that ignores Range sends the whole file: cut the block out of it.
            return res.status === 206 ? buf : buf.slice(from, to + 1);
          } catch (e) {
            if ((e as { fatal?: boolean }).fatal || attempt >= 4) throw e;
            await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
          }
        }
      })();
      p.catch(() => this.cache.delete(i));
      this.cache.set(i, p);
      // Keep memory bounded: drop the oldest blocks.
      if (this.cache.size > 96) this.cache.delete(this.cache.keys().next().value!);
    }
    return p;
  }
  async arrayBuffer(): Promise<ArrayBuffer> {
    if (this.size === 0) return new ArrayBuffer(0);
    const first = Math.floor(this.start / BLOCK), last = Math.floor((this.start + this.size - 1) / BLOCK);
    const blocks = await Promise.all(Array.from({ length: last - first + 1 }, (_, k) => this.block(first + k)));
    if (first + 1 < Math.ceil(this.total / BLOCK)) void this.block(last + 1).catch(() => {}); // read ahead
    const out = new Uint8Array(this.size);
    let o = 0;
    blocks.forEach((b, k) => {
      const base = (first + k) * BLOCK, a = Math.max(this.start, base) - base, e = Math.min(this.start + this.size, base + b.byteLength) - base;
      if (e > a) { out.set(new Uint8Array(b, a, e - a), o); o += e - a; }
    });
    return out.buffer;
  }
}

interface ArrayRef { off: number; len: number; type: 'f32' | 'i16' }
interface ManifestJson {
  v: 1;
  master: Omit<Master, 'source' | 'analysis' | 'id'> & { source: Omit<Master['source'], 'segments'> & { segments: { offset: number; bytes: number }[] } };
  files: { name: string; offset: number; size: number }[];
  analysis: Omit<Analysis, 'energy' | 'subPeak' | 'wave'> & { energy: ArrayRef; subPeak: ArrayRef; wave: { bucket: number; minL: ArrayRef; maxL: ArrayRef; minR: ArrayRef; maxR: ArrayRef } };
}

/** Lay the master's files out as one bundle and describe it. */
export function buildBundle(master: Master, files: { name: string; blob: Blob }[]): { bundle: Blob; manifest: Blob } {
  const a = master.analysis;
  if (!a) throw new Error('The analysis of this master is not finished yet.');
  const layout: { name: string; blob: Blob; offset: number }[] = [];
  let pos = 0;
  const add = (name: string, blob: Blob) => { layout.push({ name, blob, offset: pos }); pos += blob.size; };
  for (const f of files) add(f.name, f.blob);
  // Audio that is not one of the listed files (e.g. decoded FLAC) joins the bundle too.
  for (const s of master.source.segments) if (!layout.some((l) => l.blob === s.blob)) add('audio.pcm', s.blob as Blob);
  const segments = master.source.segments.map((s) => ({ offset: layout.find((l) => l.blob === s.blob)!.offset + s.offset, bytes: s.bytes }));

  const parts: BlobPart[] = [];
  let off = 0;
  const ref = (arr: Float32Array | Int16Array): ArrayRef => {
    const r: ArrayRef = { off, len: arr.length, type: arr instanceof Float32Array ? 'f32' : 'i16' };
    parts.push(arr as unknown as BlobPart); off += arr.byteLength;
    return r;
  };
  const { energy, subPeak, wave, ...scalars } = a;
  const { source, analysis: _a, id: _id, analysisProgress: _p, analysisError: _e, ...rest } = master;
  const { segments: _s, ...src } = source;
  const json: ManifestJson = {
    v: 1,
    master: { ...rest, source: { ...src, segments } },
    files: layout.map((l) => ({ name: l.name, offset: l.offset, size: l.blob.size })),
    analysis: { ...scalars, energy: ref(energy), subPeak: ref(subPeak), wave: { bucket: wave.bucket, minL: ref(wave.minL), maxL: ref(wave.maxL), minR: ref(wave.minR), maxR: ref(wave.maxR) } },
  };
  const head = new TextEncoder().encode(JSON.stringify(json));
  const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, head.length, true);
  return { bundle: new Blob(layout.map((l) => l.blob)), manifest: new Blob([len, head, ...parts]) };
}

/** Rebuild a ready-to-play master from a manifest and the bundle (remote or local). */
export async function openBundle(manifest: Blob, bundle: BlobLike): Promise<Master> {
  const buf = await manifest.arrayBuffer();
  const n = new DataView(buf).getUint32(0, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))) as ManifestJson;
  if (json.v !== 1) throw new Error('This share was made with a newer version of DDP Pocket. Reload the page.');
  const base = 4 + n;
  const arr = <T extends Float32Array | Int16Array>(r: ArrayRef): T => {
    const bytes = r.len * (r.type === 'f32' ? 4 : 2), s = buf.slice(base + r.off, base + r.off + bytes);
    return (r.type === 'f32' ? new Float32Array(s) : new Int16Array(s)) as T;
  };
  const a = json.analysis;
  const analysis: Analysis = {
    ...a, energy: arr<Float32Array>(a.energy), subPeak: arr<Float32Array>(a.subPeak),
    wave: { bucket: a.wave.bucket, minL: arr<Int16Array>(a.wave.minL), maxL: arr<Int16Array>(a.wave.maxL), minR: arr<Int16Array>(a.wave.minR), maxR: arr<Int16Array>(a.wave.maxR) },
  };
  const m = json.master;
  // Audio-file albums shared before tags were read as UTF-8 carry "MÃ©diÃ©vales"-style titles: put the accents back.
  if (m.kind === 'file') {
    m.name = repairText(m.name);
    m.album = { ...m.album, title: m.album.title && repairText(m.album.title), performer: m.album.performer && repairText(m.album.performer) };
    m.tracks = m.tracks.map((t) => ({ ...t, title: t.title && repairText(t.title), performer: t.performer && repairText(t.performer) }));
  }
  return {
    ...m, id: crypto.randomUUID(), analysis,
    source: { ...m.source, segments: m.source.segments.map((s) => ({ blob: bundle.slice(s.offset, s.offset + s.bytes), offset: 0, bytes: s.bytes })) },
  };
}
