// DDP Pocket playback processor. Plays a continuous queue of stereo chunks
// (gapless by construction: the whole master is one stream), reports the
// exact source position, and applies gain / monitoring mode.
class PlayerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.offset = 0;      // frames consumed in queue[0]
    this.buffered = 0;    // frames queued
    this.gen = 0;
    this.playing = false;
    this.gain = 1;
    this.targetGain = 1;
    this.mode = 'stereo';
    this.fade = 0;        // 0..1 play/pause & seek fade
    this.pos = 0;
    this.ended = false;
    this.lastReport = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'chunk') {
        if (m.gen !== this.gen) return;
        this.queue.push(m);
        this.buffered += m.data.length >> 1;
      } else if (m.type === 'flush') {
        this.gen = m.gen;
        this.queue = [];
        this.offset = 0;
        this.buffered = 0;
        this.fade = 0;
        this.ended = false;
        if (typeof m.pos === 'number') this.pos = m.pos;
      } else if (m.type === 'play') {
        this.playing = true;
        this.ended = false;
      } else if (m.type === 'pause') {
        this.playing = false;
      } else if (m.type === 'params') {
        if (typeof m.gain === 'number') this.targetGain = m.gain;
        if (m.mode) this.mode = m.mode;
        if (m.immediate) this.gain = this.targetGain;
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    const L = out[0];
    const R = out[1] || out[0];
    const n = L.length;
    const FADE = 1 / 256;
    let i = 0;
    if (this.playing || this.fade > 0) {
      for (; i < n; i++) {
        const head = this.queue[0];
        if (!head) break;
        const d = head.data;
        let l = d[2 * this.offset];
        let r = d[2 * this.offset + 1];
        switch (this.mode) {
          case 'mono': l = r = 0.5 * (l + r); break;
          case 'left': r = l; break;
          case 'right': l = r; break;
          case 'side': l = r = 0.5 * (l - r); break;
        }
        // Smooth gain and play/pause fades (click-free transport).
        this.gain += (this.targetGain - this.gain) * 0.002;
        if (this.playing) { if (this.fade < 1) this.fade = Math.min(1, this.fade + FADE); }
        else {
          this.fade -= FADE;
          if (this.fade <= 0) { this.fade = 0; L[i] = 0; R[i] = 0; i++; break; }
        }
        const g = this.gain * this.fade;
        L[i] = l * g;
        R[i] = r * g;
        this.pos = head.srcPos + (this.offset + 1) * head.srcStep;
        this.offset++;
        this.buffered--;
        if (this.offset >= d.length >> 1) {
          this.queue.shift();
          this.offset = 0;
          if (head.last && this.queue.length === 0) {
            this.ended = true;
            this.playing = false;
            this.fade = 0;
            i++;
            break;
          }
        }
      }
    }
    for (; i < n; i++) { L[i] = 0; R[i] = 0; }
    if (currentTime - this.lastReport > 0.02 || this.ended) {
      this.lastReport = currentTime;
      this.port.postMessage({ type: 'pos', gen: this.gen, pos: this.pos, buffered: this.buffered, playing: this.playing, ended: this.ended });
      if (this.ended) this.ended = false;
    }
    return true;
  }
}
registerProcessor('ddp-player', PlayerProcessor);
