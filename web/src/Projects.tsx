import { useEffect, useState } from 'react';
import type { DiskEstimate, Project, Remote } from './types.ts';
import { api, useApp } from './api.ts';
import { Action, Field, ram } from './bits.tsx';
import { REMOTE } from './Overview.tsx';

export function Projects() {
  const { state, fail, toast } = useApp();
  const [picking, setPicking] = useState(false);
  return (
    <main className="page">
      <header className="runhead"><h1>โปรเจกต์</h1><button className="primary" aria-expanded={picking} onClick={() => setPicking(!picking)}>เพิ่มโปรเจกต์</button></header>
      <p className="muted">รีโมตของ Claude เปิดทีละโฟลเดอร์ พอเปิดแล้ว ในแอพ Claude ไปที่แท็บ Code เลือกเครื่องนี้ แล้วเลือกโฟลเดอร์ ส่วน Codex เห็นทุกโปรเจกต์ของบัญชี ไม่ต้องเปิดทีละอัน</p>
      {picking && <Folders onPick={(path) => { setPicking(false); api('PUT', 'projects', { path, setup: '', test: '', copy: [] }).then(() => toast('เพิ่มโปรเจกต์แล้ว'), fail); }} />}
      {state.projects.map((p) => <ProjectRow key={p.path} p={p} />)}
      {!state.projects.length && !picking && <p className="empty">ยังไม่มีโปรเจกต์ เพิ่มโฟลเดอร์ที่เป็น git repository</p>}
    </main>
  );
}

