import { useCallback, useEffect, useState } from 'react';
import type { Account, AccountStatus, Agent } from './types.ts';
import { api, useApp } from './api.ts';
import { Action, Field } from './bits.tsx';
import { agentName } from './LineMap.tsx';
import { REMOTE } from './Overview.tsx';

export function Accounts({ statuses, check }: { statuses: Record<string, AccountStatus>; check: (id: string) => Promise<unknown> }) {
  const { state, fail } = useApp();
  const [agent, setAgent] = useState<Agent>('claude');
  const [label, setLabel] = useState('');
  const [billing, setBilling] = useState<Account['billing']>('subscription');
  const s = state.settings;
  const save = (more: Partial<typeof s>) => api('PUT', 'settings', { ...s, ...more }).catch(fail);
  return (
    <main className="page">
      <h1>บัญชี</h1>
      <p className="muted">แต่ละบัญชีมีโฟลเดอร์ของตัวเอง ล็อกอินทำผ่าน CLI ตัวจริง Interline ไม่อ่านหรือเก็บ token และไม่สลับบัญชีเองเมื่อโควตาหมด</p>
      {state.accounts.map((a) => <AccountRow key={a.id} account={a} s={statuses[a.id]} check={() => check(a.id)} />)}
      <form className="entry" onSubmit={(e) => { e.preventDefault(); api('POST', 'accounts', { agent, label, billing }).then(() => setLabel(''), fail); }}>
        <h2>เพิ่มบัญชี</h2>
        <div className="grid">
          <Field label="CLI"><select value={agent} onChange={(e) => setAgent(e.target.value as Agent)}><option value="claude">Claude Code</option><option value="codex">Codex</option></select></Field>
          <Field label="ชื่อที่จำง่าย"><input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="งาน" /></Field>
          <Field label="จ่ายแบบ"><select value={billing} onChange={(e) => setBilling(e.target.value as Account['billing'])}><option value="subscription">Subscription</option><option value="api">API ตามที่ใช้ (เปิดรีโมตไม่ได้)</option></select></Field>
        </div>
        <button disabled={!label.trim()}>เพิ่มบัญชี</button>
      </form>
      <section className="entry">
        <h2>บัญชีของผู้ช่วย</h2>
        <p className="muted">เมื่อ session ฝั่งหนึ่งเรียกอีกฝั่ง ผู้ช่วยจะใช้โควตาของบัญชีนี้</p>
        <div className="two">
          {(['claude', 'codex'] as Agent[]).map((g) => <Field key={g} label={`${agentName(g)} ที่มาช่วย`}><select value={s.accounts[g] ?? g} onChange={(e) => save({ accounts: { ...s.accounts, [g]: e.target.value } })}>{state.accounts.filter((a) => a.agent === g).map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select></Field>)}
        </div>
        {state.mac && <label className="check"><input type="checkbox" checked={s.keepAwake} onChange={(e) => save({ keepAwake: e.target.checked })} />ไม่ให้ Mac หลับเองระหว่างเปิดรีโมต (ปิดฝาแล้วยังหลับอยู่)</label>}
      </section>
    </main>
  );
}

function AccountRow({ account: a, s, check }: { account: Account; s: AccountStatus | undefined; check: () => Promise<unknown> }) {
  const { state, fail, toast } = useApp();
  const [command, setCommand] = useState('');
  const [code, setCode] = useState('');
  const poll = useCallback(check, []);
  useEffect(() => { if (!command || s?.loggedIn) return; const t = setInterval(poll, 3000); return () => clearInterval(t); }, [command, s?.loggedIn, poll]);
  const remote = a.agent === 'codex' ? state.remotes.find((r) => r.agent === 'codex' && r.account === a.id) : undefined;
  return (
    <section className={`entry account b-${a.agent}`}>
      <div className="row grow">
        <h2>{a.label}</h2>
        <span className={`status s-${!s ? 'stopped' : s.loggedIn ? 'merged' : 'waiting'}`}>{!s ? 'กำลังเช็ก' : s.loggedIn ? 'ล็อกอินแล้ว' : s.installed ? 'ยังไม่ได้ล็อกอิน' : 'ยังไม่ได้ติดตั้ง CLI'}</span>
        {s && <span className={`status s-${s.bridge ? 'merged' : 'stopped'}`}>{s.bridge ? 'ติดสะพานแล้ว' : 'ยังไม่ติดสะพาน'}</span>}
        {remote && <span className={`status s-${{ on: 'merged', you: 'waiting', starting: 'running', retrying: 'failed' }[remote.state]}`}>รีโมต{REMOTE[remote.state]}</span>}
      </div>
      <p className="muted">{agentName(a.agent)}{a.billing === 'api' && ' แบบ API'}{s?.detail && `, ${s.detail}`}</p>
      {remote && remote.state !== 'starting' && remote.detail && <p className={remote.state === 'on' ? 'hint' : 'queued pre'}>{remote.detail}</p>}
      <div className="row">
        {s?.installed && !s.loggedIn && <Action className="primary" run={async () => { try { const r = await api<{ opened: boolean; command: string }>('POST', `accounts/${a.id}/login`, {}); setCommand(r.command); toast(r.opened ? 'เปิดหน้าต่าง terminal ให้ล็อกอินแล้ว' : 'เปิด terminal ให้ไม่ได้ คัดลอกคำสั่งไปรันเอง'); } catch (e) { fail(e); } }}>ล็อกอิน</Action>}
        {s?.installed && <Action {...(s.loggedIn && !s.bridge ? { className: 'primary' } : {})} run={() => api('PUT', `accounts/${a.id}/bridge`, { on: !s.bridge }).then(() => { toast(s.bridge ? 'ถอดสะพานแล้ว' : 'ติดสะพานแล้ว session ที่เปิดอยู่ต้องเปิดใหม่ถึงจะเห็น'); return check(); }, fail)}>{s.bridge ? 'ถอดสะพาน' : 'ติดสะพาน'}</Action>}
        {a.agent === 'codex' && s?.loggedIn && !remote && a.billing === 'subscription' && <Action run={() => api('PUT', 'remotes', { agent: 'codex', account: a.id }).catch(fail)}>เปิดรีโมต Codex</Action>}
        {remote?.state === 'on' && <Action run={() => api<{ code: string }>('POST', `accounts/${a.id}/pair`, {}).then((r) => setCode(r.code), fail)}>จับคู่มือถือ</Action>}
        {remote && (remote.state === 'you' || remote.state === 'retrying') && <Action run={() => api('POST', 'remotes/retry', { key: remote.key }).catch(fail)}>ลองใหม่</Action>}
        {remote && <Action run={() => api('DELETE', 'remotes', { key: remote.key }).catch(fail)}>ปิดรีโมต</Action>}
        <Action run={check}>เช็กสถานะ</Action>
        {a.dir && <Action run={() => api('DELETE', `accounts/${a.id}`, {}).then(() => toast('เอาออกจากรายการแล้ว โฟลเดอร์ล็อกอินยังอยู่'), fail)}>เอาออกจากรายการ</Action>}
      </div>
      {code && <p className="code">ในแอพ ChatGPT เปิดหน้า Remote แล้วใส่รหัสนี้ <b>{code}</b> รหัสใช้ได้ไม่นาน และให้สิทธิ์สั่ง Codex บนเครื่องนี้ อย่าส่งต่อ</p>}
      {command && !s?.loggedIn && <p className="hint">ถ้าไม่มีหน้าต่างขึ้นมา รันคำสั่งนี้ใน terminal: <code>{command}</code></p>}
    </section>
  );
}
