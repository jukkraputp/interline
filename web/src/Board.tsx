/**
 * The first page: what goes on, each session with its line up to now. As many stand here as fit without scrolling,
 * and the rest are in the sidebar.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, useApp } from './api.ts';
import { Action, ago, cliName, took } from './bits.tsx';
import type { Row } from './Shell.tsx';
import { family } from './Shell.tsx';
import { LATELY, letters, post, type Letter, type Note, type Post } from './letters.ts';
import { DAY, HOUR, MINUTE, began, brief, draw, marks, pick, place, type Drawn } from './trail.ts';
import type { Agent, Stop, Trail } from './types.ts';
import { noun, tr } from './tr.ts';
import { agentName } from './LineMap.tsx';

/** The height of a row, the same as in the styles. */
const TALL = 104, NARROW = 860, SIDES = 200 + 296;
const NONE: Trail = { stops: [], files: 0, add: 0, del: 0 };
const RANK = { waiting: 0, working: 1, done: 2, idle: 3 } as const;

/** `still` holds the rows where they are while a message is being written, which makes the box under them grow. */
export function Board({ rows, still, onShown }: { rows: Row[]; still: boolean; onShown: (ids: string[]) => void }) {
  const box = useRef<HTMLDivElement>(null), [size, setSize] = useState<{ w: number; n: number } | null>(null), quiet = useRef(still);
  quiet.current = still;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = (force: boolean) => setSize((was) => { const n = { w: el.clientWidth, n: was && quiet.current && !force ? was.n : Math.max(1, Math.floor(el.clientHeight / TALL)) }; return was && was.w === n.w && was.n === n.n ? was : n; });
    fit(true);
    const o = new ResizeObserver(() => fit(false)), all = () => fit(true);
    o.observe(el); addEventListener('resize', all);
    return () => { o.disconnect(); removeEventListener('resize', all); };
  }, []);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 5000); return () => clearInterval(t); }, []);
  // Something may just have happened.
  const time = Math.max(now, Date.now());

  const ranked = [...rows].sort((a, b) => RANK[a.group] - RANK[b.group] || (b.at ?? 0) - (a.at ?? 0)), held = useRef<string[]>([]);
  const ids = size ? pick(held.current, ranked.map((r) => ({ id: r.id, urgent: r.group === 'waiting' })), size.n) : [];
  held.current = ids;
  const key = ids.join();
  useEffect(() => { onShown(key ? key.split(',') : []); }, [key]);
  const shown = ids.map((id) => rows.find((r) => r.id === id)!);

  const wide = !!size && size.w >= NARROW, width = wide ? size.w - SIDES : 0;
  const { asks, talks, sessions } = useApp().state;
  const mail = letters(asks, talks, sessions, (id) => rows.find((r) => r.id === id)?.title).filter((l) => ids.includes(l.from) || ids.includes(l.to));
  const span = Math.min(7 * DAY, Math.max(4 * MINUTE, ...mail.map((l) => time - l.sent).filter((a) => a < LATELY).map((a) => a * 1.08), ...shown.map((r) => (time - began(r.trail ?? NONE, r.at ?? time)) * 1.08)));
  const at = place(span, width), p: Post | null = wide ? post(mail, ids, (t) => at(time - t), (t) => time - t <= span, width, TALL, Y) : null;
  return (
    <div className="board">
      {wide && <div className="times" aria-hidden="true"><span /><div>{marks(span, width).map((m) => <small key={m.name} style={{ left: m.x }}>{m.name}</small>)}<small className="now-mark" style={{ left: width }}>{tr('now', 'ตอนนี้')}</small></div><span /></div>}
      <div className="rows" ref={box}><ul>{shown.map((r) => <li key={r.id} className={wide ? 'wide' : ''}>
        <div className="title"><a href={r.href}>{r.title}</a><small>{!wide && <i className={`bead c-${r.agent}${r.group === 'working' ? ' live' : ''}`} />}{r.parent && tr('sub-session, ', 'ย่อย, ')}{r.short}{!r.here && tr(', open elsewhere', ', เปิดอยู่ที่อื่น')}</small></div>
        {wide && <Track r={r} now={time} span={span} width={width} notes={p?.notes.get(r.id)} crossed={p?.crossed.get(r.id)} />}
        <Say r={r} now={time} mail={wide ? undefined : mail.find((l) => (l.from === r.id || l.to === r.id) && time - l.sent < LATELY)} />
      </li>)}</ul>{p && <Ties post={p} href={(id) => rows.find((r) => r.id === id)?.href} width={width} rows={ids.length} />}</div>
    </div>
  );
}

