/** Beside a conversation, where there is room: what its edits came to, who helped, and what runs in the background. */
import { FileDiff, Layers, X } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Agent, Ask, Item, Job } from './types.ts';
import { useApp } from './api.ts';
import { Diff, Markdown, cliName, gist, took } from './bits.tsx';
import { Folder, Place } from './Files.tsx';
import { Helper, Row, running } from './Jobs.tsx';
import { qty, tr } from './tr.ts';

export interface Change { names: string[]; diffs: string[]; add: number; del: number }
/** The edits of a session by file. One step that changed several files at once stands as one. */
export function changes(items: Item[] | null): Change[] {
  const all = new Map<string, Change>();
  for (const i of items ?? []) {
    if (i.tool !== 'edit' || i.state !== 'done') continue;
    const c = all.get(i.text) ?? { names: i.text.split(', '), diffs: [], add: 0, del: 0 };
    all.set(i.text, c);
    for (const l of i.detail.split('\n')) { if (l.startsWith('+')) c.add++; else if (l.startsWith('-')) c.del++; }
    if (i.detail.trim()) c.diffs.push(i.detail);
  }
  return [...all.values()];
}
const files = (all: Change[]) => new Set(all.flatMap((c) => c.names)).size;

const KEY = 'interline.side', WIDE = '(min-width: 73.75rem)', OVER = '(max-width: 56.25rem)';
type Tab = 'files' | 'jobs';
export interface Sides { shown: boolean; tab: Tab; /** Opens it at a tab, and closes it when that one is open already. */ flip: (tab?: Tab) => void; pick: (tab: Tab) => void; changed: Change[]; /** Helpers and messages that are over. */ asks: Past[]; jobs: Job[]; helpers: Ask[]; live: number; any: Tab[] }
interface Past { item: Item; ask: Ask | undefined }
/**
 * It is open where there is a lot of room until it is closed, and stays closed then. With less room it opens when asked for, and
 * stays open for the next session too. On a narrow screen it lies over the talk.
 */
export function useSide(items: Item[] | null, jobs: Job[], helpers: Ask[], account: string): Sides {
  const { state } = useApp(), size = () => (matchMedia(WIDE).matches ? 'wide' : matchMedia(OVER).matches ? 'over' : 'some');
  const [room, setRoom] = useState(size), [over, setOver] = useState(false), [picked, pick] = useState<Tab | null>(null);
  const [kept, keep] = useState(() => { try { return localStorage.getItem(KEY); } catch { return null; } });
  useEffect(() => { const all = [matchMedia(WIDE), matchMedia(OVER)], f = () => { setRoom(size()); setOver(false); }; all.forEach((m) => m.addEventListener('change', f)); return () => all.forEach((m) => m.removeEventListener('change', f)); }, []);
  const changed = useMemo(() => changes(items), [items]);
  // The step that sent a message is over at once, and the message itself may still wait. Then it stands with what goes on.
  const asks = (items ?? []).filter((i) => i.tool === 'ask').map((item) => ({ item, ask: state.asks.filter((a) => a.from === account && a.task.trim() === item.text.trim()).sort((a, b) => Math.abs(a.startedAt - item.at) - Math.abs(b.startedAt - item.at))[0] })).filter(({ item, ask }) => item.state !== 'running' && !helpers.some((h) => h.id === ask?.id)).reverse();
  const any: Tab[] = [...(changed.length ? ['files' as const] : []), ...(asks.length + jobs.length + helpers.length ? ['jobs' as const] : [])];
  const tab = picked && any.includes(picked) ? picked : any[0] ?? 'files', shown = any.length > 0 && (room === 'over' ? over : room === 'wide' ? kept !== 'off' : kept === 'on');
  const flip = (to?: Tab) => {
    const on = !shown || (!!to && to !== tab);
    if (to) pick(to);
    if (room === 'over') { setOver(on); return; }
    keep(on ? 'on' : 'off'); try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch { /* it is as before the next time */ }
  };
  return { shown, tab, flip, pick, changed, asks, jobs, helpers, live: running(jobs) + helpers.length, any };
}
/** One button for each tab, with how much there is in it. */
export function SideButton({ side }: { side: Sides }) {
  const n = files(side.changed), { live } = side, button = (tab: Tab, icon: ReactNode, name: string, short: string, count: number) => side.any.includes(tab) && <button type="button" className="quiet" aria-expanded={side.shown && side.tab === tab} aria-label={name} title={name} onClick={() => side.flip(tab)}>{icon}{count > 0 && <span className="count"><span className="button-text">{short} </span>{count}</span>}</button>;
  return <>{button('jobs', <Layers aria-hidden="true" />, live ? tr(`${live} in the background`, `เบื้องหลัง ${live} งาน`) : tr('Helpers and background work', 'ผู้ช่วยและงานเบื้องหลัง'), tr('Background', 'เบื้องหลัง'), live)}{button('files', <FileDiff aria-hidden="true" />, tr(`${qty(n, 'changed file')}`, `ไฟล์ที่เปลี่ยน ${n}`), tr('Files', 'ไฟล์'), n)}</>;
}

