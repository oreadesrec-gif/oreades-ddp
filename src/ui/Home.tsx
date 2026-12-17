import { useEffect, useRef, useState } from 'react';
import { actions, useStore } from '../state/store';
import { getToken, server, type SharedMaster } from '../core/server';
import { clock, fmtBytes } from '../core/util';
import { Icon } from './Icon';
import { statusOf } from './ReviewPanel';

/** A small disc drawn from the album's outline. */
export function MiniDisc({ ring, size = 76 }: { ring?: number[]; size?: number }) {
  const c = size / 2, r0 = size * 0.2, r1 = size * 0.47, rm = (r0 + r1) / 2, half = (r1 - r0) / 2;
  const n = ring?.length ?? 0;
  return (
    <svg className="minidisc" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <circle cx={c} cy={c} r={size / 2 - 0.5} className="md-body" />
      {n > 0
        ? ring!.map((v, i) => {
            const a = -Math.PI / 2 + ((i + 0.5) / n) * Math.PI * 2, h = Math.max(0.6, (v / 255) * half), co = Math.cos(a), si = Math.sin(a);
            return <line key={i} x1={c + co * (rm - h)} y1={c + si * (rm - h)} x2={c + co * (rm + h)} y2={c + si * (rm + h)} className="md-bar" strokeWidth={Math.max(0.8, ((Math.PI * 2 * rm) / n) * 0.7)} />;
          })
        : [0.3, 0.38, 0.46].map((k) => <circle key={k} cx={c} cy={c} r={size * k} className="md-groove" />)}
      <circle cx={c} cy={c} r={size * 0.13} className="md-hub" /><circle cx={c} cy={c} r={size * 0.03} className="md-hole" />
    </svg>
  );
}

