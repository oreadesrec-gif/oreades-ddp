// Comments pinned on the timeline, gathered from the three places they live:
// the artist's unsent drafts, what the studio received for this version, and
// what was asked on the version before it.
import { useMemo } from 'react';
import { useStore } from '../state/store';
import type { HistoryEntry } from '../core/server';

export interface Comment {
  key: string;
  /** Seconds from the start of the master. */
  t: number;
  text: string;
  /** draft: written here, not sent yet · sent: received for this version · earlier: left on the previous version. */
  kind: 'draft' | 'sent' | 'earlier';
  by?: string;
  at?: number;
  version?: number;
  /** The studio has dealt with it. */
  done: boolean;
  /** Position among the artist's drafts (drafts only). */
  draft?: number;
  /** Where the comment lives on the server (sent and earlier comments). */
  ref?: { shareId: string; at: number; index: number };
}

export function useComments(shareId: string | undefined): Comment[] {
  const artist = useStore((s) => s.artist);
  const drafts = useStore((s) => (shareId ? s.notes[shareId] : undefined));
  const history = useStore((s) => (shareId ? s.history[shareId] : undefined));
  const shares = useStore((s) => s.producer.shares);
  const versions = useStore((s) => (shareId ? s.versions[shareId] : undefined));
  return useMemo(() => {
    if (!shareId) return [];
    // The producer's own list is fresher than what the link returned when it was opened.
    const mine = artist ? undefined : shares.find((x) => x.id === shareId);
    let entries: HistoryEntry[] = history ?? [];
    if (mine) {
      const group = mine.group ?? mine.id;
      entries = shares.filter((x) => (x.group ?? x.id) === group).flatMap((x) => (x.feedback ?? []).filter((f) => f.notes?.length)
        .map((f) => ({ id: x.id, version: x.version ?? 1, name: f.name, at: f.at, status: f.status, notes: f.notes! })));
    }
    const version = versions?.find((v) => v.id === shareId)?.version ?? mine?.version ?? 1;
    const before = Math.max(0, ...entries.filter((e) => e.version < version).map((e) => e.version));
    const out: Comment[] = [];
    if (artist) (drafts ?? []).forEach((n, i) => out.push({ key: `draft:${i}:${n.t}`, t: n.t, text: n.text, kind: 'draft', done: false, draft: i }));
    for (const e of entries) {
      const here = e.id === shareId;
      if (!here && e.version !== before) continue;
      e.notes.forEach((n, i) => out.push({
        key: `${e.id}:${e.at}:${i}`, t: n.t, text: n.text, kind: here ? 'sent' : 'earlier', by: e.name, at: e.at, version: e.version,
        done: !!n.done, ref: { shareId: e.id, at: e.at, index: i },
      }));
    }
    return out.sort((a, b) => a.t - b.t);
  }, [shareId, artist, drafts, history, shares, versions]);
}
