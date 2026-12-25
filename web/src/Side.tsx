/** Beside a conversation, where there is room: what its edits came to, who helped, and what runs in the background. */
import { FileDiff, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { Agent, Ask, Item, Job } from './types.ts';
import { useApp } from './api.ts';
import { Diff, Markdown, cliName, gist, took } from './bits.tsx';
import { Folder, Place } from './Files.tsx';
import { JobList } from './Jobs.tsx';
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

const KEY = 'interline.side', WIDE = '(min-width: 73.75rem)';
export interface Sides { shown: boolean; flip: () => void; changed: Change[]; asks: Item[]; any: boolean }
/** It is open where there is room until it is closed, and stays closed then. On a narrow screen it lies over the talk, and only when asked for. */
export function useSide(items: Item[] | null, jobs: Job[]): Sides {
  const [wide, setWide] = useState(() => matchMedia(WIDE).matches), [over, setOver] = useState(false);
  const [on, setOn] = useState(() => { try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; } });
  useEffect(() => { const m = matchMedia(WIDE), f = () => { setWide(m.matches); setOver(false); }; m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  const changed = useMemo(() => changes(items), [items]), asks = useMemo(() => (items ?? []).filter((i) => i.tool === 'ask'), [items]);
  const any = changed.length + asks.length + jobs.length > 0;
  const flip = () => { if (!wide) { setOver(!over); return; } setOn(!on); try { localStorage.setItem(KEY, on ? 'off' : 'on'); } catch { /* it opens again next time */ } };
  return { shown: any && (wide ? on : over), flip, changed, asks, any };
}
export function SideButton({ side }: { side: Sides }) {
  const n = files(side.changed);
  if (!side.any) return null;
  return <button type="button" className="quiet" aria-expanded={side.shown} aria-label={n ? tr(`${qty(n, 'changed file')}`, `ไฟล์ที่เปลี่ยน ${n}`) : tr('Helpers and background work', 'ผู้ช่วยและงานเบื้องหลัง')} title={side.shown ? tr('Hide side panel', 'ซ่อนแผงด้านข้าง') : tr('Show side panel', 'เปิดแผงด้านข้าง')} onClick={side.flip}><FileDiff aria-hidden="true" />{n > 0 && <span className="count"><span className="button-text">{tr('Files ', 'ไฟล์ ')}</span>{n}</span>}</button>;
}

type Tab = 'files' | 'helpers' | 'jobs';
export function Side({ side, items, folder, jobs, talk, account, native, agent }: { side: Sides; items: Item[]; folder: string; jobs: Job[]; /** Left out for one that is only watched. */ talk?: string; account: string; native: string | null; agent: Agent }) {
  const [picked, setTab] = useState<Tab | null>(null), n = files(side.changed);
  const tabs = ([['files', tr('Changed files', 'ไฟล์ที่เปลี่ยน'), n], ['helpers', tr('Helpers', 'ผู้ช่วย'), side.asks.length], ['jobs', tr('Background', 'งานเบื้องหลัง'), jobs.length]] as [Tab, string, number][]).filter(([, , n]) => n > 0);
  const tab = tabs.some(([k]) => k === picked) ? picked : tabs[0]?.[0];
  return (
    <aside className="beside" aria-label={tr('Beside the conversation', 'ข้างบทสนทนา')} onKeyDown={(e) => { if (e.key === 'Escape' && !matchMedia(WIDE).matches) { e.preventDefault(); side.flip(); } }}>
      <div className="beside-tabs"><div role="tablist">{tabs.map(([k, name, n]) => <button key={k} type="button" role="tab" aria-selected={k === tab} onClick={() => setTab(k)}>{name} {n}</button>)}</div><button type="button" className="quiet close" aria-label={tr('Hide side panel', 'ซ่อนแผงด้านข้าง')} onClick={side.flip}><X aria-hidden="true" /></button></div>
      <div className="beside-in" tabIndex={0} role="tabpanel">
        <Folder.Provider value={folder}>
          {tab === 'files' && <>{side.changed.map((c, i) => <Changed key={c.names.join()} c={c} folder={folder} open={i < 6} />)}<p className="hint">{tr('Only what ', 'นับเฉพาะที่ ')}{cliName(agent)}{tr(' changed with its own edit tools. Files changed by a command are not here', ' แก้ผ่านเครื่องมือแก้ไฟล์ ไฟล์ที่คำสั่งไปเปลี่ยนไม่อยู่ในนี้')}</p></>}
          {tab === 'helpers' && <ul className="helped">{side.asks.map((i) => <Helped key={i.id} item={i} account={account} native={native} />)}</ul>}
          {tab === 'jobs' && <JobList jobs={jobs} helpers={[]} talk={talk} />}
        </Folder.Provider>
      </div>
    </aside>
  );
}
const Changed = ({ c, folder, open }: { c: Change; folder: string; open: boolean }) => <details className="changed" open={open}>
  <summary><span>{c.names.map((n) => <span key={n}><Place name={n}>{n.replace(`${folder}/`, '')}</Place></span>)}</span><span className="sum"><span className="plus">+{c.add}</span> <span className="minus">−{c.del}</span></span></summary>
  {c.diffs.map((d, i) => <Diff key={i} text={d} />)}
</details>;
function Helped({ item, account }: { item: Item; account: string; native: string | null }) {
  const { state } = useApp();
  const ask: Ask | undefined = state.asks.filter((a) => a.from === account && a.task.trim() === item.text.trim()).sort((a, b) => Math.abs(a.startedAt - item.at) - Math.abs(b.startedAt - item.at))[0];
  const report = ask?.output || item.output, live = item.state === 'running', { said } = gist(report), agent = ask?.agent ?? (item.detail as Agent);
  return <li><i className={`bead c-${agent}${live ? ' live' : ''}`} /><div><b>{cliName(agent) ?? tr('Helper', 'ผู้ช่วย')}</b> <small>{live ? ask?.activity || tr('Working', 'กำลังทำ') : ask?.endedAt ? took(ask.startedAt, ask.endedAt) : item.state === 'failed' ? tr('Failed', 'ไม่สำเร็จ') : ''}</small><p className="clamp">{item.text}</p>{!live && report && <details className="more"><summary>{said || tr('Read the report', 'อ่านรายงาน')}</summary><div className="paper"><Markdown text={report} files /></div></details>}</div></li>;
}
