import { ChevronRight, Download, ExternalLink, Menu, Pin, PinOff, Plus, Route, Settings, Wrench, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AccountStatus, Agent, Trail } from './types.ts';
import { api, useApp, usePlace } from './api.ts';
import { ordered, useArrange } from './Arrange.tsx';
import { DiscordPage } from './Discord.tsx';
import { About } from './About.tsx';
import { Allowed } from './Allowed.tsx';
import { Accounts } from './Accounts.tsx';
import { Connections } from './Connections.tsx';
import { ImprovePage } from './Improve.tsx';
import { running } from './Jobs.tsx';
import { Instructions } from './Instructions.tsx';
import { Home } from './Home.tsx';
import { Connectors, KitFiles, Plugins } from './Kit.tsx';
import { Roles, Rules } from './Library.tsx';
import { LimitMeter, useSpent } from './Limits.tsx';
import { Meter, MemoryPage } from './Memory.tsx';
import { Pipelines } from './Pipelines.tsx';
import { PeerPage } from './Peer.tsx';
import { AtDoor, PeoplePage, Theirs } from './People.tsx';
import { Projects } from './Projects.tsx';
import { Routes, WAITS } from './Routes.tsx';
import { NativePage, TalkPage } from './Session.tsx';
import { NEEDS, clock, standing } from './turn.ts';
import { base, cliName, homeless } from './bits.tsx';
import { byFolder, since } from './Board.tsx';
import { tr } from './tr.ts';

