import { useEffect, useRef, useState } from 'react';
import { actions, activeMaster, useStore } from '../state/store';
import { server } from '../core/server';
import { clock, fmtBytes } from '../core/util';
import { Icon } from './Icon';
import { canPickFolder, named } from './files';
import { groupShares } from './Home';

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function CopyButton({ text, label = 'Copy link' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select();
      document.execCommand('copy'); t.remove();
    }
    setDone(true); setTimeout(() => setDone(false), 1600);
  };
  return <button className="btn ghost small" onClick={copy}><Icon name={done ? 'check' : 'copy'} size={15} /> {done ? 'Copied' : label}</button>;
}

export function ProducerSheet({ onClose }: { onClose: () => void }) {
  const producer = useStore((s) => s.producer);
  const master = useStore(activeMaster);
  const shared = useStore((s) => s.shared);
  const [pw, setPw] = useState(''), [pw2, setPw2] = useState(''), [old, setOld] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [progress, setProgress] = useState<{ label: string; f: number } | null>(null);
  const [changing, setChanging] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [title, setTitle] = useState(''), [artistName, setArtistName] = useState('');
  const [group, setGroup] = useState(''), [cover, setCover] = useState<File | null>(null);
  const coverRef = useRef<HTMLInputElement>(null);
  const groups = groupShares(producer.shares);
  const fileRef = useRef<HTMLInputElement>(null), dirRef = useRef<HTMLInputElement>(null);
  const masterId = master?.id;
  useEffect(() => { const t0 = master?.album.title || master?.name || ''; setTitle(t0 === 'Untitled album' ? '' : t0); setArtistName(master?.album.performer ?? ''); setGroup(''); setCover(null); }, [masterId]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (files: FileList | null) => run(async () => {
    if (!files?.length) return;
    const added = await actions.importFiles(named(files));
    if (!added.length) throw new Error(useStore.getState().errors[0] ?? 'No DDP fileset or audio file was found in the selection.');
    useStore.setState({ errors: [] });
    await actions.activate(added[0].id);
  });

  useEffect(() => { void actions.producerStatus(); }, []);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null); setWorking(true);
    try { await fn(); } catch (e) { setError(msg(e)); } finally { setWorking(false); }
  };
  const signIn = (setup: boolean) => run(async () => {
    if (setup && pw !== pw2) throw new Error('The two passwords do not match.');
    await actions.producerSignIn(pw, setup);
    setPw(''); setPw2('');
  });
  const share = () => run(async () => {
    if (!master) return;
    try { await actions.shareMaster(master.id, (label, f) => setProgress({ label, f }), title, artistName, { cover, group: group || undefined }); }
    finally { setProgress(null); }
  });
  const changePassword = () => run(async () => {
    if (pw !== pw2) throw new Error('The two passwords do not match.');
    await server.changePassword(old, pw);
    setOld(''); setPw(''); setPw2(''); setChanging(false); setNotice('Password changed. Other devices have been signed out.');
  });

  const shareId = master ? shared[master.id] : undefined;
  let content;
  if (producer.configured === null) {
    content = <p className="muted">Checking the server… If this message stays, sharing is not available on this server (it needs the PHP file <span className="mono">api.php</span>).</p>;
  } else if (!producer.signedIn) {
    const setup = !producer.configured;
    content = (
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void signIn(setup); }}>
        <p className="muted">{setup
          ? 'Choose the producer password. It protects uploading masters and creating links for artists.'
          : 'Sign in to upload masters and create links for artists.'}</p>
        <label className="field"><span>{setup ? 'New password (8 characters minimum)' : 'Password'}</span>
          <input type="password" autoFocus autoComplete={setup ? 'new-password' : 'current-password'} value={pw} onChange={(e) => setPw(e.target.value)} />
        </label>
        {setup && <label className="field"><span>Repeat the password</span><input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></label>}
        <button className="btn solid" disabled={working || pw.length < (setup ? 8 : 1)}>{setup ? 'Create producer access' : 'Sign in'}</button>
      </form>
    );
  } else {
    content = (
      <div className="stack">
        <input ref={fileRef} type="file" multiple hidden onChange={(e) => { void pick(e.target.files); e.target.value = ''; }} />
        <input ref={dirRef} type="file" hidden {...({ webkitdirectory: '' } as any)} onChange={(e) => { void pick(e.target.files); e.target.value = ''; }} />
        <section className="share-now">
          <h5>{!master ? 'New album' : shareId ? 'Shared album' : 'New album'}</h5>
          {!master ? (
            <>
              <p className="muted">Import a DDP (folder or ZIP), or the audio files of the album: several WAV, BWF, AIFF or FLAC files of the same format become one album, one track per file, in name order.</p>
              <div className="row">
                <button className="btn solid" disabled={working} onClick={() => fileRef.current?.click()}><Icon name="file" size={16} /> Choose files or ZIP</button>
                {canPickFolder && <button className="btn ghost" disabled={working} onClick={() => dirRef.current?.click()}><Icon name="folder" size={16} /> Choose DDP folder</button>}
              </div>
            </>
          ) : shareId ? (
            <>
              <div className="share-head">
                <div className="grow min0"><strong className="ellipsis">{producer.shares.find((x) => x.id === shareId)?.title ?? master.name}</strong>
                  <span className="fine">{master.kind === 'ddp' ? `DDP · ${master.tracks.length} tracks` : master.tracks.length > 1 ? `${master.file?.container} · ${master.tracks.length} tracks` : master.file?.container} · {clock(master.source.frames / master.source.sampleRate)}</span></div>
              </div>
              <div className="linkbox">
                <input readOnly value={server.linkFor(shareId)} onFocus={(e) => e.target.select()} aria-label="Artist link" />
                <CopyButton text={server.linkFor(shareId)} />
              </div>
              <p className="fine">Anyone with this link can listen to this album, online or saved offline on their device, and use the meters and QC. They cannot change or delete it, and they see no other album.</p>
              <div className="row"><button className="btn ghost small" disabled={working} onClick={() => fileRef.current?.click()}><Icon name="plus" size={14} /> Add another album</button>
                {canPickFolder && <button className="btn ghost small" disabled={working} onClick={() => dirRef.current?.click()}><Icon name="folder" size={14} /> From a DDP folder</button>}</div>
            </>
          ) : (
            <>
              <span className="fine">{master.kind === 'ddp' ? `DDP · ${master.tracks.length} tracks` : master.tracks.length > 1 ? `${master.file?.container} · ${master.tracks.length} tracks` : master.file?.container} · {clock(master.source.frames / master.source.sampleRate)} · imported and checked on this device</span>
              {groups.length > 0 && (
                <label className="field"><span>Publish as</span>
                  <select value={group} onChange={(e) => {
                    const g = groups.find((x) => x[0].id === e.target.value); setGroup(e.target.value);
                    if (g) { const last = g[g.length - 1]; setTitle(last.title); setArtistName(last.artist); }
                  }}>
                    <option value="">A new album</option>
                    {groups.map((g) => { const last = g[g.length - 1]; return <option key={g[0].id} value={g[0].id}>Version {(last.version ?? 1) + 1} of “{last.title}”</option>; })}
                  </select>
                </label>
              )}
              {group && <p className="fine">The artist keeps the same link: it will open this new version, and the earlier ones stay available to compare.</p>}
              <div className="grid2">
                <label className="field"><span>Album title</span><input value={title} placeholder="Name this album" onChange={(e) => setTitle(e.target.value)} /></label>
                <label className="field"><span>Artist</span><input value={artistName} onChange={(e) => setArtistName(e.target.value)} /></label>
              </div>
              <input ref={coverRef} type="file" accept="image/*" hidden onChange={(e) => { setCover(e.target.files?.[0] ?? null); e.target.value = ''; }} />
              <div className="row cover-pick">
                <button className="btn ghost small" disabled={working} onClick={() => coverRef.current?.click()}><Icon name="plus" size={14} /> {cover ? 'Change cover picture' : 'Add a cover picture'}</button>
                <span className="fine ellipsis">{cover ? cover.name : group ? 'Optional. Without one, the album keeps its current cover.' : 'Optional. Shown at the centre of the disc.'}</span>
                {cover && <button className="icon-btn" onClick={() => setCover(null)} aria-label="Remove the cover picture"><Icon name="close" size={14} /></button>}
              </div>
              {progress
                ? <div className="progress-block"><span>{progress.label}… {Math.round(progress.f * 100)}%</span><div className="progress"><span style={{ width: `${progress.f * 100}%` }} /></div></div>
                : <div className="row">
                    <button className="btn solid" onClick={share} disabled={working || !title.trim()}><Icon name="share" size={16} /> Upload and create link</button>
                    <button className="btn ghost" disabled={working} onClick={() => fileRef.current?.click()}>Choose another</button>
                  </div>}
            </>
          )}
        </section>

        <section>
          <h5>Shared albums <span className="count">{producer.shares.length}</span></h5>
          {producer.shares.length === 0 ? <p className="muted">Nothing shared yet.</p> : (
            <ul className="shares">
              {producer.shares.map((s) => (
                <li key={s.id}>
                  <div className="grow min0">
                    <strong className="ellipsis">{s.title}</strong>
                    <span className="fine">{[s.artist, s.kind === 'ddp' ? `DDP · ${s.tracks} tracks` : s.tracks > 1 ? `Audio album · ${s.tracks} tracks` : 'Audio file', clock(s.duration), fmtBytes(s.size), new Date(s.created * 1000).toLocaleDateString('en-GB')].filter(Boolean).join(' · ')}</span>
                  </div>
                  {confirm === s.id ? (
                    <>
                      <button className="btn ghost small danger" disabled={working} onClick={() => run(async () => { await actions.unshare(s.id); setConfirm(null); })}>Delete for good</button>
                      <button className="btn ghost small" onClick={() => setConfirm(null)}>Keep</button>
                    </>
                  ) : (
                    <>
                      <CopyButton text={server.linkFor(s.id)} />
                      <a className="btn ghost small" href={server.linkFor(s.id)} target="_blank" rel="noreferrer">Open</a>
                      <button className="icon-btn" onClick={() => setConfirm(s.id)} aria-label={`Delete ${s.title}`} title="Delete from the server (the link stops working)"><Icon name="trash" size={16} /></button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {changing && (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); void changePassword(); }}>
            <h5>Change password</h5>
            <label className="field"><span>Current password</span><input type="password" autoComplete="current-password" value={old} onChange={(e) => setOld(e.target.value)} /></label>
            <label className="field"><span>New password (8 characters minimum)</span><input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
            <label className="field"><span>Repeat the new password</span><input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></label>
            <div className="row"><button className="btn solid" disabled={working || pw.length < 8 || !old}>Change password</button><button type="button" className="btn ghost" onClick={() => setChanging(false)}>Cancel</button></div>
          </form>
        )}
      </div>
    );
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Producer access" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet">
        <header><Icon name="lock" /><h3>Producer access</h3><button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" /></button></header>
        <div className="sheet-body">
          {error && <div className="inline-error" role="alert">{error}</div>}
          {notice && <div className="inline-ok">{notice}</div>}
          {content}
        </div>
        {producer.signedIn && (
          <footer>
            {!changing && <button className="btn ghost small" onClick={() => { setChanging(true); setNotice(null); }}>Change password</button>}
            <span className="grow" />
            <button className="btn ghost small" onClick={actions.producerSignOut}>Sign out</button>
          </footer>
        )}
      </div>
    </div>
  );
}
