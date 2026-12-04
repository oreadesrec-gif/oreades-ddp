import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { actions, activeMaster, LOOKS, useStore } from './state/store';
import { Scopes } from './ui/Scopes';
import { Disc } from './ui/Disc';
import { ReviewPanel, statusOf } from './ui/ReviewPanel';
import type { NamedBlob } from './core/ddp';
import { clock, fmtRate } from './core/util';
import { ProducerSheet } from './ui/ProducerSheet';
import { Home } from './ui/Home';
import { Waveform } from './ui/Waveform';
import { TrackList } from './ui/TrackList';
import { Transport } from './ui/Transport';
import { RackNumbers, TrackMeasures } from './ui/MetersPanel';
import { QcPanel } from './ui/QcPanel';
import { AbPanel } from './ui/AbPanel';
import { InfoPanel } from './ui/InfoPanel';
import { Icon } from './ui/Icon';
import { canPickFolder, named } from './ui/files';
import { useCover, useMedia } from './ui/hooks';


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
  const reviewOpen = useStore((s) => s.reviewOpen);
  const saved = useStore((s) => s.offline);
  const activeShare = useStore((s) => (s.activeId ? s.shared[s.activeId] : undefined));
  const shareInfo = useStore((s) => (activeShare ? s.shareInfo[activeShare] ?? s.producer.shares.find((x) => x.id === activeShare) : undefined));
  const versions = useStore((s) => (activeShare ? s.versions[activeShare] : undefined)) ?? [];
  const cover = useCover(shareInfo);
  const coverRef = useRef<HTMLInputElement>(null);
  // Studio panels under the track list: one row of tabs, closed until asked for.
  const [tab, setTab] = useState<'levels' | 'qc' | 'ab' | 'info' | null>(null);
  const [help, setHelp] = useState(false);
  const [naming, setNaming] = useState<{ title: string; artist: string } | null>(null);
  // On phones the pinned timeline folds down to its overview strip once the page scrolls past it.
  const phone = useMedia('(max-width: 860px)');
  const commentMode = useStore((s) => s.commentMode);
  const tlRef = useRef<HTMLElement>(null), sentinelRef = useRef<HTMLElement>(null), spacerRef = useRef<HTMLDivElement>(null), tlFull = useRef(0);
  const [stuck, setStuck] = useState(false), [tlOpen, setTlOpen] = useState(false);
  const masterId = master?.id;
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !phone) { setStuck(false); return; }
    // Measured on scroll rather than observed: a jump straight past the timeline must count too.
    let raf = 0;
    const check = () => { raf = 0; setStuck(el.getBoundingClientRect().top < 0); };
    const on = () => { if (!raf) raf = requestAnimationFrame(check); };
    check();
    window.addEventListener('scroll', on, { passive: true }); window.addEventListener('resize', on);
    return () => { window.removeEventListener('scroll', on); window.removeEventListener('resize', on); if (raf) cancelAnimationFrame(raf); };
  }, [phone, masterId]);
  useEffect(() => { if (!stuck) setTlOpen(false); }, [stuck]);
  const mini = phone && stuck && !tlOpen && !commentMode;
  // Folding must not move the page: the room the timeline gives up is kept by a spacer right below it.
  useLayoutEffect(() => {
    const el = tlRef.current, sp = spacerRef.current;
    if (!el || !sp) return;
    if (!mini) { sp.style.height = '0px'; tlFull.current = el.offsetHeight; }
    else sp.style.height = Math.max(0, tlFull.current - el.offsetHeight) + 'px';
  });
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
      else if (e.key === '?') setHelp((h) => !h);
      else if (e.key === 'Escape') setHelp(false);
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
        {!artist && signedIn && master
          ? <button className="brand brand-home" onClick={actions.closeAll} title="Back to the album list" aria-label="Back to the album list"><img src="./logo-mark.png" alt="" width={30} height={30} /><span>DDP <b>Pocket</b></span></button>
          : <div className="brand"><img src="./logo-mark.png" alt="Oreades Recording Company" width={30} height={30} /><span>DDP <b>Pocket</b></span></div>}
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
                        <span className="fine">{m.kind === 'ddp' ? `DDP · ${m.tracks.length} tracks` : m.tracks.length > 1 ? `${m.file?.container} · ${m.tracks.length} tracks` : m.file?.container} · {fmtRate(m.source.sampleRate)} / {m.source.bitDepth}-bit{m.analysisProgress !== undefined ? ` · analysing ${Math.round(m.analysisProgress * 100)}%` : ''}</span>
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
        {master && <button className="btn ghost hide-s" onClick={() => setHelp(true)} title="Keyboard shortcuts and gestures (?)" aria-label="Keyboard shortcuts and gestures"><Icon name="question" size={16} /></button>}
        <button className="btn ghost" onClick={nextLook} title="Change the look of the app" aria-label={`Look: ${look}. Click to change.`}><span className="look-dot" style={{ background: LOOKS.find((l) => l.id === look)!.swatch }} /></button>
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
          <div className="sleeve">
            <section className="hero2">
              <Disc master={master} cover={cover} />
              <div className="h-text">
                <span className="eyebrow">{artist ? 'Master for your approval' : master.kind === 'ddp' ? 'CD master · DDP' : master.source.sampleRate > 48000 || master.source.bitDepth > 16 ? 'High-resolution master' : 'Audio master'}</span>
                {naming ? (
                  <form className="h-rename" onSubmit={(e) => { e.preventDefault(); actions.renameAlbum(master.id, naming.title, naming.artist); setNaming(null); }}>
                    <label className="field"><span>Album title</span><input autoFocus value={naming.title} onChange={(e) => setNaming({ ...naming, title: e.target.value })} /></label>
                    <label className="field"><span>Artist</span><input value={naming.artist} onChange={(e) => setNaming({ ...naming, artist: e.target.value })} /></label>
                    <div className="row"><button className="btn solid" disabled={!naming.title.trim()}>Save</button><button type="button" className="btn ghost" onClick={() => setNaming(null)}>Cancel</button></div>
                  </form>
                ) : (
                  <h1>{master.album.title || master.name}
                    {!artist && master.kind === 'file' && !activeShare && (
                      <button className="icon-btn h-edit" onClick={() => setNaming({ title: /^Untitled album$/.test(master.album.title || master.name) ? '' : master.album.title || master.name, artist: master.album.performer ?? '' })}
                        aria-label="Rename this album" title="Name this album and its artist"><Icon name="edit" size={18} /></button>
                    )}
                  </h1>
                )}
                {versions.length > 1 && activeShare && (
                  <div className="h-versions" role="group" aria-label="Versions of this master">
                    <span className="eyebrow">Version</span>
                    <div className="seg small">
                      {versions.map((v, i) => (
                        <button key={v.id} className={v.id === activeShare ? 'on' : ''} onClick={() => v.id !== activeShare && void actions.openVersion(v.id)}
                          title={`Sent on ${new Date(v.created * 1000).toLocaleDateString('en-GB')}`}>{v.version}{i === versions.length - 1 ? ' · latest' : ''}</button>
                      ))}
                    </div>
                  </div>
                )}
                {master.album.performer && <p className="h-artist">{master.album.performer}</p>}
                <ul className="h-facts">
                  {master.tracks.length > 1 && <li><b>{master.tracks.length}</b> tracks</li>}
                  <li><b className="mono">{clock(master.source.frames / master.source.sampleRate)}</b> total</li>
                  <li><b>{fmtRate(master.source.sampleRate)}</b> · {master.source.bitDepth}-bit{master.source.isFloat ? ' float' : ''}</li>
                  {master.album.upc && <li>Barcode <b className="mono">{master.album.upc}</b></li>}
                </ul>
                <div className="h-actions">
                  {artist
                    ? <button className="btn solid big" onClick={() => actions.setReview(true)}>Review and approve</button>
                    : activeShare
                      ? <><span className={'badge b-' + review.key}>{review.label}</span><button className="btn ghost" onClick={() => setProducerOpen(true)}><Icon name="copy" size={15} /> Artist link</button>
                          <input ref={coverRef} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void actions.setCover(activeShare, f).catch((err) => useStore.setState({ errors: [err instanceof Error ? err.message : String(err)] })); }} />
                          <button className="btn ghost" onClick={() => coverRef.current?.click()}><Icon name="plus" size={15} /> {shareInfo?.cover ? 'Change cover' : 'Add cover'}</button></>
                      : signedIn && <button className="btn solid big" onClick={() => setProducerOpen(true)}><Icon name="share" size={17} /> Share with the artist</button>}
                </div>
                {integrity && (
                  <details className="h-integrity">
                    <summary><span className={'dot d-' + integrity.key} />{integrity.label}<span className="fine"> — {integrity.key === 'approved' ? 'identical to the files prepared at the studio' : 'see details'}</span></summary>
                    <p className="fine">{integrity.title}</p>
                    {master.ddp && (
                      <ul className="files">
                        {master.ddp.files.filter((f) => f.role !== 'Checksums (MD5)').map((f) => {
                          const c = master.ddp!.checksums.find((x) => x.file.toUpperCase() === f.name.toUpperCase());
                          const got = master.analysis?.md5?.[f.name.toUpperCase()];
                          const st = !c ? null : got === undefined ? 'waiting' : got === c.expected ? 'approved' : 'bad';
                          return <li key={f.name}><span className="mono">{f.name}</span><span className="fine">{f.role}</span>{st && <span className={'badge b-' + st}>{st === 'approved' ? 'match' : st === 'bad' ? 'mismatch' : '…'}</span>}</li>;
                        })}
                      </ul>
                    )}
                  </details>
                )}
              </div>
            </section>

            <div className="work">
              <i ref={sentinelRef} className="tl-sentinel" aria-hidden="true" />
              <section ref={tlRef} className={'strip w-timeline' + (mini ? ' mini' : '')}>
                <Waveform master={master} fold={phone ? { mini, stuck, set: (m) => setTlOpen(!m) } : undefined} />
              </section>
              <div ref={spacerRef} className="tl-spacer" aria-hidden="true" />
              <div className="cols">
                <Scopes levels={<RackNumbers master={master} />} />
                <div className="notes w-main">
                  <section className="tracklist">
                    <header className="sec"><h2>Tracks</h2><span className="fine">Tap a title to play it</span></header>
                    <TrackList master={master} />
                    {master.kind === 'ddp' && !artist && <p className="fine foot">“Starts at” is the position on the disc, in minutes:seconds:frames (75 frames per second).</p>}
                  </section>
                  <div className="side">
                    {!artist && activeShare && (
                      <section className="slip producer">
                        <h2>Artist feedback</h2>
                        <ReviewPanel master={master} />
                      </section>
                    )}
                    {!artist && (
                      <section className="tabs2">
                        <div className="tabs2-row" role="tablist" aria-label="Studio tools">
                          {([['levels', 'Levels per track', master.tracks.length > 1], ['qc', 'Quality control', true], ['ab', 'A/B compare', true], ['info', 'Technical details', true]] as const).filter((t) => t[2]).map(([id, label]) => (
                            <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(tab === id ? null : id)}>{label}</button>
                          ))}
                        </div>
                        {tab && (
                          <div className="tabs2-panel" role="tabpanel">
                            {tab === 'levels' && <TrackMeasures master={master} />}
                            {tab === 'qc' && <QcPanel master={master} />}
                            {tab === 'ab' && <AbPanel master={master} onOpen={open} />}
                            {tab === 'info' && <InfoPanel master={master} />}
                          </div>
                        )}
                      </section>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
          <p className="fine build-stamp">DDP Pocket · version of {__BUILD__} UTC</p>
          <Transport master={master} />
        </>
      )}

      {artist && master && activeShare && reviewOpen && (
        <aside className="slip drawer" aria-label="Approval">
          <header><h2>Approval</h2><button className="icon-btn" onClick={() => actions.setReview(false)} aria-label="Close"><Icon name="close" /></button></header>
          <p className="fine">Keep listening while you write: the player stays available.</p>
          <ReviewPanel master={master} />
        </aside>
      )}
      {producerOpen && <ProducerSheet onClose={() => setProducerOpen(false)} />}
      {help && (
        <div className="modal" role="dialog" aria-modal="true" aria-label="Shortcuts" onClick={(e) => e.target === e.currentTarget && setHelp(false)}>
          <div className="sheet">
            <header><Icon name="question" /><h3>Shortcuts</h3><button className="icon-btn" onClick={() => setHelp(false)} aria-label="Close"><Icon name="close" /></button></header>
            <div className="sheet-body">
              <h5>Keyboard</h5>
              <dl className="keys">
                <div><dt><kbd>Space</kbd></dt><dd>Play or pause</dd></div>
                <div><dt><kbd>←</kbd> <kbd>→</kbd></dt><dd>Back or forward 5 seconds (30 with <kbd>Shift</kbd>)</dd></div>
                <div><dt><kbd>↑</kbd> <kbd>↓</kbd></dt><dd>Previous or next track</dd></div>
                <div><dt><kbd>Home</kbd></dt><dd>Back to the start</dd></div>
                <div><dt><kbd>+</kbd> <kbd>−</kbd></dt><dd>Zoom the timeline in or out</dd></div>
                <div><dt><kbd>0</kbd></dt><dd>Show the whole album</dd></div>
                {!artist && <div><dt><kbd>B</kbd></dt><dd>Switch between A and B when comparing</dd></div>}
                <div><dt><kbd>?</kbd></dt><dd>Show or hide this list</dd></div>
              </dl>
              <h5>On the timeline</h5>
              <dl className="keys">
                <div><dt>Click</dt><dd>Move the playhead there</dd></div>
                <div><dt>Click a track number</dt><dd>Play that track from its start</dd></div>
                <div><dt>Drag</dt><dd>Scroll through the album</dd></div>
                <div><dt><kbd>Ctrl</kbd> + wheel, or pinch</dt><dd>Zoom in or out</dd></div>
                <div><dt><kbd>Shift</kbd> + wheel</dt><dd>Scroll sideways</dd></div>
              </dl>
            </div>
          </div>
        </div>
      )}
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
