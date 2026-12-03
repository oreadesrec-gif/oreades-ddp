import { useEffect, useRef, useState } from 'react';
import { server } from '../core/server';
import { offline } from '../core/offline';

/** Run a callback on every animation frame (for playhead-synchronised UI). */
export function useRaf(cb: () => void) {
  const ref = useRef(cb);
  ref.current = cb;
  useEffect(() => {
    let id = 0;
    const loop = () => { ref.current(); id = requestAnimationFrame(loop); };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, []);
}

export function useMedia(query: string): boolean {
  const [m, setM] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const h = () => setM(mq.matches);
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, [query]);
  return m;
}

/** Address of the album picture of a share: from the server, or from the offline copy. */
export function useCover(info?: { id: string; cover?: number }): string | undefined {
  const [src, setSrc] = useState<string>();
  const id = info?.id, stamp = info?.cover ?? 0;
  useEffect(() => {
    if (!id || !stamp) { setSrc(undefined); return; }
    let dead = false, made: string | undefined;
    const remote = server.coverUrl(id, stamp), img = new Image();
    img.onload = () => { if (!dead) setSrc(remote); };
    img.onerror = () => { void offline.cover(id).then((b) => { if (b && !dead) { made = URL.createObjectURL(b); setSrc(made); } }); };
    img.src = remote;
    return () => { dead = true; if (made) URL.revokeObjectURL(made); };
  }, [id, stamp]);
  return src;
}
