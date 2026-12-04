// Playback engine. The whole master is streamed as one continuous PCM
// timeline into an AudioWorklet: track changes are only PQ markers on that
// timeline, so playback is gapless and pauses are reproduced sample-exactly.
import { PcmReader, type SourceDesc } from '../core/source';
import { Resampler } from './resampler';

export type MonitorMode = 'stereo' | 'mono' | 'left' | 'right' | 'side';

/** Tell iOS this page is a media player (not sound effects): it then plays with the ring/silent switch on silent. */
function declarePlayback() {
  const session = (navigator as any).audioSession;
  if (session) { try { session.type = 'playback'; } catch { /* not settable */ } }
}
declarePlayback(); // as early as possible: before any audio context exists

export class Engine {
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private requestedRate = 0;
  private desc: SourceDesc | null = null;
  private reader: PcmReader | null = null;
  private wantRate = 44100;
  private resampler: Resampler | null = null;
  private gen = 0;
  private feedPos = 0;
  private fedLast = false;
  private feeding = false;
  private buffered = 0;
  private gain = 1;
  private mode: MonitorMode = 'stereo';
  private starting: Promise<void> | null = null;
  /** Recently fed source audio, kept for the live scopes. */
  private recent: { pos: number; data: Float32Array }[] = [];
  private reportedAt = 0;

  /** Position in frames of the current source. */
  position = 0;
  playing = false;
  onUpdate: (() => void) | null = null;
  onEnded: (() => void) | null = null;
  /** Audio could not be read (e.g. the connection dropped while streaming). */
  onError: ((e: unknown) => void) | null = null;

  /** Sample rate of the audio device context (null before first playback). */
  get outputRate(): number | null { return this.ctx?.sampleRate ?? null; }
  get resampling(): boolean { return !!this.ctx && !!this.desc && this.ctx.sampleRate !== this.desc.sampleRate; }

