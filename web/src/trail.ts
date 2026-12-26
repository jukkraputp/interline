/** The line of one session on the first page: where its stops stand, and which of them have room for a name. */
import type { Note } from './letters.ts';
import type { Agent, Trail, Stop } from './types.ts';
import { qty, tr } from './tr.ts';

export const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** Recent time gets the most room, and what is days old still has a place: the first ten minutes are as wide as the next twenty. With only new work on the map it is close to even. */
export const place = (span: number, width: number) => { const bend = Math.min(10 * MINUTE, span / 2); return (age: number) => width * (1 - Math.log1p(Math.min(Math.max(age, 0), span) / bend) / Math.log1p(span / bend)); };
const MARKS: [number, string][] = [[MINUTE, tr('1 min', '1 นาที')], [2 * MINUTE, tr('2 min', '2 นาที')], [5 * MINUTE, tr('5 min', '5 นาที')], [10 * MINUTE, tr('10 min', '10 นาที')], [30 * MINUTE, tr('30 min', '30 นาที')], [HOUR, tr('1 h', '1 ชม.')], [3 * HOUR, tr('3 h', '3 ชม.')], [6 * HOUR, tr('6 h', '6 ชม.')], [12 * HOUR, tr('12 h', '12 ชม.')], [DAY, tr('1 day', '1 วัน')], [3 * DAY, tr('3 days', '3 วัน')], [7 * DAY, tr('7 days', '7 วัน')]];
/** How long ago, for as many as stand clear of each other. */
export function marks(span: number, width: number): { x: number; name: string }[] {
  const at = place(span, width), out: { x: number; name: string }[] = [];
  for (const [age, name] of MARKS) { const x = at(age); if (age <= span && x >= 24 && x <= (out.at(-1)?.x ?? width) - 60) out.push({ x, name }); }
  return out;
}

/** One stretch of work, from what was asked to its end. No end means that it is still going on. */
interface Turn { from: number; to: number | null; stops: Stop[] }
export function turns(t: Trail): Turn[] {
  const out: Turn[] = [];
  let open: Turn | null = null;
  for (const s of t.stops) {
    if (!open) out.push((open = { from: s.at, to: null, stops: [] }));
    open.stops.push(s);
    if (s.kind === 'end') { open.to = s.at; open = null; }
  }
  return out;
}
/** When the latest stretch of work began, which the map has to reach back to. */
export const began = (t: Trail, otherwise: number) => turns(t).at(-1)?.from ?? otherwise;

const TOOLS: [RegExp, string][] = [[/\b(vitest|jest|pytest|playwright|test)\b/, tr('tests', 'รัน test')], [/\b(clippy|eslint|lint|tsc|typecheck|ruff)\b/, tr('lint', 'ตรวจโค้ด')], [/\b(build|compile)\b/, 'build'], [/\b(npm|pnpm|yarn|bun|pip|cargo|brew)\s+(i|install|add|ci)\b/, tr('install', 'ติดตั้ง')], [/\bgit\s+push\b/, 'git push'], [/\bgit\s+commit\b/, 'git commit']];
/** What it is on, in a few words: the name of a file, what a well-known command is for, or how it begins. */
export function brief(doing: string): { text: string; known: boolean } {
  const s = doing.trim(), tool = TOOLS.find(([r]) => r.test(s));
  if (/^[~./\\]?[^\s]*[/\\][^\s]+$/.test(s)) return { text: s.split(/[\\/]/).pop()!, known: false };
  return tool && /\s/.test(s) ? { text: tool[1], known: true } : { text: s.split(/\s+/).slice(0, 3).join(' ').slice(0, 40), known: false };
}
export function name(s: Stop, first: boolean, by: string): string {
  if (s.kind === 'ask') return s.from ? tr('Message', 'ได้ข้อความ') : first ? tr('Request', 'สั่งงาน') : tr('Reply', 'สั่งต่อ');
  if (s.kind === 'edit') return s.names.length === 1 && s.names[0]!.length <= 20 ? tr(`Edit ${s.names[0]}`, `แก้ ${s.names[0]}`) : tr(`Edit ${qty(Math.max(1, s.names.length), 'file')}`, `แก้ ${Math.max(1, s.names.length)} ไฟล์`);
  if (s.kind === 'run') return TOOLS.find(([r]) => r.test(s.names[0] ?? ''))?.[1] ?? tr('Command', 'รันคำสั่ง');
  return s.kind === 'helper' ? by : tr('End', 'จบ');
}
/** Near enough. Marks over and under Thai letters take no room of their own. */
export const wide = (s: string) => s.replace(/[\u0e31\u0e34-\u0e3a\u0e47-\u0e4e]/g, '').length * 7.2 + 10;

