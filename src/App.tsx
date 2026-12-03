import { useEffect, useRef, useState } from 'react';
import { actions, activeMaster, useStore, type Panel } from './state/store';
import type { NamedBlob } from './core/ddp';
import { clock, fmtRate } from './core/util';
import { ProducerSheet } from './ui/ProducerSheet';
import { Waveform } from './ui/Waveform';
import { TrackList } from './ui/TrackList';
import { Transport } from './ui/Transport';
import { MetersPanel } from './ui/MetersPanel';
import { QcPanel } from './ui/QcPanel';
import { AbPanel } from './ui/AbPanel';
import { InfoPanel } from './ui/InfoPanel';
import { Icon } from './ui/Icon';
import { useMedia } from './ui/hooks';
import { canPickFolder, named } from './ui/files';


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
  const artist = useStore((s) => s.artist);
  const linkError = useStore((s) => s.linkError);
  const signedIn = useStore((s) => s.producer.signedIn);
  const isShared = useStore((s) => !!(s.activeId && s.shared[s.activeId]));
  const [producerOpen, setProducerOpen] = useState(false);
  const saved = useStore((s) => s.offline);
  const activeShare = useStore((s) => (s.activeId ? s.shared[s.activeId] : undefined));
  const isOffline = !!activeShare && saved.some((m) => m.id === activeShare);
  const [savingOffline, setSavingOffline] = useState(false);
  const toggleOffline = async () => {
    if (!master) return;
    setSavingOffline(true);
    try { await actions.setOffline(master.id, !isOffline); }
    catch (e) { useStore.setState({ errors: [e instanceof Error ? e.message : String(e)] }); }
    finally { setSavingOffline(false); }
  };
  const [menu, setMenu] = useState(false);
  const [drag, setDrag] = useState(false);
  const open = () => fileRef.current?.click();

  // Masters referenced in the link: ?master=album.zip (file in masters/) or a full URL.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const q = new URLSearchParams(location.search);
    const shared = q.getAll('m').filter(Boolean), refs = q.getAll('master').filter(Boolean);
    if (shared.length) void actions.openShared(shared);
    else if (refs.length) void actions.importUrls(refs);
  }, []);

  // Know whether a producer session is active (shows the Share button).
  useEffect(() => { if (!new URLSearchParams(location.search).has('m')) void actions.producerStatus(); }, []);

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
    if (artist) return;
    void actions.importFiles(await fromDrop(e.dataTransfer));
  };
  const tabs = TABS.filter((t) => t.id !== 'ab' || !artist || masters.length > 1);
  const shownRaw: Panel = wide && panel === 'tracks' ? 'meters' : panel;
  const shown: Panel = tabs.some((t) => t.id === shownRaw) ? shownRaw : 'meters';

  return (
    <div className={'app' + (drag ? ' dragging' : '')} onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={(e) => { if (e.currentTarget === e.target) setDrag(false); }} onDrop={onDrop}>
      <input ref={fileRef} type="file" multiple hidden onChange={(e) => { void actions.importFiles(named(e.target.files ?? [])); e.target.value = ''; }} />
      <input ref={dirRef} type="file" hidden {...({ webkitdirectory: '' } as any)} onChange={(e) => { void actions.importFiles(named(e.target.files ?? [])); e.target.value = ''; }} />

      <header className="top">
        <div className="brand"><img src="./logo-mark.png" alt="Oreades Recording Company" width={30} height={30} /><span>DDP <b>Pocket</b></span></div>
        {master && (
          <div className="master-pick">
            <button className="master-btn" onClick={() => setMenu((m) => !m)} aria-expanded={menu} disabled={artist && masters.length < 2}>
              <span className="m-name">{master.name}</span>
              {!(artist && masters.length < 2) && <Icon name="chevron" size={16} />}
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
                      {!artist && <button className="icon-btn" onClick={() => actions.remove(m.id)} aria-label={`Close ${m.name}`}><Icon name="close" size={16} /></button>}
                    </div>
                  ))}
                  {!artist && <button className="menu-item add" onClick={() => { setMenu(false); open(); }}><Icon name="plus" size={16} /> Open files or ZIP…</button>}
                  {!artist && canPickFolder && <button className="menu-item add" onClick={() => { setMenu(false); dirRef.current?.click(); }}><Icon name="folder" size={16} /> Open DDP folder…</button>}
                </div>
              </>
            )}
          </div>
        )}
        <span className="grow" />
        {artist ? (
          <>
            <span className="pill hide-s">Shared master · read-only</span>
            {master && activeShare && (
              <button className={'btn ' + (isOffline ? 'ghost' : 'solid')} onClick={() => void toggleOffline()} disabled={savingOffline}
                title={isOffline ? 'Saved on this device. Click to remove the offline copy.' : 'Keep this master on this device to listen without a connection'}>
                <Icon name={isOffline ? 'check' : 'download'} size={16} />{savingOffline ? 'Saving…' : isOffline ? 'Available offline' : 'Save offline'}
              </button>
            )}
          </>
        ) : (
          <>
            {master && signedIn && <button className="btn solid" onClick={() => setProducerOpen(true)}><Icon name="share" size={16} /><span className="hide-s">{isShared ? 'Shared' : 'Share'}</span></button>}
            {master && <button className="btn ghost" onClick={open}><Icon name="plus" size={16} /><span className="hide-s">Open</span></button>}
            <button className="btn ghost" onClick={() => setProducerOpen(true)} title="Producer access" aria-label="Producer access"><Icon name="lock" size={16} /><span className="hide-s">Producer</span></button>
          </>
        )}
      </header>

      {errors.length > 0 && (
        <div className="errors" role="alert">
          <ul>{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
          <button className="icon-btn" onClick={actions.dismissErrors} aria-label="Dismiss"><Icon name="close" size={16} /></button>
        </div>
      )}

      {!master ? (
        <main className="welcome">
          {artist ? (
            <div className="hero">
              <img className="hero-logo" src="./logo-full.png" alt="Oreades Recording Company" />
              {linkError ? (<><h1>This master is not available</h1><p>{linkError}</p><p className="fine">Ask the person who sent you this link for a new one.</p></>) : <p>Opening your master…</p>}
            </div>
          ) : (
            <div className="hero">
              <img className="hero-logo" src="./logo-full.png" alt="Oreades Recording Company" />
              <h1>DDP Pocket</h1>
              <p>Listen to, measure and check your masters, exactly as they will be pressed.</p>
              <div className="drop">
                <span className="drop-hint">Drop a DDP folder, a ZIP archive or audio files</span>
                <div className="row center wrap">
                  <button className="btn solid big" onClick={open}><Icon name="file" size={18} /> Choose files or ZIP</button>
                  {canPickFolder && <button className="btn ghost big" onClick={() => dirRef.current?.click()}><Icon name="folder" size={18} /> Choose DDP folder</button>}
                </div>
                <button className="link" onClick={() => void actions.loadDemo()}>or try the built-in demo master</button>
              </div>
              {saved.length > 0 && (
                <div className="saved">
                  <h5>Saved on this device</h5>
                  {saved.map((m) => (
                    <a key={m.id} className="saved-item" href={`?m=${m.id}`}>
                      <span className="grow min0"><strong className="ellipsis">{m.title}</strong>
                        <span className="fine">{[m.artist, m.kind === 'ddp' ? `${m.tracks} tracks` : 'Audio file', clock(m.duration), 'available offline'].filter(Boolean).join(' · ')}</span></span>
                      <Icon name="play" size={18} />
                    </a>
                  ))}
                </div>
              )}
              <p className="fine">DDP 2.00 · WAV / BWF · AIFF · FLAC · ALAC — up to 24-bit / 192 kHz and 32-bit float.<br />Works offline. Audio you open stays on this device unless you share it.</p>
            </div>
          )}
        </main>
      ) : (
        <>
          <Waveform master={master} />
          {!wide && (
            <nav className="tabs" role="tablist">
              {tabs.map((t) => <button key={t.id} role="tab" aria-selected={panel === t.id} className={panel === t.id ? 'on' : ''} onClick={() => actions.setPanel(t.id)}>{t.label}</button>)}
            </nav>
          )}
          <main className="content">
            {(wide || panel === 'tracks') && (
              <div className="col col-tracks card">
                <div className="album">
                  <h2>{master.album.title || master.name}</h2>
                  {master.album.performer && <p>{master.album.performer}</p>}
                  <div className="chips">
                    <span>{master.kind === 'ddp' ? master.ddp?.level || 'DDP' : master.file?.container}</span>
                    <span>{fmtRate(master.source.sampleRate)} · {master.source.bitDepth}-bit{master.source.isFloat ? ' float' : ''}</span>
                    {master.kind === 'ddp' && <span>{master.tracks.length} tracks</span>}
                    <span>{clock(master.source.frames / master.source.sampleRate)}</span>
                    {master.album.upc && <span>UPC {master.album.upc}</span>}
                  </div>
                </div>
                <TrackList master={master} />
              </div>
            )}
            {(wide || panel !== 'tracks') && (
              <div className="col col-side card">
                {wide && (
                  <nav className="tabs" role="tablist">
                    {tabs.filter((t) => t.id !== 'tracks').map((t) => <button key={t.id} role="tab" aria-selected={shown === t.id} className={shown === t.id ? 'on' : ''} onClick={() => actions.setPanel(t.id)}>{t.label}</button>)}
                  </nav>
                )}
                {shown === 'meters' && <MetersPanel master={master} />}
                {shown === 'qc' && <QcPanel master={master} />}
                {shown === 'ab' && <AbPanel master={master} onOpen={artist ? undefined : open} />}
                {shown === 'info' && <InfoPanel master={master} />}
              </div>
            )}
          </main>
          <Transport master={master} />
        </>
      )}

      {producerOpen && <ProducerSheet onClose={() => setProducerOpen(false)} />}
      {busy && (
        <div className="busy" role="status">
          <div className="busy-card">
            <span>{busy.label}</span>
            <div className={'progress' + (busy.fraction === undefined ? ' indet' : '')}><span style={{ width: `${(busy.fraction ?? 0.3) * 100}%` }} /></div>
          </div>
        </div>
      )}
      {drag && !artist && <div className="dropveil">Drop to open</div>}
    </div>
  );
}
