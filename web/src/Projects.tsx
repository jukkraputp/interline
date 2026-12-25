import { useEffect, useState, type FormEvent } from 'react';
import type { DiskEstimate, Found, Project, Remote, RemoteStatus, What } from './types.ts';
import { api, useApp } from './api.ts';
import { ErrandBox, startErrand } from './Errand.tsx';
import { Action, Field, ago, ram } from './bits.tsx';
import { agentName } from './LineMap.tsx';
import { tr } from './tr.ts';

const useShort = () => { const { userHome } = useApp().state; return (p: string) => (p.startsWith(`${userHome}/`) ? `~${p.slice(userHome.length)}` : p); };

export function Projects() {
  const { state } = useApp();
  const [adding, setAdding] = useState(false);
  const empty = !state.projects.length;
  return (
    <main className="page">
      <header className="runhead">
        <div><h1>{tr('Projects', 'โปรเจกต์')}</h1><p className="muted">{tr('Open a remote for a project to give Claude work in it from the app on your phone. Codex sees every project already', 'เปิดรีโมตให้โปรเจกต์ไหน ก็สั่งงาน Claude ในโปรเจกต์นั้นจากแอพบนมือถือได้ ส่วน Codex เห็นทุกโปรเจกต์อยู่แล้ว')}</p></div>
        {!empty && <button className={adding ? '' : 'primary'} aria-expanded={adding} onClick={() => setAdding(!adding)}>{adding ? tr('Done', 'เสร็จแล้ว') : tr('Add a project', 'เพิ่มโปรเจกต์')}</button>}
      </header>
      {(empty || adding) && <Finder />}
      {state.projects.map((p) => <ProjectRow key={p.path} p={p} />)}
    </main>
  );
}

/** Lists the git projects on this computer. A path can be pasted instead. */
function Finder() {
  const { state } = useApp();
  const short = useShort();
  const [found, setFound] = useState<Found[] | null>(null);
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  const [error, setError] = useState('');
  const [walking, setWalking] = useState(false);
  useEffect(() => { api<Found[]>('GET', 'projects/found').then(setFound, (e: Error) => { setFound([]); setError(e.message); }); }, []);
  const add = async (path: string) => {
    setError('');
    try { await api('PUT', 'projects', { path, setup: '', test: '', copy: [], spawn: 'same-dir' }); setQ(''); setWalking(false); } catch (e) { setError((e as Error).message); }
  };
  const path = /^(\/|~\/|[A-Za-z]:\\)/.test(q.trim()) ? q.trim() : '';
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const left = (found ?? []).filter((f) => !state.projects.some((p) => p.path === f.path));
  const match = path ? left.filter((f) => f.path.startsWith(path.replace(/^~/, state.userHome))) : left.filter((f) => words.every((w) => short(f.path).toLowerCase().includes(w)));
  const shown = all || words.length ? match.slice(0, 60) : match.slice(0, 7);
  const submit = (e: FormEvent) => { e.preventDefault(); const pick = path || (match.length === 1 ? match[0]!.path : ''); if (pick) void add(pick); };
  return (
    <section className="finder" aria-label={tr('Add a project', 'เพิ่มโปรเจกต์')}>
      <form onSubmit={submit}>
        <Field label={tr('Pick a project to add', 'เลือกโปรเจกต์ที่จะเพิ่ม')}><input type="search" value={q} onChange={(e) => { setQ(e.target.value); setError(''); }} placeholder={tr('Type a name to search, or paste a folder\'s path', 'พิมพ์ชื่อเพื่อค้นหา หรือวาง path ของโฟลเดอร์')} spellCheck={false} autoFocus /></Field>
      </form>
      {error && <p className="alert" role="alert">{error}</p>}
      {!found && <p className="muted" role="status">{tr('Looking for projects on this computer', 'กำลังหาโปรเจกต์ในเครื่องนี้')}</p>}
      <ul>
        {path && !match.some((f) => f.path === path.replace(/^~/, state.userHome)) && <li><span className="what"><b>{tr('Use this path', 'ใช้ path นี้')}</b><small>{path}</small></span><Action className="primary" run={() => add(path)}>{tr('Add', 'เพิ่ม')}</Action></li>}
        {shown.map((f) => (
          <li key={f.path}>
            <span className="what"><b>{f.name}</b><small>{short(f.path)}</small></span>
            <small className="when">{f.used ? tr(`Used with ${agentName(f.used)}, `, `เคยใช้กับ ${agentName(f.used)}, `) : ''}{ago(f.at)}</small>
            <Action run={() => add(f.path)}><span aria-hidden="true">{tr('Add', 'เพิ่ม')}</span><span className="sr">{tr('Add ', 'เพิ่ม ')}{f.name}</span></Action>
          </li>
        ))}
      </ul>
      {found && !shown.length && !path && <p className="muted">{q ? tr(`No project has "${q}" in its name`, `ไม่เจอโปรเจกต์ที่ชื่อมีคำว่า "${q}"`) : tr('No other git repositories were found', 'ไม่เจอโปรเจกต์อื่นที่เป็น git repository')}{state.mac && tr('. Desktop, Documents and Downloads are not searched, because macOS would have to ask you first. You can paste a path from there', ' โปรเจกต์ใน Desktop, Documents และ Downloads ไม่ได้ค้นให้ เพราะ macOS ต้องถามคุณก่อน วาง path ของมันได้เลย')}</p>}
      <div className="row">
        {match.length > shown.length && !words.length && <button type="button" onClick={() => setAll(true)}>{tr('Show all ', 'ดูทั้งหมด ')}{match.length}{tr(' projects', ' โปรเจกต์')}</button>}
        <button type="button" aria-expanded={walking} onClick={() => setWalking(!walking)}>{tr('Browse folders', 'เปิดหาจากโฟลเดอร์')}</button>
      </div>
      {walking && <Folders onPick={add} />}
    </section>
  );
}

