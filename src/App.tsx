import { useEffect, useRef, useState } from 'react';
import { actions, activeMaster, useStore, type Panel } from './state/store';
import type { NamedBlob } from './core/ddp';
import { fmtRate } from './core/util';
import { Waveform } from './ui/Waveform';
import { TrackList } from './ui/TrackList';
import { Transport } from './ui/Transport';
import { MetersPanel } from './ui/MetersPanel';
import { QcPanel } from './ui/QcPanel';
import { AbPanel } from './ui/AbPanel';
import { InfoPanel } from './ui/InfoPanel';
import { Icon } from './ui/Icon';
import { useMedia } from './ui/hooks';

const named = (files: Iterable<File>): NamedBlob[] => [...files].map((f) => ({ name: (f as any).webkitRelativePath || f.name, blob: f }));

/** Read dropped items, descending into folders. */
async function fromDrop(dt: DataTransfer): Promise<NamedBlob[]> {
  const entries = [...dt.items].map((i) => (i as any).webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return named(dt.files);
  const out: NamedBlob[] = [];
  const walk = async (e: any, path: string): Promise<void> => {
    if (e.isFile) {
      const f: File = await new Promise((res, rej) => e.file(res, rej));
      out.push({ name: path + e.name, blob: f });
    } else if (e.isDirectory) {
      const r = e.createReader();
      for (;;) {
        const batch: any[] = await new Promise((res, rej) => r.readEntries(res, rej));
        if (!batch.length) break;
        for (const c of batch) await walk(c, path + e.name + '/');
      }
    }
  };
  for (const e of entries) await walk(e, '');
  return out;
}

const TABS: { id: Panel; label: string }[] = [
  { id: 'tracks', label: 'Tracks' }, { id: 'meters', label: 'Meters' }, { id: 'qc', label: 'QC' }, { id: 'ab', label: 'A/B' }, { id: 'info', label: 'Info' },
];
const canPickFolder = typeof document !== 'undefined' && 'webkitdirectory' in document.createElement('input') && !/iPhone|iPad|Android/i.test(navigator.userAgent);

export function App() {
  const master = useStore(activeMaster);
  const masters = useStore((s) => s.masters);
  const busy = useStore((s) => s.busy);
  const errors = useStore((s) => s.errors);
  const panel = useStore((s) => s.panel);
  const trackIndex = useStore((s) => s.trackIndex);
  const playing = useStore((s) => s.playing);
  const wide = useMedia('(min-width: 900px)');
  const fileRef = useRef<HTMLInputElement>(null), dirRef = useRef<HTMLInputElement>(null);
  const started = useRef(false);
  const [menu, setMenu] = useState(false);
  const [drag, setDrag] = useState(false);
  const open = () => fileRef.current?.click();

  // Masters referenced in the link: ?master=album.zip (file in masters/) or a full URL.
  useEffect(() => {
    const refs = new URLSearchParams(location.search).getAll('master').filter(Boolean);
    if (refs.length && !useStore.getState().masters.length && !started.current) { started.current = true; void actions.importUrls(refs); }
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input:not([type=range]), textarea, select') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === 'Space') { e.preventDefault(); actions.toggle(); }
      else if (e.key === 'ArrowRight') actions.seekBy(e.shiftKey ? 30 : 5);
      else if (e.key === 'ArrowLeft') actions.seekBy(e.shiftKey ? -30 : -5);
      else if (e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); actions.next(); }
      else if (e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); actions.prev(); }
      else if (e.key === 'Home') actions.seek(0);
      else if (e.key.toLowerCase() === 'b') actions.toggleSide();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  // Lock-screen / headset controls
  useEffect(() => {
    const ms = navigator.mediaSession;
    if (!ms || !master) return;
    const t = master.tracks[trackIndex];
    try {
      ms.metadata = new MediaMetadata({ title: t?.title || master.name, artist: t?.performer || master.album.performer || '', album: master.album.title || master.name });
      ms.playbackState = playing ? 'playing' : 'paused';
      ms.setActionHandler('play', actions.play); ms.setActionHandler('pause', actions.pause);
      ms.setActionHandler('previoustrack', actions.prev); ms.setActionHandler('nexttrack', actions.next);
    } catch { /* unsupported */ }
  }, [master, trackIndex, playing]);

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault(); setDrag(false);
    void actions.importFiles(await fromDrop(e.dataTransfer));
  };
  const shown: Panel = wide && panel === 'tracks' ? 'meters' : panel;

  return (
    <div className={'app' + (drag ? ' dragging' : '')} onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={(e) => { if (e.currentTarget === e.target) setDrag(false); }} onDrop={onDrop}>
      <input ref={fileRef} type="file" multiple hidden onChange={(e) => { void actions.importFiles(named(e.target.files ?? [])); e.target.value = ''; }} />
      <input ref={dirRef} type="file" hidden {...({ webkitdirectory: '' } as any)} onChange={(e) => { void actions.importFiles(named(e.target.files ?? [])); e.target.value = ''; }} />

      <header className="top">
        <div className="brand"><img src="./icon.svg" alt="" width={26} height={26} /><span>DDP <b>Pocket</b></span></div>
        {master && (
          <div className="master-pick">
            <button className="master-btn" onClick={() => setMenu((m) => !m)} aria-expanded={menu}>
              <span className="m-name">{master.name}</span>
              <span className="m-fmt">{master.kind === 'ddp' ? 'DDP' : master.file?.container} · {fmtRate(master.source.sampleRate)} / {master.source.bitDepth}{master.source.isFloat ? 'f' : ''}</span>
              <Icon name="chevron" size={16} />
            </button>
            {menu && (
              <>
                <div className="scrim" onClick={() => setMenu(false)} />
                <div className="menu">
                  {masters.map((m) => (
                    <div key={m.id} className={'menu-item' + (m.id === master.id ? ' on' : '')}>
                      <button className="mi-main" onClick={() => { setMenu(false); void actions.activate(m.id); }}>
                        <span>{m.name}</span>
                        <span className="fine">{m.kind === 'ddp' ? `DDP · ${m.tracks.length} tracks` : m.file?.container} · {fmtRate(m.source.sampleRate)} / {m.source.bitDepth}-bit{m.analysisProgress !== undefined ? ` · analysing ${Math.round(m.analysisProgress * 100)}%` : ''}</span>
                      </button>
                      <button className="icon-btn" onClick={() => actions.remove(m.id)} aria-label={`Close ${m.name}`}><Icon name="close" size={16} /></button>
                    </div>
                  ))}
                  <button className="menu-item add" onClick={() => { setMenu(false); open(); }}><Icon name="plus" size={16} /> Open files or ZIP…</button>
                  {canPickFolder && <button className="menu-item add" onClick={() => { setMenu(false); dirRef.current?.click(); }}><Icon name="folder" size={16} /> Open DDP folder…</button>}
                </div>
              </>
            )}
          </div>
        )}
        <span className="grow" />
        {master && <button className="btn ghost" onClick={open}><Icon name="plus" size={16} /><span className="hide-s">Open</span></button>}
      </header>

      {errors.length > 0 && (
        <div className="errors" role="alert">
          <ul>{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
          <button className="icon-btn" onClick={actions.dismissErrors} aria-label="Dismiss"><Icon name="close" size={16} /></button>
        </div>
      )}

      {!master ? (
        <main className="welcome">
          <div className="drop">
            <img src="./icon.svg" alt="" width={72} height={72} />
            <h1>Open a master</h1>
            <p>Drop a DDP folder, a ZIP archive or audio files here.</p>
            <div className="row center wrap">
              <button className="btn solid big" onClick={open}><Icon name="file" size={18} /> Choose files or ZIP</button>
              {canPickFolder && <button className="btn ghost big" onClick={() => dirRef.current?.click()}><Icon name="folder" size={18} /> Choose DDP folder</button>}
            </div>
            <button className="link" onClick={() => void actions.loadDemo()}>or load the built-in demo master</button>
            <p className="fine">DDP 2.00 filesets · WAV / BWF · AIFF · FLAC · ALAC — up to 24-bit / 192 kHz and 32-bit float.<br />Works offline. Your audio never leaves this device.</p>
          </div>
        </main>
      ) : (
        <>
          <Waveform master={master} />
          {!wide && (
            <nav className="tabs" role="tablist">
              {TABS.map((t) => <button key={t.id} role="tab" aria-selected={panel === t.id} className={panel === t.id ? 'on' : ''} onClick={() => actions.setPanel(t.id)}>{t.label}</button>)}
            </nav>
          )}
          <main className="content">
            {(wide || panel === 'tracks') && (
              <div className="col col-tracks">
                {wide && <div className="col-head"><span>{master.album.title || master.name}</span><span className="fine">{master.album.performer}{master.album.upc ? ` · ${master.album.upc}` : ''}</span></div>}
                <TrackList master={master} />
              </div>
            )}
            {(wide || panel !== 'tracks') && (
              <div className="col col-side">
                {wide && (
                  <nav className="tabs" role="tablist">
                    {TABS.filter((t) => t.id !== 'tracks').map((t) => <button key={t.id} role="tab" aria-selected={shown === t.id} className={shown === t.id ? 'on' : ''} onClick={() => actions.setPanel(t.id)}>{t.label}</button>)}
                  </nav>
                )}
                {shown === 'meters' && <MetersPanel master={master} />}
                {shown === 'qc' && <QcPanel master={master} />}
                {shown === 'ab' && <AbPanel master={master} onOpen={open} />}
                {shown === 'info' && <InfoPanel master={master} />}
              </div>
            )}
          </main>
          <Transport master={master} />
        </>
      )}

      {busy && (
        <div className="busy" role="status">
          <div className="busy-card">
            <span>{busy.label}</span>
            <div className={'progress' + (busy.fraction === undefined ? ' indet' : '')}><span style={{ width: `${(busy.fraction ?? 0.3) * 100}%` }} /></div>
          </div>
        </div>
      )}
      {drag && <div className="dropveil">Drop to open</div>}
    </div>
  );
}
