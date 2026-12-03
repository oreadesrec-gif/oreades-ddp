import { useEffect, useRef, useState } from 'react';
import { actions, activeMaster, LOOKS, useStore } from './state/store';
import { Scopes } from './ui/Scopes';
import { ReviewPanel, statusOf } from './ui/ReviewPanel';
import type { NamedBlob } from './core/ddp';
import { clock, fmtRate } from './core/util';
import { ProducerSheet } from './ui/ProducerSheet';
import { Home } from './ui/Home';
import { Waveform } from './ui/Waveform';
import { TrackList } from './ui/TrackList';
import { Transport } from './ui/Transport';
import { MetersPanel } from './ui/MetersPanel';
import { QcPanel } from './ui/QcPanel';
import { AbPanel } from './ui/AbPanel';
import { InfoPanel } from './ui/InfoPanel';
import { Icon } from './ui/Icon';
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


export function App() {
  const master = useStore(activeMaster);
  const masters = useStore((s) => s.masters);
  const busy = useStore((s) => s.busy);
  const errors = useStore((s) => s.errors);
  const trackIndex = useStore((s) => s.trackIndex);
  const playing = useStore((s) => s.playing);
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
    if (artist || !signedIn) return;
    void actions.importFiles(await fromDrop(e.dataTransfer));
  };
  const look = useStore((s) => s.look);
  const nextLook = () => actions.setLook(LOOKS[(LOOKS.findIndex((l) => l.id === look) + 1) % LOOKS.length].id);
  const shares = useStore((s) => s.producer.shares);
  const review = statusOf(shares.find((x) => x.id === activeShare)?.feedback);
  const integrity = (() => {
    if (!master) return null;
    const d = master.ddp, md5 = master.analysis?.md5;
    if (!d) return null;
    if (d.problems.length || d.missingFiles.length) return { key: 'bad', label: 'Fileset problem', title: [...d.problems, ...d.missingFiles.map((f) => 'Missing: ' + f)].join(' ') };
    if (d.checksums.length) {
      if (!md5) return { key: 'waiting', label: 'Verifying files…', title: 'Comparing every file with the checksums delivered with the DDP.' };
      const bad = d.checksums.filter((c) => md5[c.file.toUpperCase()] !== c.expected);
      return bad.length ? { key: 'bad', label: 'Integrity problem', title: 'These files differ from the checksums delivered with the DDP: ' + bad.map((c) => c.file).join(', ') }
        : { key: 'approved', label: 'Files verified', title: 'Every file is identical to the one prepared at the studio (MD5 checksums match).' };
    }
    return { key: 'approved', label: 'Valid DDP', title: 'The DDP fileset is complete and consistent. No checksum file was delivered with it.' };
  })();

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
                  {!artist && signedIn && <button className="menu-item add" onClick={() => { setMenu(false); open(); }}><Icon name="plus" size={16} /> Open files or ZIP…</button>}
                  {!artist && signedIn && canPickFolder && <button className="menu-item add" onClick={() => { setMenu(false); dirRef.current?.click(); }}><Icon name="folder" size={16} /> Open DDP folder…</button>}
                </div>
              </>
            )}
          </div>
        )}
        <span className="grow" />
        <button className="btn ghost" onClick={nextLook} title="Change the look of the app" aria-label={`Look: ${look}. Click to change.`}><span className="look-dot" style={{ background: LOOKS.find((l) => l.id === look)!.swatch }} /><span className="hide-s">{LOOKS.find((l) => l.id === look)!.name}</span></button>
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
            {master && signedIn && <button className="btn ghost" onClick={actions.closeAll} title="Back to the album list"><Icon name="grid" size={16} /><span className="hide-s">Albums</span></button>}
            {signedIn && <button className="btn ghost" onClick={() => setProducerOpen(true)} title="Producer access" aria-label="Producer access"><Icon name="lock" size={16} /><span className="hide-s">Producer</span></button>}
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
            <Home onOpen={open} onOpenFolder={canPickFolder ? () => dirRef.current?.click() : undefined} />
          )}
        </main>
      ) : (
        <>
          <div className="page">
            <div className="pcol left">
            <section className="card pcard o-album">
              <div className="al-top">
                <div className="band-cover" style={{ '--h': ((master.album.title || master.name).length * 37) % 360 } as React.CSSProperties}>{(master.album.title || master.name).slice(0, 1).toUpperCase()}</div>
                <div className="min0"><h2>{master.album.title || master.name}</h2>{master.album.performer && <p className="muted">{master.album.performer}</p>}</div>
              </div>
              <dl className="facts">
                {master.kind === 'ddp' && <><dt>Tracks</dt><dd>{master.tracks.length}</dd></>}
                <dt>Total length</dt><dd className="mono">{clock(master.source.frames / master.source.sampleRate)}</dd>
                {master.album.upc && <><dt>Barcode</dt><dd className="mono">{master.album.upc}</dd></>}
                <dt>Format</dt><dd>{master.kind === 'ddp' ? `${master.ddp?.level || 'DDP'} · CD` : master.file?.container}</dd>
                <dt>Audio</dt><dd>{fmtRate(master.source.sampleRate)} · {master.source.bitDepth}-bit{master.source.isFloat ? ' float' : ''}</dd>
                {master.kind === 'ddp' && <><dt>CD-Text</dt><dd>{master.ddp?.hasCdText ? 'Included' : 'None'}</dd></>}
              </dl>
              {artist
                ? <button className="btn solid big" onClick={() => document.getElementById('review')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}><Icon name="check" size={18} /> Review and approve</button>
                : activeShare
                  ? <div className="row"><span className={'badge b-' + review.key}>{review.label}</span><button className="btn ghost small" onClick={() => setProducerOpen(true)}><Icon name="copy" size={14} /> Artist link</button></div>
                  : signedIn && <button className="btn solid" onClick={() => setProducerOpen(true)}><Icon name="share" size={16} /> Share with the artist</button>}
            </section>

            {integrity && (
              <section className="card pcard o-integrity">
                <header><h3>File integrity</h3></header>
                <div className={'answer a-' + (integrity.key === 'bad' ? 'changes' : integrity.key)}><Icon name={integrity.key === 'bad' ? 'warn' : 'check'} size={18} /><div><strong>{integrity.label}</strong><span>{integrity.title}</span></div></div>
                {master.ddp && (
                  <ul className="files">
                    {master.ddp.files.filter((f) => f.role !== 'Checksums (MD5)').map((f) => {
                      const c = master.ddp!.checksums.find((x) => x.file.toUpperCase() === f.name.toUpperCase());
                      const got = master.analysis?.md5?.[f.name.toUpperCase()];
                      const st = !c ? null : got === undefined ? 'waiting' : got === c.expected ? 'approved' : 'bad';
                      return <li key={f.name}><span className="min0"><span className="mono ellipsis">{f.name}</span><span className="fine">{f.role}</span></span>{st && <span className={'badge b-' + st}>{st === 'approved' ? 'match' : st === 'bad' ? 'mismatch' : '…'}</span>}</li>;
                    })}
                  </ul>
                )}
              </section>
            )}

            {(!artist || masters.length > 1) && (
              <details className="card pcard o-ab">
                <summary><h3>A/B compare</h3><Icon name="chevron" size={16} /></summary>
                <AbPanel master={master} onOpen={artist ? undefined : open} />
              </details>
            )}

            </div>
            <div className="pcol center">
            <section className="card pcard o-wave">
              <header><h3>Waveform</h3><span className="fine hide-s">Click to move · drag to scroll · pinch or Ctrl + wheel to zoom</span></header>
              <Waveform master={master} />
            </section>

            <section className="card pcard o-tracks col-tracks">
              <header><h3>Tracks</h3><span className="fine">{master.tracks.length} track{master.tracks.length === 1 ? '' : 's'} · {clock(master.source.frames / master.source.sampleRate)}</span></header>
              <TrackList master={master} />
              {master.kind === 'ddp' && <p className="fine pad">Start times are disc times (min:sec:frames, 75 frames per second). The arrow on a line plays the last seconds before that track.</p>}
            </section>

            {(artist || activeShare) && (
              <section id="review" className="card pcard o-review">
                <header><h3>{artist ? 'Your review' : 'Artist feedback'}</h3></header>
                <ReviewPanel master={master} />
              </section>
            )}

            {!artist && (
              <section className="card pcard o-qc">
                <header><h3>Quality control</h3><span className="fine">producer only</span></header>
                <QcPanel master={master} />
              </section>
            )}

            <details className="card pcard o-details">
              <summary><h3>Technical details</h3><Icon name="chevron" size={16} /></summary>
              <InfoPanel master={master} />
            </details>

            </div>
            <Scopes levels={<MetersPanel master={master} compact />} />
          </div>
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
      {drag && !artist && signedIn && <div className="dropveil">Drop to open</div>}
    </div>
  );
}