const SAY: Record<RemoteStatus['state'], string> = { on: tr('Remote open', 'รีโมตเปิดอยู่'), starting: tr('Remote starting', 'กำลังเปิดรีโมต'), you: tr('Waiting for you', 'รอคุณ'), retrying: tr('Remote lost, connecting again', 'รีโมตหลุด กำลังต่อใหม่') };
const TONE = { on: 'merged', starting: 'running', you: 'waiting', retrying: 'failed' } as const;

function ProjectRow({ p }: { p: Project }) {
  const { state, fail } = useApp();
  const short = useShort();
  const remote = state.remotes.find((r) => r.agent === 'claude' && r.path === p.path);
  const off = () => api('DELETE', 'remotes', { key: remote!.key }).catch(fail);
  return (
    <section className="entry project" aria-label={p.name}>
      <div className="row grow">
        <div><h2>{p.name}</h2><p className="muted path">{short(p.path)}</p></div>
        {remote ? <span className={`status s-${TONE[remote.state]}`} role="status">{SAY[remote.state]}</span> : null}
        {!remote && <Action run={() => api('PUT', 'remotes', opening(p, state.accounts)).catch(fail)}>{tr('Open remote', 'เปิดรีโมต')}</Action>}
        {remote?.state === 'on' && remote.url && <a className="button" href={remote.url} target="_blank" rel="noreferrer">{tr('Open in claude.ai', 'เปิดใน claude.ai')}</a>}
        {remote && <Action run={off}>{tr('Close remote', 'ปิดรีโมต')}</Action>}
      </div>
      {remote?.state === 'on' && <p>{tr('In the Claude app, go to Code and pick ', 'ในแอพ Claude ไปที่แท็บ Code แล้วเลือก ')}<b>{p.name}</b></p>}
      {remote && (remote.state === 'you' || remote.state === 'retrying') && <Stuck key={remote.need} remote={remote} />}
      <Settings p={p} remote={remote} />
    </section>
  );
}
function opening(p: Project, accounts: ReturnType<typeof useApp>['state']['accounts']): Remote {
  const mine = accounts.filter((a) => a.agent === 'claude');
  return { agent: 'claude', path: p.path, spawn: p.spawn, account: (mine.find((a) => a.id === p.account) ?? mine.find((a) => a.billing === 'subscription') ?? mine[0])?.id ?? 'claude' };
}

