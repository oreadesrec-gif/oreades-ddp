import { useEffect, useState } from 'react';
import { actions, activeMaster, useStore } from '../state/store';
import { server } from '../core/server';
import { clock, fmtBytes } from '../core/util';
import { Icon } from './Icon';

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
    try { await actions.shareMaster(master.id, (label, f) => setProgress({ label, f })); }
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
        <section className="share-now">
          <h5>Current master</h5>
          {!master ? <p className="muted">Open a master first, then share it from here.</p> : (
            <>
              <div className="share-head">
                <div className="grow min0"><strong className="ellipsis">{master.album.title || master.name}</strong>
                  <span className="fine">{master.kind === 'ddp' ? `DDP · ${master.tracks.length} tracks` : master.file?.container} · {clock(master.source.frames / master.source.sampleRate)}</span></div>
                {!shareId && <button className="btn solid" onClick={share} disabled={working}><Icon name="share" size={16} /> Upload and create link</button>}
              </div>
              {progress && <div className="progress-block"><span>{progress.label}… {Math.round(progress.f * 100)}%</span><div className="progress"><span style={{ width: `${progress.f * 100}%` }} /></div></div>}
              {shareId && (
                <div className="linkbox">
                  <input readOnly value={server.linkFor(shareId)} onFocus={(e) => e.target.select()} aria-label="Artist link" />
                  <CopyButton text={server.linkFor(shareId)} />
                </div>
              )}
              {shareId && <p className="fine">Anyone with this link can listen to this master and use the meters and QC. They cannot change or delete it, and they see no other master.</p>}
            </>
          )}
        </section>

        <section>
          <h5>Shared masters <span className="count">{producer.shares.length}</span></h5>
          {producer.shares.length === 0 ? <p className="muted">Nothing shared yet.</p> : (
            <ul className="shares">
              {producer.shares.map((s) => (
                <li key={s.id}>
                  <div className="grow min0">
                    <strong className="ellipsis">{s.title}</strong>
                    <span className="fine">{[s.artist, s.kind === 'ddp' ? `DDP · ${s.tracks} tracks` : 'Audio file', clock(s.duration), fmtBytes(s.size), new Date(s.created * 1000).toLocaleDateString('en-GB')].filter(Boolean).join(' · ')}</span>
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
          {producer.free !== null && <p className="fine">{fmtBytes(producer.free)} free on the server.</p>}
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