/** What a helper was called for, as far as its role says so. */
function useWhy(): (s: Stop) => string {
  const { asks, roles, accounts } = useApp().state;
  return (s) => {
    const a = asks.find((a) => a.agent === s.agent && Math.abs(a.startedAt - s.at) < 20_000), role = a?.role ? `${a.role} ${roles.find((r) => r.id === a.role)?.name ?? ''}` : '';
    return `${{ claude: 'Claude', codex: 'Codex', agy: 'AGY', assistant: accounts.find((x) => x.id === a?.account)?.label ?? agentName('assistant') }[s.agent ?? 'codex']} ${a?.to ? tr('answers', 'ตอบ') : /review|ตรวจ/i.test(role) || a?.access === 'read' ? tr('reviews', 'ตรวจ') : tr('helps', 'ช่วย')}`;
  };
}
const Y = 44, LOW = 72;
/** Down to the helper's line and back up, as wide as there is time for. */
function bend(a: number, b: number, live: boolean): string {
  const c = Math.min(24, Math.max(0, (b - a) / (live ? 1 : 2)));
  return `M${a} ${Y}C${a + c * 0.75} ${Y} ${a + c * 0.4} ${LOW} ${a + c} ${LOW}H${live ? b : b - c}${live ? '' : `C${b - c * 0.4} ${LOW} ${b - c * 0.75} ${Y} ${b} ${Y}`}`;
}
const run = (all: [number, number][]) => all.filter(([a, b]) => b > a).map(([a, b]) => `M${a} ${Y}H${b}`).join('');
/** Messages between the sessions that stand here, from line to line. */
function Ties({ post, href, width, rows }: { post: Post; href: (id: string) => string | undefined; width: number; rows: number }) {
  if (!post.ties.length) return null;
  // Older ones lie under newer ones.
  return <svg className="ties" width={width} height={rows * TALL}>{[...post.ties].reverse().map((t) => <a key={t.id} href={href(t.to)} className={`c-${t.agent} ${t.state}`} aria-label={t.say}><title>{t.say}</title><path className="gap" d={t.d} /><path className="tie" d={t.d} />{t.tip && <path className="tie tip" d={t.tip} />}</a>)}</svg>;
}
function Track({ r, now, span, width, notes = [], crossed = [] }: { r: Row; now: number; span: number; width: number; notes?: Note[] | undefined; crossed?: number[] | undefined }) {
  const why = useWhy(), t = r.trail ?? NONE, waits = r.group === 'waiting', live = r.group === 'working';
  const d: Drawn = draw(t, now, span, width, waits, why, notes, crossed), helped = d.away.some((a) => a.live);
  // One that is open elsewhere has no record here. Its line only says since when it is there, and whether it is at work.
  const bare = !t.stops.length;
  return (
    <div className={`track-row c-${r.agent}`} style={{ width }}>
      <svg width={width} height={TALL} aria-hidden="true">
        <path className="edge" d={`M${width} 0V${TALL}`} />
        {bare && <path className="off" d={`M${Math.max(0, Math.min(width - 96, ...notes.map((n) => n.x - 24)))} ${Y}H${width}`} />}
        <path className="off" d={run(d.off)} />
        {d.away.map((a, i) => <path key={i} className={`on c-${a.agent}`} d={bend(a.from, Math.max(a.to, a.from + 12), a.live)} />)}
        <path className="on" d={run(d.on)} /><path className="wait" d={d.wait.filter(([a, b]) => b - a > 20).map(([a, b]) => `M${a + 14} ${Y}H${b - 8}`).join('')} />
        {d.cap !== null && <path className="on" d={`M${d.cap} ${Y - 9}V${Y + 9}`} />}
      </svg>
      {d.dots.map((o, i) => <i key={i} className="dot" style={{ left: o.x, top: o.agent ? LOW : Y }} />)}
      {waits ? <i className="dot you" style={{ left: width, top: Y }} /> : live && <i className={`dot beat c-${helped ? d.away.findLast((a) => a.live)!.agent : r.agent}`} style={{ left: width, top: helped ? LOW : Y }} />}
      {d.names.map((n, i) => <small key={i} className={n.agent ? `low c-${n.agent}` : n.side ?? ''} style={{ left: n.x }}>{n.name}</small>)}
    </div>
  );
}

