// Blob-backed PCM sources. Every master (DDP image or decoded audio file) is
// described as a list of raw sample segments inside Blobs, so audio is read
// on demand from disk-backed storage rather than held in memory, and the same
// description can be handed to a Web Worker.

export type SampleFormat =
  | 'u8' | 's8'
  | 's16le' | 's24le' | 's32le' | 'f32le' | 'f64le'
  | 's16be' | 's24be' | 's32be' | 'f32be' | 'f64be';

/** A Blob, or anything that can hand out byte ranges like one (e.g. a file streamed from the server). */
export interface BlobLike { readonly size: number; slice(start: number, end: number): BlobLike; arrayBuffer(): Promise<ArrayBuffer> }

export interface Segment {
  blob: BlobLike;
  /** Byte offset of the first sample inside the blob. */
  offset: number;
  /** Number of sample bytes. */
  bytes: number;
}

export interface SourceDesc {
  segments: Segment[];
  format: SampleFormat;
  /** Channels stored in the file (1 or 2). Output is always stereo. */
  channels: number;
  sampleRate: number;
  /** Total sample frames. */
  frames: number;
  /** Nominal bit depth of the original material. */
  bitDepth: number;
  isFloat: boolean;
}

export function bytesPerSample(f: SampleFormat): number {
  switch (f) {
    case 'u8': case 's8': return 1;
    case 's16le': case 's16be': return 2;
    case 's24le': case 's24be': return 3;
    case 's32le': case 's32be': case 'f32le': case 'f32be': return 4;
    case 'f64le': case 'f64be': return 8;
  }
}

/** Convert raw sample bytes to interleaved stereo Float32. */
export function decodeSamples(
  buf: ArrayBuffer, format: SampleFormat, channels: number, frames: number,
): Float32Array {
  const out = new Float32Array(frames * 2);
  const dv = new DataView(buf);
  const n = frames * channels;
  const bps = bytesPerSample(format);
  const get = (i: number): number => {
    const o = i * bps;
    switch (format) {
      case 'u8': return (dv.getUint8(o) - 128) / 128;
      case 's8': return dv.getInt8(o) / 128;
      case 's16le': return dv.getInt16(o, true) / 32768;
      case 's16be': return dv.getInt16(o, false) / 32768;
      case 's24le':
        return ((dv.getInt8(o + 2) << 16) | (dv.getUint8(o + 1) << 8) | dv.getUint8(o)) / 8388608;
      case 's24be':
        return ((dv.getInt8(o) << 16) | (dv.getUint8(o + 1) << 8) | dv.getUint8(o + 2)) / 8388608;
      case 's32le': return dv.getInt32(o, true) / 2147483648;
      case 's32be': return dv.getInt32(o, false) / 2147483648;
      case 'f32le': return dv.getFloat32(o, true);
      case 'f32be': return dv.getFloat32(o, false);
      case 'f64le': return dv.getFloat64(o, true);
      case 'f64be': return dv.getFloat64(o, false);
    }
  };
  // Fast paths for the common little-endian cases.
  if (format === 's16le' && channels === 2 && (buf.byteLength & 1) === 0) {
    const src = new Int16Array(buf, 0, n);
    for (let i = 0; i < n; i++) out[i] = src[i] / 32768;
    return out;
  }
  if (format === 'f32le' && channels === 2 && (buf.byteLength & 3) === 0) {
    out.set(new Float32Array(buf, 0, n));
    return out;
  }
  if (format === 's24le' && channels === 2) {
    const u = new Uint8Array(buf);
    for (let i = 0, o = 0; i < n; i++, o += 3) out[i] = (((u[o + 2] << 24) >> 8) | (u[o + 1] << 8) | u[o]) / 8388608;
    return out;
  }
  if (channels === 2) {
    for (let i = 0; i < n; i++) out[i] = get(i);
  } else {
    for (let i = 0; i < frames; i++) {
      const v = get(i * channels);
      out[2 * i] = v;
      out[2 * i + 1] = v;
    }
  }
  return out;
}

export class PcmReader {
  readonly desc: SourceDesc;
  private frameBytes: number;
  private starts: number[] = [];

  constructor(desc: SourceDesc) {
    this.desc = desc;
    this.frameBytes = bytesPerSample(desc.format) * desc.channels;
    let acc = 0;
    for (const s of desc.segments) { this.starts.push(acc); acc += s.bytes; }
  }

  /** Read raw bytes of the logical (concatenated) sample stream. */
  async readBytes(start: number, length: number): Promise<ArrayBuffer> {
    const segs = this.desc.segments;
    const parts: BlobLike[] = [];
    let remaining = length;
    let pos = start;
    for (let i = 0; i < segs.length && remaining > 0; i++) {
      const s0 = this.starts[i];
      const s1 = s0 + segs[i].bytes;
      if (pos >= s1) continue;
      const a = pos - s0;
      const take = Math.min(remaining, s1 - pos);
      parts.push(segs[i].blob.slice(segs[i].offset + a, segs[i].offset + a + take));
      pos += take;
      remaining -= take;
    }
    if (parts.length === 1) return parts[0].arrayBuffer();
    const bufs = await Promise.all(parts.map((x) => x.arrayBuffer()));
    const out = new Uint8Array(bufs.reduce((n, b) => n + b.byteLength, 0));
    let o = 0;
    for (const b of bufs) { out.set(new Uint8Array(b), o); o += b.byteLength; }
    return out.buffer;
  }

  /** Read frames as interleaved stereo Float32. Clamped to the source length. */
  async read(startFrame: number, frames: number): Promise<Float32Array> {
    const d = this.desc;
    const s = Math.max(0, Math.min(d.frames, Math.floor(startFrame)));
    const n = Math.max(0, Math.min(d.frames - s, Math.floor(frames)));
    if (n === 0) return new Float32Array(0);
    const buf = await this.readBytes(s * this.frameBytes, n * this.frameBytes);
    return decodeSamples(buf, d.format, d.channels, Math.floor(buf.byteLength / this.frameBytes));
  }
}
