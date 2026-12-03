import { create } from 'zustand';
import { Engine, type MonitorMode } from '../audio/engine';
import type { Master, Track } from '../core/types';
import type { Analysis } from '../core/analysis';
import { integratedLoudness } from '../core/analysis';
import { importFiles } from '../core/importer';
import type { NamedBlob } from '../core/ddp';
import { BUILTIN_PROFILES, type Profile } from '../core/qc';
import AnalysisWorker from '../core/analysis.worker?worker';
import { offline } from '../core/offline';
import { buildBundle, openBundle, RemoteBlob } from '../core/bundle';
import { fetchRetry, getToken, prepareCover, server, ServerError, type HistoryEntry, type Note, type SharedMaster, type VersionRef } from '../core/server';

export type Panel = 'tracks' | 'review' | 'scope' | 'meters' | 'qc' | 'ab' | 'info';
export type Look = 'ink' | 'paper';
export const LOOKS: { id: Look; name: string; swatch: string }[] = [
  { id: 'ink', name: 'Dark', swatch: 'linear-gradient(135deg, #ece6d8 0 50%, #0d0c0b 50%)' },
  { id: 'paper', name: 'Light', swatch: 'linear-gradient(135deg, #1d1a15 0 50%, #efe9dc 50%)' },
];

interface Settings {
  metering: boolean; profileId: string; customProfiles: Profile[]; volume: number; abMatch: boolean;
  look: Look; scopes: boolean; waveSize: 's' | 'm' | 'l';
}
const SETTINGS_KEY = 'ddp-pocket-settings-v1', WAVE_KEY = 'ddp-pocket-timeline';
function loadSettings(): Settings {
  const def: Settings = { metering: true, profileId: 'cd', customProfiles: [], volume: 1, abMatch: true, look: 'ink', scopes: true, waveSize: 'm' };
  try {
    const v = { ...def, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') };
    if (!LOOKS.some((l) => l.id === v.look)) v.look = def.look; // looks from earlier versions
    // Timeline height: the user's own choice if they made one, otherwise small on phones.
    const w = localStorage.getItem(WAVE_KEY);
    v.waveSize = w === 's' || w === 'm' || w === 'l' ? w : window.matchMedia('(max-width: 860px)').matches ? 's' : 'm';
    return v;
  } catch { return def; }
}

interface State extends Settings {
  masters: Master[];
  activeId: string | null;
  compareId: string | null;
  side: 'A' | 'B';
  abTrimDb: number;
  abOffsetSec: number;
  playing: boolean;
  monitor: MonitorMode;
  meterScope: 'album' | 'track';
  /** Index into the active master's tracks, and whether we are in its pause (INDEX 00). */
  trackIndex: number;
  inPause: boolean;
  busy: { label: string; fraction?: number } | null;
  errors: string[];
  panel: Panel;
  outputRate: number | null;
  resampling: boolean;
  /** Opened through a share link: read-only, no import. */
  artist: boolean;
  /** Share link could not be opened. */
  linkError: string | null;
  producer: { configured: boolean | null; signedIn: boolean; shares: SharedMaster[]; free: number | null };
  /** Master id -> share id, for masters already on the server. */
  shared: Record<string, string>;
  /** The artist's approval sheet is open. */
  reviewOpen: boolean;
  /** Shared masters kept on this device. */
  offline: SharedMaster[];
  /** What the server says about each opened share (cover, version…). */
  shareInfo: Record<string, SharedMaster>;
  /** Versions of the album behind each opened share, oldest first. */
  versions: Record<string, VersionRef[]>;
  /** Timeline comments received so far on every version of the album behind each opened share. */
  history: Record<string, HistoryEntry[]>;
  /** Timeline clicks leave a comment instead of moving the playhead (artist). */
  commentMode: boolean;
  /** The artist's comments not sent yet, per share. */
  notes: Record<string, Note[]>;
}

export const useStore = create<State>(() => ({
  ...loadSettings(),
  masters: [], activeId: null, compareId: null, side: 'A', abTrimDb: 0, abOffsetSec: 0,
  playing: false, monitor: 'stereo', meterScope: 'album', trackIndex: 0, inPause: false,
  busy: null, errors: [], panel: 'tracks', outputRate: null, resampling: false,
  artist: false, linkError: null, producer: { configured: null, signedIn: !!getToken(), shares: [], free: null }, shared: {}, reviewOpen: false, offline: offline.list(), shareInfo: {}, versions: {}, history: {}, commentMode: false, notes: {},
}));
const set = useStore.setState, get = useStore.getState;
const NOTES_KEY = 'ddp-pocket-notes-';
function loadNotes(shareId: string): Note[] {
  try { const v = JSON.parse(localStorage.getItem(NOTES_KEY + shareId) ?? '[]'); return Array.isArray(v) ? v.filter((n) => typeof n?.t === 'number' && typeof n?.text === 'string') : []; } catch { return []; }
}
function saveNotes(shareId: string, notes: Note[]) { try { localStorage.setItem(NOTES_KEY + shareId, JSON.stringify(notes)); } catch { /* private mode */ } }
document.documentElement.dataset.theme = get().look;

useStore.subscribe((s) => {
  const { metering, profileId, customProfiles, volume, abMatch, look, scopes, waveSize } = s;
  document.documentElement.dataset.theme = look;
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ metering, profileId, customProfiles, volume, abMatch, look, scopes, waveSize })); } catch { /* private mode */ }
});

