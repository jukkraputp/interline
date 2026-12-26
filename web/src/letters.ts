/** Messages from one session to another, as the first page draws them between their lines. */
import type { Agent, Ask, Native, Talk } from './types.ts';
import { cliName } from './bits.tsx';
import { MINUTE } from './trail.ts';
import { tr } from './tr.ts';

export interface Letter {
  id: string; /** The sessions at both ends, by the id their rows have. */ from: string; to: string; fromName: string; toName: string; agent: Agent; toAgent: Agent;
  sent: number; read: number | null; /** When the answer came back. */ back: number | null; state: 'way' | 'read' | 'lost'; text: string;
}
export function letters(asks: Ask[], talks: Talk[], sessions: Native[], name: (id: string) => string | undefined): Letter[] {
  // One that is run from here goes by its own id, however it was called when it was written to.
  const row = (id: string) => talks.find((t) => t.native === id)?.id ?? id;
  const kind = (id: string) => talks.find((t) => t.id === id)?.agent ?? sessions.find((s) => s.id === id)?.agent;
  return asks.flatMap((a): Letter[] => {
    const p = a.post;
    if (!p || !a.to) return [];
    const from = row(p.by), to = row(a.to), agent = kind(from) ?? (a.from.startsWith('codex') ? 'codex' : 'claude');
    const read = p.readAt ?? (p.got === 'yes' ? a.startedAt : null), over = a.endedAt !== null;
    return [{ id: a.id, from, to, agent, toAgent: a.agent, fromName: name(from) ?? cliName(agent), toName: name(to) ?? p.title, sent: a.startedAt, read, back: p.backAt ?? null, state: read !== null ? 'read' : over ? 'lost' : 'way', text: a.task }];
  });
}
/** Older ones do not make the map reach further back. */
export const LATELY = 30 * MINUTE;

/** A moment at which a message left or reached a session. `tied` is one whose other end stands on the map too. */
export interface Note { x: number; at: number; way: 'out' | 'in' | 'back' | 'got'; name: string; short: string; tied: boolean; agent: Agent }
/** One line between two rows. It goes along the edge of the row where it ends when it took a while to get there. */
export interface Tie { id: string; d: string; tip: string; agent: Agent; state: Letter['state']; back: boolean; to: string; say: string }
export interface Post { notes: Map<string, Note[]>; ties: Tie[]; /** Where lines cross each row, which names stay clear of. */ crossed: Map<string, number[]> }

