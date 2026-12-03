/// <reference lib="webworker" />
import SparkMD5 from 'spark-md5';
import { Analyzer, type AnalyzerOptions } from './analysis';
import { PcmReader, type SourceDesc } from './source';

export interface AnalysisRequest {
  desc: SourceDesc;
  options: AnalyzerOptions;
  /** Files to hash (MD5), keyed by upper-case file name. */
  hash?: { name: string; blob: Blob }[];
}

self.onmessage = async (ev: MessageEvent<AnalysisRequest>) => {
  try {
    const { desc, options, hash } = ev.data;
    const reader = new PcmReader(desc);
    const an = new Analyzer(desc.sampleRate, desc.frames, options);
    const CH = 1 << 18;
    const hashBytes = (hash ?? []).reduce((s, h) => s + h.blob.size, 0);
    // Weight: audio analysis ~ 4 units/byte equivalent vs hashing 1.
    const total = desc.frames * 8 + hashBytes;
    let done = 0, last = 0;
    const tick = () => {
      const p = total ? done / total : 1;
      if (p - last >= 0.01) { last = p; (self as unknown as Worker).postMessage({ type: 'progress', value: p }); }
    };
    for (let f = 0; f < desc.frames; f += CH) {
      const x = await reader.read(f, CH);
      an.process(x);
      done += (x.length >> 1) * 8;
      tick();
    }
    const result = an.finish();
    if (hash?.length) {
      result.md5 = {};
      for (const h of hash) {
        const spark = new SparkMD5.ArrayBuffer();
        const step = 8 << 20;
        for (let o = 0; o < h.blob.size; o += step) {
          spark.append(await h.blob.slice(o, o + step).arrayBuffer());
          done += Math.min(step, h.blob.size - o);
          tick();
        }
        result.md5[h.name] = spark.end();
      }
    }
    const transfer = [result.energy.buffer, result.subPeak.buffer, result.wave.minL.buffer, result.wave.maxL.buffer, result.wave.minR.buffer, result.wave.maxR.buffer];
    (self as unknown as Worker).postMessage({ type: 'done', result }, transfer as Transferable[]);
  } catch (e) {
    (self as unknown as Worker).postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};
