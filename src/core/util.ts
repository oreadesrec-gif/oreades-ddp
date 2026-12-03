export const z2 = (n: number) => String(Math.floor(n)).padStart(2, '0');

/** MM:SS:FF (CD frames, 75 per second). */
export function msf(frames: number, sampleRate = 44100): string {
  const cd = Math.round((frames / sampleRate) * 75);
  return `${z2(cd / 4500)}:${z2((cd / 75) % 60)}:${z2(cd % 75)}`;
}
/** M:SS or H:MM:SS */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  return h ? `${h}:${z2((s / 60) % 60)}:${z2(s % 60)}` : `${Math.floor(s / 60)}:${z2(s % 60)}`;
}
/** MM:SS.mmm */
export function clockMs(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  return `${z2(ms / 60000)}:${z2((ms / 1000) % 60)}.${String(ms % 1000).padStart(3, '0')}`;
}
export function fmtDb(v: number, digits = 1): string {
  if (Number.isNaN(v)) return '—';
  if (v === -Infinity || v < -120) return '-∞';
  return (v > 0 ? '+' : '') + v.toFixed(digits);
}
export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1 << 20) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1 << 30) return `${(n / (1 << 20)).toFixed(1)} MB`;
  return `${(n / (1 << 30)).toFixed(2)} GB`;
}
export function fmtRate(sr: number): string {
  return `${(sr / 1000).toFixed(sr % 1000 ? 1 : 0)} kHz`;
}
export function isrcValid(s: string): boolean {
  return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(s.replace(/-/g, '').toUpperCase());
}
export function isrcPretty(s: string): string {
  const c = s.replace(/-/g, '').toUpperCase();
  return c.length === 12 ? `${c.slice(0, 2)}-${c.slice(2, 5)}-${c.slice(5, 7)}-${c.slice(7)}` : s;
}
/** Validates a UPC-A (12) or EAN-13 check digit. */
export function eanValid(s: string): boolean {
  const d = s.trim();
  if (!/^\d{12,13}$/.test(d)) return false;
  const e = d.padStart(13, '0');
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += +e[i] * (i % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === +e[12];
}

/** Audible length of a track: INDEX 01 up to the next track's pause (or its start when there is none). */
export function trackLength(tracks: { index0?: number; index1: number; end: number }[], i: number): number {
  const next = tracks[i + 1];
  return (next ? next.index0 ?? next.index1 : tracks[i].end) - tracks[i].index1;
}
