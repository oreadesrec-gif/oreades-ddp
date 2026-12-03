import { describe, expect, it } from 'vitest';
import { buildDemoDdp, DEMO_TRACKS } from '../src/core/demo';
import { parseDdp } from '../src/core/ddp';
import { Analyzer, integratedLoudness, loudnessRange, measure } from '../src/core/analysis';
import { PcmReader } from '../src/core/source';
import { parseAudioFile } from '../src/core/formats/audiofile';
import { evaluate, BUILTIN_PROFILES } from '../src/core/qc';

function sine(sr: number, seconds: number, freq: number, dbfs: number): Float32Array {
  const n = Math.round(sr * seconds), a = Math.pow(10, dbfs / 20), x = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { const v = a * Math.sin((2 * Math.PI * freq * i) / sr); x[2 * i] = v; x[2 * i + 1] = v; }
  return x;
}
function analyze(sr: number, x: Float32Array, boundaries: number[] = []) {
  const an = new Analyzer(sr, x.length / 2, { loudness: true, boundaries, bitDepth: 24, isFloat: false });
  for (let o = 0; o < x.length; o += 100000) an.process(x.subarray(o, o + 100000));
  return an.finish();
}

describe('loudness (EBU Tech 3341 style checks)', () => {
  for (const sr of [44100, 48000, 96000]) {
    it(`1 kHz stereo sine at -23 dBFS reads -23.0 LUFS @ ${sr}`, () => {
      const a = analyze(sr, sine(sr, 20, 1000, -23));
      expect(integratedLoudness(a, 0, a.frames)).toBeCloseTo(-23.0, 1);
      const m = measure(a, 0, a.frames);
      expect(m.maxMomentary).toBeCloseTo(-23.0, 1);
      expect(m.maxShortTerm).toBeCloseTo(-23.0, 1);
      expect(m.samplePeak).toBeCloseTo(-23.0, 1);
      expect(m.truePeak).toBeCloseTo(-23.0, 1);
    });
  }
  it('gating ignores silence and a quiet section (case 3-like)', () => {
    const sr = 48000;
    const parts = [sine(sr, 10, 1000, -36), sine(sr, 60, 1000, -23), sine(sr, 10, 1000, -36)];
    const x = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
    let o = 0; for (const p of parts) { x.set(p, o); o += p.length; }
    const a = analyze(sr, x);
    expect(integratedLoudness(a, 0, a.frames)).toBeCloseTo(-23.0, 1);
  });
  it('LRA of -20 / -30 LUFS sections is 10 LU', () => {
    const sr = 48000;
    const x = new Float32Array(sr * 40 * 2);
    x.set(sine(sr, 20, 1000, -20), 0); x.set(sine(sr, 20, 1000, -30), sr * 20 * 2);
    const a = analyze(sr, x);
    expect(loudnessRange(a, 0, a.frames)).toBeCloseTo(10, 0);
  });
  it('detects inter-sample (true) peaks above sample peak', () => {
    // fs/4 sine with 45 degree phase: samples at 0.707 of the real peak.
    const sr = 48000, n = sr, x = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { const v = Math.sin((2 * Math.PI * i) / 4 + Math.PI / 4); x[2 * i] = v; x[2 * i + 1] = v; }
    const m = measure(analyze(sr, x), 0, n);
    expect(m.samplePeak).toBeCloseTo(-3.01, 1);
    expect(m.truePeak).toBeGreaterThan(-0.4);
    expect(m.truePeak).toBeLessThan(0.3);
  });
  it('counts clipping events', () => {
    const sr = 44100, x = sine(sr, 1, 100, -6);
    for (let i = 1000; i < 1010; i++) x[2 * i] = 1;
    const an = new Analyzer(sr, x.length / 2, { loudness: false, boundaries: [], bitDepth: 16, isFloat: false });
    an.process(x);
    const a = an.finish();
    expect(a.clipCount).toBe(1);
    expect(a.clips[0]).toMatchObject({ frame: 1000, length: 10, channel: 0 });
  });
});

