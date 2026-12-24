import { ArrowUp, Folder } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AccountStatus, Agent, Found, Mode } from './types.ts';
import { api, useApp } from './api.ts';
import { Popover, base, cliName } from './bits.tsx';
import { AccountPick } from './AccountPick.tsx';
import { ModelPick, kept, useModels } from './Models.tsx';
import { MODES, Words } from './Session.tsx';
import { useSessions } from './Shell.tsx';
import { useDraft } from './draft.ts';
import { LimitWarning } from './Limits.tsx';
import { outgoing } from './list.ts';

/** `how` is the mode. It had another name before auto became the usual one, so that what was kept then does not decide now. */
interface Last { agent: Agent; folder: string; how: Mode; models: Partial<Record<Agent, string | null>>; efforts: Partial<Record<Agent, string | null>>; accounts: Partial<Record<Agent, string>> }
const KEY = 'interline.last';
const last = (): Partial<Last> => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Last>; } catch { return {}; } };

export function Home({ statuses }: { statuses: Record<string, AccountStatus> }) {
  const { state, fail } = useApp();
  const was = useRef(last()).current;
  const [text, setText] = useDraft('new');
  const [agent, setAgent] = useState<Agent>(was.agent ?? 'claude');
  const [folder, setFolder] = useState(was.folder ?? state.projects[0]?.path ?? state.sessions[0]?.folder ?? '');
  const [mode, setMode] = useState<Mode>(was.how ?? 'auto');
  const [models, setModels] = useState<Last['models']>(was.models ?? {});
  const [efforts, setEfforts] = useState<Last['efforts']>(was.efforts ?? {});
  const [account, setAccount] = useState('');
  const [helpers, setHelpers] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const mine = state.accounts.filter((a) => a.agent === agent), used = mine.find((a) => a.id === account) ?? mine.find((a) => a.id === was.accounts?.[agent]) ?? mine.find((a) => a.id === state.settings.accounts[agent]) ?? mine[0];
  const { list } = useModels(used?.id);
  // One remembered from another account, or since retired, is not sent.
  const picked = models[agent] ?? null, model = picked && list && !list.some((m) => m.id === picked) ? null : picked, effort = kept(list, model, efforts[agent] ?? null);
  const s = used && statuses[used.id], out = s && !s.loggedIn;
  const go = async () => {
    if (!text.trim() || busy) return;
    if (!folder) { fail(new Error('เลือกโปรเจกต์ก่อน')); return; }
    setBusy(true);
    try { localStorage.setItem(KEY, JSON.stringify({ agent, folder, how: mode, models, efforts, accounts: { ...was.accounts, ...(used ? { [agent]: used.id } : {}) } })); } catch { /* the choice is only a convenience */ }
    try { const r = await api<{ id: string }>('POST', 'talks', { agent, account: used?.id, folder, text: outgoing(text), mode, model, effort, helpers }); setText(''); location.hash = `#/s/${r.id}`; } catch (e) { fail(e); setBusy(false); }
  };
  const open = useSessions().filter((x) => x.state !== 'idle').sort((a, b) => Number(b.state === 'waiting') - Number(a.state === 'waiting'));
  const bare = (['claude', 'codex'] as Agent[]).filter((g) => { const all = state.accounts.filter((a) => a.agent === g && statuses[a.id]); return all.length > 0 && !all.some((a) => statuses[a.id]!.bridge); });
  return (
    <main className="page home">
      <h1>session ใหม่</h1>
      <form className="composer" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <Words value={text} onChange={setText} onSend={() => void go()} rows={3} label="งานที่จะให้ทำ" placeholder={`ให้ ${cliName(agent)} ทำอะไร`} />
        <div className="row">
          <span className="pair" role="radiogroup" aria-label="ใช้อะไร">{(['claude', 'codex'] as Agent[]).map((a) => <label key={a}><input type="radio" name="agent" checked={agent === a} onChange={() => { setAgent(a); setAccount(''); }} /><i className={`bead c-${a}`} />{cliName(a)}</label>)}</span>
          <ModelPick key={used?.id} account={used?.id} value={model} effort={effort} onPick={(m, e) => { setModels({ ...models, [agent]: m }); setEfforts({ ...efforts, [agent]: e }); }} onEffort={(e) => setEfforts({ ...efforts, [agent]: e })} />
          <Picker folder={folder} onPick={setFolder} />
          <select aria-label="ทำได้แค่ไหนโดยไม่ต้องถาม" value={mode} onChange={(e) => setMode(e.target.value as Mode)}>{MODES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
          <AccountPick agent={agent} own={used?.id} helpers={helpers} onOwn={setAccount} onHelpers={setHelpers} />
          <button className="primary send push" disabled={!text.trim() || busy} aria-label="เริ่ม session"><ArrowUp aria-hidden="true" /></button>
        </div>
      </form>
      {used && <LimitWarning id={used.id} />}
      {mode === 'auto' && <p className="hint">Auto ทำต่อเองโดยไม่ถาม และให้ตัวตรวจของ {cliName(agent)} กันสิ่งที่เสี่ยง ตัวตรวจพลาดได้ ใช้กับโปรเจกต์ที่ย้อนกลับด้วย git ได้</p>}
      {out && <p className="queued"><span>{used.label} {s.installed ? 'ยังใช้ไม่ได้ เพราะยังไม่ได้ล็อกอิน' : `ยังใช้ไม่ได้ เพราะไม่พบ ${cliName(agent)} ในเครื่อง`}</span><a className="button" href="#/accounts">ไปที่บัญชี</a></p>}
      {bare.length > 0 && !out && <p className="queued"><span>{bare.map(cliName).join(' กับ ')} ยังไม่ติดสะพาน จึงเรียกอีกฝั่งมาช่วยไม่ได้</span><a className="button" href="#/accounts">ไปติดสะพาน</a></p>}
      {open.length > 0 && <section><ul className="now">{open.map((x) => (
        <li key={x.id}><a href={x.href}><i className={`bead c-${x.agent}`} /><span className="what"><b>{x.title}</b><small>{x.now ?? x.place}</small></span><span className={`status s-${x.state === 'waiting' ? 'waiting' : 'running'}`}>{x.state === 'waiting' ? 'รอคุณ' : 'กำลังทำ'}</span></a></li>
      ))}</ul></section>}
    </main>
  );
}

/** Projects first, then other git folders on this computer. A path can be pasted. */
function Picker({ folder, onPick }: { folder: string; onPick: (p: string) => void }) {
  return <Popover label="เลือกโปรเจกต์" title={folder} button={<><Folder aria-hidden="true" /><span>{folder ? base(folder) : 'เลือกโปรเจกต์'}</span></>}>{(close) => <Folders folder={folder} onPick={(p) => { onPick(p); close(); }} />}</Popover>;
}
function Folders({ folder, onPick }: { folder: string; onPick: (p: string) => void }) {
  const { state } = useApp();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Found[]>([]);
  useEffect(() => { api<Found[]>('GET', 'projects/found').then(setFound, () => {}); }, []);
  const short = (p: string) => (p.startsWith(`${state.userHome}/`) ? `~${p.slice(state.userHome.length)}` : p);
  const typed = q.trim(), path = /^(\/|~\/|[A-Za-z]:\\)/.test(typed) ? typed.replace(/^~/, state.userHome) : '';
  const all = [...new Set([...state.projects.map((p) => p.path), ...state.talks.map((t) => t.folder), ...state.sessions.map((s) => s.folder), ...found.map((f) => f.path)])];
  const match = [...(path && !all.includes(path) ? [path] : []), ...all.filter((p) => typed.toLowerCase().split(/\s+/).every((w) => short(p).toLowerCase().includes(w) || p.toLowerCase().includes(w)))].slice(0, 40);
  return <>
    <input autoFocus type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="ค้นชื่อ หรือวาง path" aria-label="ค้นโปรเจกต์" spellCheck={false} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (match[0]) onPick(match[0]); } }} />
    <ul>{match.map((p) => <li key={p}><button type="button" onClick={() => onPick(p)} aria-current={p === folder || undefined}><span>{base(p)}<small>{short(p)}</small></span></button></li>)}{!match.length && <li className="muted">ไม่เจอ วาง path ของโฟลเดอร์ได้เลย</li>}</ul>
  </>;
}
