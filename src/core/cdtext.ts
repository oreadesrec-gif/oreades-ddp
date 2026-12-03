// CD-Text pack parser / writer (Red Book / MMC-3 Annex J, 18-byte packs).

export interface CdTextTrackInfo {
  title?: string; performer?: string; songwriter?: string; composer?: string;
  arranger?: string; message?: string; isrc?: string;
}
export interface CdTextResult {
  album: CdTextTrackInfo & { genre?: string; discId?: string; upc?: string };
  tracks: Map<number, CdTextTrackInfo>;
  packs: number;
  crcErrors: number;
  languageBlocks: number;
}

const TYPE_FIELD: Record<number, keyof CdTextTrackInfo> = {
  0x80: 'title', 0x81: 'performer', 0x82: 'songwriter', 0x83: 'composer',
  0x84: 'arranger', 0x85: 'message',
};

export function crc16(data: Uint8Array, start: number, len: number): number {
  let crc = 0;
  for (let i = 0; i < len; i++) {
    crc ^= data[start + i] << 8;
    for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc ^ 0xffff;
}

function decodeText(bytes: number[], charset: number, dbcs: boolean): string {
  const u8 = new Uint8Array(bytes);
  try {
    if (dbcs || charset === 0x80) return new TextDecoder('shift_jis').decode(u8);
  } catch { /* fall through */ }
  let s = '';
  for (const b of u8) s += String.fromCharCode(b); // ISO 8859-1 / ASCII
  return s;
}

export function parseCdText(raw: Uint8Array): CdTextResult {
  let data = raw;
  // Some authoring tools prepend a 4-byte length header; some append a NUL.
  if (data.length % 18 === 4) data = data.subarray(4);
  const count = Math.floor(data.length / 18);
  const res: CdTextResult = { album: {}, tracks: new Map(), packs: 0, crcErrors: 0, languageBlocks: 0 };
  const blocks = new Set<number>();
  let charset = 0;
  // Collect payloads per pack type for block 0.
  const streams = new Map<number, { firstTrack: number; bytes: number[]; dbcs: boolean }>();

  for (let p = 0; p < count; p++) {
    const o = p * 18;
    const type = data[o];
    if (type < 0x80 || type > 0x8f) continue;
    res.packs++;
    const crc = (data[o + 16] << 8) | data[o + 17];
    if (crc16(data, o, 16) !== crc && crc !== 0) res.crcErrors++;
    const block = (data[o + 3] >> 4) & 7;
    const dbcs = (data[o + 3] & 0x80) !== 0;
    blocks.add(block);
    if (block !== 0) continue;
    if (type === 0x8f) {
      if (data[o + 1] === 0) charset = data[o + 4];
      continue;
    }
    let s = streams.get(type);
    if (!s) { s = { firstTrack: data[o + 1] & 0x7f, bytes: [], dbcs }; streams.set(type, s); }
    for (let i = 4; i < 16; i++) s.bytes.push(data[o + i]);
  }
  res.languageBlocks = blocks.size;

  const split = (s: { bytes: number[]; dbcs: boolean }): string[] => {
    const out: string[] = [];
    let cur: number[] = [];
    const step = s.dbcs ? 2 : 1;
    for (let i = 0; i + step <= s.bytes.length; i += step) {
      const zero = s.dbcs ? s.bytes[i] === 0 && s.bytes[i + 1] === 0 : s.bytes[i] === 0;
      if (zero) { out.push(decodeText(cur, charset, s.dbcs)); cur = []; }
      else { cur.push(s.bytes[i]); if (s.dbcs) cur.push(s.bytes[i + 1]); }
    }
    if (cur.length) out.push(decodeText(cur, charset, s.dbcs));
    return out;
  };
  const trackInfo = (n: number): CdTextTrackInfo => {
    if (n === 0) return res.album;
    let t = res.tracks.get(n);
    if (!t) { t = {}; res.tracks.set(n, t); }
    return t;
  };

  for (const [type, s] of streams) {
    if (type in TYPE_FIELD || type === 0x8e) {
      const strings = split(s);
      let prev = '';
      strings.forEach((str, i) => {
        let v = str === '\t' || str === '\t\t' ? prev : str;
        prev = v;
        v = v.trim();
        if (!v) return;
        const n = s.firstTrack + i;
        if (type === 0x8e) {
          if (n === 0) res.album.upc = v; else trackInfo(n).isrc = v.replace(/-/g, '');
        } else {
          trackInfo(n)[TYPE_FIELD[type]] = v;
        }
      });
    } else if (type === 0x86) {
      const v = split(s)[0]?.trim();
      if (v) res.album.discId = v;
    } else if (type === 0x87) {
      const text = split({ bytes: s.bytes.slice(2), dbcs: false })[0]?.trim();
      if (text) res.album.genre = text;
    }
  }
  return res;
}

/** Build a CD-Text binary (single language block, ISO 8859-1). */
export function buildCdText(
  album: { title?: string; performer?: string; upc?: string },
  tracks: { title?: string; performer?: string; isrc?: string }[],
): Uint8Array {
  const packs: number[][] = [];
  let seq = 0;
  const counts: Record<number, number> = {};
  const addStream = (type: number, strings: string[]) => {
    const bytes: number[] = [];
    const owner: number[] = []; // track owning each byte
    strings.forEach((s, trk) => {
      for (const ch of s) { bytes.push(ch.charCodeAt(0) & 0xff); owner.push(trk); }
      bytes.push(0); owner.push(trk);
    });
    for (let i = 0; i < bytes.length; i += 12) {
      const chunk = bytes.slice(i, i + 12);
      while (chunk.length < 12) chunk.push(0);
      const trk = owner[i];
      // Character position: chars of the current string already emitted in earlier packs.
      let charPos = 0;
      for (let j = i - 1; j >= 0 && owner[j] === trk; j--) charPos++;
      packs.push([type, trk, seq++, Math.min(charPos, 15), ...chunk]);
      counts[type] = (counts[type] ?? 0) + 1;
    }
  };
  if (album.title || tracks.some((t) => t.title)) addStream(0x80, [album.title ?? '', ...tracks.map((t) => t.title ?? '')]);
  if (album.performer || tracks.some((t) => t.performer)) addStream(0x81, [album.performer ?? '', ...tracks.map((t) => t.performer ?? '')]);
  if (album.upc || tracks.some((t) => t.isrc)) addStream(0x8e, [album.upc ?? '', ...tracks.map((t) => t.isrc ?? '')]);
  // Size information (3 packs).
  const size = new Array(36).fill(0);
  size[0] = 0x00; // ISO 8859-1
  size[1] = 1;
  size[2] = tracks.length;
  for (let t = 0x80; t <= 0x8e; t++) size[4 + (t - 0x80)] = counts[t] ?? 0;
  size[4 + 15] = 3;
  size[20] = seq + 2; // last sequence number of block 0
  size[28] = 0x09; // language: English
  for (let i = 0; i < 3; i++) packs.push([0x8f, i, seq++, 0, ...size.slice(i * 12, i * 12 + 12)]);

  const out = new Uint8Array(packs.length * 18);
  packs.forEach((p, i) => {
    out.set(p, i * 18);
    const crc = crc16(out, i * 18, 16);
    out[i * 18 + 16] = crc >> 8;
    out[i * 18 + 17] = crc & 0xff;
  });
  return out;
}