describe('DDP', () => {
  it('parses the generated fileset', async () => {
    const m = await parseDdp(buildDemoDdp(), 'demo');
    expect(m.ddp!.problems).toEqual([]);
    expect(m.ddp!.level).toBe('DDP 2.00');
    expect(m.tracks.length).toBe(DEMO_TRACKS.length);
    expect(m.album.title).toBe('Summits (Demo Master)');
    expect(m.album.upc).toBe('3760123456784');
    expect(m.tracks.map((t) => t.title)).toEqual(DEMO_TRACKS.map((t) => t.title));
    expect(m.tracks.map((t) => t.isrc)).toEqual(DEMO_TRACKS.map((t) => t.isrc));
    expect(m.ddp!.cdTextCrcErrors).toBe(0);
    expect(m.tracks[0].index1).toBe(0);
    expect(m.tracks[0].pregapFrames).toBe(2 * 44100);
    expect(m.tracks[1].index0).toBe(24 * 44100);
    expect(m.tracks[1].index1).toBe(26 * 44100);
    expect(m.tracks[2].index0).toBeUndefined(); // segue, no pause
    expect(m.tracks[3].pregapFrames).toBe(3 * 44100);
    expect(m.source.frames).toBe((24 + 2 + 30 + 20 + 3 + 26) * 44100);
    // Pause between tracks is digital silence, preserved in the timeline.
    const r = new PcmReader(m.source);
    const gap = await r.read(m.tracks[1].index0! + 100, 1000);
    expect(Math.max(...gap.map(Math.abs))).toBe(0);
    const audio = await r.read(m.tracks[1].index1 + 44100, 1000);
    expect(Math.max(...audio.map(Math.abs))).toBeGreaterThan(0.05);
  });
  it('QC passes the CD profile on the demo and flags missing metadata', async () => {
    const m = await parseDdp(buildDemoDdp(), 'demo');
    const r = new PcmReader(m.source);
    const an = new Analyzer(44100, m.source.frames, { loudness: true, boundaries: m.tracks.flatMap((t) => [t.index0 ?? t.index1, t.index1]), bitDepth: 16, isFloat: false });
    an.process(await r.read(0, m.source.frames));
    m.analysis = an.finish();
    const rep = evaluate(m, BUILTIN_PROFILES[0], true);
    expect(rep.results.filter((x) => x.status === 'fail').map((x) => x.label)).toEqual([]);
    expect(rep.verdict).not.toBe('fail');
    m.tracks[1].isrc = 'BAD';
    m.album.upc = '3760123456780';
    const rep2 = evaluate(m, BUILTIN_PROFILES[0], true);
    expect(rep2.verdict).toBe('fail');
  });
});

describe('checksum files', () => {
  const variants: Record<string, (rows: [string, string][]) => Uint8Array> = {
    'md5sum style in a .txt': (r) => new TextEncoder().encode(r.map(([n, h]) => `${h} *${n}`).join('\r\n')),
    'name then hash, upper case': (r) => new TextEncoder().encode(r.map(([n, h]) => `${n}\t${h.toUpperCase()}`).join('\n')),
    'BSD style': (r) => new TextEncoder().encode(r.map(([n, h]) => `MD5 (${n}) = ${h}`).join('\n')),
    'labelled, hash on next line': (r) => new TextEncoder().encode('MD5 checksums\n\n' + r.map(([n, h]) => `File: ${n}\nMD5: ${h}`).join('\n\n')),
    'UTF-16 with BOM': (r) => { const t = r.map(([n, h]) => `${n}: ${h}`).join('\r\n'); const u = new Uint8Array(2 + t.length * 2); u[0] = 0xff; u[1] = 0xfe; [...t].forEach((c, i) => { u[2 + i * 2] = c.charCodeAt(0); }); return u; },
  };
  for (const [label, make] of Object.entries(variants)) {
    it(`finds ${label}`, async () => {
      const rows: [string, string][] = [['IMAGE.DAT', '0123456789abcdef0123456789abcdef'], ['DDPMS', 'fedcba9876543210fedcba9876543210'], ['PQDESCR', 'aaaaaaaaaaaaaaaabbbbbbbbbbbbbbbb']];
      const ddp = buildDemoDdp().map((f) => ({ name: 'Album/DDP/' + f.name, blob: f.blob }));
      // Checksum file outside the DDP folder, with an arbitrary name.
      const m = await parseDdp([...ddp, { name: 'Album/verification.txt', blob: new Blob([make(rows) as unknown as BlobPart]) }, { name: 'Album/notes.txt', blob: new Blob(['Master approved by the artist on 2026-11-30. Ref 0123456789abcdef0123456789abcdef']) }], 'x');
      expect(m.ddp!.checksums.map((c) => [c.file, c.expected]).sort()).toEqual(rows.slice().sort());
    });
  }
});

describe('audio files', () => {
  it('reads 24-bit WAV', async () => {
    const frames = 1000, data = new Uint8Array(frames * 6), h = new DataView(new ArrayBuffer(44));
    for (let i = 0; i < frames; i++) { const v = Math.round(Math.sin(i / 10) * 8388607 * 0.5); for (const c of [0, 3]) { data[i * 6 + c] = v & 255; data[i * 6 + c + 1] = (v >> 8) & 255; data[i * 6 + c + 2] = (v >> 16) & 255; } }
    const w = (o: number, s: string) => [...s].forEach((c, i) => h.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); h.setUint32(4, 36 + data.length, true); w(8, 'WAVE'); w(12, 'fmt '); h.setUint32(16, 16, true);
    h.setUint16(20, 1, true); h.setUint16(22, 2, true); h.setUint32(24, 96000, true); h.setUint32(28, 96000 * 6, true);
    h.setUint16(32, 6, true); h.setUint16(34, 24, true); w(36, 'data'); h.setUint32(40, data.length, true);
    const m = await parseAudioFile('test.wav', new Blob([h.buffer, data]));
    expect(m.source).toMatchObject({ sampleRate: 96000, frames, bitDepth: 24, format: 's24le' });
    const x = await new PcmReader(m.source).read(0, frames);
    expect(x[2 * 16]).toBeCloseTo(Math.sin(1.6) * 0.5, 5);
    expect(x[2 * 16 + 1]).toBe(x[2 * 16]);
  });
});

