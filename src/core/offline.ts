// Offline copies of shared masters, kept on the device (Cache Storage) so a
// share link keeps working without a connection.
import type { SharedMaster } from './server';

const KEY = 'ddp-pocket-offline-v1', CACHE = 'ddp-pocket-masters';
const url = (id: string) => new URL('offline-master/' + id, document.baseURI).href;

export const offline = {
  supported: typeof caches !== 'undefined',
  list(): SharedMaster[] {
    try { const v = JSON.parse(localStorage.getItem(KEY) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
  },
  meta(id: string) { return offline.list().find((m) => m.id === id) ?? null; },
  async get(id: string): Promise<Blob | null> {
    if (!offline.supported || !offline.meta(id)) return null;
    try { const r = await (await caches.open(CACHE)).match(url(id)); return r ? await r.blob() : null; } catch { return null; }
  },
  async save(info: SharedMaster, blob: Blob): Promise<void> {
    if (!offline.supported) throw new Error('This browser cannot keep masters offline.');
    try { await navigator.storage?.persist?.(); } catch { /* optional */ }
    try { await (await caches.open(CACHE)).put(url(info.id), new Response(blob, { headers: { 'Content-Length': String(blob.size) } })); }
    catch { throw new Error('There is not enough free space on this device to keep this master offline.'); }
    localStorage.setItem(KEY, JSON.stringify([info, ...offline.list().filter((m) => m.id !== info.id)]));
  },
  async remove(id: string): Promise<void> {
    try { await (await caches.open(CACHE)).delete(url(id)); } catch { /* ignore */ }
    try { localStorage.setItem(KEY, JSON.stringify(offline.list().filter((m) => m.id !== id))); } catch { /* ignore */ }
  },
};
