// High-resolution audio file readers: WAV/BWF/RF64, AIFF/AIFF-C, FLAC, ALAC.
import type { FileInfo, Master } from '../types';
import type { SampleFormat, SourceDesc } from '../source';

export const AUDIO_EXT = /\.(wav|wave|bwf|rf64|aif|aiff|aifc|flac|m4a|alac|caf|mp4)$/i;

/** Text written by audio software: UTF-8 when the bytes are valid UTF-8, otherwise Windows Latin-1. */
export function decodeText(bytes: Uint8Array): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('windows-1252').decode(bytes); }
}
/** Repairs a name that was UTF-8 but got read one byte per character ("MÃ©diÃ©vales" → "Médiévales"). */
export function repairText(s: string): string {
  if (!/[\u00c2-\u00f4][\u0080-\u00bf]/.test(s) || /[^\u0000-\u00ff]/.test(s)) return s;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(s, (c) => c.charCodeAt(0))); } catch { return s; }
}
const str = (dv: DataView, o: number, n: number) => {
  let end = 0;
  while (end < n && o + end < dv.byteLength && dv.getUint8(o + end) !== 0) end++;
  return decodeText(new Uint8Array(dv.buffer, dv.byteOffset + o, end));
};
const view = async (b: Blob, o: number, n: number) => new DataView(await b.slice(o, o + n).arrayBuffer());

function master(name: string, source: SourceDesc, file: FileInfo): Master {
  const t = file.tags;
  return {
    id: crypto.randomUUID(),
    name: name.replace(/\.[^.]+$/, ''),
    kind: 'file',
    source,
    file,
    album: { title: t.album, performer: t.artist, upc: t.upc, genre: t.genre },
    tracks: [{
      number: 1, title: t.title || name.replace(/\.[^.]+$/, ''), performer: t.artist, isrc: t.isrc,
      index1: 0, end: source.frames, pregapFrames: 0, indexes: [{ index: 1, frame: 0 }],
      preEmphasis: false, copyPermitted: true,
    }],
  };
}

function checkChannels(ch: number) {
  if (ch < 1 || ch > 2) throw new Error(`Only mono or stereo files are supported (this file has ${ch} channels).`);
}

// ------------------------------------------------------------------ WAV
async function parseWav(name: string, blob: Blob): Promise<Master> {
  const head = await view(blob, 0, 12);
  const riff = str(head, 0, 4);
  if (str(head, 8, 4) !== 'WAVE') throw new Error('Not a WAVE file.');
  let pos = 12, fmt: DataView | null = null, dataOff = -1, dataLen = 0, ds64Data = -1;
  const tags: Record<string, string> = {};
  while (pos + 8 <= blob.size) {
    const h = await view(blob, pos, 8);
    const id = str(h, 0, 4);
    let size = h.getUint32(4, true);
    const body = pos + 8;
    if (id === 'ds64') {
      const d = await view(blob, body, 28);
      ds64Data = Number(d.getBigUint64(8, true));
    } else if (id === 'fmt ') {
      fmt = await view(blob, body, Math.min(size, 40));
    } else if (id === 'bext') {
      const b = await view(blob, body, Math.min(size, 602));
      const set = (k: string, v: string) => { if (v.trim()) tags[k] = v.trim(); };
      set('description', str(b, 0, 256)); set('originator', str(b, 256, 32));
      set('originatorReference', str(b, 288, 32)); set('originationDate', str(b, 320, 10));
      set('originationTime', str(b, 330, 8));
    } else if (id === 'LIST' && size < 1 << 20) {
      const l = await view(blob, body, size);
      if (str(l, 0, 4) === 'INFO') {
        const map: Record<string, string> = { INAM: 'title', IART: 'artist', IPRD: 'album', IGNR: 'genre', ICRD: 'date', ISRC: 'isrc' };
        for (let o = 4; o + 8 <= l.byteLength;) {
          const k = str(l, o, 4), n = l.getUint32(o + 4, true);
          if (map[k]) { const v = str(l, o + 8, n).trim(); if (v) tags[map[k]] = v; }
          o += 8 + n + (n & 1);
        }
      }
    } else if (id === 'data') {
      dataOff = body;
      if (size === 0xffffffff || riff === 'RF64' || riff === 'BW64') size = ds64Data >= 0 ? ds64Data : blob.size - body;
      dataLen = Math.min(size, blob.size - body);
      if (fmt) break;
    }
    pos = body + size + (size & 1);
  }
  if (!fmt || dataOff < 0) throw new Error('Invalid WAVE file: missing fmt or data chunk.');
  let tag = fmt.getUint16(0, true);
  const channels = fmt.getUint16(2, true), sampleRate = fmt.getUint32(4, true), bits = fmt.getUint16(14, true);
  let valid = bits;
  if (tag === 0xfffe && fmt.byteLength >= 26) { valid = fmt.getUint16(18, true) || bits; tag = fmt.getUint16(24, true); }
  checkChannels(channels);
  let format: SampleFormat;
  if (tag === 1) format = bits === 8 ? 'u8' : bits === 16 ? 's16le' : bits === 24 ? 's24le' : bits === 32 ? 's32le' : (null as never);
  else if (tag === 3) format = bits === 32 ? 'f32le' : bits === 64 ? 'f64le' : (null as never);
  else throw new Error('Unsupported WAVE encoding (only linear PCM and IEEE float are supported).');
  if (!format) throw new Error(`Unsupported WAVE bit depth (${bits}).`);
  const frameBytes = (bits / 8) * channels;
  const frames = Math.floor(dataLen / frameBytes);
  const isBwf = 'originator' in tags || 'description' in tags || 'originationDate' in tags;
  return master(name, {
    segments: [{ blob, offset: dataOff, bytes: frames * frameBytes }], format, channels, sampleRate, frames,
    bitDepth: valid, isFloat: tag === 3,
  }, { container: riff === 'RIFF' ? (isBwf ? 'BWF' : 'WAV') : riff, codec: tag === 3 ? 'IEEE float' : 'Linear PCM', size: blob.size, tags });
}