  private async ensureReady(): Promise<void> {
    if (this.ctx && this.node && this.requestedRate === this.wantRate) return;
    if (this.starting) return this.starting;
    this.starting = (async () => {
      if (this.ctx) { try { await this.ctx.close(); } catch { /* ignore */ } this.ctx = null; this.node = null; }
      const AC: typeof AudioContext = window.AudioContext ?? (window as any).webkitAudioContext;
      let ctx: AudioContext;
      try { ctx = new AC({ sampleRate: this.wantRate, latencyHint: 'playback' }); }
      catch { ctx = new AC({ latencyHint: 'playback' }); }
      this.requestedRate = this.wantRate;
      await ctx.audioWorklet.addModule(import.meta.env.BASE_URL + 'worklet.js');
      const node = new AudioWorkletNode(ctx, 'ddp-player', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      node.port.onmessage = (e) => this.onMessage(e.data);
      node.connect(ctx.destination);
      ctx.onstatechange = () => {
        if (this.ctx === ctx && ctx.state !== 'running' && this.playing) {
          this.playing = false;
          node.port.postMessage({ type: 'pause' });
          this.onUpdate?.();
        }
      };
      this.ctx = ctx; this.node = node;
      node.port.postMessage({ type: 'params', gain: this.gain, mode: this.mode, immediate: true });
      this.configure();
      this.flush(this.position);
    })();
    try { await this.starting; } finally { this.starting = null; }
  }

  private configure() {
    if (!this.ctx || !this.desc) return;
    this.resampler = this.ctx.sampleRate !== this.desc.sampleRate ? new Resampler(this.desc.sampleRate, this.ctx.sampleRate) : null;
  }

  private onMessage(m: { type: string; gen: number; pos: number; buffered: number; playing: boolean; ended: boolean }) {
    if (m.type !== 'pos' || m.gen !== this.gen) return;
    this.buffered = m.buffered;
    if (this.playing || m.ended) { this.position = Math.min(this.desc?.frames ?? 0, m.pos); this.reportedAt = performance.now(); }
    if (m.ended) {
      this.playing = false;
      this.position = this.desc?.frames ?? 0;
      this.onEnded?.();
    }
    this.onUpdate?.();
    void this.pump();
  }

  private flush(pos: number) {
    this.gen++;
    this.feedPos = Math.floor(pos);
    this.fedLast = false;
    this.buffered = 0;
    this.recent = [];
    this.resampler?.reset();
    this.node?.port.postMessage({ type: 'flush', gen: this.gen, pos });
    void this.pump();
  }

  private async pump() {
    if (this.feeding || !this.node || !this.ctx || !this.reader || !this.desc) return;
    this.feeding = true;
    try {
      for (;;) {
        // How far ahead of the playhead audio has been queued, in seconds. Measured from
        // positions rather than from the audio thread's queue reports, which lag behind what
        // was just sent and used to cause several seconds of over-buffering.
        const lead = (this.feedPos - this.position) / this.desc.sampleRate;
        if (this.fedLast || lead >= (this.playing ? 2.5 : 0.6)) break;
        const gen = this.gen, desc = this.desc, reader = this.reader, start = this.feedPos;
        const want = Math.round(desc.sampleRate * 0.25);
        const data = await reader.read(start, want);
        if (gen !== this.gen || !this.node) continue; // a seek happened while reading
        const frames = data.length >> 1;
        const last = start + frames >= desc.frames;
        // Keep what the instruments may still need: everything from 2 s behind the playhead on.
        this.recent.push({ pos: start, data: data.slice() });
        const keepFrom = this.position - 2 * desc.sampleRate;
        while (this.recent.length > 1 && (this.recent[0].pos + (this.recent[0].data.length >> 1) < keepFrom || this.recent.length > 240)) this.recent.shift();
        let out = data, step = 1;
        if (this.resampler) { out = this.resampler.process(data); step = this.resampler.step; }
        this.feedPos = start + frames;
        this.fedLast = last;
        if (out.length || last) {
          const payload = out.byteOffset === 0 && out.byteLength === out.buffer.byteLength ? out : out.slice();
          this.node.port.postMessage({ type: 'chunk', gen, data: payload, srcPos: start, srcStep: step, last }, [payload.buffer]);
          this.buffered += payload.length >> 1;
        }
      }
    } catch (e) {
      this.pause();
      this.onError?.(e);
    } finally { this.feeding = false; }
  }

  /** Select the source to play. `wantRate` is the preferred device rate. */
  async setSource(desc: SourceDesc, pos: number, wantRate: number): Promise<void> {
    this.desc = desc;
    this.reader = new PcmReader(desc);
    this.wantRate = wantRate;
    this.position = Math.max(0, Math.min(desc.frames, pos));
    if (!this.ctx) return;
    if (this.requestedRate !== wantRate) {
      const was = this.playing;
      this.playing = false;
      await this.ensureReady();
      if (was) await this.play();
    } else {
      this.configure();
      this.flush(this.position);
    }
    this.onUpdate?.();
  }

  /** Silent looping element used on iPhones without the audio-session setting (see mediaPlayback). */
  private keepAlive: HTMLAudioElement | null = null;
  /**
   * On iPhone and iPad, web audio is treated like a game's sound effects and muted by the ring/silent switch.
   * Declaring the page a media player makes it behave like a music app: it plays with the switch on silent.
   * Must run inside the tap that starts playback.
   */
  private mediaPlayback() {
    declarePlayback();
    // Belt and braces: an audio element that is playing also switches the whole page to media playback,
    // on every iOS version, whether or not the setting above is honoured.
    if (!/iP(hone|ad|od)/.test(navigator.userAgent) && !(navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent))) return;
    try {
      if (!this.keepAlive) {
        const sr = 8000, n = sr / 2, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
        const w = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
        w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
        v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
        const el = new Audio(URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })));
        el.loop = true; el.setAttribute('playsinline', ''); el.preload = 'auto';
        this.keepAlive = el;
      }
      void this.keepAlive.play().catch(() => { /* refused: playback then follows the silent switch, as before */ });
    } catch { /* ignore */ }
  }

  async play(): Promise<void> {
    if (!this.desc) return;
    this.mediaPlayback();
    await this.ensureReady();
    if (!this.ctx || !this.node) return;
    if (this.position >= this.desc.frames - 1) { this.position = 0; this.flush(0); }
    if (this.ctx.state !== 'running') await this.ctx.resume();
    this.playing = true;
    this.node.port.postMessage({ type: 'play' });
    this.onUpdate?.();
    void this.pump();
  }

  pause() {
    this.playing = false;
    this.keepAlive?.pause();
    this.node?.port.postMessage({ type: 'pause' });
    this.onUpdate?.();
  }

  seek(pos: number) {
    if (!this.desc) return;
    this.position = Math.max(0, Math.min(this.desc.frames, pos));
    if (this.node) this.flush(this.position);
    this.onUpdate?.();
  }

  /** Smooth playhead position (the audio thread reports every 20 ms). */
  get livePosition(): number {
    if (!this.playing || !this.desc) return this.position;
    return Math.min(this.desc.frames, this.position + ((performance.now() - this.reportedAt) / 1000) * this.desc.sampleRate);
  }
  get sampleRate(): number { return this.desc?.sampleRate ?? 44100; }

  /**
   * The `n` source frames just played (interleaved stereo), for meters and scopes.
   * Returns false when nothing is playing, leaving `out` untouched.
   */
  /** Diagnostics for the live instruments. */
  readonly stats = { peeks: 0, empty: 0, partial: 0 };

  peek(out: Float32Array): boolean {
    if (!this.playing) return false;
    this.stats.peeks++;
    const n = out.length >> 1, end = Math.floor(this.livePosition), start = end - n;
    out.fill(0);
    let any = false, covered = 0;
    for (const c of this.recent) {
      const cn = c.data.length >> 1, a = Math.max(start, c.pos), b = Math.min(end, c.pos + cn);
      if (b <= a) continue;
      out.set(c.data.subarray((a - c.pos) * 2, (b - c.pos) * 2), (a - start) * 2);
      any = true; covered += b - a;
    }
    if (!any) this.stats.empty++; else if (covered < n) this.stats.partial++;
    return any;
  }

  setGain(linear: number) { this.gain = linear; this.node?.port.postMessage({ type: 'params', gain: linear }); }
  setMode(mode: MonitorMode) { this.mode = mode; this.node?.port.postMessage({ type: 'params', mode }); }

  async unload() {
    this.pause();
    this.desc = null; this.reader = null; this.position = 0;
    this.gen++;
    this.node?.port.postMessage({ type: 'flush', gen: this.gen, pos: 0 });
  }
}