export const engine = new Engine();
(globalThis as any).__ddpEngine = engine; // for diagnostics
const ddpFiles = new Map<string, Map<string, Blob>>();
const workers = new Map<string, Worker>();
const origins = new Map<string, NamedBlob[]>();
const sharedInfo = new Map<string, SharedMaster>();
/** Manifests of streamed shares, and masters whose audio is not (fully) on this device. */
const manifests = new Map<string, Blob>();
const streamed = new Set<string>();
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Non-reactive transport position (frames of master A), for 60 fps drawing. */
export const transport = { pos: 0 };

export const activeMaster = (s: State = get()) => s.masters.find((m) => m.id === s.activeId) ?? null;
export const compareMaster = (s: State = get()) => s.masters.find((m) => m.id === s.compareId) ?? null;
export const allProfiles = (s: State = get()) => [...BUILTIN_PROFILES, ...s.customProfiles];
export const activeProfile = (s: State = get()) => allProfiles(s).find((p) => p.id === s.profileId) ?? BUILTIN_PROFILES[0];

// ---------------------------------------------------------------- track lookup
export function locate(tracks: Track[], pos: number): { index: number; inPause: boolean } {
  let index = 0, inPause = false;
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    const start = i === 0 ? 0 : t.index0 ?? t.index1;
    if (pos >= start) { index = i; inPause = pos < t.index1; } else break;
  }
  return { index, inPause };
}

// ---------------------------------------------------------------- A/B mapping
function toA(posEngine: number): number {
  const s = get(), a = activeMaster(s), b = compareMaster(s);
  if (!a) return 0;
  if (s.side === 'A' || !b) return posEngine;
  return (posEngine / b.source.sampleRate - s.abOffsetSec) * a.source.sampleRate;
}
function fromA(posA: number): number {
  const s = get(), a = activeMaster(s), b = compareMaster(s);
  if (!a || s.side === 'A' || !b) return posA;
  return (posA / a.source.sampleRate + s.abOffsetSec) * b.source.sampleRate;
}
function wantRate(): number {
  const a = activeMaster(), b = compareMaster();
  return Math.max(a?.source.sampleRate ?? 44100, b?.source.sampleRate ?? 0);
}

export function abGains(s: State = get()): { a: number; b: number; matched: boolean } {
  const a = activeMaster(s), b = compareMaster(s);
  if (!a || !b) return { a: 0, b: 0, matched: false };
  let ga = 0, gb = s.abTrimDb, matched = false;
  if (s.abMatch && a.analysis?.loudness && b.analysis?.loudness) {
    const la = integratedLoudness(a.analysis, 0, a.analysis.frames), lb = integratedLoudness(b.analysis, 0, b.analysis.frames);
    if (Number.isFinite(la) && Number.isFinite(lb)) {
      const target = Math.min(la, lb);
      ga = target - la; gb = target - lb + s.abTrimDb; matched = true;
    }
  }
  return { a: ga, b: gb, matched };
}
function applyGain() {
  const s = get(), g = abGains(s);
  const db = s.compareId ? (s.side === 'A' ? g.a : g.b) : 0;
  engine.setGain(s.volume * Math.pow(10, db / 20));
}

