import { ArrowUp, ChevronDown, Folder, FolderPlus, MessageSquare } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AccountStatus, Agent, Found, Mode } from './types.ts';
import { api, useApp } from './api.ts';
import { Action, Field, Popover, base, cliName, homeless } from './bits.tsx';
import { AccountPick } from './AccountPick.tsx';
import { ModelPick, kept, useModels } from './Models.tsx';
import { ModePick, Words } from './Session.tsx';
import type { Row } from './Shell.tsx';
import { Board } from './Board.tsx';
import { useDraft } from './draft.ts';
import { AttachButton, Tray, useAttached } from './Attach.tsx';
import { LimitWarning } from './Limits.tsx';
import { outgoing } from './list.ts';

/** `how` is the mode. It had another name before auto became the usual one, so that what was kept then does not decide now. */
interface Last { agent: Agent; folder: string; how: Mode; models: Partial<Record<Agent, string | null>>; efforts: Partial<Record<Agent, string | null>>; accounts: Partial<Record<Agent, string>> }
const KEY = 'interline.last';
/** Picked in place of a folder. */
const NONE = '-';
const last = (): Partial<Last> => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Last>; } catch { return {}; } };

/** The map with the box for something new under it. Without a session to show, or for a part of another one, the box stands alone. */
export function Home({ statuses, under, rows, onShown }: { statuses: Record<string, AccountStatus>; under: string; rows: Row[]; onShown: (ids: string[]) => void }) {
  const alone = !rows.length || !!under, [writing, setWriting] = useState(false);
  useEffect(() => { if (alone) onShown([]); }, [alone]);
  if (alone) return <main className="page home"><Start key={under} statuses={statuses} under={under} /></main>;
  const waits = rows.filter((r) => r.group === 'waiting').length, busy = rows.filter((r) => r.group === 'working').length, done = rows.filter((r) => r.group === 'done').length;
  return (
    <main className="first">
      <header><h1>งาน</h1><p>{waits > 0 && <b className="you">{waits} งานรอคุณ</b>}{busy > 0 && <span>กำลังทำอยู่ {busy} งาน</span>}{done > 0 && <span>เสร็จแล้ว ยังไม่ได้ดู {done} งาน</span>}{!waits && !busy && !done && <span>ไม่มีงานที่กำลังทำ</span>}</p><a href="#/routes">ดูเส้นทางแบบละเอียด</a></header>
      <Board rows={rows} still={writing} onShown={onShown} />
      <Start docked statuses={statuses} under="" onWriting={setWriting} />
    </main>
  );
}
function Start({ statuses, under, docked, onWriting }: { statuses: Record<string, AccountStatus>; /** The session that the new one is to be a part of. */ under: string; /** At the foot of the page, under the map. */ docked?: boolean; onWriting?: (on: boolean) => void }) {
  const { state, fail, toast } = useApp(), parent = state.talks.find((t) => t.id === under);
  // A part of another one begins where that one works, and in the same way.
  const was = useRef<Partial<Last>>(parent ? { ...last(), agent: parent.agent, folder: homeless(parent.folder) ? NONE : parent.folder, how: parent.mode } : last()).current;
  const [text, setText] = useDraft('new'), files = useAttached('new');
  const [agent, setAgent] = useState<Agent>(was.agent && state.accounts.some((a) => a.agent === was.agent) ? was.agent : 'claude');
  const [folder, setFolder] = useState(was.folder || (state.projects[0]?.path ?? state.sessions[0]?.folder ?? NONE));
  const [mode, setMode] = useState<Mode>(was.how ?? 'auto');
  const [models, setModels] = useState<Last['models']>(was.models ?? {});
  const [efforts, setEfforts] = useState<Last['efforts']>(was.efforts ?? {});
  const [account, setAccount] = useState(parent?.account ?? '');
  const [chosen, setHelpers] = useState<string[] | null | undefined>(parent ? parent.helpers : undefined);
  // Work in a folder goes on with the accounts it used there last, until others are picked.
  const habit = state.habits[folder], helpers = chosen !== undefined ? chosen : habit?.helpers?.filter((id) => state.accounts.some((a) => a.id === id)) ?? null;
  const [busy, setBusy] = useState(false);
  const mine = state.accounts.filter((a) => a.agent === agent), used = mine.find((a) => a.id === account) ?? mine.find((a) => a.id === habit?.accounts[agent]) ?? mine.find((a) => a.id === was.accounts?.[agent]) ?? mine.find((a) => a.id === state.settings.accounts[agent]) ?? mine[0];
  const { list } = useModels(used?.id);
  // One remembered from another account, or since retired, is not sent.
  const picked = models[agent] ?? null, model = picked && list && !list.some((m) => m.id === picked) ? null : picked, effort = kept(list, model, efforts[agent] ?? null);
  const s = used && statuses[used.id], out = s && !s.loggedIn;
  const go = async () => {
    if (files.busy) { toast('รอไฟล์แนบเสร็จก่อน'); return; }
    if ((!text.trim() && !files.any) || busy) return;
    setBusy(true);
    if (!parent) try { localStorage.setItem(KEY, JSON.stringify({ agent, folder, how: mode, models, efforts, accounts: { ...was.accounts, ...(used ? { [agent]: used.id } : {}) } })); } catch { /* the choice is only a convenience */ }
    try { const r = await api<{ id: string }>('POST', 'talks', { agent, account: used?.id, folder: folder === NONE ? '' : folder, text: outgoing(text), files: files.paths(), mode, model, effort, helpers, parent: parent?.id ?? null }); setText(''); files.take(); location.hash = `#/s/${r.id}`; } catch (e) { fail(e); setBusy(false); }
  };
  const writing = !!text.trim() || files.any;
  useEffect(() => onWriting?.(writing), [writing]);
  const bare = (['claude', 'codex'] as Agent[]).filter((g) => { const all = state.accounts.filter((a) => a.agent === g && statuses[a.id]); return all.length > 0 && !all.some((a) => statuses[a.id]!.bridge); });
  const hints = <>
      {mode === 'auto' && used?.local && <p className="hint">บัญชีนี้ใช้โมเดลในเครื่อง ตัวตรวจของ Auto จึงเป็นโมเดลเดียวกันด้วย และอาจกันสิ่งที่เสี่ยงได้ไม่ดีเท่า ถ้าไม่แน่ใจให้ใช้แก้ไฟล์ได้เลยหรือถามก่อน</p>}
      {mode === 'auto' && !used?.local && <p className="hint">Auto ทำต่อเองโดยไม่ถาม {agent === 'agy' ? 'AGY ตัดสินเองว่าอะไรปลอดภัย และอ่านเขียนนอกโฟลเดอร์ได้ด้วย' : <>และให้ตัวตรวจของ {cliName(agent)} กันสิ่งที่เสี่ยง ตัวตรวจพลาดได้</>}{folder !== NONE && ' ใช้กับโปรเจกต์ที่ย้อนกลับด้วย git ได้'}</p>}
      {folder === NONE && <p className="hint">session นี้ได้โฟลเดอร์ว่างของตัวเองใน ~/.interline/no-folder ปิด session แล้วโฟลเดอร์ที่ยังว่างจะถูกลบ ถ้ามีไฟล์จะเก็บไว้</p>}
  </>;
  return (
    <div className={docked ? 'start-box docked' : 'start-box'}>
      {!docked && <h1>{parent ? 'session ย่อยใหม่' : 'session ใหม่'}</h1>}
      {parent && <p className="under">อยู่ใต้ <a href={`#/s/${parent.id}`}>{parent.title}</a> <a className="button quiet" href="#/home">ไม่เอาไว้ใต้ session นี้</a></p>}
      <form className="composer" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <div className="row where">
          <Picker up={!!docked} folder={folder} onPick={(f) => { setFolder(f); if (state.habits[f]) { setAccount(''); setHelpers(undefined); } }} />
          <AccountPick up={!!docked} agent={agent} own={used?.id} helpers={helpers} onOwn={setAccount} onHelpers={setHelpers} note={habit && !account && chosen === undefined && habit.accounts[agent] === used?.id ? 'ตามที่ใช้กับโฟลเดอร์นี้ครั้งก่อน' : ''} />
        </div>
        <Tray a={files} />
        <Words files={files} up={!!docked} agent={agent} account={used?.id} folder={folder === NONE ? '' : folder} value={text} onChange={setText} onSend={() => void go()} rows={docked ? 1 : 3} label="งานที่จะให้ทำ" placeholder={`ให้ ${cliName(agent)} ทำอะไร`} />
        <div className="row">
          <div className="row tools">
          <AttachButton a={files} />
          <span className="pair" role="radiogroup" aria-label="ใช้อะไร">{(['claude', 'codex', ...(state.accounts.some((a) => a.agent === 'agy') ? ['agy'] : [])] as Agent[]).map((a) => <label key={a}><input type="radio" name="agent" checked={agent === a} onChange={() => { setAgent(a); setAccount(''); }} /><i className={`bead c-${a}`} />{cliName(a)}</label>)}</span>
          <ModelPick up={!!docked} key={used?.id} account={used?.id} value={model} effort={effort} onPick={(m, e) => { setModels({ ...models, [agent]: m }); setEfforts({ ...efforts, [agent]: e }); }} onEffort={(e) => setEfforts({ ...efforts, [agent]: e })} />
          <ModePick value={mode} onPick={setMode} />
          </div>
          <button className="primary send" disabled={(!text.trim() && !files.any) || files.busy || busy} aria-label="เริ่ม session"><ArrowUp aria-hidden="true" /></button>
        </div>
      </form>
      {!docked ? hints : writing && (mode === 'auto' || folder === NONE) && <div className="hints">{hints}</div>}
      {used && <LimitWarning id={used.id} model={model} />}
      {out && <p className="queued"><span>{used.label} {used.local && s.problem ? `ยังใช้ไม่ได้ ${s.problem}` : s.installed ? 'ยังใช้ไม่ได้ เพราะยังไม่ได้ล็อกอิน' : `ยังใช้ไม่ได้ เพราะไม่พบ ${cliName(agent)} ในเครื่อง`}</span><a className="button" href="#/accounts">ไปที่บัญชี</a></p>}
      {bare.length > 0 && !out && <p className="queued"><span>{bare.map(cliName).join(' กับ ')} ยังไม่ติดสะพาน จึงเรียกอีกฝั่งมาช่วยไม่ได้</span><a className="button" href="#/accounts">ไปติดสะพาน</a></p>}
    </div>
  );
}

