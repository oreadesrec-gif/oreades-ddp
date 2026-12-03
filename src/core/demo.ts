// Synthetic DDP generator: used for the in-app demo master and for tests.
import { buildCdText } from './cdtext';
import type { NamedBlob } from './ddp';

export interface DemoTrack {
  title: string; performer: string; isrc: string;
  /** Seconds of audio. */ seconds: number;
  /** Seconds of pause (INDEX 00) before the track; track 1 always has the 2 s lead-in. */ pause: number;
  freq: number; level: number;
}

const pad = (s: string, n: number) => (s + ' '.repeat(n)).slice(0, n);
const z = (v: number, n: number) => String(v).padStart(n, '0');
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

function msPacket(dst: string, dsl: number | null, sub: string, cdm: string, dsi: string): string {
  const s =
    'VVVM' + dst + pad('', 8) + (dsl === null ? pad('', 8) : z(dsl, 8)) + pad(dsl === null ? '' : z(0, 8), 8) +
    pad(sub, 8) + pad(cdm, 2) + (dsl === null ? ' ' : '0') + ' ' + pad('', 12) + ' ' + pad('', 2) + pad('', 2) +
    pad('', 12) + z(dsi.length, 3) + pad(dsi, 17) + ' ' + pad('', 4) + pad('', 8) + pad('', 9) + pad('', 15);
  if (s.length !== 128) throw new Error('bad DDPMS packet ' + s.length);
  return s;
}

function pqPacket(trk: string, idx: number, sector: number, isrc = '', upc = ''): string {
  const m = Math.floor(sector / 4500), sec = Math.floor(sector / 75) % 60, f = sector % 75;
  const s = 'VVVS' + trk + z(idx, 2) + '00' + z(m, 2) + z(sec, 2) + z(f, 2) + '01' + '  ' + pad(isrc, 12) + pad(upc, 13) + pad('', 19);
  if (s.length !== 64) throw new Error('bad PQ packet');
  return s;
}

export const DEMO_TRACKS: DemoTrack[] = [
  { title: 'First Light', performer: 'The Oreades', isrc: 'FRZ032600001', seconds: 24, pause: 2, freq: 220, level: 0.5 },
  { title: 'Granite Hymn', performer: 'The Oreades', isrc: 'FRZ032600002', seconds: 30, pause: 2, freq: 330, level: 0.7 },
  { title: 'Segue (Live)', performer: 'The Oreades', isrc: 'FRZ032600003', seconds: 20, pause: 0, freq: 440, level: 0.6 },
  { title: 'High Pasture', performer: 'The Oreades', isrc: 'FRZ032600004', seconds: 26, pause: 3, freq: 262, level: 0.8 },
];

export interface DemoOptions { tracks?: DemoTrack[]; title?: string; performer?: string; upc?: string }

/** Build a complete, valid DDP 2.00 fileset in memory. */
export function buildDemoDdp(opts: DemoOptions = {}): NamedBlob[] {
  const tracks = opts.tracks ?? DEMO_TRACKS;
  const title = opts.title ?? 'Summits (Demo Master)';
  const performer = opts.performer ?? 'The Oreades';
  const upc = opts.upc ?? '3760123456784';
  const sr = 44100;

  // Layout in sectors, absolute time. The image starts at 00:02:00.
  let pos = 0; // sectors inside the image
  const layout = tracks.map((t, i) => {
    const pause = i === 0 ? 0 : Math.round(t.pause * 75);
    const idx0 = pos;
    const idx1 = pos + pause;
    pos = idx1 + Math.round(t.seconds * 75);
    return { idx0, idx1, end: pos, pause };
  });
  const totalSectors = pos;
  const pcm = new Int16Array(totalSectors * 588 * 2);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
  tracks.forEach((t, i) => {
    const a = layout[i].idx1 * 588, b = layout[i].end * 588;
    const segue = tracks[i + 1]?.pause === 0 || t.pause === 0;
    const n = b - a;
    for (let k = 0; k < n; k++) {
      const time = k / sr;
      // Musical-ish material: a chord with slow tremolo, pulsing dynamics and a little noise.
      const fadeIn = i > 0 && t.pause === 0 ? 1 : Math.min(1, k / (sr * 0.4));
      const fadeOut = tracks[i + 1]?.pause === 0 ? 1 : Math.min(1, (n - k) / (sr * 1.5));
      const env = fadeIn * fadeOut * (0.55 + 0.45 * Math.sin(2 * Math.PI * time * 0.31 + i) ** 2) *
        (0.6 + 0.4 * Math.abs(Math.sin(2 * Math.PI * time * 1.9)));
      const base = 2 * Math.PI * t.freq * time;
      const l = Math.sin(base) * 0.5 + Math.sin(base * 1.5 + 0.3) * 0.3 + Math.sin(base * 2.01) * 0.2 + rnd() * 0.02;
      const r = Math.sin(base + 0.4) * 0.5 + Math.sin(base * 1.25) * 0.3 + Math.sin(base * 2.99) * 0.2 + rnd() * 0.02;
      const g = t.level * env * (segue ? 0.9 : 1);
      pcm[2 * (a + k)] = Math.round(Math.max(-1, Math.min(1, l * g)) * 32767);
      pcm[2 * (a + k) + 1] = Math.round(Math.max(-1, Math.min(1, r * g)) * 32767);
    }
  });

  const ddpid = 'DDP 2.00' + pad(upc, 13) + pad('', 8) + pad('', 8) + ' ' + pad('DDP POCKET DEMO', 48) + ' ' + 'CD' + '1' + '0' + '1' + '0' + pad('', 128);
  let ms = msPacket('D0', totalSectors, '', 'DA', 'IMAGE.DAT');
  ms += msPacket('S0', null, 'PQ DESCR', '', 'PQDESCR');
  ms += msPacket('S0', null, 'CDTEXT', '', 'CDTEXT.BIN');

  let pq = pqPacket('00', 0, 0, '', upc);
  tracks.forEach((t, i) => {
    const n = z(i + 1, 2);
    if (i === 0) pq += pqPacket(n, 0, 0);
    else if (layout[i].pause > 0) pq += pqPacket(n, 0, layout[i].idx0 + 150);
    pq += pqPacket(n, 1, layout[i].idx1 + 150, t.isrc);
  });
  pq += pqPacket('AA', 1, totalSectors + 150);

  const cdtext = buildCdText({ title, performer, upc }, tracks.map((t) => ({ title: t.title, performer: t.performer, isrc: t.isrc })));
  const blob = (u: Uint8Array | Int16Array) => new Blob([u as unknown as BlobPart]);
  return [
    { name: 'DDPID', blob: blob(ascii(ddpid.slice(0, 128))) },
    { name: 'DDPMS', blob: blob(ascii(ms)) },
    { name: 'PQDESCR', blob: blob(ascii(pq)) },
    { name: 'CDTEXT.BIN', blob: blob(cdtext) },
    { name: 'IMAGE.DAT', blob: blob(pcm) },
  ];
}