engine.onError = (e) => set({ errors: ['Playback stopped: the audio could not be loaded (' + message(e) + '). Check your connection and press play again.'] });
engine.onUpdate = () => {
  const s = get(), a = activeMaster(s);
  transport.pos = a ? Math.max(0, Math.min(a.source.frames, toA(engine.position))) : 0;
  const patch: Partial<State> = {};
  if (s.playing !== engine.playing) patch.playing = engine.playing;
  if (a) {
    const l = locate(a.tracks, transport.pos);
    if (l.index !== s.trackIndex) patch.trackIndex = l.index;
    if (l.inPause !== s.inPause) patch.inPause = l.inPause;
  }
  if (s.outputRate !== engine.outputRate) patch.outputRate = engine.outputRate;
  if (s.resampling !== engine.resampling) patch.resampling = engine.resampling;
  if (Object.keys(patch).length) set(patch);
};

// ---------------------------------------------------------------- analysis
function patchMaster(id: string, patch: Partial<Master>) {
  set((s) => ({ masters: s.masters.map((m) => (m.id === id ? { ...m, ...patch } : m)) }));
}

export function runAnalysis(id: string) {
  const m = get().masters.find((x) => x.id === id);
  if (!m || streamed.has(id)) return; // streamed masters arrive already analysed
  workers.get(id)?.terminate();
  const w = new AnalysisWorker();
  workers.set(id, w);
  const files = ddpFiles.get(id);
  const hash = m.ddp?.checksums.length && files
    ? m.ddp.checksums.map((c) => ({ name: c.file.toUpperCase(), blob: files.get(c.file.toUpperCase())! })).filter((h) => h.blob)
    : undefined;
  patchMaster(id, { analysisProgress: 0, analysisError: undefined });
  w.onmessage = (e: MessageEvent<{ type: string; value?: number; result?: Analysis; message?: string }>) => {
    const d = e.data;
    if (d.type === 'progress') patchMaster(id, { analysisProgress: d.value });
    else if (d.type === 'done') { patchMaster(id, { analysis: d.result, analysisProgress: undefined }); w.terminate(); workers.delete(id); applyGain(); }
    else if (d.type === 'error') { patchMaster(id, { analysisError: d.message, analysisProgress: undefined }); w.terminate(); workers.delete(id); }
  };
  w.onerror = (e) => { patchMaster(id, { analysisError: e.message || 'Analysis failed.', analysisProgress: undefined }); workers.delete(id); };
  w.postMessage({
    desc: m.source,
    options: {
      loudness: get().metering,
      boundaries: m.tracks.flatMap((t) => [t.index0 ?? t.index1, t.index1]),
      bitDepth: m.source.bitDepth, isFloat: m.source.isFloat,
    },
    hash,
  });
}

/** Coarse outline of a master (peak per slice, 0–255) for disc thumbnails. */
function ringOf(m: Master, n = 120): number[] {
  const w = m.analysis?.wave;
  if (!w) return [];
  const out: number[] = [], per = w.minL.length / n;
  for (let i = 0; i < n; i++) {
    let pk = 0;
    for (let k = Math.floor(i * per); k < Math.max(Math.floor(i * per) + 1, Math.floor((i + 1) * per)) && k < w.minL.length; k++) pk = Math.max(pk, -w.minL[k], w.maxL[k], -w.minR[k], w.maxR[k]);
    out.push(Math.round((pk / 32767) * 255));
  }
  return out;
}