const cut = (s: string) => (s.length > 18 ? `${s.slice(0, 17).trimEnd()}…` : s);
export function post(all: Letter[], ids: string[], x: (at: number) => number, seen: (at: number) => boolean, width: number, tall: number, y: number): Post {
  const out: Post = { notes: new Map(), ties: [], crossed: new Map() }, used: { x: number; a: number; b: number }[] = [];
  const put = <T,>(m: Map<string, T[]>, k: string, v: T) => m.set(k, [...(m.get(k) ?? []), v]);
  // The dot of a session at work stands at the right end.
  const at = (time: number) => Math.min(x(time), width - 26);
  const tie = (l: Letter, a: number, b: number, from: number, to: number | null, back: boolean): number => {
    const down = b > a, dir = down ? 1 : -1;
    let s = at(from);
    // Two that run side by side need room between them.
    const top = Math.min(a, b), low = Math.max(a, b);
    while (s > 24 && used.some((u) => Math.abs(u.x - s) < 14 && u.a < low && u.b > top)) s -= 14;
    const e = to === null ? s : Math.max(s, at(to)), straight = e - s < 16;
    used.push({ x: s, a: top, b: low }); if (!straight) used.push({ x: e, a: top, b: low });
    const start = a * tall + y + dir * 9, edge = down ? b * tall : (b + 1) * tall, end = b * tall + y - dir * 11, r = Math.min(8, (e - s) / 2);
    const d = to === null ? `M${s} ${start}V${edge - dir * (l.state === 'lost' ? 12 : 0)}` : straight ? `M${s} ${start}V${end}` : `M${s} ${start}V${edge - dir * r}Q${s} ${edge} ${s + r} ${edge}H${e - r}Q${e} ${edge} ${e} ${edge + dir * r}V${end}`;
    const tip = l.state === 'lost' && !back ? `M${s - 5} ${edge - dir * 5 - 5}l10 10m0 -10l-10 10` : to === null ? '' : `M${(straight ? s : e) - 5} ${end - dir * 6}L${straight ? s : e} ${end}L${(straight ? s : e) + 5} ${end - dir * 6}`;
    const [f, t] = back ? [l.toName, l.fromName] : [l.fromName, l.toName];
    const say = back ? tr(`${f} answered ${t}`, `${f} ตอบ ${t}`) : { way: tr(`${f} wrote to ${t}, which has not read it yet`, `${f} ส่งข้อความถึง ${t} ยังไม่ได้อ่าน`), read: tr(`${f} wrote to ${t}`, `${f} ส่งข้อความถึง ${t}`), lost: tr(`A message from ${f} did not reach ${t}`, `ข้อความจาก ${f} ไปไม่ถึง ${t}`) }[l.state];
    out.ties.push({ id: l.id + (back ? '.' : ''), d, tip, agent: back ? l.toAgent : l.agent, state: back ? 'read' : l.state, back, to: back ? l.from : l.to, say });
    for (let n = top; n <= low; n++) put(out.crossed, ids[n]!, s);
    if (!straight) put(out.crossed, ids[b]!, e);
    return straight ? s : e;
  };
  // The latest first: they get the places that are right, and older ones step aside.
  for (const l of [...all].sort((p, q) => q.sent - p.sent)) {
    const a = ids.indexOf(l.from), b = ids.indexOf(l.to), tied = a >= 0 && b >= 0 && a !== b;
    const note = (row: string, n: Omit<Note, 'tied'>) => put(out.notes, row, { ...n, tied });
    if (a >= 0 && seen(l.sent)) {
      const n = out.ties.length, to = l.read, e = tied ? tie(l, a, b, l.sent, to, false) : 0;
      const s = tied ? Number(/^M([\d.]+)/.exec(out.ties[n]!.d)![1]) : at(l.sent);
      note(l.from, { x: s, at: l.sent, way: 'out', agent: l.toAgent, ...(l.state === 'way' ? { name: tr('Sent, not read yet', 'ส่งแล้ว ยังไม่อ่าน'), short: tr('Sent', 'ส่งแล้ว') } : l.state === 'lost' ? { name: tr('Not delivered', 'ส่งไม่ถึง'), short: '' } : tied ? { name: tr('Message', 'ส่งข้อความ'), short: '' } : { name: tr(`To ${cut(l.toName)}`, `ถึง ${cut(l.toName)}`), short: tr('Message', 'ส่งข้อความ') }) });
      if (tied && to !== null) note(l.to, { x: e, at: to, way: 'in', agent: l.agent, name: '', short: '' });
    }
    if (b >= 0 && !tied && l.read !== null && seen(l.read)) note(l.to, { x: at(l.read), at: l.read, way: 'in', agent: l.agent, name: tr(`From ${cut(l.fromName)}`, `จาก ${cut(l.fromName)}`), short: tr('Message', 'ได้ข้อความ') });
    if (l.back === null || !seen(l.back)) continue;
    if (tied) { const n = out.ties.length; const e = tie(l, b, a, l.back, l.back, true); note(l.to, { x: Number(/^M([\d.]+)/.exec(out.ties[n]!.d)![1]), at: l.back, way: 'back', agent: l.agent, name: tr('Answer', 'ตอบกลับ'), short: '' }); note(l.from, { x: e, at: l.back, way: 'got', agent: l.toAgent, name: '', short: '' }); }
    else if (a >= 0) note(l.from, { x: at(l.back), at: l.back, way: 'got', agent: l.toAgent, name: tr(`${cut(l.toName)} answered`, `${cut(l.toName)} ตอบ`), short: tr('Answer', 'ได้คำตอบ') });
  }
  return out;
}
