// Review: the artist's checklist and answer, and the producer's view of the answers received.
import { useEffect, useState } from 'react';
import { transport, useStore } from '../state/store';
import { server, type Feedback } from '../core/server';
import type { Master } from '../core/types';
import { clock } from '../core/util';
import { Icon } from './Icon';

const STEPS: { title: string; text: string }[] = [
  { title: 'Listen to the whole album, in order', text: 'This is exactly what will be pressed: same order, same silences between songs.' },
  { title: 'Check every transition', text: 'Use the arrow at the end of each track line: it plays the last seconds before the track, so you can hear that nothing is cut.' },
  { title: 'Check titles, order and spelling', text: 'Compare with your artwork and label copy. CD-Text only allows simple characters, so some accents may be simplified.' },
  { title: 'Check the codes', text: 'ISRC of each track and the barcode (UPC / EAN) must match your paperwork.' },
];
const when = (at: number) => new Date(at * 1000).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export function statusOf(fb?: Feedback[]): { key: 'approved' | 'changes' | 'waiting'; label: string } {
  const last = fb?.[fb.length - 1];
  return !last ? { key: 'waiting', label: 'Awaiting review' } : last.status === 'approved' ? { key: 'approved', label: 'Approved' } : { key: 'changes', label: 'Changes requested' };
}

function ArtistReview({ master, shareId }: { master: Master; shareId: string }) {
  const key = 'ddp-pocket-review-' + shareId;
  const saved = (() => { try { return JSON.parse(localStorage.getItem(key) ?? '{}'); } catch { return {}; } })();
  const [checked, setChecked] = useState<boolean[]>(saved.checked ?? STEPS.map(() => false));
  const [name, setName] = useState<string>(saved.name ?? '');
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState<Feedback | null>(saved.sent ?? null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  useEffect(() => { try { localStorage.setItem(key, JSON.stringify({ checked, name, sent })); } catch { /* ignore */ } }, [key, checked, name, sent]);

  const stamp = () => {
    const i = useStore.getState().trackIndex, t = master.tracks[i];
    const rel = Math.max(0, transport.pos - t.index1) / master.source.sampleRate;
    setMessage((m) => `${m}${m && !m.endsWith('\n') ? '\n' : ''}[Track ${String(t.number).padStart(2, '0')} · ${clock(rel)}] `);
  };
  const send = async (status: 'approved' | 'changes') => {
    setError(null); setWorking(true);
    try {
      await server.feedback(shareId, status, name.trim(), message.trim());
      setSent({ status, name: name.trim(), message: message.trim(), at: Math.floor(Date.now() / 1000) });
      setMessage('');
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setWorking(false); }
  };
  const done = checked.filter(Boolean).length;

  return (
    <div className="panel-body review">
      {sent && (
        <div className={'answer a-' + sent.status}>
          <Icon name={sent.status === 'approved' ? 'check' : 'edit'} size={18} />
          <div><strong>{sent.status === 'approved' ? 'You approved this master' : 'You asked for changes'}</strong><span>{when(sent.at)} · sent to the studio</span></div>
        </div>
      )}
      <h4>Before you answer <span>{done} / {STEPS.length}</span></h4>
      <ul className="steps">
        {STEPS.map((s, i) => (
          <li key={i} className={checked[i] ? 'done' : ''}>
            <label><input type="checkbox" checked={checked[i]} onChange={(e) => setChecked(checked.map((c, k) => (k === i ? e.target.checked : c)))} />
              <span><strong>{s.title}</strong><span>{s.text}</span></span></label>
          </li>
        ))}
      </ul>
      <h4>Your answer</h4>
      {error && <div className="inline-error" role="alert">{error}</div>}
      <label className="field"><span>Your name</span><input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></label>
      <label className="field"><span>Notes for the studio (required to ask for changes)</span>
        <textarea rows={4} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Example: [Track 03 · 1:24] the ending is cut too early" />
      </label>
      <button className="btn ghost small" onClick={stamp}><Icon name="plus" size={14} /> Insert the current position</button>
      <div className="answer-actions">
        <button className="btn solid big" disabled={working || !name.trim()} onClick={() => void send('approved')}><Icon name="check" size={18} /> Approve this master</button>
        <button className="btn ghost big" disabled={working || !name.trim() || !message.trim()} onClick={() => void send('changes')}>Request changes</button>
      </div>
      <p className="fine">Approving means the album can go to manufacturing as it is. Your answer is sent to the studio; you can answer again if you change your mind.</p>
    </div>
  );
}

function ProducerReview({ shareId }: { shareId?: string }) {
  const share = useStore((s) => s.producer.shares.find((x) => x.id === shareId));
  if (!shareId) return <div className="panel-body review"><p className="muted">Share this album to collect the artist's approval and notes here.</p></div>;
  const fb = share?.feedback ?? [], st = statusOf(fb);
  return (
    <div className="panel-body review">
      <div className={'answer a-' + st.key}><Icon name={st.key === 'approved' ? 'check' : st.key === 'changes' ? 'edit' : 'info'} size={18} />
        <div><strong>{st.label}</strong><span>{fb.length ? `${fb.length} answer${fb.length === 1 ? '' : 's'} received` : 'No answer from the artist yet'}</span></div></div>
      {[...fb].reverse().map((f, i) => (
        <article key={i} className="fb">
          <header><strong>{f.name}</strong><span className={'badge b-' + f.status}>{f.status === 'approved' ? 'Approved' : 'Changes requested'}</span><span className="fine">{when(f.at)}</span></header>
          {f.message && <p>{f.message}</p>}
        </article>
      ))}
    </div>
  );
}

export function ReviewPanel({ master }: { master: Master }) {
  const artist = useStore((s) => s.artist);
  const shareId = useStore((s) => s.shared[master.id]);
  return artist && shareId ? <ArtistReview master={master} shareId={shareId} /> : <ProducerReview shareId={shareId} />;
}