function ProjectRow({ p }: { p: Project }) {
  const { state, fail, toast } = useApp();
  const remote = state.remotes.find((r) => r.agent === 'claude' && r.path === p.path);
  const accounts = state.accounts.filter((a) => a.agent === 'claude');
  const [want, setWant] = useState<{ account: string; spawn: Remote['spawn'] }>({ account: remote?.account ?? accounts[0]?.id ?? 'claude', spawn: remote?.spawn ?? 'same-dir' });
  const [command, setCommand] = useState('');
  const [size, setSize] = useState<DiskEstimate | null>(null);
  const [d, setD] = useState({ setup: p.setup, test: p.test, copy: p.copy.join('\n') });
  const [open, setOpen] = useState(false);
  useEffect(() => { if (open || want.spawn === 'worktree') api<DiskEstimate>('GET', `disk/estimate?project=${encodeURIComponent(p.path)}`).then(setSize, () => {}); }, [open, want.spawn, p.path]);
  const on = () => api('PUT', 'remotes', { agent: 'claude', path: p.path, ...want }).catch(fail);
  return (
    <section className="entry">
      <div className="row grow"><h2>{p.name}</h2>{remote && <span className={`status s-${{ on: 'merged', you: 'waiting', starting: 'running', retrying: 'failed' }[remote.state]}`}>รีโมต{REMOTE[remote.state]}</span>}</div>
      <p className="muted"><code>{p.path}</code></p>
      {remote ? <>
        {remote.state !== 'on' && remote.detail && <p className="queued pre">{remote.detail}</p>}
        <div className="row">
          {remote.url && <a className="button" href={remote.url} target="_blank" rel="noreferrer">เปิดใน claude.ai</a>}
          {remote.state === 'you' && <Action className="primary" run={async () => { try { const r = await api<{ opened: boolean; command: string }>('POST', 'remotes/first', { key: remote.key }); setCommand(r.command); if (!r.opened) toast('เปิด terminal ให้ไม่ได้ คัดลอกคำสั่งไปรันเอง'); } catch (e) { fail(e); } }}>เปิดครั้งแรกใน terminal</Action>}
          {(remote.state === 'you' || remote.state === 'retrying') && <Action run={() => api('POST', 'remotes/retry', { key: remote.key }).catch(fail)}>ลองใหม่</Action>}
          <Action run={() => api('DELETE', 'remotes', { key: remote.key }).catch(fail)}>ปิดรีโมต</Action>
        </div>
        {command && <p className="hint">ถ้าไม่มีหน้าต่างขึ้นมา รันคำสั่งนี้ใน terminal: <code>{command}</code></p>}
      </> : (
        <div className="row bottom">
          <Field label="บัญชี"><select value={want.account} onChange={(e) => setWant({ ...want, account: e.target.value })}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select></Field>
          <Field label="session ใหม่ทำงานที่"><select value={want.spawn} onChange={(e) => setWant({ ...want, spawn: e.target.value as Remote['spawn'] })}><option value="same-dir">โฟลเดอร์นี้ ใช้ไฟล์ร่วมกัน</option><option value="worktree">worktree แยกของแต่ละ session</option></select></Field>
          <Action className="primary" run={on}>เปิดรีโมต Claude</Action>
        </div>
      )}
      {size && want.spawn === 'worktree' && !remote && <p className="hint">worktree ใหม่แต่ละอันน่าจะใช้ดิสก์ราว {ram(size.worktreeMb)} ตอนนี้ว่าง {ram(state.memory.disk.freeMb)}</p>}
      <details className="settings" onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>ตั้งค่าโปรเจกต์</summary>
        <Field label="คำสั่งเทสต์" hint="ใส่ให้ใน playbook"><input className="mono" value={d.test} onChange={(e) => setD({ ...d, test: e.target.value })} placeholder="npm test" /></Field>
        <Field label="คำสั่งเตรียม worktree" hint="ใช้เมื่อผู้ช่วยทำงานแยก branch ซึ่งเริ่มจากโฟลเดอร์ที่ยังไม่มี node_modules"><input className="mono" value={d.setup} onChange={(e) => setD({ ...d, setup: e.target.value })} placeholder="npm ci" /></Field>
        <Field label="ไฟล์ที่ต้องคัดลอกไปด้วย" hint="บรรทัดละไฟล์ จะไม่ถูก commit"><textarea className="mono" rows={2} value={d.copy} onChange={(e) => setD({ ...d, copy: e.target.value })} placeholder=".env" /></Field>
        {size && <p className="hint">worktree ใหม่น่าจะใช้ราว {ram(size.worktreeMb)}: ไฟล์ใน git {ram(size.filesMb)} และของที่ต้องสร้างใหม่เช่น node_modules {ram(size.ignoredMb)}{size.claudeWorktreesMb > 0 && ` ตอนนี้มี worktree ที่ Claude Code สร้างไว้ ${ram(size.claudeWorktreesMb)}`}</p>}
        <div className="row">
          <Action run={() => api('PUT', 'projects', { path: p.path, setup: d.setup, test: d.test, copy: d.copy.split('\n').map((s) => s.trim()).filter(Boolean) }).then(() => toast('บันทึกการตั้งค่าแล้ว'), fail)}>บันทึกการตั้งค่า</Action>
          <Action run={() => api('DELETE', 'projects', { path: p.path }).then(() => toast('เอาออกจากรายการแล้ว ไฟล์ในโฟลเดอร์ไม่ถูกแตะ'), fail)}>เอาออกจากรายการ</Action>
        </div>
      </details>
    </section>
  );
}

function Folders({ onPick }: { onPick: (p: string) => void }) {
  type Listing = { path: string; parent: string | null; git: boolean; folders: { name: string; path: string; git: boolean }[] };
  const { fail } = useApp();
  const [at, setAt] = useState<Listing | null>(null);
  const go = (p: string) => api<Listing>('GET', `folders?path=${encodeURIComponent(p)}`).then(setAt, fail);
  useEffect(() => { void go(''); }, []);
  if (!at) return null;
  return (
    <div className="folders">
      <div className="row grow"><code>{at.path}</code>{at.git && <button type="button" className="primary" onClick={() => onPick(at.path)}>ใช้โฟลเดอร์นี้</button>}</div>
      <ul>
        {at.parent && <li><button type="button" onClick={() => go(at.parent!)}>ขึ้นไปหนึ่งชั้น</button></li>}
        {at.folders.map((f) => <li key={f.path}><button type="button" onClick={() => go(f.path)}>{f.name}</button>{f.git && <button type="button" onClick={() => onPick(f.path)}>เลือก (git)</button>}</li>)}
      </ul>
    </div>
  );
}
