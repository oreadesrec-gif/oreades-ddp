import { useEffect, useState } from 'react';
import { actions, useStore } from '../state/store';
import { server } from '../core/server';
import { clock, fmtBytes } from '../core/util';
import { Icon } from './Icon';
import { statusOf } from './ReviewPanel';

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Saved() {
  const saved = useStore((s) => s.offline);
  if (!saved.length) return null;
  return (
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
  );
}

/** Home page: sign-in first, then the producer's albums. */
export function Home({ onOpen, onOpenFolder }: { onOpen: () => void; onOpenFolder?: () => void }) {
  const producer = useStore((s) => s.producer);
  const [pw, setPw] = useState(''), [pw2, setPw2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => { if (producer.signedIn) void actions.producerRefresh().catch(() => {}); }, [producer.signedIn]);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null); setWorking(true);
    try { await fn(); } catch (e) { setError(msg(e)); } finally { setWorking(false); }
  };
  const copy = async (id: string) => {
    const text = server.linkFor(id);
    try { await navigator.clipboard.writeText(text); }
    catch { const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); }
    setCopied(id); setTimeout(() => setCopied(null), 1600);
  };

  if (!producer.signedIn) {
    const setup = producer.configured === false;
    return (
      <div className="hero">
        <img className="hero-logo" src="./logo-full.png" alt="Oreades Recording Company" />
        <h1>DDP Pocket</h1>
        <form className="signin card" onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            if (setup && pw !== pw2) throw new Error('The two passwords do not match.');
            await actions.producerSignIn(pw, setup);
            setPw(''); setPw2('');
          });
        }}>
          <h2><Icon name="lock" size={18} /> {setup ? 'Create producer access' : 'Producer sign-in'}</h2>
          {error && <div className="inline-error" role="alert">{error}</div>}
          {producer.configured === null && <p className="fine">Connecting to the server…</p>}
          <label className="field"><span>{setup ? 'Choose a password (8 characters minimum)' : 'Password'}</span>
            <input type="password" autoFocus autoComplete={setup ? 'new-password' : 'current-password'} value={pw} onChange={(e) => setPw(e.target.value)} />
          </label>
          {setup && <label className="field"><span>Repeat the password</span><input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></label>}
          <button className="btn solid big" disabled={working || producer.configured === null || pw.length < (setup ? 8 : 1)}>{working ? 'Signing in…' : setup ? 'Create access' : 'Sign in'}</button>
          <p className="fine">Artists do not need a password: they open the link they received.</p>
        </form>
        <Saved />
      </div>
    );
  }

  return (
    <div className="dash">
      <div className="dash-head">
        <div><h1>Albums</h1><p className="muted">{producer.shares.length === 0 ? 'Nothing shared yet.' : `${producer.shares.length} shared with artists`}</p></div>
        <div className="row">
          <button className="btn solid" onClick={onOpen}><Icon name="plus" size={16} /> New album</button>
          {onOpenFolder && <button className="btn ghost" onClick={onOpenFolder}><Icon name="folder" size={16} /> From a DDP folder</button>}
        </div>
      </div>
      {error && <div className="inline-error" role="alert">{error}</div>}
      {producer.shares.length === 0 ? (
        <div className="drop">
          <span className="drop-hint">Import a DDP (folder or ZIP) or an audio file. Check it here, then share it with an artist.</span>
          <button className="btn solid big" onClick={onOpen}><Icon name="file" size={18} /> Choose files or ZIP</button>
        </div>
      ) : (
        <div className="albums">
          {producer.shares.map((s, i) => (
            <article key={s.id} className="album-card card">
              <button className="cover" style={{ '--h': (i * 47 + s.title.length * 13) % 360 } as React.CSSProperties} onClick={() => void actions.openShared([s.id], false)} aria-label={`Open ${s.title}`}>
                <span>{s.title.slice(0, 1).toUpperCase()}</span><i><Icon name="play" size={22} /></i>
              </button>
              <div className="ac-main">
                <strong className="ellipsis">{s.title}</strong>
                <span className="muted ellipsis">{s.artist || '—'}</span>
                <span className="row"><span className={'badge b-' + statusOf(s.feedback).key}>{statusOf(s.feedback).label}</span>
                  {!s.streamable && <span className="badge b-changes" title="Shared with an earlier version: it must be downloaded in full before playing, which is slow and can fail on phones. Delete it and share it again to make it open instantly.">Share again for instant opening</span>}</span>
                <span className="fine">{[s.kind === 'ddp' ? `DDP · ${s.tracks} tracks` : 'Audio file', clock(s.duration), fmtBytes(s.size), new Date(s.created * 1000).toLocaleDateString('en-GB')].join(' · ')}</span>
              </div>
              <div className="ac-actions">
                {confirm === s.id ? (
                  <>
                    <button className="btn ghost small danger" disabled={working} onClick={() => run(async () => { await actions.unshare(s.id); setConfirm(null); })}>Delete for good</button>
                    <button className="btn ghost small" onClick={() => setConfirm(null)}>Keep</button>
                  </>
                ) : (
                  <>
                    <button className="btn ghost small" onClick={() => void copy(s.id)}><Icon name={copied === s.id ? 'check' : 'copy'} size={15} /> {copied === s.id ? 'Copied' : 'Copy link'}</button>
                    <button className="btn ghost small" onClick={() => void actions.openShared([s.id], false)}>Open</button>
                    <button className="icon-btn" onClick={() => setConfirm(s.id)} aria-label={`Delete ${s.title}`} title="Delete from the server (the artist's link stops working)"><Icon name="trash" size={16} /></button>
                  </>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