// ------------------------------------------------------------------ AIFF
function ext80(dv: DataView, o: number): number {
  const exp = dv.getUint16(o) & 0x7fff;
  const hi = dv.getUint32(o + 2), lo = dv.getUint32(o + 6);
  return (hi * 4294967296 + lo) * Math.pow(2, exp - 16383 - 63);
}
async function parseAiff(name: string, blob: Blob): Promise<Master> {
  const head = await view(blob, 0, 12);
  const form = str(head, 8, 4);
  if (str(head, 0, 4) !== 'FORM' || (form !== 'AIFF' && form !== 'AIFC')) throw new Error('Not an AIFF file.');
  let pos = 12, comm: DataView | null = null, dataOff = -1, dataLen = 0;
  const tags: Record<string, string> = {};
  while (pos + 8 <= blob.size) {
    const h = await view(blob, pos, 8);
    const id = str(h, 0, 4), size = h.getUint32(4, false), body = pos + 8;
    if (id === 'COMM') comm = await view(blob, body, Math.min(size, 64));
    else if (id === 'SSND') {
      const s = await view(blob, body, 8);
      dataOff = body + 8 + s.getUint32(0, false);
      dataLen = size - 8 - s.getUint32(0, false);
    } else if (id === 'NAME' || id === 'AUTH') {
      const v = str(await view(blob, body, Math.min(size, 512)), 0, size).trim();
      if (v) tags[id === 'NAME' ? 'title' : 'artist'] = v;
    }
    pos = body + size + (size & 1);
  }
  if (!comm || dataOff < 0) throw new Error('Invalid AIFF file: missing COMM or SSND chunk.');
  const channels = comm.getInt16(0), frames0 = comm.getUint32(2), bits = comm.getInt16(6), sampleRate = Math.round(ext80(comm, 8));
  const comp = form === 'AIFC' && comm.byteLength >= 22 ? str(comm, 18, 4) : 'NONE';
  checkChannels(channels);
  const bytes = Math.ceil(bits / 8);
  let format: SampleFormat, isFloat = false;
  if (comp === 'NONE' || comp === 'twos') format = bytes === 1 ? 's8' : bytes === 2 ? 's16be' : bytes === 3 ? 's24be' : 's32be';
  else if (comp === 'sowt') format = bytes === 2 ? 's16le' : bytes === 3 ? 's24le' : 's32le';
  else if (comp.toLowerCase() === 'fl32') { format = 'f32be'; isFloat = true; }
  else if (comp.toLowerCase() === 'fl64') { format = 'f64be'; isFloat = true; }
  else throw new Error(`Unsupported AIFF-C compression "${comp}".`);
  const frameBytes = (isFloat ? (format === 'f64be' ? 8 : 4) : bytes) * channels;
  const frames = Math.min(frames0, Math.floor(Math.min(dataLen, blob.size - dataOff) / frameBytes));
  return master(name, {
    segments: [{ blob, offset: dataOff, bytes: frames * frameBytes }], format, channels, sampleRate, frames, bitDepth: bits, isFloat,
  }, { container: form === 'AIFC' ? 'AIFF-C' : 'AIFF', codec: isFloat ? 'IEEE float' : 'Linear PCM', size: blob.size, tags });
}

