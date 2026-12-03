// Review: the artist's checklist and answer, and the producer's view of the answers received.
import { useEffect, useState } from 'react';
import { actions, useStore } from '../state/store';
import { placeLabel } from './Waveform';
import { useComments } from './comments';
import { server, type Feedback } from '../core/server';
import type { Master } from '../core/types';
import { Icon } from './Icon';

function stepsFor(master: Master): { title: string; text: string }[] {
  const ddp = master.kind === 'ddp', many = master.tracks.length > 1;
  const codes = master.tracks.some((t) => t.isrc) || !!master.album.upc;
  return [
    { title: many ? 'Listen to the whole album, in order' : 'Listen to the whole track', text: ddp ? 'This is exactly what will be pressed: same order, same silences between songs.' : 'This is the master as it will be delivered: same order, same beginnings and endings.' },
    ...(many || ddp ? [{ title: 'Check titles, order and spelling', text: ddp ? 'Compare with your artwork and label copy. CD-Text only allows simple characters, so some accents may be simplified.' : 'Compare the track list with your artwork and label copy.' }] : []),
    ...(codes ? [{ title: 'Check the codes', text: 'ISRC of each track and the barcode (UPC / EAN) must match your paperwork.' }] : []),
  ];
}
const when = (at: number) => new Date(at * 1000).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export function statusOf(fb?: Feedback[]): { key: 'approved' | 'changes' | 'waiting'; label: string } {
  const last = fb?.[fb.length - 1];
  return !last ? { key: 'waiting', label: 'Awaiting review' } : last.status === 'approved' ? { key: 'approved', label: 'Approved' } : { key: 'changes', label: 'Changes requested' };
}