/** One entry per album: its versions, oldest first. Albums ordered by their latest version. */
export function groupShares(shares: SharedMaster[]): SharedMaster[][] {
  const by = new Map<string, SharedMaster[]>();
  for (const s of shares) { const k = s.group ?? s.id; by.set(k, [...(by.get(k) ?? []), s]); }
  return [...by.values()].map((g) => g.sort((a, b) => (a.version ?? 1) - (b.version ?? 1) || a.created - b.created))
    .sort((a, b) => b[b.length - 1].created - a[a.length - 1].created);
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Saved() {
  const saved = useStore((s) => s.offline);
  if (!saved.length) return null;
  return (
    <div className="saved">
      <h5>Saved on this device</h5>
      {saved.map((m) => (
        <a key={m.id} className="saved-item" href={`?m=${m.id}`}>
          <MiniDisc ring={m.ring} size={44} />
          <span className="grow min0"><strong className="ellipsis">{m.title}</strong>
            <span className="fine">{[m.artist, m.tracks > 1 ? `${m.tracks} tracks` : 'Audio file', clock(m.duration), 'available offline'].filter(Boolean).join(' · ')}</span></span>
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
  const [sel, setSel] = useState<Record<string, string>>({});
  const coverRef = useRef<HTMLInputElement>(null), coverFor = useRef<string | null>(null);

  // null: not loaded yet · '': loaded · text: the list could not be loaded (never shown as "nothing shared")
  const [listState, setListState] = useState<string | null>(null);
  // What this browser really gets from the server, in plain text, to tell a network problem from a stale copy of the app
  const [diag, setDiag] = useState<string | null>(null);
  const diagnose = async () => {
    const lines: string[] = [`Version: ${__BUILD__} UTC`, `Page: ${location.origin}${location.pathname}`, `Session stored in this browser: ${getToken() ? 'yes' : 'no'}`];
    setDiag(lines.join('\n') + '\nChecking…');
    for (const a of ['status', 'list']) {
      const t0 = performance.now();
      try {
        const headers: Record<string, string> = {}; const tk = getToken(); if (tk) headers['X-Producer-Token'] = tk;
        const r = await fetch(new URL('api.php?a=' + a + '&t=' + Date.now(), document.baseURI).href, { headers, cache: 'no-store' });
        const text = await r.text();
        let info = text.slice(0, 90).replace(/\s+/g, ' ');
        try { const j = JSON.parse(text); info = a === 'list' && Array.isArray(j.masters) ? `${j.masters.length} album(s) on the server` : JSON.stringify(j).slice(0, 90); } catch { info = 'not a server answer: ' + info; }
        lines.push(`${a}: HTTP ${r.status} in ${Math.round(performance.now() - t0)} ms · ${info}`);
      } catch (e) { lines.push(`${a}: FAILED after ${Math.round(performance.now() - t0)} ms · ${msg(e)}`); }
      setDiag(lines.join('\n'));
    }
  };
  const loadList = () => { setListState(null); void actions.producerRefresh().then(() => setListState(''), (e) => setListState(msg(e))); };
  useEffect(() => { if (producer.signedIn) loadList(); /* eslint-disable-next-line */ }, [producer.signedIn]);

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

  const groups = groupShares(producer.shares);
  return (
    <div className="dash">
      <div className="dash-head">
        <div><h1>Albums</h1><p className="muted">{producer.shares.length > 0 ? `${groups.length} shared with artists` : listState === null ? 'Loading your albums…' : listState ? 'Your albums could not be loaded.' : 'Nothing shared yet.'}</p></div>
        <div className="row">
          <button className="btn solid" onClick={onOpen}><Icon name="plus" size={16} /> New album</button>
          {onOpenFolder && <button className="btn ghost" onClick={onOpenFolder}><Icon name="folder" size={16} /> From a DDP folder</button>}
        </div>
      </div>
      {error && <div className="inline-error" role="alert">{error}</div>}
      <p className="fine build-stamp home-stamp">DDP Pocket · version of {__BUILD__} UTC · <button className="linkish" onClick={() => void diagnose()}>Check the connection</button></p>
      {diag && <pre className="diag">{diag}</pre>}
      {listState && (
        <div className="inline-error" role="alert">
          The album list could not be loaded: {listState} Your albums are stored on the server and are not affected by this message.
          <button className="btn ghost small" onClick={loadList}>Try again</button>
        </div>
      )}
      {producer.shares.length === 0 && listState !== '' ? null : producer.shares.length === 0 ? (
        <div className="drop">
          <span className="drop-hint">Import a DDP (folder or ZIP) or an audio file. Check it here, then share it with an artist.</span>
          <button className="btn solid big" onClick={onOpen}><Icon name="file" size={18} /> Choose files or ZIP</button>
        </div>
      ) : (
        <div className="albums">
          <input ref={coverRef} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0], id = coverFor.current; e.target.value = ''; if (f && id) void run(() => actions.setCover(id, f)); }} />
          {groups.map((g) => {
            const s = g.find((x) => x.id === sel[g[0].group ?? g[0].id]) ?? g[g.length - 1];
            return (
            <article key={s.group ?? s.id} className="album-card card">
              <button className="cover" onClick={() => void actions.openShared([s.id], false)} aria-label={`Open ${s.title}`}>
                {s.cover ? <img className="cover-img" src={server.coverUrl(s.id, s.cover)} alt="" /> : <MiniDisc ring={s.ring} />}<i><Icon name="play" size={22} /></i>
              </button>
              <div className="ac-main">
                <strong className="ellipsis">{s.title}</strong>
                <span className="muted ellipsis">{s.artist || '—'}</span>
                <span className="row"><span className={'badge b-' + statusOf(s.feedback).key}>{statusOf(s.feedback).label}</span>
                  {!s.streamable && <span className="badge b-changes" title="Shared with an earlier version: it must be downloaded in full before playing, which is slow and can fail on phones. Delete it and share it again to make it open instantly.">Share again for instant opening</span>}</span>
                <span className="fine">{[s.kind === 'ddp' ? `DDP · ${s.tracks} tracks` : s.tracks > 1 ? `Audio album · ${s.tracks} tracks` : 'Audio file', clock(s.duration), fmtBytes(s.size), new Date(s.created * 1000).toLocaleDateString('en-GB')].join(' · ')}</span>
                {g.length > 1 && (
                  <span className="row ac-versions"><span className="fine">Version</span>
                    <span className="seg small">{g.map((v, i) => <button key={v.id} className={v.id === s.id ? 'on' : ''} onClick={() => setSel((x) => ({ ...x, [s.group ?? s.id]: v.id }))} title={statusOf(v.feedback).label}>{v.version ?? 1}{i === g.length - 1 ? ' · latest' : ''}</button>)}</span>
                  </span>
                )}
              </div>
              <div className="ac-actions">
                {confirm === s.id ? (
                  <>
                    <button className="btn ghost small danger" disabled={working} onClick={() => run(async () => { await actions.unshare(s.id); setConfirm(null); })}>{g.length > 1 ? `Delete version ${s.version ?? 1} for good` : 'Delete for good'}</button>
                    <button className="btn ghost small" onClick={() => setConfirm(null)}>Keep</button>
                  </>
                ) : (
                  <>
                    <button className="btn ghost small" onClick={() => void copy(s.id)}><Icon name={copied === s.id ? 'check' : 'copy'} size={15} /> {copied === s.id ? 'Copied' : 'Copy link'}</button>
                    <button className="btn ghost small" onClick={() => void actions.openShared([s.id], false)}>Open</button>
                    <button className="btn ghost small" disabled={working} onClick={() => { coverFor.current = s.id; coverRef.current?.click(); }}>{s.cover ? 'Change cover' : 'Add cover'}</button>
                    <button className="icon-btn" onClick={() => setConfirm(s.id)} aria-label={`Delete ${s.title}`} title={g.length > 1 ? 'Delete this version from the server' : "Delete from the server (the artist's link stops working)"}><Icon name="trash" size={16} /></button>
                  </>
                )}
              </div>
            </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