// ------------------------------------------------------------------ FLAC
const VORBIS_MAP: Record<string, string> = { TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', ISRC: 'isrc', GENRE: 'genre', DATE: 'date', UPC: 'upc', BARCODE: 'upc', ALBUMARTIST: 'albumArtist' };

async function parseFlac(name: string, blob: Blob, onProgress?: (p: number) => void): Promise<Master> {
  let pos = 0;
  const first = await view(blob, 0, 10);
  if (str(first, 0, 3) === 'ID3') pos = 10 + ((first.getUint8(6) << 21) | (first.getUint8(7) << 14) | (first.getUint8(8) << 7) | first.getUint8(9));
  if (str(await view(blob, pos, 4), 0, 4) !== 'fLaC') throw new Error('Not a FLAC file.');
  pos += 4;
  let sampleRate = 0, channels = 0, bits = 0, total = 0;
  const tags: Record<string, string> = {};
  for (;;) {
    const h = await view(blob, pos, 4);
    if (h.byteLength < 4) break;
    const type = h.getUint8(0) & 0x7f, last = (h.getUint8(0) & 0x80) !== 0;
    const size = (h.getUint8(1) << 16) | (h.getUint8(2) << 8) | h.getUint8(3);
    if (type === 0) {
      const s = await view(blob, pos + 4, 18);
      const a = s.getUint32(10), b = s.getUint32(14);
      sampleRate = a >>> 12; channels = ((a >>> 9) & 7) + 1; bits = ((a >>> 4) & 31) + 1;
      total = (a & 15) * 4294967296 + b;
    } else if (type === 4 && size < 1 << 20) {
      const c = await view(blob, pos + 4, size);
      let o = 4 + c.getUint32(0, true);
      const n = c.getUint32(o, true); o += 4;
      for (let i = 0; i < n && o + 4 <= c.byteLength; i++) {
        const len = c.getUint32(o, true); o += 4;
        const text = new TextDecoder().decode(new Uint8Array(c.buffer, o, Math.min(len, c.byteLength - o))); o += len;
        const eq = text.indexOf('=');
        const key = VORBIS_MAP[text.slice(0, eq).toUpperCase()];
        if (eq > 0 && key) tags[key] = text.slice(eq + 1);
      }
    }
    pos += 4 + size;
    if (last) break;
  }
  if (!sampleRate) throw new Error('Invalid FLAC file: STREAMINFO not found.');
  checkChannels(channels);

  const { FLACDecoderWebWorker, FLACDecoder } = await import('@wasm-audio-decoders/flac');
  let dec: InstanceType<typeof FLACDecoder> | InstanceType<typeof FLACDecoderWebWorker>;
  try { dec = new FLACDecoderWebWorker(); await dec.ready; }
  catch { dec = new FLACDecoder(); await dec.ready; }
  const as16 = bits <= 16;
  const parts: Blob[] = [];
  let pending: BlobPart[] = [], pendingBytes = 0, frames = 0;
  const push = (d: { channelData: Float32Array[]; samplesDecoded: number }) => {
    const n = d.samplesDecoded;
    if (!n) return;
    const l = d.channelData[0], r = d.channelData[1] ?? l;
    if (as16) {
      const out = new Int16Array(n * 2);
      for (let i = 0; i < n; i++) { out[2 * i] = Math.round(l[i] * 32768); out[2 * i + 1] = Math.round(r[i] * 32768); }
      pending.push(out);
    } else {
      const out = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) { out[2 * i] = l[i]; out[2 * i + 1] = r[i]; }
      pending.push(out);
    }
    frames += n;
    pendingBytes += n * (as16 ? 4 : 8);
    if (pendingBytes > 32 << 20) { parts.push(new Blob(pending)); pending = []; pendingBytes = 0; }
  };
  try {
    const step = 2 << 20;
    for (let o = 0; o < blob.size; o += step) {
      push(await dec.decode(new Uint8Array(await blob.slice(o, o + step).arrayBuffer())));
      onProgress?.(Math.min(1, (o + step) / blob.size));
    }
    push(await dec.flush());
  } finally { void dec.free(); }
  if (pending.length) parts.push(new Blob(pending));
  if (!frames) throw new Error('FLAC decoding produced no audio.');
  if (total && total !== frames) tags.warning = `Decoded ${frames} frames, header declares ${total}.`;
  const pcm = new Blob(parts);
  return master(name, {
    segments: [{ blob: pcm, offset: 0, bytes: pcm.size }], format: as16 ? 's16le' : 'f32le', channels: 2, sampleRate, frames, bitDepth: bits, isFloat: false,
  }, { container: 'FLAC', codec: 'FLAC (lossless)', size: blob.size, tags });
}