/** What stops the remote, and the one thing to do about it. */
function Stuck({ remote }: { remote: RemoteStatus }) {
  const { state, fail } = useApp();
  const again = () => api('POST', 'remotes/retry', { key: remote.key }).catch(fail);
  const what: What = { what: 'remote', key: remote.key };
  if (remote.need === 'terminal') return state.errands.some((e) => e.key_of === remote.key) ? <ErrandBox what={what} claude onDone={() => {}} terminal={() => api('POST', 'remotes/first', { key: remote.key })} /> : (
    <div className="stuck">
      <p><b>{tr('First time in this project', 'ครั้งแรกของโปรเจกต์นี้')}</b> {remote.detail}</p>
      <div className="row"><Action className="primary" run={() => startErrand(what).catch(fail)}>{tr('Read the question and answer', 'ดูคำถามแล้วตอบ')}</Action></div>
    </div>
  );
  return (
    <div className="stuck">
      <p className="pre">{remote.detail}</p>
      <div className="row">{remote.need === 'account' && <a className="button primary" href="#/accounts">{tr('Fix it on the accounts page', 'ไปแก้ที่หน้าบัญชี')}</a>}<Action run={again}>{tr('Try again', 'ลองใหม่')}</Action></div>
    </div>
  );
}

function Settings({ p, remote }: { p: Project; remote: RemoteStatus | undefined }) {
  const { state, fail, toast } = useApp();
  const [open, setOpen] = useState(false);
  const [size, setSize] = useState<DiskEstimate | null>(null);
  const [d, setD] = useState({ setup: p.setup, test: p.test, copy: p.copy.join('\n'), spawn: p.spawn, account: opening(p, state.accounts).account });
  const accounts = state.accounts.filter((a) => a.agent === 'claude');
  useEffect(() => { if (open) api<DiskEstimate>('GET', `disk/estimate?project=${encodeURIComponent(p.path)}`).then(setSize, () => {}); }, [open, p.path]);
  const save = async () => {
    try {
      const next: Project = { ...p, setup: d.setup, test: d.test, spawn: d.spawn, account: d.account, copy: d.copy.split('\n').map((s) => s.trim()).filter(Boolean) };
      await api('PUT', 'projects', next);
      const moved = remote && (remote.spawn !== d.spawn || remote.account !== d.account);
      if (moved) await api('PUT', 'remotes', opening(next, state.accounts));
      toast(moved ? tr('Saved. Opening the remote again with the new settings', 'บันทึกแล้ว กำลังเปิดรีโมตใหม่ตามที่ตั้ง') : tr('Settings saved', 'บันทึกการตั้งค่าแล้ว'));
    } catch (e) { fail(e); }
  };
  return (
    <details className="settings" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{tr('Settings', 'ตั้งค่า')}</summary>
      <fieldset className="choices">
        <legend className="label">{tr('Where work given from the app is done', 'งานที่สั่งจากแอพทำที่ไหน')}</legend>
        <label><input type="radio" name={`spawn-${p.path}`} checked={d.spawn === 'same-dir'} onChange={() => setD({ ...d, spawn: 'same-dir' })} /><span><b>{tr('This folder', 'โฟลเดอร์นี้')}</b><small>{tr('Sees files that are not committed. All sessions share the same files', 'เห็นไฟล์ที่ยังไม่ได้ commit ทุก session ใช้ไฟล์ชุดเดียวกัน')}</small></span></label>
        <label><input type="radio" name={`spawn-${p.path}`} checked={d.spawn === 'worktree'} onChange={() => setD({ ...d, spawn: 'worktree' })} /><span><b>{tr('A worktree for each session', 'แยก worktree ให้แต่ละ session')}</b><small>{tr('Several jobs at once without getting in each other\'s way', 'สั่งหลายงานพร้อมกันได้ไม่ชนกัน')}{size && tr(`. Uses about ${ram(size.worktreeMb)} more disk for each job, and ${ram(state.memory.disk.freeMb)} is free now`, ` ใช้ดิสก์เพิ่มราว ${ram(size.worktreeMb)} ต่องาน ตอนนี้ว่าง ${ram(state.memory.disk.freeMb)}`)}</small></span></label>
      </fieldset>
      {accounts.length > 1 && <Field label={tr('Claude account for the remote', 'บัญชี Claude ที่เปิดรีโมต')}><select value={d.account} onChange={(e) => setD({ ...d, account: e.target.value })}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select></Field>}
      <Field label={tr('Test command', 'คำสั่งเทสต์')} hint={tr('Used by the test step of playbooks', 'playbook ใช้ในขั้นเทสต์')}><input className="mono" value={d.test} onChange={(e) => setD({ ...d, test: e.target.value })} placeholder="npm test" /></Field>
      <div className="two">
        <Field label={tr('Setup command', 'คำสั่งเตรียมโปรเจกต์')} hint={tr('Run first when a helper works on a branch of its own', 'รันก่อนเมื่อผู้ช่วยทำงานแยก branch')}><input className="mono" value={d.setup} onChange={(e) => setD({ ...d, setup: e.target.value })} placeholder="npm ci" /></Field>
        <Field label={tr('Files outside git that helpers need', 'ไฟล์นอก git ที่ผู้ช่วยต้องใช้')} hint={tr('One on each line. They are copied over, but not committed', 'บรรทัดละไฟล์ คัดลอกไปให้ แต่ไม่ถูก commit')}><textarea className="mono" rows={2} value={d.copy} onChange={(e) => setD({ ...d, copy: e.target.value })} placeholder=".env" /></Field>
      </div>
      <div className="row grow">
        <span><Action className="primary" run={save}>{tr('Save settings', 'บันทึกการตั้งค่า')}</Action></span>
        <Action run={() => api('DELETE', 'projects', { path: p.path }).then(() => toast(tr(`${p.name} removed from the list. The files in its folder are not touched`, `เอา ${p.name} ออกจากรายการแล้ว ไฟล์ในโฟลเดอร์ไม่ถูกแตะ`)), fail)}>{tr('Remove from the list', 'เอาออกจากรายการ')}</Action>
      </div>
    </details>
  );
}