/** Seconds only count in the first minutes. */
const long = (from: number, to: number) => { const m = Math.floor((to - from) / MINUTE); return m < 3 ? took(from, to) : m < 60 ? tr(`${m} min`, `${m} นาที`) : tr(`${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`, `${Math.floor(m / 60)} ชม.${m % 60 ? ` ${m % 60} นาที` : ''}`); };
const doing = (s: string) => { const b = brief(s); return b.known ? tr(`Running ${b.text}`, `กำลัง${b.text}`) : <>{tr('Working on ', 'กำลังทำ ')}<code>{b.text}</code></>; };
/** What it does, what it wants, and what its edits came to. */
function Say({ r, now, mail }: { r: Row; now: number; /** The latest message, where there is no room for lines. */ mail?: Letter | undefined }) {
  const { state, fail } = useApp(), talk = state.talks.find((t) => t.id === r.id), p = talk?.pending[0], t = r.trail ?? NONE;
  const helper = r.group === 'working' ? t.stops.findLast((s) => s.kind === 'helper' && s.end === null && s.agent) : undefined, since = began(t, r.at ?? now);
  // Only a command that can be read here whole is decided on here. Anything else is opened first.
  const whole = p?.kind === 'command' && !p.title.trim().includes('\n') && p.title.length <= 60 && p.why.length <= 72;
  const answer = (yes: boolean) => api('POST', `talks/${r.id}/answer`, { id: p!.id, yes }).catch(fail);
  const files = t.files > 0 && <span>{t.files}{tr( ` ${noun(t.files, 'file')} `, ' ไฟล์ ')}<span className="plus">+{t.add}</span> <span className="minus">−{t.del}</span></span>;
  const asks = p && ({ command: tr('to run', 'ขอรัน'), edit: tr('to edit files', 'ขอแก้ไฟล์'), helper: tr('to call a helper', 'ขอเรียกผู้ช่วย'), plan: tr('to show its plan', 'เสนอแผนให้ดู'), question: tr('for your answer', 'มีคำถามถึงคุณ'), tool: tr('to use a tool', 'ขอใช้เครื่องมือ') })[p.kind];
  return (
    <div className="say">
      <p>{r.group === 'waiting' ? <><b className="you">{tr('Waiting', 'รอคุณ')}</b>{asks ? ` ${asks}` : r.now && tr(`. ${r.now}`, ` ${r.now}`)}{whole && <> <code>{p.title.trim()}</code></>}</>
        : helper ? <>{cliName(helper.agent as Agent)}{tr(' is helping', ' กำลังช่วย')}</> : r.group === 'working' ? <span title={r.now ?? undefined}>{r.now ? doing(r.now) : tr('Working', 'กำลังทำ')}</span>
        : r.group === 'done' ? <b>{tr('Done, not seen yet', 'เสร็จแล้ว ยังไม่ได้ดู')}</b> : r.jobs > 0 ? <>{tr('', 'เบื้องหลัง ')}{r.jobs}{tr(' in the background', ' งาน')}</> : tr('Idle', 'ว่าง')}</p>
      <small>{r.group === 'working' ? r.trail && <span>{helper ? tr(`waiting ${long(helper.at, now)}`, `${cliName(r.agent)} รอผล ${long(helper.at, now)}`) : long(since, now)}</span> : whole && p.why && p.why !== p.title ? <span>{p.why}</span> : r.at ? <span>{ago(r.at)}</span> : null}{files}{mail && <span className="mail">{mail.from === r.id ? tr(`Wrote to ${mail.toName}`, `ส่งข้อความถึง ${mail.toName}`) : tr(`Message from ${mail.fromName}`, `ได้ข้อความจาก ${mail.fromName}`)}</span>}</small>
      {r.group === 'waiting' && (p && whole ? <div className="row"><Action className="ask" run={() => answer(true)}>{tr('Allow', 'อนุญาต')}</Action><Action run={() => answer(false)}>{tr('Deny', 'ไม่อนุญาต')}</Action></div> : <div className="row"><a className="button ask" href={r.href}>{tr('Open', 'เปิดดู')}</a></div>)}
    </div>
  );
}
/** The rows of a list by the folder they work in, the one used last first. */
export function byFolder(rows: Row[]): { folder: string; rows: ReturnType<typeof family> }[] {
  const all = new Map<string, Row[]>();
  for (const r of [...rows].sort((a, b) => (b.at ?? 0) - (a.at ?? 0))) all.set(r.folder, [...(all.get(r.folder) ?? []), r]);
  return [...all].map(([folder, list]) => ({ folder, rows: family(list) }));
}
/** How long ago, in as little room as there is in the sidebar. */
export const since = (t: number) => { const a = Date.now() - t; return a < HOUR ? tr(`${Math.max(1, Math.floor(a / MINUTE))} min`, `${Math.max(1, Math.floor(a / MINUTE))} นาที`) : a < DAY ? tr(`${Math.floor(a / HOUR)} h`, `${Math.floor(a / HOUR)} ชม.`) : a < 2 * DAY ? tr('yesterday', 'เมื่อวาน') : tr(`${Math.floor(a / DAY)} days`, `${Math.floor(a / DAY)} วัน`); };