const Place = ({ folder }: { folder: string }) => <>{folder === NONE ? <MessageSquare aria-hidden="true" /> : <Folder aria-hidden="true" />}<span>{folder === NONE ? 'ไม่ใช้โฟลเดอร์' : base(folder)}</span></>;
/** Projects first, then other git folders on this computer. A path can be pasted, a new folder made, or none used. */
function Picker({ folder, onPick, up }: { up: boolean; folder: string; onPick: (p: string) => void }) {
  return <Popover up={up} label="เลือกโฟลเดอร์" title={folder === NONE ? 'เลือกโฟลเดอร์' : folder} button={<><Place folder={folder} /><ChevronDown aria-hidden="true" className="chev" /></>}>{(close) => <Folders folder={folder} onPick={(p) => { onPick(p); close(); }} />}</Popover>;
}
const above = (p: string) => p.replace(/[\\/][^\\/]+[\\/]?$/, '') || '/';
function Folders({ folder, onPick }: { folder: string; onPick: (p: string) => void }) {
  const { state } = useApp();
  const [q, setQ] = useState('');
  const [making, setMaking] = useState(false);
  const [found, setFound] = useState<Found[]>([]);
  useEffect(() => { api<Found[]>('GET', 'projects/found').then(setFound, () => {}); }, []);
  const short = (p: string) => (p === state.userHome ? '~' : p.startsWith(`${state.userHome}/`) ? `~${p.slice(state.userHome.length)}` : p);
  const typed = q.trim(), path = /^(\/|~\/|[A-Za-z]:\\)/.test(typed) ? typed.replace(/^~/, state.userHome) : '';
  const all = [...new Set([...state.projects.map((p) => p.path), ...state.talks.map((t) => t.folder), ...state.sessions.map((s) => s.folder), ...found.map((f) => f.path)])].filter((p) => !homeless(p));
  if (making) return <Making name={path ? '' : typed} around={[...(folder === NONE ? [] : [folder]), ...all].map(above)} short={short} onMade={onPick} onBack={() => setMaking(false)} />;
  const match = [...(path && !all.includes(path) ? [path] : []), ...all.filter((p) => typed.toLowerCase().split(/\s+/).every((w) => short(p).toLowerCase().includes(w) || p.toLowerCase().includes(w)))].slice(0, 40);
  return <>
    <input autoFocus type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="ค้นชื่อ หรือวาง path" aria-label="ค้นโฟลเดอร์" spellCheck={false} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (match[0]) onPick(match[0]); } }} />
    <ul>{match.map((p) => <li key={p}><button type="button" onClick={() => onPick(p)} aria-current={p === folder || undefined}><span>{base(p)}<small>{short(p)}</small></span></button></li>)}{!match.length && <li className="muted">ไม่เจอ วาง path ของโฟลเดอร์ หรือสร้างใหม่ได้เลย</li>}</ul>
    <div className="ways">
      <button type="button" onClick={() => setMaking(true)}><FolderPlus aria-hidden="true" />{typed && !path && !match.length ? `สร้างโฟลเดอร์ ${typed}` : 'สร้างโฟลเดอร์ใหม่'}</button>
      <button type="button" aria-current={folder === NONE || undefined} onClick={() => onPick(NONE)}><MessageSquare aria-hidden="true" />ไม่ใช้โฟลเดอร์</button>
    </div>
  </>;
}
/** Not a form, because it stands inside the one that starts the session. */
function Making({ name: typed, around, short, onMade, onBack }: { name: string; around: string[]; short: (p: string) => string; onMade: (p: string) => void; onBack: () => void }) {
  const { state } = useApp();
  // The folders that hold most of the known ones come first, but the one around the folder in use leads.
  const count = (p: string) => around.filter((x) => x === p).length;
  const places = [...new Set([...around.slice(0, 1), ...[...new Set(around)].sort((a, b) => count(b) - count(a)), state.userHome])].slice(0, 12);
  const [name, setName] = useState(typed);
  const [where, setWhere] = useState(places[0]!);
  const [git, setGit] = useState(true);
  const [error, setError] = useState('');
  const make = () => api<{ path: string }>('POST', 'folders', { parent: where, name, git }).then((r) => onMade(r.path), (e: Error) => setError(e.message));
  return <section className="making">
    <h3>โฟลเดอร์ใหม่</h3>
    <Field label="ชื่อ"><input autoFocus value={name} onChange={(e) => { setName(e.target.value); setError(''); }} spellCheck={false} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); if (name.trim()) void make(); } }} /></Field>
    <Field label="สร้างไว้ใน"><select value={where} onChange={(e) => setWhere(e.target.value)}>{places.map((p) => <option key={p} value={p}>{p === state.userHome ? 'โฟลเดอร์บ้านของคุณ (~)' : short(p)}</option>)}</select></Field>
    <label className="check"><input type="checkbox" checked={git} onChange={(e) => setGit(e.target.checked)} /><span>เริ่ม git ให้ด้วย <small>จะได้ย้อนสิ่งที่แก้ได้</small></span></label>
    {error && <p className="bad" role="alert">{error}</p>}
    <div className="row"><Action className="primary" disabled={!name.trim()} run={make}>สร้างและใช้โฟลเดอร์นี้</Action><button type="button" onClick={onBack}>ย้อนกลับ</button></div>
  </section>;
}