function Folders({ onPick }: { onPick: (p: string) => Promise<unknown> }) {
  type Listing = { path: string; parent: string | null; git: boolean; folders: { name: string; path: string; git: boolean }[] };
  const { fail } = useApp();
  const short = useShort();
  const [at, setAt] = useState<Listing | null>(null);
  const go = (p: string) => api<Listing>('GET', `folders?path=${encodeURIComponent(p)}`).then(setAt, fail);
  useEffect(() => { void go(''); }, []);
  if (!at) return null;
  return (
    <div className="folders">
      <div className="row grow"><b className="path">{short(at.path)}</b>{at.parent && <button type="button" onClick={() => go(at.parent!)}>{tr('Up one level', 'ขึ้นไปหนึ่งชั้น')}</button>}{at.git && <Action className="primary" run={() => onPick(at.path)}>{tr('Add this folder', 'เพิ่มโฟลเดอร์นี้')}</Action>}</div>
      <ul>{at.folders.map((f) => <li key={f.path}><button type="button" className="plain" onClick={() => go(f.path)}>{f.name}</button>{f.git && <Action run={() => onPick(f.path)}>{tr('Add', 'เพิ่ม')}</Action>}</li>)}</ul>
      {!at.folders.length && <p className="muted">{tr('No folders in here', 'ไม่มีโฟลเดอร์ข้างใน')}</p>}
    </div>
  );
}