export function Side({ side, folder, talk, agent }: { side: Sides; folder: string; /** Left out for one that is only watched. */ talk?: string; agent: Agent }) {
  const names: Record<Tab, string> = { files: tr(`Changed files ${files(side.changed)}`, `ไฟล์ที่เปลี่ยน ${files(side.changed)}`), jobs: tr(`Background${side.live ? ` ${side.live}` : ''}`, `เบื้องหลัง${side.live ? ` ${side.live}` : ''}`) };
  return (
    <aside className="beside" aria-label={tr('Beside the conversation', 'ข้างบทสนทนา')} onKeyDown={(e) => { if (e.key === 'Escape' && matchMedia(OVER).matches) { e.preventDefault(); side.flip(); } }}>
      <div className="beside-tabs"><div role="tablist">{side.any.map((k) => <button key={k} type="button" role="tab" aria-selected={k === side.tab} onClick={() => side.pick(k)}>{names[k]}</button>)}</div><button type="button" className="quiet close" aria-label={tr('Hide side panel', 'ซ่อนแผงด้านข้าง')} onClick={() => side.flip()}><X aria-hidden="true" /></button></div>
      <div className="beside-in" tabIndex={0} role="tabpanel">
        <Folder.Provider value={folder}>
          {side.tab === 'files' && <>{side.changed.map((c, i) => <Changed key={c.names.join()} c={c} folder={folder} open={i < 6} />)}<p className="hint">{tr('Only what ', 'นับเฉพาะที่ ')}{cliName(agent)}{tr(' changed with its own edit tools. Files changed by a command are not here', ' แก้ผ่านเครื่องมือแก้ไฟล์ ไฟล์ที่คำสั่งไปเปลี่ยนไม่อยู่ในนี้')}</p></>}
          {side.tab === 'jobs' && <Work side={side} talk={talk} agent={agent} />}
        </Folder.Provider>
      </div>
    </aside>
  );
}
/** What goes on beside the conversation, what waits for an answer, and what is over. */
function Work({ side, talk, agent }: { side: Sides; talk: string | undefined; agent: Agent }) {
  const [, tick] = useState(0), { live } = side;
  useEffect(() => { if (!live) return; const t = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(t); }, [live]);
  const on = side.jobs.filter((j) => j.state === 'running'), over = side.jobs.filter((j) => j.state !== 'running').reverse(), help = side.helpers.filter((a) => !a.to), mail = side.helpers.filter((a) => a.to);
  return <div className="work">
    {on.length + help.length > 0 && <section><h3>{tr('Running', 'กำลังทำ')}</h3><ul>{help.map((a) => <Helper key={a.id} a={a} />)}{on.map((j) => <Row key={j.id} j={j} talk={talk} />)}</ul></section>}
    {mail.length > 0 && <section><h3>{tr('Waiting for an answer', 'รอคำตอบ')}</h3><ul>{mail.map((a) => <Helper key={a.id} a={a} />)}</ul></section>}
    {over.length + side.asks.length > 0 && <section><h3>{tr('Done', 'จบแล้ว')}</h3><ul>{side.asks.map((p) => <Helped key={p.item.id} {...p} />)}{over.map((j) => <Row key={j.id} j={j} talk={talk} />)}</ul></section>}
    {!talk && on.length > 0 && <p className="hint">{tr('Read from the record of ', 'อ่านจากบันทึกของ ')}{cliName(agent)}{tr('. To stop one, use the window where this session is open', ' ถ้าจะหยุดงานไหน ให้หยุดจากหน้าต่างที่เปิด session นี้')}</p>}
  </div>;
}
const Changed = ({ c, folder, open }: { c: Change; folder: string; open: boolean }) => <details className="changed" open={open}>
  <summary><span>{c.names.map((n) => <span key={n}><Place name={n}>{n.replace(`${folder}/`, '')}</Place></span>)}</span><span className="sum"><span className="plus">+{c.add}</span> <span className="minus">−{c.del}</span></span></summary>
  {c.diffs.map((d, i) => <Diff key={i} text={d} />)}
</details>;
function Helped({ item, ask }: Past) {
  const report = ask?.output || item.output, { said } = gist(report), agent = ask?.agent ?? (item.detail as Agent), post = ask?.to ? ask.post : null;
  return <li className="job-row"><i className={`bead c-${agent}`} /><div className="what"><b>{post ? tr(`To ${post.title}`, `ถึง ${post.title}`) : cliName(agent) ?? tr('Helper', 'ผู้ช่วย')}</b><small>{item.state === 'failed' ? tr('Failed', 'ไม่สำเร็จ') : ask?.endedAt ? took(ask.startedAt, ask.endedAt) : ''}</small><p className="clamp">{item.text}</p>{report && <details className="more"><summary>{said || tr('Read the report', 'อ่านรายงาน')}</summary><div className="paper"><Markdown text={report} files /></div></details>}</div></li>;
}