function useRoute(): [string, string] {
  const read = (): [string, string] => { const [, a = '', b = ''] = location.hash.split('/'); return [a || 'home', decodeURIComponent(b)]; };
  const [r, set] = useState(read);
  useEffect(() => { const f = () => { set(read()); scrollTo(0, 0); }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  return r;
}

export interface Row { id: string; href: string; title: string; agent: Agent; place: string; folder: string; /** The place in a narrow list, where the bead already says which CLI it is. */ short: string; state: 'waiting' | 'working' | 'idle'; here: boolean; pinned: boolean; away?: boolean; /** How many things go on beside the conversation. */ jobs: number; now: string | null; /** Out of quota, and going on by itself at this time. */ later?: number | null; /** It has gone silent, or cannot reach its model. */ stuck?: string | undefined; /** The session it is a part of, while that is open. */ parent?: string | undefined; /** Waiting for a decision comes before what is only done and not looked at. */ group: 'waiting' | 'working' | 'done' | 'idle'; /** When something last happened, as far as that is known. */ at: number | null; trail: Trail | null }
/** Sessions run from here and those open elsewhere, as one list. */
export function useSessions(): Row[] {
  const { state } = useApp(), place = usePlace();
  // A message of someone else that waits to be let in is the person's to look at, whatever the session does.
  const from = (...ids: (string | null)[]): string | undefined => {
    const n = state.people.inbox.find((n) => ids.includes(n.session)), o = state.people.outbox.find((o) => ids.includes(o.by));
    return n ? tr(`${n.name} sent a message`, `${n.name} ส่งข้อความมา`) : o && tr(`Wants to write to ${o.name}`, `ขอส่งข้อความถึง ${o.name}`);
  };
  const group = (x: { state: Row['state']; needs: string | null }): Row['group'] => (x.state === 'idle' ? (x.needs === 'look' ? 'done' : x.needs ? 'waiting' : 'idle') : x.state);
  return [
    ...state.talks.map((t): Row => ({ group: from(t.id, t.native) ? 'waiting' : group(t), at: t.lastAt, trail: t.trail, id: t.id, href: `#/s/${t.id}`, title: t.title, parent: state.talks.find((p) => p.id === t.parent)?.id, agent: t.agent, place: place(t.agent, t.account, t.folder), folder: t.folder, short: place(t.agent, t.account, t.folder, true), state: standing(t), here: true, later: t.state === 'idle' && (t.goOn ?? state.settings.goOn) ? t.full : null, away: t.away, stuck: t.state !== 'working' ? undefined : t.quiet ? tr('Silent for long, may hang', 'เงียบไปนาน อาจค้าง') : t.snag ? tr('Cannot connect, trying again', 'ต่อไม่ติด กำลังลองใหม่') : undefined, pinned: state.pins.includes(t.id), jobs: running(t.jobs), now: from(t.id, t.native) ?? (t.state === 'idle' && t.needs ? NEEDS[t.needs] : t.state === 'waiting' ? (t.pending[0]?.kind === 'question' ? tr('Has a question for you', 'มีคำถามถึงคุณ') : t.pending[0]?.kind === 'plan' ? tr('Has a plan to show', 'เสนอแผนให้ดู') : tr('Asks for permission', 'ขออนุญาตทำบางอย่าง')) : t.doing) })),
    ...state.sessions.map((s): Row => ({ group: from(s.id) ? 'waiting' : group(s), at: null, trail: null, id: s.id, href: `#/n/${s.id}`, title: s.name ?? s.asked ?? tr('New session', 'session ใหม่'), agent: s.agent, place: place(s.agent, s.account, s.folder), folder: s.folder, short: place(s.agent, s.account, s.folder, true), state: standing(s), here: false, pinned: state.pins.includes(s.id), jobs: running(s.jobs), now: from(s.id) ?? (s.state === 'idle' && s.needs ? NEEDS[s.needs] : s.state === 'waiting' ? WAITS[s.waiting ?? ''] ?? tr('Waiting for your answer', 'รอคำตอบจากคุณ') : s.doing) })),
  ];
}

const BOOKS = [['pipelines', 'Playbook'], ['roles', tr('Roles', 'บทบาท')], ['rules', tr('Helper rules', 'กฎของผู้ช่วย')], ['instructions', tr('Shared instructions', 'คำสั่งกลาง')], ['improve', tr('Improve', 'ปรับปรุง')]] as const;
const KIT = [['skills', 'Skill'], ['agents', 'Agent'], ['plugins', 'Plugin'], ['connectors', 'Connector']] as const;
const SETUP = [['projects', tr('Projects and remotes', 'โปรเจกต์และรีโมต')], ['accounts', tr('Accounts', 'บัญชี')], ['allowed', tr('Permissions', 'สิทธิ์')], ['people', tr('People', 'ผู้คน')], ['discord', 'Discord'], ['memory', tr('RAM and disk', 'RAM และดิสก์')], ['connections', tr('Connections', 'การเชื่อมต่อ')], ['app', tr('App and updates', 'แอพและอัปเดต')]] as const;
const GROUPS = [['waiting', tr('Waiting for you', 'รอคุณ')], ['working', tr('Working', 'กำลังทำ')], ['done', tr('Done, not seen yet', 'เสร็จแล้ว ยังไม่ได้ดู')]] as const;

/** Each one with its sub-sessions right under it, as far as they are in the same part of the list. */
export function family(rows: Row[]): { r: Row; depth: number }[] {
  const has = new Set(rows.map((r) => r.id)), out: { r: Row; depth: number }[] = [];
  const add = (r: Row, depth: number) => { out.push({ r, depth }); for (const c of rows) if (c.parent === r.id) add(c, depth + 1); };
  for (const r of rows) if (!r.parent || !has.has(r.parent)) add(r, 0);
  return out;
}
/** `set` names the list it can be moved in. Sub-sessions move among those of the same session. */
function Line({ r, current, depth, set }: { r: Row; current: boolean; depth: number; set: string }) {
  const { fail } = useApp();
  // The heading it stands under says the rest.
  const say = r.stuck ? r.stuck : r.later ? tr(`Goes on by itself ${clock(r.later)}`, `ทำต่อเอง ${clock(r.later)}`) : r.away ? tr('In the app', 'อยู่ในแอพ') : r.group === 'waiting' ? r.now : r.group !== 'working' && r.jobs > 0 ? tr(`${r.jobs} in the background`, `เบื้องหลัง ${r.jobs} งาน`) : r.pinned && r.group === 'working' ? tr('Working', 'กำลังทำ') : r.pinned && r.group === 'done' ? NEEDS.look : r.parent && !depth ? tr('Sub-session', 'session ย่อย') : '';
  return (
    <li data-id={r.id} data-depth={depth} data-set={depth ? `${set}>${r.parent}` : set} style={depth ? { marginInlineStart: Math.min(depth, 3) * 16 } : undefined}>
      <a href={r.href} draggable={false} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" aria-current={current ? 'page' : undefined} title={`${r.title}\n${r.place}`}><i className={`bead c-${r.agent}${r.group === 'working' || r.jobs > 0 ? ' live' : ''}`} /><span><b>{r.title}</b>{say && <small className={r.group === 'waiting' ? 'you' : ''}>{say}</small>}<span className="sr">, {cliName(r.agent)}{depth > 0 && tr(', sub-session', ', session ย่อย')}, {r.short}</span></span><span className="aside">{!r.here && <ExternalLink role="img" aria-label={tr('Open elsewhere', 'เปิดอยู่ที่อื่น')} />}{r.group === 'idle' && r.at && <small>{since(r.at)}</small>}</span></a>
      <button type="button" className="quiet pin" aria-label={`${r.pinned ? tr('Unpin', 'เลิกปักหมุด') : tr('Pin', 'ปักหมุด')} ${r.title}`} title={r.pinned ? tr('Unpin', 'เลิกปักหมุด') : tr('Pin', 'ปักหมุด')} onClick={() => void api('PUT', `pins/${r.id}`, { on: !r.pinned }).catch(fail)}>{r.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}</button>
    </li>
  );
}
const FOLDED = 'interline.folded';
const kept = (): string[] => { try { return JSON.parse(localStorage.getItem(FOLDED) ?? '[]') as string[]; } catch { return []; } };
/** Quiet sessions by the folder they work in. One that is folded stays so. */
function Folders({ rows, current }: { rows: Row[]; current: string }) {
  const { order } = useApp().state, [shut, setShut] = useState(kept), all = byFolder(rows).map((f) => ({ ...f, rows: family(ordered(f.rows.map(({ r }) => r), (r) => r.id, order)) })), names = all.map((f) => base(f.folder)), none = all.filter((f) => homeless(f.folder)), real = all.filter((f) => !homeless(f.folder));
  const flip = (id: string, open: boolean) => setShut((was) => { const now = open ? was.filter((x) => x !== id) : [...new Set([...was, id])]; try { localStorage.setItem(FOLDED, JSON.stringify(now)); } catch { /* it is open again next time */ } return now; });
  // Each session without a folder works in one of its own, and they stand together.
  const groups = [...real.map((f) => ({ id: f.folder, name: names.filter((n) => n === base(f.folder)).length > 1 ? f.folder.split(/[\\/]/).filter(Boolean).slice(-2).join('/') : base(f.folder), rows: f.rows })), ...(none.length ? [{ id: '-', name: tr('No folder', 'ไม่มีโฟลเดอร์'), rows: none.flatMap((f) => f.rows) }] : [])];
  return <section aria-label={tr('Other work', 'งานอื่น')}><h2>{tr('Other work', 'งานอื่น')}</h2>{ordered(groups, (g) => g.id, order).map((g) => (
    <details key={g.id} data-id={g.id} data-set="folders" open={!shut.includes(g.id)} onToggle={(e) => { if (e.currentTarget.open === shut.includes(g.id)) flip(g.id, e.currentTarget.open); }}>
      <summary aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" title={g.id === '-' ? undefined : g.id}><ChevronRight aria-hidden="true" /><span>{g.name}</span><small>{g.rows.length}<span className="sr">{tr(' sessions', ' งาน')}</span></small></summary>
      <ul>{g.rows.map(({ r, depth }) => <Line key={r.id} r={r} depth={depth} set={`in ${g.id}`} current={current === r.id} />)}</ul>
    </details>))}</section>;
}

export function Shell({ error }: { error: string }) {
  const app = useApp(), [page, id] = useRoute();
  const [statuses, setStatuses] = useState<Record<string, AccountStatus>>({});
  const known = useRef<Record<string, string>>({});
  const [open, setOpen] = useState(false), [shown, setShown] = useState<string[]>([]);
  const check = useCallback((a: string) => api<AccountStatus>('GET', `accounts/${a}/status`).then((s) => {
    // Another person's quota is of no use.
    const was = known.current[a]; known.current[a] = s.detail;
    if (was && s.loggedIn && s.detail !== was) void api('POST', `accounts/${a}/limits`, {}).catch(() => {});
    setStatuses((all) => ({ ...all, [a]: s }));
    return s;
  }, () => undefined), []);
  const ids = app.state.accounts.map((a) => a.id).join();
  // Signing in happens elsewhere too, so it is looked at again when the person comes back and when the accounts are open.
  const looked = useRef(0), accounts = page === 'accounts';
  useEffect(() => {
    const look = (wait: number) => { if (document.hidden || Date.now() - looked.current < wait) return; looked.current = Date.now(); for (const a of ids.split(',')) if (a) void check(a); };
    looked.current = 0; look(0);
    const back = () => look(accounts ? 3000 : 60_000);
    addEventListener('focus', back); document.addEventListener('visibilitychange', back);
    return () => { removeEventListener('focus', back); document.removeEventListener('visibilitychange', back); };
  }, [ids, check, accounts]);
  useEffect(() => setOpen(false), [page, id]);
  const spent = useSpent(page === 's' || page === 'n' ? id : undefined, page === 'n' ? 'native' : 'talk');
  const rows = useSessions(), waits = rows.filter((r) => r.group === 'waiting').length;
  useEffect(() => { document.title = waits ? tr(`(${waits}) Waiting for you - Interline`, `(${waits}) รอคุณ - Interline`) : 'Interline'; }, [waits]);
  // A pinned one stays in its place whatever it does. What stands on the map is not listed a second time.
  const pinned = app.state.pins.flatMap((p) => rows.filter((r) => r.id === p)), rest = ordered(rows, (r) => r.id, app.state.order).filter((r) => !r.pinned && !(page === 'home' && !id && shown.includes(r.id)));
  const lines = useRef<HTMLDivElement>(null), said = useRef<HTMLParagraphElement>(null);
  useArrange(lines, said, app.move);
  const book = BOOKS.some(([k]) => k === page), kit = KIT.some(([k]) => k === page), setup = SETUP.some(([k]) => k === page), tabs = book ? BOOKS : kit ? KIT : setup ? SETUP : null;
  return (
    <div className="shell">
      <nav className={`side${open ? ' open' : ''}`} aria-label={tr('Main', 'หลัก')} onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.preventDefault(); setOpen(false); } }}>
        <a className="brand" href="#/home"><Mark />Interline</a>
        <button className="menu quiet" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}{open ? tr('Close', 'ปิด') : waits ? <span className="you">{waits}{tr(' waiting for you', ' รอคุณ')}</span> : tr('Menu', 'เมนู')}</button>
        <a className="button start" href="#/home" aria-label={tr('New session', 'session ใหม่')} title={tr('New session', 'session ใหม่')} onClick={() => document.querySelector<HTMLTextAreaElement>('.start-box textarea')?.focus()}><Plus aria-hidden="true" /><span className="narrow">{tr('New session', 'session ใหม่')}</span></a>
        <div className="lines" ref={lines}>
          <p className="sr" aria-live="polite" ref={said} />
          {!!pinned.length && <section data-zone="pins" aria-label={tr('Pinned', 'ปักหมุด')}><h2>{tr('Pinned', 'ปักหมุด')}</h2><ul>{family(pinned).map(({ r, depth }) => <Line key={r.id} set="pins" r={r} depth={depth} current={id === r.id} />)}</ul></section>}
          {GROUPS.map(([k, name]) => { const list = rest.filter((r) => r.group === k); return !!list.length && <section key={k} aria-label={name}><h2 className={k === 'waiting' ? 'you' : ''}>{name}</h2><ul>{family(list).map(({ r, depth }) => <Line key={r.id} set={k} r={r} depth={depth} current={id === r.id} />)}</ul></section>; })}
          {rest.some((r) => r.group === 'idle') && <Folders rows={rest.filter((r) => r.group === 'idle')} current={id} />}
          <Theirs current={page === 'p' ? id : ''} />
        </div>
        <AtDoor />
        {app.state.update.latest && <a className="newer" href="#/app"><Download aria-hidden="true" />{app.state.update.stage === 'ready' ? tr('Restart to update', 'เปิดใหม่เพื่ออัปเดต') : app.state.update.stage === 'building' ? tr('Updating', 'กำลังอัปเดต') : tr(`Version ${app.state.update.latest} is out`, `มีเวอร์ชัน ${app.state.update.latest}`)}</a>}
        <LimitMeter model={page === 's' ? app.state.talks.find((t) => t.id === id)?.using : null} accounts={spent} />
        <Meter />
        <ul className="links">
          <li><a href="#/pipelines" aria-current={book ? 'page' : undefined}><Route aria-hidden="true" />Playbook</a></li>
          <li><a href="#/skills" aria-current={kit ? 'page' : undefined}><Wrench aria-hidden="true" />{tr('Tools', 'เครื่องมือ')}</a></li>
          <li><a href="#/projects" aria-current={setup ? 'page' : undefined}><Settings aria-hidden="true" />{tr('Settings', 'ตั้งค่า')}</a></li>
        </ul>
      </nav>
      <div className="content">
        {!app.online && error && <p className="alert offline" role="alert">{error}</p>}
        {tabs && <nav className="tabs" aria-label={book ? 'Playbook' : kit ? tr('Tools', 'เครื่องมือ') : tr('Settings', 'ตั้งค่า')}>{tabs.map(([k, t]) => <a key={k} href={`#/${k}`} aria-current={page === k ? 'page' : undefined}>{t}</a>)}</nav>}
        {page === 's' ? <TalkPage key={id} id={id} /> : page === 'n' ? <NativePage key={id} id={id} /> : page === 'allowed' ? <Allowed /> : page === 'routes' ? <Routes /> : page === 'projects' ? <Projects /> : page === 'pipelines' ? <Pipelines id={id} /> : page === 'roles' ? <Roles id={id} /> : page === 'accounts' ? <Accounts statuses={statuses} check={check} /> : page === 'rules' ? <Rules /> : page === 'instructions' ? <Instructions /> : page === 'improve' ? <ImprovePage /> : page === 'skills' || page === 'agents' ? <KitFiles key={page} kind={page} id={id} /> : page === 'plugins' ? <Plugins /> : page === 'connectors' ? <Connectors /> : page === 'memory' ? <MemoryPage /> : page === 'app' ? <About /> : page === 'discord' ? <DiscordPage /> : page === 'people' ? <PeoplePage /> : page === 'p' ? <PeerPage key={id} at={id} /> : page === 'connections' ? <Connections statuses={statuses} /> : <Home key={id} statuses={statuses} under={id} rows={rows} onShown={setShown} />}
      </div>
    </div>
  );
}
/** Two lines that meet at one stop. The stop is wider here than in the app's icon, to stay open when small. */
const Mark = () => { const half = 'M3 3H21V10.58A8 8 0 0 1 26 18H22A4 4 0 0 0 14 18H10A8 8 0 0 1 15 10.58V9H3Z'; return <svg viewBox="0 0 36 36" aria-hidden="true"><path d={half} fill="var(--claude)" /><path d={half} fill="var(--codex)" transform="rotate(180 18 18)" /></svg>; };