/** Too little to leave the line and come back. */
const SHORT = 20;
export interface Drawn {
  /** Work, waiting for a helper, and the quiet time between two stretches. */
  on: [number, number][]; wait: [number, number][]; off: [number, number][];
  away: { from: number; to: number; agent: Agent; live: boolean }[];
  /** Where a finished line ends. */ cap: number | null;
  dots: { x: number; agent?: Agent }[];
  names: { x: number; name: string; agent?: Agent; /** Beside the stop, where a line comes or goes over it. */ side?: 'start' | 'end' }[];
}
/** `standing` is yellow at the right edge when the person is waited for, and `by` says what a helper was called for. */
export function draw(t: Trail, now: number, span: number, width: number, waits: boolean, by: (s: Stop) => string, notes: Note[] = [], crossed: number[] = []): Drawn {
  const at = place(span, width), x = (time: number) => at(now - time), out: Drawn = { on: [], wait: [], off: [], away: [], cap: null, dots: [], names: [] };
  const all = turns(t), seen = (time: number) => now - time <= span;
  const wish: { x: number; rank: number; name: string; short: string; agent?: Agent; note?: Note }[] = [];
  // What a message is drawn for already. A session on the map has its own line, so none is drawn for it here.
  const sent = (s: Stop) => (s.kind === 'helper' ? notes.find((n) => n.way === 'out' && n.agent === s.agent && Math.abs(n.at - s.at) < 15_000) : undefined);
  const read = (s: Stop) => s.kind === 'ask' && !!s.from && notes.some((n) => n.way === 'in' && Math.abs(n.at - s.at) < 15_000);
  const bent = new Set<Note>();
  all.forEach((u, n) => {
    const end = u.to ?? now, next = all[n + 1];
    if (next && seen(next.from)) out.off.push([x(end), x(next.from)]);
    if (!seen(end)) return;
    // Its own line, with a gap for as long as it waited for a helper.
    let from = u.from;
    for (const s of u.stops.filter((s) => s.kind === 'helper' && s.agent)) {
      const over = s.end ?? now, a = x(s.at), b = x(over);
      if (s.end !== null && b - a < SHORT) continue;
      const m = sent(s);
      if (seen(over) && !m?.tied) { out.away.push({ from: a, to: b, agent: s.agent!, live: s.end === null }); if (m) bent.add(m); }
      if (s.at > from) out.on.push([x(from), a]);
      if (over > from) { out.wait.push([x(Math.max(from, s.at)), b]); from = over; }
    }
    if (from < end) out.on.push([x(from), x(end)]);
    u.stops.forEach((s) => {
      if (read(s) || (sent(s) && !bent.has(sent(s)!))) return;
      const mid = s.kind === 'helper' ? (x(s.at) + x(s.end ?? now)) / 2 : x(s.at);
      if (!seen(s.kind === 'helper' ? s.end ?? now : s.at) || (s.kind === 'helper' && s.end !== null && x(s.end) - x(s.at) < SHORT)) return;
      const latest = n === all.length - 1;
      wish.push({ x: mid, name: name(s, n === 0 && s === u.stops[0], by(s)), short: s.kind === 'edit' ? tr(qty(Math.max(1, s.names.length), 'file'), `แก้ ${Math.max(1, s.names.length)} ไฟล์`) : '', rank: (latest ? 0 : 10) + { helper: 0, ask: 1, end: 2, edit: 3, run: 4 }[s.kind], ...(s.kind === 'helper' && s.agent ? { agent: s.agent } : {}) });
    });
  });
  const last = all.at(-1);
  if (last?.to != null && seen(last.to)) { if (waits) out.off.push([x(last.to), width]); else out.cap = x(last.to); }
  // The most telling ones first. A name that would run into another one, or off the line, is left out, and a stop on top of another too.
  const over: [number, number][] = crossed.map((c) => [c - 5, c + 5]), under: [number, number][] = [...over];
  for (const n of notes) if (!bent.has(n) && !(n.way === 'got' && !n.tied && bent.size)) wish.push({ x: n.x, rank: n.tied ? -2 : -1, name: n.name, short: n.short, note: n });
  wish.sort((a, b) => a.rank - b.rank || b.x - a.x).forEach((w) => {
    const lane = w.agent ? under : over;
    const same = out.dots.filter((d) => !!d.agent === !!w.agent), end = w.name === tr('End', 'จบ');
    if (w.note?.tied) out.dots.push({ x: w.x });
    else if (!end && same.every((d) => Math.abs(d.x - w.x) >= 20) && (w.agent || w.x <= width - 18)) out.dots.push({ x: w.x, ...(w.agent ? { agent: w.agent } : {}) });
    else if (!end) return;
    // A long name gives way to a shorter one before it gives up. One of a message can stand beside its line, and has to when the line goes over it.
    if (w.note) {
      const free = (a: number, b: number) => a >= 0 && b <= width && !lane.some(([c, d]) => b > c && a < d && !(w.note!.tied && c === w.x - 5));
      for (const text of [w.name, w.short].filter(Boolean)) for (const side of w.note.tied ? (['start', 'end'] as const) : ([undefined, 'start', 'end'] as const)) {
        const all = wide(text), a = side === 'start' ? w.x + 6 : side === 'end' ? w.x - 6 - all : w.x - all / 2, b = a + all;
        if (!free(a, b)) continue;
        lane.push([a, b]); out.names.push({ x: side === 'start' ? a + 3 : side === 'end' ? b - 3 : w.x, name: text, ...(side ? { side } : {}) });
        return;
      }
      return;
    }
    for (const text of [w.name, w.short]) {
      const half = wide(text) / 2, mid = Math.min(Math.max(w.x, half), width - half);
      if (!text || Math.abs(mid - w.x) > half || lane.some(([a, b]) => mid + half > a && mid - half < b)) continue;
      lane.push([mid - half, mid + half]); out.names.push({ x: mid, name: text, ...(w.agent ? { agent: w.agent } : {}) });
      break;
    }
  });
  return out;
}

/**
 * Which sessions stand on the map, as many as there is room for. They keep their places while the page is open. Only one
 * that starts to wait for the person comes in at the top at once, and takes the place of the least pressing one.
 */
export function pick(before: string[], ranked: { id: string; urgent: boolean }[], room: number): string[] {
  const rank = new Map(ranked.map((r, n) => [r.id, n])), stay = before.filter((id) => rank.has(id));
  const fresh = ranked.filter((r) => !stay.includes(r.id)), first = stay.length > 0 ? fresh.filter((r) => r.urgent).map((r) => r.id) : [];
  const out = [...first, ...stay];
  while (out.length > room) out.splice(out.indexOf(out.reduce((worst, id) => (rank.get(id)! > rank.get(worst)! ? id : worst))), 1);
  return [...out, ...fresh.filter((r) => !out.includes(r.id) && !first.includes(r.id)).slice(0, Math.max(0, room - out.length)).map((r) => r.id)];
}