describe('album from audio files', () => {
  const wav = (frames: number, rate: number, bits: 16 | 24, seed: number) => {
    const bytes = bits / 8, data = new Uint8Array(frames * bytes * 2), h = new DataView(new ArrayBuffer(44));
    for (let i = 0; i < data.length; i++) data[i] = (i * 31 + seed * 7) & 255;
    const w = (o: number, s: string) => [...s].forEach((c, i) => h.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); h.setUint32(4, 36 + data.length, true); w(8, 'WAVE'); w(12, 'fmt '); h.setUint32(16, 16, true);
    h.setUint16(20, 1, true); h.setUint16(22, 2, true); h.setUint32(24, rate, true); h.setUint32(28, rate * bytes * 2, true);
    h.setUint16(32, bytes * 2, true); h.setUint16(34, bits, true); w(36, 'data'); h.setUint32(40, data.length, true);
    return new Blob([h.buffer, data]);
  };
  it('joins files of the same format into one album, in name order', async () => {
    const { importFiles } = await import('../src/core/importer');
    const res = await importFiles([
      { name: 'Album X/02 - Second.wav', blob: wav(2000, 96000, 24, 2) },
      { name: 'Album X/01 - First one.wav', blob: wav(1000, 96000, 24, 1) },
      { name: 'Album X/03 - Third.wav', blob: wav(500, 96000, 24, 3) },
    ]);
    expect(res.errors).toEqual([]);
    expect(res.masters.length).toBe(1);
    const m = res.masters[0];
    expect(m.name).toBe('Album X');
    expect(m.tracks.map((t) => t.title)).toEqual(['First one', 'Second', 'Third']);
    expect(m.tracks.map((t) => [t.index1, t.end])).toEqual([[0, 1000], [1000, 3000], [3000, 3500]]);
    expect(m.source).toMatchObject({ sampleRate: 96000, bitDepth: 24, frames: 3500 });
    // Audio is continuous across the file boundary and identical to the files.
    const r = new PcmReader(m.source), x = await r.read(990, 20);
    const first = await new PcmReader((await parseAudioFile('a.wav', wav(1000, 96000, 24, 1))).source).read(990, 10);
    const second = await new PcmReader((await parseAudioFile('b.wav', wav(2000, 96000, 24, 2))).source).read(0, 10);
    expect([...x.subarray(0, 20)]).toEqual([...first]);
    expect([...x.subarray(20)]).toEqual([...second]);
  });
  it('keeps numbers that are part of the title, and separates mixed formats', async () => {
    const { importFiles } = await import('../src/core/importer');
    const a = await importFiles([{ name: '1979.wav', blob: wav(100, 44100, 16, 1) }, { name: '99 Luftballons.wav', blob: wav(100, 44100, 16, 2) }]);
    expect(a.masters[0].tracks.map((t) => t.title)).toEqual(['99 Luftballons', '1979']);
    const g = await importFiles([{ name: '99 Luftballons.wav', blob: wav(100, 44100, 16, 1) }, { name: '100 Years.wav', blob: wav(100, 44100, 16, 2) }]);
    expect(g.masters[0].tracks.map((t) => t.title)).toEqual(['99 Luftballons', '100 Years']);
    const b = await importFiles([{ name: 'a.wav', blob: wav(100, 44100, 16, 1) }, { name: 'b.wav', blob: wav(100, 96000, 24, 2) }]);
    expect(b.masters.length).toBe(2);
    expect(b.errors.length).toBe(1);
    const c = await importFiles([{ name: 'v1.wav', blob: wav(100, 44100, 16, 1) }, { name: 'v2.wav', blob: wav(100, 44100, 16, 2) }], undefined, false);
    expect(c.masters.length).toBe(2);
  });
});

import { decodeText, repairText } from '../src/core/formats/audiofile';
describe('text in tags and archive names', () => {
  it('reads UTF-8 and Latin-1 tags', () => {
    expect(decodeText(new TextEncoder().encode('Danses Médiévales – Fauré'))).toBe('Danses Médiévales – Fauré');
    expect(decodeText(Uint8Array.from([0x46, 0x61, 0x75, 0x72, 0xe9]))).toBe('Fauré');
  });
  it('repairs names read one byte per character and leaves others alone', () => {
    expect(repairText('Lauber - Danses MÃ©diÃ©vales')).toBe('Lauber - Danses Médiévales');
    expect(repairText('FaurÃ© - Fantaisie')).toBe('Fauré - Fantaisie');
    expect(repairText('Fauré - Fantaisie')).toBe('Fauré - Fantaisie');
    expect(repairText('Señor Ñu')).toBe('Señor Ñu');
  });
});