// ---------------------------------------------------------------- actions
export const actions = {
  async importFiles(files: NamedBlob[], album = true) {
    if (!files.length) return [];
    set({ busy: { label: 'Reading files' }, errors: [] });
    try {
      const res = await importFiles(files, (label, fraction) => set({ busy: { label, fraction } }), album);
      for (const [id, f] of res.ddpFiles) ddpFiles.set(id, f);
      for (const [id, f] of res.origins) origins.set(id, f);
      if (res.masters.length) {
        const hadActive = !!get().activeId;
        set((s) => ({ masters: [...s.masters, ...res.masters] }));
        for (const m of res.masters) runAnalysis(m.id);
        if (!hadActive) await actions.activate(res.masters[0].id);
        else if (!get().compareId && res.masters.length === 1) set({ panel: 'ab' });
      }
      set({ errors: res.errors });
      return res.masters;
    } catch (e) {
      set({ errors: [e instanceof Error ? e.message : String(e)] });
    } finally { set({ busy: null }); }
    return [];
  },
  /** Open masters hosted next to the app (masters/ folder) or at a full HTTPS URL. */
  async importUrls(refs: string[]) {
    const files: NamedBlob[] = [], errors: string[] = [];
    for (const ref of refs) {
      const name = decodeURIComponent(ref.split(/[?#]/)[0].split('/').pop() || 'master');
      try {
        if (!/^https?:\/\//i.test(ref) && (ref.includes('..') || ref.startsWith('/'))) throw new Error('invalid master name');
        const url = /^https?:\/\//i.test(ref) ? ref : new URL('masters/' + ref.split('/').map(encodeURIComponent).join('/'), document.baseURI).href;
        set({ busy: { label: `Downloading ${name}`, fraction: 0 } });
        const res = await fetch(url);
        if (!res.ok || !res.body) throw new Error(res.status === 404 ? 'file not found on the server' : `server answered ${res.status}`);
        if ((res.headers.get('content-type') ?? '').includes('text/html')) throw new Error('file not found on the server');
        const total = +(res.headers.get('content-length') ?? 0);
        const reader = res.body.getReader();
        const blobs: Blob[] = [];
        let pending: BlobPart[] = [], pendingBytes = 0, got = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          pending.push(value); pendingBytes += value.length; got += value.length;
          if (pendingBytes > 16 << 20) { blobs.push(new Blob(pending)); pending = []; pendingBytes = 0; }
          set({ busy: { label: `Downloading ${name}`, fraction: total ? got / total : undefined } });
        }
        blobs.push(new Blob(pending));
        files.push({ name, blob: new Blob(blobs) });
      } catch (e) {
        errors.push(`${name}: could not be downloaded (${e instanceof TypeError ? 'network error or access not allowed by the server' : e instanceof Error ? e.message : String(e)}).`);
      }
    }
    if (files.length) await actions.importFiles(files, false); // linked files stay separate masters, for A/B
    set((s) => ({ busy: null, errors: [...errors, ...s.errors] }));
  },
  async activate(id: string) {
    const m = get().masters.find((x) => x.id === id);
    if (!m) return;
    engine.pause();
    const at = locate(m.tracks, 0);
    set((s) => ({ activeId: id, side: 'A', compareId: s.compareId === id ? null : s.compareId, trackIndex: at.index, inPause: at.inPause, abOffsetSec: 0 }));
    transport.pos = 0;
    await engine.setSource(m.source, 0, wantRate());
    applyGain();
  },
  remove(id: string) {
    const s = get();
    workers.get(id)?.terminate(); workers.delete(id); ddpFiles.delete(id); origins.delete(id);
    const masters = s.masters.filter((m) => m.id !== id);
    if (s.compareId === id) void actions.setCompare(null);
    set({ masters });
    if (s.activeId === id) {
      if (masters.length) void actions.activate(masters[0].id);
      else { void engine.unload(); transport.pos = 0; set({ activeId: null, compareId: null, side: 'A', playing: false }); }
    }
  },
  async setCompare(id: string | null) {
    const s = get(), a = activeMaster(s);
    if (!a) return;
    const pos = transport.pos;
    set({ compareId: id && id !== a.id ? id : null, side: 'A' });
    await engine.setSource(a.source, pos, wantRate());
    applyGain();
  },
  async setSide(side: 'A' | 'B') {
    const s = get(), a = activeMaster(s), b = compareMaster(s);
    if (!a || !b || s.side === side) return;
    const pos = transport.pos;
    set({ side });
    const src = side === 'A' ? a : b;
    applyGain();
    await engine.setSource(src.source, fromA(pos), wantRate());
    applyGain();
  },
  toggleSide() { void actions.setSide(get().side === 'A' ? 'B' : 'A'); },
  setAb(patch: Partial<Pick<State, 'abTrimDb' | 'abOffsetSec' | 'abMatch'>>) {
    const pos = transport.pos;
    set(patch);
    applyGain();
    if ('abOffsetSec' in patch && get().side === 'B') engine.seek(fromA(pos));
  },
  play() { void engine.play().catch((e) => set({ errors: ['Audio output could not be started: ' + (e instanceof Error ? e.message : String(e))] })); },
  pause() { engine.pause(); },
  toggle() { if (engine.playing) engine.pause(); else actions.play(); },
  seek(posA: number) {
    const a = activeMaster();
    if (!a) return;
    transport.pos = Math.max(0, Math.min(a.source.frames, posA));
    engine.seek(fromA(transport.pos));
  },
  seekBy(seconds: number) { const a = activeMaster(); if (a) actions.seek(transport.pos + seconds * a.source.sampleRate); },
  playTrack(i: number) {
    const a = activeMaster();
    if (!a?.tracks[i]) return;
    actions.seek(a.tracks[i].index1);
    if (!engine.playing) actions.play();
  },
  next() {
    const a = activeMaster();
    if (!a) return;
    const { index, inPause } = locate(a.tracks, transport.pos);
    const target = inPause ? index : index + 1;
    if (target < a.tracks.length) actions.seek(a.tracks[target].index1);
  },
  prev() {
    const a = activeMaster();
    if (!a) return;
    const { index, inPause } = locate(a.tracks, transport.pos);
    const t = a.tracks[index];
    const back = inPause || transport.pos - t.index1 < a.source.sampleRate * 2;
    actions.seek(back && index > 0 ? a.tracks[index - 1].index1 : t.index1);
  },
  /** Close everything and return to the album list. */
  closeAll() {
    for (const m of get().masters) { workers.get(m.id)?.terminate(); workers.delete(m.id); ddpFiles.delete(m.id); origins.delete(m.id); }
    void engine.unload(); transport.pos = 0;
    set({ masters: [], activeId: null, compareId: null, side: 'A', playing: false, shared: {}, errors: [] });
    void actions.producerRefresh().catch(() => {});
  },
  setMonitor(monitor: MonitorMode) { set({ monitor }); engine.setMode(monitor); },
  setVolume(volume: number) { set({ volume }); applyGain(); },
  setMetering(on: boolean) {
    set({ metering: on });
    if (on) for (const m of get().masters) if (!m.analysis?.loudness) runAnalysis(m.id);
  },
  setProfile(profileId: string) { set({ profileId }); },
  saveProfile(p: Profile) {
    set((s) => ({ customProfiles: s.customProfiles.some((x) => x.id === p.id) ? s.customProfiles.map((x) => (x.id === p.id ? p : x)) : [...s.customProfiles, p], profileId: p.id }));
  },
  deleteProfile(id: string) { set((s) => ({ customProfiles: s.customProfiles.filter((p) => p.id !== id), profileId: s.profileId === id ? 'cd' : s.profileId })); },
  setPanel(panel: Panel) { set({ panel }); },
  setReview(reviewOpen: boolean) { set({ reviewOpen }); },
  setLook(look: Look) { set({ look }); },
  setWaveSize(waveSize: 's' | 'm' | 'l') { set({ waveSize }); try { localStorage.setItem(WAVE_KEY, waveSize); } catch { /* private mode */ } },
  toggleScopes() { set((s) => ({ scopes: !s.scopes })); },
  setMeterScope(meterScope: 'album' | 'track') { set({ meterScope }); },
  dismissErrors() { set({ errors: [] }); },

  // ------------------------------------------------------------ share links (artist side)
  async openShared(ids: string[], asArtist = true, latest = asArtist) {
    set({ artist: asArtist, linkError: null });
    for (let id of ids) {
      try {
        set({ busy: { label: 'Opening master' } });
        let det: { master: SharedMaster; versions: VersionRef[]; history: HistoryEntry[] } | null = null, failure: unknown = null;
        try {
          det = await server.details(id);
          // The link an artist received always opens the latest version of the album.
          const last = det.versions[det.versions.length - 1];
          if (latest && last && last.id !== id) { id = last.id; det = await server.details(id); }
        } catch (e) { det = null; failure = e; }
        const vers = det?.versions ?? [];
        const remember = (info: SharedMaster) => {
          const group = vers.length ? vers : [{ id, version: info.version ?? 1, created: info.created }];
          set((s) => ({
            shareInfo: { ...s.shareInfo, [id]: info },
            versions: { ...s.versions, ...Object.fromEntries(group.map((v) => [v.id, group])) },
            history: det ? { ...s.history, ...Object.fromEntries(group.map((v) => [v.id, det!.history])) } : s.history,
            notes: { ...s.notes, [id]: loadNotes(id) },
          }));
        };
        const already = Object.entries(get().shared).find(([, v]) => v === id)?.[0];
        if (already && get().masters.some((m) => m.id === already)) { if (det) remember(det.master); await actions.activate(already); continue; }
        let info = det?.master ?? offline.meta(id);
        let blob = await offline.get(id);
        if (!det) {
          // Withdrawn by the producer: the offline copy goes too.
          if (failure instanceof ServerError && failure.status === 404) { await offline.remove(id); set({ offline: offline.list() }); throw failure; }
          if (!blob || !info) throw new Error(failure instanceof ServerError && failure.status === 0
            ? 'You are offline and this master is not saved on this device.' : message(failure));
        }
        // Fast path: the share carries a manifest, so it opens at once and streams.
        let manifest = blob ? await offline.manifest(id) : null;
        if (!manifest && !blob && info!.streamable) {
          const res = await fetchRetry(server.manifestUrl(id));
          if (res.ok) manifest = await res.blob();
        }
        let masters: Master[];
        if (manifest) {
          const url = server.fileUrl(id);
          const m = await openBundle(manifest, blob ?? new RemoteBlob(url, 0, info!.size, info!.size));
          manifests.set(id, manifest);
          if (!blob) streamed.add(m.id);
          const hadActive = !!get().activeId;
          set((s) => ({ masters: [...s.masters, m] }));
          if (!hadActive) await actions.activate(m.id);
          masters = [m];
        } else {
          if (!blob) {
            // Older share without a manifest: the whole master has to be downloaded first.
            try {
              const res = await fetch(server.fileUrl(id));
              if (!res.ok || !res.body) throw new Error('This link is no longer available.');
              const reader = res.body.getReader();
              const blobs: Blob[] = [];
              let pending: BlobPart[] = [], bytes = 0, got = 0;
              for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                pending.push(value); bytes += value.length; got += value.length;
                if (bytes > 16 << 20) { blobs.push(new Blob(pending)); pending = []; bytes = 0; }
                set({ busy: { label: `Downloading ${info!.title}`, fraction: got / info!.size } });
              }
              blobs.push(new Blob(pending));
              blob = new Blob(blobs);
            } catch (e) {
              if (!(e instanceof TypeError)) throw e;
              throw new Error(`"${info!.title}" was shared with an earlier version of DDP Pocket and must be downloaded in full (${(info!.size / (1 << 20)).toFixed(0)} MB), which this device or connection could not complete. ` +
                (asArtist ? 'Ask the studio to share it again: it will then open instantly.' : 'Delete it and share it again from a computer: it will then open instantly, on phones too.'));
            }
          }
          masters = await actions.importFiles([{ name: info!.name, blob }]);
          if (!masters.length) throw new Error(get().errors[0] ?? 'This master could not be opened.');
        }
        const title = info!.title;
        set((s) => ({
          masters: s.masters.map((m) => (masters.some((x) => x.id === m.id) && masters.length === 1 ? { ...m, name: title } : m)),
          shared: { ...s.shared, ...Object.fromEntries(masters.map((m) => [m.id, id])) },
        }));
        sharedInfo.set(id, info!);
        remember(info!);
      } catch (e) {
        if (!asArtist) { set({ busy: null, errors: [message(e)] }); return; }
        set({ busy: null, linkError: e instanceof TypeError ? 'The server cannot be reached. Check your connection and reload.' : message(e), errors: [] });
        return;
      }
    }
    set({ busy: null });
  },
  /** Open another version of the album being played. */
  async openVersion(shareId: string) {
    actions.pause();
    await actions.openShared([shareId], get().artist, false);
    const mid = Object.entries(get().shared).find(([, v]) => v === shareId)?.[0];
    if (mid && get().activeId !== mid) await actions.activate(mid);
  },
  // ------------------------------------------------------------ comments on the timeline (artist)
  setCommentMode(commentMode: boolean) { set({ commentMode }); },
  addNote(shareId: string, t: number, text: string) {
    const list = [...(get().notes[shareId] ?? []), { t: Math.round(t * 100) / 100, text: text.trim() }].sort((a, b) => a.t - b.t);
    saveNotes(shareId, list); set((s) => ({ notes: { ...s.notes, [shareId]: list } }));
  },
  removeNote(shareId: string, index: number) {
    const list = (get().notes[shareId] ?? []).filter((_, i) => i !== index);
    saveNotes(shareId, list); set((s) => ({ notes: { ...s.notes, [shareId]: list } }));
  },
  updateNote(shareId: string, index: number, text: string) {
    const list = (get().notes[shareId] ?? []).map((n, i) => (i === index ? { ...n, text: text.trim() } : n));
    saveNotes(shareId, list); set((s) => ({ notes: { ...s.notes, [shareId]: list } }));
  },
  /** Fetch again the comments received on every version of this album (after sending new ones). */
  async refreshComments(shareId: string) {
    try {
      const d = await server.details(shareId);
      const ids = d.versions.length ? d.versions.map((v) => v.id) : [shareId];
      set((s) => ({ history: { ...s.history, ...Object.fromEntries(ids.map((i) => [i, d.history])) } }));
    } catch { /* shown again next time the link is opened */ }
  },
  /** The studio ticks a comment as dealt with: the artist sees it on the link. */
  async setNoteDone(shareId: string, at: number, index: number, done: boolean) {
    const mark = (stamp: number) => {
      const patch = (notes: Note[]) => notes.map((n, i) => (i === index ? { ...n, done: stamp } : n));
      set((s) => ({
        history: Object.fromEntries(Object.entries(s.history).map(([k, list]) => [k, list.map((h) => (h.id === shareId && h.at === at ? { ...h, notes: patch(h.notes) } : h))])),
        producer: { ...s.producer, shares: s.producer.shares.map((x) => (x.id === shareId ? { ...x, feedback: x.feedback?.map((f) => (f.at === at ? { ...f, notes: patch(f.notes ?? []) } : f)) } : x)) },
      }));
    };
    // Shown at once; put back if the server refuses.
    mark(done ? Math.floor(Date.now() / 1000) : 0);
    try { await server.resolve(shareId, at, index, done); }
    catch (e) { mark(done ? 0 : Math.floor(Date.now() / 1000)); throw e; }
  },
  clearNotes(shareId: string) { saveNotes(shareId, []); set((s) => ({ notes: { ...s.notes, [shareId]: [] } })); },
  /** Set or remove the album picture (all versions of the album). */
  async setCover(shareId: string, picture: Blob | null) {
    await server.setCover(shareId, picture ? await prepareCover(picture) : null);
    await actions.producerRefresh();
    const fresh = get().producer.shares.find((x) => x.id === shareId);
    if (fresh) set((s) => ({ shareInfo: { ...s.shareInfo, [shareId]: fresh } }));
  },
  /** Name an album made from audio files (they carry no album text of their own). */
  renameAlbum(id: string, title: string, performer: string) {
    const m = get().masters.find((x) => x.id === id);
    if (!m || m.kind !== 'file' || !title.trim()) return;
    patchMaster(id, { name: title.trim(), album: { ...m.album, title: title.trim(), performer: performer.trim() || undefined } });
  },
  /** Keep (or stop keeping) the shared master on this device. */
  async setOffline(masterId: string, keep: boolean) {
    const shareId = get().shared[masterId], info = shareId ? sharedInfo.get(shareId) : undefined;
    if (!shareId || !info) return;
    if (keep) {
      const manifest = manifests.get(shareId);
      let blob = origins.get(masterId)?.[0]?.blob;
      if (!blob) {
        // Streamed so far: fetch the whole master once to keep it on the device.
        const res = await fetch(server.fileUrl(shareId));
        if (!res.ok || !res.body) throw new Error('The master could not be downloaded. Check your connection.');
        const reader = res.body.getReader();
        const blobs: Blob[] = [];
        let pending: BlobPart[] = [], bytes = 0, got = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            pending.push(value); bytes += value.length; got += value.length;
            if (bytes > 16 << 20) { blobs.push(new Blob(pending)); pending = []; bytes = 0; }
            set({ busy: { label: 'Saving for offline listening', fraction: got / info.size } });
          }
        } finally { set({ busy: null }); }
        blobs.push(new Blob(pending));
        blob = new Blob(blobs);
        if (blob.size !== info.size) throw new Error('The download was interrupted. Try again.');
      }
      let cover: Blob | null = null;
      if (info.cover) { try { const r = await fetch(server.coverUrl(shareId, info.cover)); if (r.ok) cover = await r.blob(); } catch { /* optional */ } }
      await offline.save(info, blob, manifest, cover);
    } else await offline.remove(shareId);
    set({ offline: offline.list() });
  },

  // ------------------------------------------------------------ producer access
  async producerStatus() {
    try {
      const st = await server.status();
      set((s) => ({ producer: { ...s.producer, configured: st.configured, signedIn: st.signedIn } }));
      if (st.signedIn) await actions.producerRefresh();
    } catch {
      // Server unreachable (offline): a producer who signed in before can still work locally.
      set((s) => ({ producer: { ...s.producer, configured: null, signedIn: !!getToken() } }));
    }
  },
  async producerRefresh() {
    try {
      const l = await server.list();
      set((s) => ({ producer: { ...s.producer, signedIn: true, shares: l.masters, free: l.free } }));
    } catch (e) {
      if (e instanceof ServerError && e.status === 401) { server.logout(); set((s) => ({ producer: { ...s.producer, signedIn: false, shares: [] } })); }
      throw e;
    }
  },
  async producerSignIn(password: string, setup: boolean) {
    if (setup) await server.setup(password); else await server.login(password);
    set((s) => ({ producer: { ...s.producer, configured: true, signedIn: true } }));
    await actions.producerRefresh();
  },
  producerSignOut() { server.logout(); set((s) => ({ producer: { ...s.producer, signedIn: false, shares: [] } })); },
  /** Upload the master's original files and return the share link. */
  async shareMaster(id: string, onProgress: (label: string, f: number) => void, title?: string, artist?: string, opts: { cover?: Blob | null; group?: string } = {}): Promise<string> {
    const m = get().masters.find((x) => x.id === id), files = origins.get(id);
    if (!m || !files?.length) throw new Error('The original files of this master are no longer available. Open it again.');
    // Wait for the analysis: it travels with the upload so the artist does not have to redo it.
    for (let i = 0; i < 1800; i++) {
      const cur = get().masters.find((x) => x.id === id);
      if (!cur) throw new Error('This master was closed.');
      if (cur.analysisError) throw new Error('The analysis failed: ' + cur.analysisError);
      if (cur.analysis && cur.analysisProgress === undefined) break;
      onProgress('Analysing', cur.analysisProgress ?? 0);
      await new Promise((r) => setTimeout(r, 250));
    }
    let ready = get().masters.find((x) => x.id === id)!;
    // Audio files carry no album text of their own: what the producer types here is what the artist sees.
    if (ready.kind === 'file' && title?.trim()) {
      ready = { ...ready, name: title.trim(), album: { ...ready.album, title: title.trim(), performer: artist?.trim() || ready.album.performer } };
      patchMaster(id, { name: ready.name, album: ready.album });
    }
    const ddp = ddpFiles.get(id);
    const { bundle, manifest } = buildBundle(ready, ddp ? [...ddp].map(([name, blob]) => ({ name, blob })) : files.length === 1 && ready.source.segments.every((s) => s.blob === files[0].blob) ? files.map((f) => ({ name: f.name, blob: f.blob })) : []);
    const sm = await server.upload(bundle, {
      title: title?.trim() || m.album.title || m.name, artist: artist?.trim() ?? m.album.performer ?? '', name: 'bundle.bin', kind: m.kind,
      tracks: m.tracks.length, duration: m.source.frames / m.source.sampleRate, ring: ringOf(ready), ...(opts.group ? { group: opts.group } : {}),
    }, (f) => onProgress('Uploading', f), manifest);
    if (opts.cover) { try { await server.setCover(sm.id, await prepareCover(opts.cover)); } catch { /* the album is shared; the picture can be added again */ } }
    set((s) => ({ shared: { ...s.shared, [id]: sm.id } }));
    await actions.producerRefresh();
    const fresh = get().producer.shares.find((x) => x.id === sm.id) ?? sm;
    const group = get().producer.shares.filter((x) => (x.group ?? x.id) === (fresh.group ?? fresh.id)).map((x) => ({ id: x.id, version: x.version ?? 1, created: x.created })).sort((a, b) => a.version - b.version);
    set((s) => ({ shareInfo: { ...s.shareInfo, [sm.id]: fresh }, versions: { ...s.versions, [sm.id]: group.length ? group : [{ id: sm.id, version: 1, created: sm.created }] } }));
    return server.linkFor(sm.id);
  },
  async unshare(shareId: string) {
    await server.remove(shareId);
    set((s) => ({ shared: Object.fromEntries(Object.entries(s.shared).filter(([, v]) => v !== shareId)) }));
    await actions.producerRefresh();
  },
};