function ArtistReview({ master, shareId }: { master: Master; shareId: string }) {
  const STEPS = stepsFor(master);
  const key = 'ddp-pocket-review-' + shareId;
  const saved = (() => { try { return JSON.parse(localStorage.getItem(key) ?? '{}'); } catch { return {}; } })();
  const [checked, setChecked] = useState<boolean[]>(Array.isArray(saved.checked) && saved.checked.length === STEPS.length ? saved.checked : STEPS.map(() => false));
  const [name, setName] = useState<string>(saved.name ?? '');
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState<Feedback | null>(saved.sent ?? null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  useEffect(() => { try { localStorage.setItem(key, JSON.stringify({ checked, name, sent })); } catch { /* ignore */ } }, [key, checked, name, sent]);

  const notes = useStore((st) => st.notes[shareId]) ?? [];
  const past = useComments(shareId).filter((c) => c.kind !== 'draft');
  const [editing, setEditing] = useState<{ index: number; text: string } | null>(null);
  const send = async (status: 'approved' | 'changes') => {
    setError(null); setWorking(true);
    try {
      await server.feedback(shareId, status, name.trim(), message.trim(), notes);
      setSent({ status, name: name.trim(), message: message.trim(), notes, at: Math.floor(Date.now() / 1000) });
      setMessage(''); actions.clearNotes(shareId); setEditing(null);
      void actions.refreshComments(shareId);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setWorking(false); }
  };
  const done = checked.filter(Boolean).length;

  return (
    <div className="panel-body review">
      {sent && (
        <div className={'stamp s-' + sent.status}>
          <strong>{sent.status === 'approved' ? 'Approved' : 'Changes requested'}</strong>
          <span>{sent.name} · {when(sent.at)}</span>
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
      <label className="field sign"><span>Signed by</span><input value={name} placeholder="Your name" onChange={(e) => setName(e.target.value)} autoComplete="name" /></label>
      <div className="field"><span>Comments on the timeline <b className="count">{notes.length}</b></span>
        {notes.length > 0 && (
          <ul className="tnotes">
            {notes.map((n, i) => (
              <li key={i}>
                <button className="tn-time" onClick={() => actions.seek(n.t * master.source.sampleRate)} title="Listen from here">{placeLabel(master, n.t)}</button>
                {editing?.index === i ? (
                  <span className="tn-edit">
                    <textarea autoFocus rows={2} maxLength={600} value={editing.text} onChange={(e) => setEditing({ index: i, text: e.target.value })} />
                    <span className="row">
                      <button className="btn solid small" disabled={!editing.text.trim()} onClick={() => { actions.updateNote(shareId, i, editing.text); setEditing(null); }}>Save</button>
                      <button className="btn ghost small" onClick={() => setEditing(null)}>Cancel</button>
                    </span>
                  </span>
                ) : <span className="tn-text">{n.text}</span>}
                {editing?.index !== i && (
                  <span className="tn-tools">
                    <button className="icon-btn" onClick={() => setEditing({ index: i, text: n.text })} aria-label="Edit this comment"><Icon name="edit" size={14} /></button>
                    <button className="icon-btn" onClick={() => { actions.removeNote(shareId, i); setEditing(null); }} aria-label="Delete this comment"><Icon name="close" size={14} /></button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        <button className="btn ghost small" onClick={() => { actions.setCommentMode(true); actions.setReview(false); window.scrollTo({ top: document.querySelector('.w-timeline')?.getBoundingClientRect().top ? window.scrollY + document.querySelector('.w-timeline')!.getBoundingClientRect().top - 8 : 0, behavior: 'smooth' }); }}>
          <Icon name="edit" size={14} /> {notes.length ? 'Add another on the timeline' : 'Comment at a precise place on the timeline'}</button>
      </div>
      {past.length > 0 && (
        <div className="field"><span>Comments already sent <b className="count">{past.length}</b></span>
          <ul className="tnotes">
            {past.map((c) => (
              <li key={c.key}>
                <button className="tn-time" onClick={() => actions.seek(c.t * master.source.sampleRate)} title="Listen from here">{placeLabel(master, c.t)}</button>
                <span className="tn-text">{c.text}{c.kind === 'earlier' && <i className="tn-from"> — on version {c.version}</i>}</span>
                <span className={'badge b-' + (c.done ? 'approved' : 'waiting')}>{c.done ? 'Done' : 'Sent'}</span>
              </li>
            ))}
          </ul>
          <span className="fine">“Done” means the studio has marked the comment as dealt with.</span>
        </div>
      )}
      <label className="field"><span>General notes for the studio</span>
        <textarea rows={3} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Anything that is not about one precise place" />
      </label>
      <div className="answer-actions">
        <button className="btn solid big" disabled={working || !name.trim()} onClick={() => void send('approved')}><Icon name="check" size={18} /> Approve this master</button>
        <button className="btn ghost big" disabled={working || !name.trim() || (!message.trim() && !notes.length)} title={!message.trim() && !notes.length ? 'Write a note or leave a comment on the timeline first' : undefined} onClick={() => void send('changes')}>Request changes{notes.length ? ` (${notes.length} comment${notes.length === 1 ? '' : 's'})` : ''}</button>
      </div>
      <p className="fine">Approving means the album can go to manufacturing as it is. Your answer is sent to the studio; you can answer again if you change your mind.</p>
    </div>
  );
}

function ProducerReview({ shareId, master }: { shareId?: string; master: Master }) {
  const share = useStore((s) => s.producer.shares.find((x) => x.id === shareId));
  const earlier = useComments(shareId).filter((c) => c.kind === 'earlier');
  const [error, setError] = useState<string | null>(null);
  if (!shareId) return <div className="panel-body review"><p className="muted">Share this album to collect the artist's approval and notes here.</p></div>;
  const fb = share?.feedback ?? [], st = statusOf(fb);
  const tick = (id: string, at: number, index: number, done: boolean) => { setError(null); void actions.setNoteDone(id, at, index, done).catch((e) => setError(e instanceof Error ? e.message : String(e))); };
  const total = fb.reduce((n, f) => n + (f.notes?.length ?? 0), 0), dealt = fb.reduce((n, f) => n + (f.notes?.filter((x) => x.done).length ?? 0), 0);
  return (
    <div className="panel-body review">
      <div className={'answer a-' + st.key}><Icon name={st.key === 'approved' ? 'check' : st.key === 'changes' ? 'edit' : 'info'} size={18} />
        <div><strong>{st.label}</strong><span>{fb.length ? `${fb.length} answer${fb.length === 1 ? '' : 's'} received` : 'No answer from the artist yet'}{total > 0 ? ` · ${dealt} of ${total} comment${total === 1 ? '' : 's'} done` : ''}</span></div></div>
      {error && <div className="inline-error" role="alert">{error}</div>}
      {[...fb].reverse().map((f, i) => (
        <article key={i} className="fb">
          <header><strong>{f.name}</strong><span className={'badge b-' + f.status}>{f.status === 'approved' ? 'Approved' : 'Changes requested'}</span><span className="fine">{when(f.at)}</span></header>
          {f.message && <p>{f.message}</p>}
          {!!f.notes?.length && (
            <ul className="tnotes">
              {f.notes.map((n, k) => (
                <li key={k} className={n.done ? 'is-done' : ''}>
                  <button className="tn-time" onClick={() => actions.seek(n.t * master.source.sampleRate)} title="Listen from here">{placeLabel(master, n.t)}</button>
                  <span className="tn-text">{n.text}</span>
                  <label className="tn-done" title="Tick when you have dealt with it: the artist sees the mark on the link"><input type="checkbox" checked={!!n.done} onChange={(e) => tick(shareId, f.at, k, e.target.checked)} /><span>Done</span></label>
                </li>
              ))}
            </ul>
          )}
        </article>
      ))}
      {earlier.length > 0 && (
        <article className="fb">
          <header><strong>Asked on version {earlier[0].version}</strong><span className="fine">check them against this version</span></header>
          <ul className="tnotes">
            {earlier.map((c) => (
              <li key={c.key} className={c.done ? 'is-done' : ''}>
                <button className="tn-time" onClick={() => actions.seek(c.t * master.source.sampleRate)} title="Listen from here">{placeLabel(master, c.t)}</button>
                <span className="tn-text">{c.text}{c.by && <i className="tn-from"> — {c.by}</i>}</span>
                {c.ref && <label className="tn-done"><input type="checkbox" checked={c.done} onChange={(e) => tick(c.ref!.shareId, c.ref!.at, c.ref!.index, e.target.checked)} /><span>Done</span></label>}
              </li>
            ))}
          </ul>
        </article>
      )}
    </div>
  );
}

export function ReviewPanel({ master }: { master: Master }) {
  const artist = useStore((s) => s.artist);
  const shareId = useStore((s) => s.shared[master.id]);
  return artist && shareId ? <ArtistReview master={master} shareId={shareId} /> : <ProducerReview shareId={shareId} master={master} />;
}
