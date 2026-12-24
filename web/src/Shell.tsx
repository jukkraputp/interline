import { Blocks, BookOpen, Download, ExternalLink, Menu, Pin, PinOff, Plus, Route as RouteIcon, Settings as Gear, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { AccountStatus, Agent } from './types.ts';
import { api, useApp, usePlace } from './api.ts';
import { About } from './About.tsx';
import { Accounts } from './Accounts.tsx';
import { Connections } from './Connections.tsx';
import { ImprovePage } from './Improve.tsx';
import { running } from './Jobs.tsx';
import { Instructions } from './Instructions.tsx';
import { Home } from './Home.tsx';
import { Connectors, KitFiles, Plugins } from './Kit.tsx';
import { Roles, Rules } from './Library.tsx';
import { LimitMeter } from './Limits.tsx';
import { Meter, MemoryPage } from './Memory.tsx';
import { Pipelines } from './Pipelines.tsx';
import { Projects } from './Projects.tsx';
import { Routes, WAITS } from './Routes.tsx';
import { NativePage, TalkPage } from './Session.tsx';
import { NEEDS, clock, standing } from './turn.ts';
import { cliName } from './bits.tsx';

function useRoute(): [string, string] {
  const read = (): [string, string] => { const [, a = '', b = ''] = location.hash.split('/'); return [a || 'home', decodeURIComponent(b)]; };
  const [r, set] = useState(read);
  useEffect(() => { const f = () => { set(read()); scrollTo(0, 0); }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  return r;
}

export interface Row { id: string; href: string; title: string; agent: Agent; place: string; folder: string; /** The place in a narrow list, where the bead already says which CLI it is. */ short: string; state: 'waiting' | 'working' | 'idle'; here: boolean; pinned: boolean; away?: boolean; /** How many things go on beside the conversation. */ jobs: number; now: string | null; /** Out of quota, and going on by itself at this time. */ later?: number | null; /** The session it is a part of, while that is open. */ parent?: string | undefined }
/** Sessions run from here and those open elsewhere, as one list. */
export function useSessions(): Row[] {
  const { state } = useApp(), place = usePlace();
  // Those that cannot go on without an answer come before those that are only done.
  const rank = (r: Row) => Number(r.now === NEEDS.look);
  return [
    ...state.talks.map((t): Row => ({ id: t.id, href: `#/s/${t.id}`, title: t.title, parent: state.talks.find((p) => p.id === t.parent)?.id, agent: t.agent, place: place(t.agent, t.account, t.folder), folder: t.folder, short: place(t.agent, t.account, t.folder, true), state: standing(t), here: true, later: t.state === 'idle' && (t.goOn ?? state.settings.goOn) ? t.full : null, away: t.away, pinned: state.pins.includes(t.id), jobs: running(t.jobs), now: t.state === 'idle' && t.needs ? NEEDS[t.needs] : t.state === 'waiting' ? (t.pending[0]?.kind === 'question' ? 'มีคำถามถึงคุณ' : t.pending[0]?.kind === 'plan' ? 'เสนอแผนให้ดู' : 'ขออนุญาตทำบางอย่าง') : t.doing })),
    ...state.sessions.map((s): Row => ({ id: s.id, href: `#/n/${s.id}`, title: s.name ?? s.asked ?? 'session ใหม่', agent: s.agent, place: place(s.agent, s.account, s.folder), folder: s.folder, short: place(s.agent, s.account, s.folder, true), state: standing(s), here: false, pinned: state.pins.includes(s.id), jobs: running(s.jobs), now: s.state === 'idle' && s.needs ? NEEDS[s.needs] : s.state === 'waiting' ? WAITS[s.waiting ?? ''] ?? 'รอคำตอบจากคุณ' : s.doing })),
  ].sort((a, b) => rank(a) - rank(b));
}

const BOOKS = [['pipelines', 'Playbook'], ['roles', 'บทบาท'], ['rules', 'กฎของผู้ช่วย'], ['instructions', 'คำสั่งกลาง'], ['improve', 'ปรับปรุง']] as const;
const KIT = [['skills', 'Skill'], ['agents', 'Agent'], ['plugins', 'Plugin'], ['connectors', 'Connector']] as const;
const SETUP = [['projects', 'โปรเจกต์และรีโมต'], ['accounts', 'บัญชี'], ['memory', 'RAM และดิสก์'], ['connections', 'การเชื่อมต่อ'], ['app', 'แอพและอัปเดต']] as const;
const GROUPS = [['waiting', 'รอคุณ'], ['working', 'กำลังทำ'], ['idle', 'ว่าง']] as const;

/** Each one with its sub-sessions right under it, as far as they are in the same part of the list. */
export function family(rows: Row[]): { r: Row; depth: number }[] {
  const has = new Set(rows.map((r) => r.id)), out: { r: Row; depth: number }[] = [];
  const add = (r: Row, depth: number) => { out.push({ r, depth }); for (const c of rows) if (c.parent === r.id) add(c, depth + 1); };
  for (const r of rows) if (!r.parent || !has.has(r.parent)) add(r, 0);
  return out;
}
function Line({ r, current, depth }: { r: Row; current: boolean; depth: number }) {
  const { fail } = useApp();
  const say = r.later ? <span className="busy">ทำต่อเอง {clock(r.later)}, </span> : r.away ? <span className="busy">อยู่ในแอพ, </span> : r.state === 'waiting' ? <span className="you">{r.now}, </span> : r.jobs > 0 ? <span className="busy">เบื้องหลัง {r.jobs} งาน, </span> : r.pinned && r.state === 'working' ? <span className="busy">กำลังทำ, </span> : null;
  return (
    <li style={depth ? { marginInlineStart: Math.min(depth, 3) * 16 } : undefined}>
      <a href={r.href} aria-current={current ? 'page' : undefined} title={r.title}><i className={`bead c-${r.agent}${r.state === 'working' || r.jobs > 0 ? ' live' : ''}`} /><span><b>{r.title}</b><small><span className="sr">{cliName(r.agent)}, </span>{say}{r.parent && (depth ? <span className="sr">session ย่อย, </span> : 'session ย่อย, ')}{r.short}</small></span>{!r.here && <ExternalLink role="img" aria-label="เปิดอยู่ที่อื่น" />}</a>
      <button type="button" className="quiet pin" aria-label={`${r.pinned ? 'เลิกปักหมุด' : 'ปักหมุด'} ${r.title}`} title={r.pinned ? 'เลิกปักหมุด' : 'ปักหมุด'} onClick={() => void api('PUT', `pins/${r.id}`, { on: !r.pinned }).catch(fail)}>{r.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}</button>
    </li>
  );
}

export function Shell({ error }: { error: string }) {
  const app = useApp(), [page, id] = useRoute();
  const [statuses, setStatuses] = useState<Record<string, AccountStatus>>({});
  const [open, setOpen] = useState(false);
  const check = useCallback((a: string) => api<AccountStatus>('GET', `accounts/${a}/status`).then((s) => setStatuses((all) => ({ ...all, [a]: s })), () => {}), []);
  const ids = app.state.accounts.map((a) => a.id).join();
  useEffect(() => { for (const a of ids.split(',')) if (a) void check(a); }, [ids, check]);
  useEffect(() => setOpen(false), [page, id]);
  const rows = useSessions(), waits = rows.filter((r) => r.state === 'waiting').length;
  useEffect(() => { document.title = waits ? `(${waits}) รอคุณ - Interline` : 'Interline'; }, [waits]);
  const book = BOOKS.some(([k]) => k === page), kit = KIT.some(([k]) => k === page), setup = SETUP.some(([k]) => k === page), tabs = book ? BOOKS : kit ? KIT : setup ? SETUP : null;
  return (
    <div className="shell">
      <nav className={`side${open ? ' open' : ''}`} aria-label="หลัก" onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.preventDefault(); setOpen(false); } }}>
        <a className="brand" href="#/home"><Mark />Interline</a>
        <button className="menu quiet" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}{open ? 'ปิด' : waits ? <span className="you">{waits} รอคุณ</span> : 'เมนู'}</button>
        <a className="button start" href="#/home" aria-current={page === 'home' ? 'page' : undefined}><Plus aria-hidden="true" />session ใหม่</a>
        <div className="lines">{([['pinned', 'ปักหมุด'], ...GROUPS] as const).map(([k, name]) => {
          // A pinned one stays in its place whatever it does, and says so itself.
          const list = k === 'pinned' ? app.state.pins.flatMap((p) => rows.filter((r) => r.id === p)) : rows.filter((r) => !r.pinned && r.state === k);
          return !!list.length && <section key={k} aria-label={name}><h2 className={k === 'waiting' ? 'you' : ''}>{name}</h2><ul>{family(list).map(({ r, depth }) => <Line key={r.id} r={r} depth={depth} current={id === r.id} />)}</ul></section>;
        })}</div>
        {app.state.update.latest && <a className="newer" href="#/app"><Download aria-hidden="true" />{app.state.update.stage === 'ready' ? 'เปิดใหม่เพื่ออัปเดต' : app.state.update.stage === 'building' ? 'กำลังอัปเดต' : `มีเวอร์ชัน ${app.state.update.latest}`}</a>}
        <ul className="links">
          <li><a href="#/routes" aria-current={page === 'routes' ? 'page' : undefined}><RouteIcon aria-hidden="true" />เส้นทาง</a></li>
          <li><a href="#/pipelines" aria-current={book ? 'page' : undefined}><BookOpen aria-hidden="true" />Playbook</a></li>
          <li><a href="#/skills" aria-current={kit ? 'page' : undefined}><Blocks aria-hidden="true" />เครื่องมือ</a></li>
          <li><a href="#/projects" aria-current={setup ? 'page' : undefined}><Gear aria-hidden="true" />ตั้งค่า</a></li>
        </ul>
        <LimitMeter model={page === 's' ? app.state.talks.find((t) => t.id === id)?.using : null} account={page === 's' ? app.state.talks.find((t) => t.id === id)?.account : page === 'n' ? app.state.sessions.find((n) => n.id === id)?.account : undefined} />
        <Meter />
      </nav>
      <div className="content">
        {!app.online && error && <p className="alert offline" role="alert">{error}</p>}
        {tabs && <nav className="tabs" aria-label={book ? 'Playbook' : kit ? 'เครื่องมือ' : 'ตั้งค่า'}>{tabs.map(([k, t]) => <a key={k} href={`#/${k}`} aria-current={page === k ? 'page' : undefined}>{t}</a>)}</nav>}
        {page === 's' ? <TalkPage key={id} id={id} /> : page === 'n' ? <NativePage key={id} id={id} /> : page === 'routes' ? <Routes /> : page === 'projects' ? <Projects /> : page === 'pipelines' ? <Pipelines id={id} /> : page === 'roles' ? <Roles id={id} /> : page === 'accounts' ? <Accounts statuses={statuses} check={check} /> : page === 'rules' ? <Rules /> : page === 'instructions' ? <Instructions /> : page === 'improve' ? <ImprovePage /> : page === 'skills' || page === 'agents' ? <KitFiles key={page} kind={page} id={id} /> : page === 'plugins' ? <Plugins /> : page === 'connectors' ? <Connectors /> : page === 'memory' ? <MemoryPage /> : page === 'app' ? <About /> : page === 'connections' ? <Connections statuses={statuses} /> : <Home key={id} statuses={statuses} under={id} />}
      </div>
    </div>
  );
}
/** Two lines that meet at one stop. The stop is wider here than in the app's icon, to stay open when small. */
const Mark = () => { const half = 'M3 3H21V10.58A8 8 0 0 1 26 18H22A4 4 0 0 0 14 18H10A8 8 0 0 1 15 10.58V9H3Z'; return <svg viewBox="0 0 36 36" aria-hidden="true"><path d={half} fill="var(--claude)" /><path d={half} fill="var(--codex)" transform="rotate(180 18 18)" /></svg>; };