// ------------------------------------------------------------------ ALAC (MP4 / CAF)
function findAlacConfig(u8: Uint8Array): { sampleRate: number; bitDepth: number; channels: number } | null {
  // ALACSpecificConfig: 'alac' + 4 zero bytes (version/flags) + frameLength ... sampleRate.
  for (let i = 0; i + 36 <= u8.length; i++) {
    if (u8[i] === 0x61 && u8[i + 1] === 0x6c && u8[i + 2] === 0x61 && u8[i + 3] === 0x63 &&
        u8[i + 4] === 0 && u8[i + 5] === 0 && u8[i + 6] === 0 && u8[i + 7] === 0 && u8[i + 12] === 0) {
      const dv = new DataView(u8.buffer, u8.byteOffset + i, 36);
      const sr = dv.getUint32(28), bd = dv.getUint8(13), ch = dv.getUint8(17);
      if (sr >= 8000 && sr <= 384000 && bd >= 16 && bd <= 32 && ch >= 1 && ch <= 8) return { sampleRate: sr, bitDepth: bd, channels: ch };
    }
  }
  return null;
}

async function parseAlac(name: string, blob: Blob): Promise<Master> {
  // Locate the moov box (or scan a CAF header) to read the stream parameters.
  let cfg: ReturnType<typeof findAlacConfig> = null;
  for (let pos = 0; pos + 8 <= blob.size;) {
    const h = await view(blob, pos, 16);
    let size = h.getUint32(0);
    const type = str(h, 4, 4);
    if (type === 'caff') { cfg = findAlacConfig(new Uint8Array(await blob.slice(0, 1 << 16).arrayBuffer())); break; }
    if (size === 1) size = Number(h.getBigUint64(8));
    if (size === 0) size = blob.size - pos;
    if (type === 'moov') { cfg = findAlacConfig(new Uint8Array(await blob.slice(pos, pos + Math.min(size, 16 << 20)).arrayBuffer())); break; }
    if (size < 8) break;
    pos += size;
  }
  if (!cfg) throw new Error('No Apple Lossless (ALAC) stream found. Lossy formats (AAC, MP3) are not supported.');
  checkChannels(cfg.channels);
  const Ctx = (globalThis as any).OfflineAudioContext ?? (globalThis as any).webkitOfflineAudioContext;
  if (!Ctx) throw new Error('ALAC decoding is not available in this environment.');
  let buf: AudioBuffer;
  try {
    const ctx = new Ctx(2, 1, cfg.sampleRate);
    buf = await ctx.decodeAudioData(await blob.arrayBuffer());
  } catch {
    throw new Error('This browser cannot decode Apple Lossless (ALAC). ALAC playback relies on the system decoder (available in Safari on iOS, iPadOS and macOS). Convert the file to FLAC or WAV to open it here.');
  }
  const n = buf.length, l = buf.getChannelData(0), r = buf.numberOfChannels > 1 ? buf.getChannelData(1) : l;
  const parts: Blob[] = [];
  const step = 1 << 20;
  for (let o = 0; o < n; o += step) {
    const m = Math.min(step, n - o), out = new Float32Array(m * 2);
    for (let i = 0; i < m; i++) { out[2 * i] = l[o + i]; out[2 * i + 1] = r[o + i]; }
    parts.push(new Blob([out]));
  }
  const pcm = new Blob(parts);
  const tags: Record<string, string> = {};
  if (buf.sampleRate !== cfg.sampleRate) tags.warning = `Decoded at ${buf.sampleRate} Hz by the system decoder (file is ${cfg.sampleRate} Hz).`;
  return master(name, {
    segments: [{ blob: pcm, offset: 0, bytes: pcm.size }], format: 'f32le', channels: 2, sampleRate: buf.sampleRate, frames: n, bitDepth: cfg.bitDepth, isFloat: false,
  }, { container: /\.caf$/i.test(name) ? 'CAF' : 'MPEG-4', codec: 'Apple Lossless (ALAC)', size: blob.size, tags });
}

export async function parseAudioFile(name: string, blob: Blob, onProgress?: (p: number) => void): Promise<Master> {
  const magic = await view(blob, 0, 12);
  const m4 = str(magic, 0, 4), m8 = str(magic, 4, 4);
  let m: Master;
  if (m4 === 'RIFF' || m4 === 'RF64' || m4 === 'BW64') m = await parseWav(name, blob);
  else if (m4 === 'FORM') m = await parseAiff(name, blob);
  else if (m4 === 'fLaC' || m4.startsWith('ID3')) m = await parseFlac(name, blob, onProgress);
  else if (m8 === 'ftyp' || m4 === 'caff') m = await parseAlac(name, blob);
  else throw new Error('Unsupported or unrecognised audio format.');
  if (!m.source.frames) throw new Error('The file contains no audio.');
  if (m.source.sampleRate < 8000 || m.source.sampleRate > 384000) throw new Error(`Unsupported sample rate (${m.source.sampleRate} Hz).`);
  return m;
}
