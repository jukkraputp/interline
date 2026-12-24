import { useEffect, useState } from 'react';
import { api } from './api.ts';
import type { Agent, Call } from './types.ts';

/** Where the words before the caret call something by name, and which kinds may be meant. */
export interface Token { from: number; to: number; q: string; kinds: Call['kind'][] }
export function token(v: string, caret: number, agent: Agent): Token | null {
  const before = v.slice(0, caret), at = (m: RegExpExecArray | null, kinds: Call['kind'][]) => (m ? { from: caret - m[1]!.length - 1, to: caret, q: m[1]!, kinds } : null);
  // Both CLIs take a slash only as the first thing said.
  return at(/^\/([^\s/]*)$/.exec(before), ['skill', 'agent', 'command']) ?? at(/(?:^|\s)@([\w:.-]*)$/.exec(before), ['agent']) ?? (agent === 'codex' ? at(/(?:^|\s)\$([\w:.-]*)$/.exec(before), ['skill']) : null);
}
/** Names that begin with what is typed, then names that hold it, then descriptions that do. */
export function matches(all: Call[], t: Token): Call[] {
  const q = t.q.toLowerCase().replace(/^agent-/, t.kinds.length === 1 ? '' : 'agent-');
  const rank = (c: Call) => { const n = c.name.toLowerCase(); return n.startsWith(q) || n.includes(`:${q}`) ? 0 : n.includes(q) ? 1 : q.length > 2 && c.about.toLowerCase().includes(q) ? 2 : 3; };
  return t.kinds.flatMap((k) => all.filter((c) => c.kind === k && rank(c) < 3).sort((a, b) => rank(a) - rank(b)));
}

const known = new Map<string, Call[]>();
/** What the account's CLI can call in this folder. It is asked only once the person starts to call something. */
export function useCalls(account: string | undefined, folder: string, wanted: boolean): { list: Call[] | null; error: string } {
  const key = `${account}\n${folder}`;
  const [got, setGot] = useState<{ key: string; list: Call[] | null; error: string }>({ key: '', list: null, error: '' });
  useEffect(() => {
    if (!account || !wanted) return;
    let on = true;
    api<Call[]>('GET', `accounts/${account}/calls?folder=${encodeURIComponent(folder)}`).then((list) => { known.set(key, list); if (on) setGot({ key, list, error: '' }); }, (e: Error) => { if (on) setGot({ key, list: null, error: e.message }); });
    return () => { on = false; };
  }, [account, folder, key, wanted]);
  return got.key === key ? got : { list: known.get(key) ?? null, error: '' };
}
