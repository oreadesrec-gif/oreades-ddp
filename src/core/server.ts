// Client for the DDP Pocket server (public/api.php): producer access and share links.
import { Zip, ZipPassThrough } from 'fflate';
import type { NamedBlob } from './ddp';

/** A comment pinned on the timeline: position in seconds from the start of the master. */
export interface Note { t: number; text: string; /** Time the studio marked it as dealt with (0 or absent: not yet). */ done?: number }
/** Timeline comments received on one version of an album. */
export interface HistoryEntry { id: string; version: number; name: string; at: number; status: 'approved' | 'changes'; notes: Note[] }
export interface Feedback { status: 'approved' | 'changes'; name: string; message: string; at: number; notes?: Note[] }
export interface VersionRef { id: string; version: number; created: number }

export interface SharedMaster {
  /** Answers from the artist (producer list only). */
  feedback?: Feedback[];
  id: string; title: string; artist: string; name: string; size: number;
  kind: 'ddp' | 'file'; tracks: number; duration: number; created: number;
  /** Uploaded with a manifest: opens instantly and streams. */
  streamable?: boolean;
  /** Peak per slice of the album (0–255), to draw its disc. */
  ring?: number[];
  /** Time the album picture was set (0: none). */
  cover?: number;
  /** Versions of one album share a group; the artist's link always opens the latest. */
  group?: string; version?: number;
}

const API = new URL('api.php', document.baseURI).href;
const TOKEN_KEY = 'ddp-pocket-producer';
export const getToken = () => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } };
export const setToken = (t: string | null) => { try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ } };

export class ServerError extends Error { constructor(message: string, readonly status: number) { super(message); } }

async function call<T>(action: string, opts: { body?: unknown; raw?: Blob; query?: Record<string, string | number> } = {}): Promise<T> {
  const q = new URLSearchParams({ a: action, ...Object.fromEntries(Object.entries(opts.query ?? {}).map(([k, v]) => [k, String(v)])) });
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers['X-Producer-Token'] = token;
  let body: BodyInit | undefined;
  if (opts.raw) { body = opts.raw; headers['Content-Type'] = 'application/octet-stream'; }
  else if (opts.body !== undefined) { body = JSON.stringify(opts.body); headers['Content-Type'] = 'application/json'; }
  let res: Response | undefined;
  // Reading is safe to repeat: a dropped connection gets two more tries before the user is told.
  for (let attempt = 0; !res; attempt++) {
    try { res = await fetch(`${API}?${q}`, { method: body ? 'POST' : 'GET', headers, body, cache: 'no-store' }); }
    catch {
      if (body || attempt >= 2) throw new ServerError('The server cannot be reached. Check your connection.', 0);
      await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
    }
  }
  let json: any = null;
  try { json = await res.json(); } catch { /* not JSON */ }
  if (!res.ok || !json?.ok) throw new ServerError(json?.error ?? 'Sharing is not available on this server.', res.status);
  return json as T;
}

/** A plain download that survives a dropped connection (three tries). */
export async function fetchRetry(url: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try { return await fetch(url); }
    catch (e) { if (attempt >= 2) throw e; await new Promise((r) => setTimeout(r, 700 * (attempt + 1))); }
  }
}

export const server = {
  status: () => call<{ configured: boolean; signedIn: boolean }>('status'),
  async setup(password: string) { setToken((await call<{ token: string }>('setup', { body: { password } })).token); },
  async login(password: string) { setToken((await call<{ token: string }>('login', { body: { password } })).token); },
  async changePassword(old: string, next: string) { setToken((await call<{ token: string }>('password', { body: { old, new: next } })).token); },
  logout() { setToken(null); },
  list: () => call<{ masters: SharedMaster[]; free: number | null }>('list'),
  remove: (id: string) => call('delete', { body: { id } }),
  feedback: (id: string, status: 'approved' | 'changes', name: string, message: string, notes: Note[] = []) => call('feedback', { body: { m: id, status, name, message, notes } }),
  info: async (id: string) => (await call<{ master: SharedMaster }>('info', { query: { m: id } })).master,
  /** Everything the link gives access to: the master, its versions, the comments left so far. */
  details: async (id: string) => {
    const r = await call<{ master: SharedMaster; versions?: VersionRef[]; history?: HistoryEntry[] }>('info', { query: { m: id } });
    return { master: r.master, versions: r.versions ?? [], history: r.history ?? [] };
  },
  resolve: (id: string, at: number, index: number, done: boolean) => call('resolve', { body: { m: id, at, i: index, done } }),
  setCover: (id: string, picture: Blob | null) => (picture ? call('cover', { raw: picture, query: { id } }) : call('cover', { body: {}, query: { id, remove: 1 } })),
  coverUrl: (id: string, stamp: number) => `${API}?${new URLSearchParams({ a: 'file', m: id, part: 'cover', v: String(stamp) })}`,
  manifestUrl: (id: string) => `${API}?${new URLSearchParams({ a: 'file', m: id, part: 'manifest' })}`,
  fileUrl: (id: string) => `${API}?${new URLSearchParams({ a: 'file', m: id })}`,
  linkFor: (id: string) => `${location.origin}${location.pathname}?m=${id}`,

  async upload(file: Blob, meta: Omit<SharedMaster, 'id' | 'size' | 'created' | 'feedback' | 'streamable' | 'cover' | 'version'>, onProgress: (f: number) => void, manifest?: Blob): Promise<SharedMaster> {
    const { id } = await call<{ id: string }>('upload-start', { body: { ...meta, size: file.size } });
    const CHUNK = 4 << 20;
    if (manifest) {
      for (let offset = 0; offset < manifest.size;) {
        offset = (await call<{ received: number }>('upload-chunk', { raw: manifest.slice(offset, offset + CHUNK), query: { id, offset, part: 'manifest' } })).received;
      }
    }
    for (let offset = 0; offset < file.size;) {
      const part = file.slice(offset, offset + CHUNK);
      let attempt = 0;
      for (;;) {
        try { offset = (await call<{ received: number }>('upload-chunk', { raw: part, query: { id, offset } })).received; break; }
        catch (e) {
          // Retry transient network failures a few times, then give up.
          if (!(e instanceof ServerError) || e.status !== 0 || ++attempt > 4) throw e;
          await new Promise((r) => setTimeout(r, 1500 * attempt));
        }
      }
      onProgress(offset / file.size);
    }
    return (await call<{ master: SharedMaster }>('upload-finish', { body: {}, query: { id } })).master;
  },
};

/** One file to upload: the original archive / audio file, or a ZIP built from a DDP folder. */
export async function packFiles(files: NamedBlob[], onProgress: (f: number) => void): Promise<{ blob: Blob; name: string }> {
  const base = (p: string) => p.replace(/\\/g, '/').split('/').pop()!;
  if (files.length === 1) return { blob: files[0].blob, name: base(files[0].name) };
  const parts: Blob[] = [];
  let pending: Uint8Array[] = [], bytes = 0, failure: unknown = null;
  const zip = new Zip((err, chunk) => {
    if (err) { failure = err; return; }
    pending.push(chunk); bytes += chunk.length;
    if (bytes > 16 << 20) { parts.push(new Blob(pending as BlobPart[])); pending = []; bytes = 0; }
  });
  const total = files.reduce((s, f) => s + f.blob.size, 0) || 1;
  let done = 0;
  for (const f of files) {
    const entry = new ZipPassThrough(base(f.name)); // stored, not compressed: PCM barely shrinks
    zip.add(entry);
    const step = 4 << 20;
    if (f.blob.size === 0) entry.push(new Uint8Array(0), true);
    for (let o = 0; o < f.blob.size; o += step) {
      entry.push(new Uint8Array(await f.blob.slice(o, o + step).arrayBuffer()), o + step >= f.blob.size);
      done += Math.min(step, f.blob.size - o);
      onProgress(done / total);
      if (failure) throw failure;
    }
  }
  zip.end();
  if (failure) throw failure;
  parts.push(new Blob(pending as BlobPart[]));
  return { blob: new Blob(parts), name: 'master.zip' };
}

/** Shrink a picture to a reasonable album cover (JPEG, 1200 px at most). */
export async function prepareCover(file: Blob): Promise<Blob> {
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file); } catch { throw new Error('This picture could not be read. Use a JPEG or PNG file.'); }
  const k = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  const out = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.86));
  if (!out) throw new Error('This picture could not be prepared.');
  return out;
}
