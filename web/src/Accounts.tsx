import { useEffect, useRef, useState } from 'react';
import type { Account, AccountStatus, Agent, Billing, Local, What } from './types.ts';
import { api, useApp } from './api.ts';
import { Action, Field, isFull } from './bits.tsx';
import { LimitList } from './Limits.tsx';
import { ErrandBox, startErrand } from './Errand.tsx';
import { agentName } from './LineMap.tsx';
import { LocalPick, NEW, complete } from './LocalPick.tsx';
import { Assistants } from './Assistants.tsx';
import { REMOTE } from './Connections.tsx';
import { tr } from './tr.ts';

const AGY = tr('You can open sessions and call it as a helper. As a helper it can only run the project\'s test command', 'เปิด session และเรียกมาเป็นผู้ช่วยได้ เมื่อเป็นผู้ช่วยจะรันได้แค่คำสั่งเทสต์ของโปรเจกต์');

/** With the bridge on every account, any session of any account can call helpers and write to the others. */
function Unbridged({ statuses, check }: { statuses: Record<string, AccountStatus>; check: (id: string) => Promise<unknown> }) {
  const { state, fail, toast } = useApp(), left = state.accounts.filter((a) => isFull(a) && statuses[a.id]?.loggedIn && !statuses[a.id]!.bridge);
  if (!left.length || state.accounts.filter(isFull).length < 2) return null;
  const all = async () => { try { for (const a of left) await api('PUT', `accounts/${a.id}/bridge`, { on: true }); toast(tr('All bridges are in. Sessions opened from now on can use them', 'ติดสะพานครบแล้ว session ที่เปิดใหม่จะใช้ได้เลย')); } catch (e) { fail(e); } finally { for (const a of left) await check(a.id); } };
  return <div className="notice"><p><b>{left.map((a) => a.label).join(', ')}{tr(' cannot call other sessions yet', ' ยังเรียกหา session อื่นไม่ได้')}</b><small>{tr('With the bridge, sessions of every account can message each other and call helpers on other accounts, from any app', 'ติดสะพานแล้ว session ของทุกบัญชีจะส่งข้อความหากัน และเรียกผู้ช่วยจากบัญชีอื่นได้ จากแอพไหนก็ได้')}</small></p><Action className="primary" run={all}>{tr('Install all bridges', 'ติดสะพานทุกบัญชี')}</Action></div>;
}
export function Accounts({ statuses, check }: { statuses: Record<string, AccountStatus>; check: (id: string) => Promise<AccountStatus | undefined> }) {
  const { state, fail } = useApp();
  const [agent, setAgent] = useState<Agent>('claude');
  const [label, setLabel] = useState('');
  const agy = state.accounts.some((a) => a.agent === 'agy');
  const [billing, setBilling] = useState<Account['billing']>('subscription'), [local, setLocal] = useState(NEW);
  const s = state.settings;
  const save = (more: Partial<typeof s>) => api('PUT', 'settings', { ...s, ...more }).catch(fail);
  return (
    <main className="page">
      <h1>{tr('Accounts', 'บัญชี')}</h1>
      <p className="muted">{tr('Each account has a folder of its own. You sign in through the real CLI. Interline keeps no keys or tokens in its files, and does not switch accounts by itself when a quota runs out', 'แต่ละบัญชีมีโฟลเดอร์ของตัวเอง ล็อกอินทำผ่าน CLI ตัวจริง Interline ไม่เขียน key หรือ token ลงไฟล์ และไม่สลับบัญชีเองเมื่อโควตาหมด')}</p>
      <Unbridged statuses={statuses} check={check} />
      {state.accounts.filter((a) => a.agent !== 'assistant').map((a) => <AccountRow key={a.id} account={a} s={statuses[a.id]} check={() => check(a.id)} />)}
      <form className="entry" onSubmit={(e) => { e.preventDefault(); api('POST', 'accounts', { agent, label, billing, ...(billing === 'local' ? { local } : {}) }).then(() => { setLabel(''); setAgent('claude'); setBilling('subscription'); setLocal(NEW); }, fail); }}>
        <h2>{tr('Add an account', 'เพิ่มบัญชี')}</h2>
        <div className="grid">
          <Field label="CLI"><select value={agent} onChange={(e) => { setAgent(e.target.value as Agent); setBilling('subscription'); }}><option value="claude">Claude Code</option><option value="codex">Codex</option>{!agy && <option value="agy">Antigravity (AGY)</option>}</select></Field>
          <Field label={tr('A name you will remember', 'ชื่อที่จำง่าย')}><input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={agent === 'agy' ? tr('AGY on this Mac', 'AGY ในเครื่อง') : tr('Work', 'งาน')} /></Field>
          {agent !== 'agy' && <Field label={tr('How to sign in', 'วิธีล็อกอิน')}><select value={billing} onChange={(e) => setBilling(e.target.value as Billing)}><option value="subscription">Subscription</option>{agent === 'claude' && <option value="token">OAuth token</option>}<option value="api">API key</option><option value="local">{tr('Local model', 'โมเดลในเครื่อง')}</option></select></Field>}
        </div>
        {billing === 'local' && <><p className="hint">{agentName(agent)}{tr(' still does the work, but asks a model on your own server, such as Ollama or LM Studio. It uses no plan quota and needs no sign-in. This account has its own settings folder, so it starts without the skills and plugins of your other accounts', ' ยังเป็นตัวทำงาน แต่ถามโมเดลใน server ของคุณแทน เช่น Ollama หรือ LM Studio ไม่ใช้โควตาแผนและไม่ต้องล็อกอิน บัญชีนี้มีโฟลเดอร์ตั้งค่าของตัวเอง จึงเริ่มโดยไม่มี skill กับ plugin ของบัญชีอื่น')}</p><LocalPick value={local} onChange={setLocal} /></>}
        {agent === 'agy' && <p className="hint">{AGY}{tr(' uses the Google sign-in that agy keeps on this computer, so there can be only one account', ' ใช้ล็อกอิน Google ที่ agy จำไว้ในเครื่องนี้ จึงมีได้บัญชีเดียว')}</p>}
        <button disabled={!label.trim() || (billing === 'local' && !complete(local))}>{tr('Add account', 'เพิ่มบัญชี')}</button>
      </form>
      <Assistants statuses={statuses} check={check} />
      <section className="entry">
        <h2>{tr('Helper accounts', 'บัญชีของผู้ช่วย')}</h2>
        <p className="muted">{tr('When a session calls the other side for help, the helper uses the quota of this account', 'เมื่อ session ฝั่งหนึ่งเรียกอีกฝั่ง ผู้ช่วยจะใช้โควตาของบัญชีนี้')}</p>
        <div className="two">
          {(['claude', 'codex'] as Agent[]).map((g) => <Field key={g} label={tr(`${agentName(g)} as a helper`, `${agentName(g)} ที่มาช่วย`)}><select value={s.accounts[g] ?? g} onChange={(e) => save({ accounts: { ...s.accounts, [g]: e.target.value } })}>{state.accounts.filter((a) => a.agent === g).map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select></Field>)}
        </div>
        {state.mac && <label className="check"><input type="checkbox" checked={s.keepAwake} onChange={(e) => save({ keepAwake: e.target.checked })} />{tr('Keep the Mac awake while a remote is open (it still sleeps with the lid closed)', 'ไม่ให้ Mac หลับเองระหว่างเปิดรีโมต (ปิดฝาแล้วยังหลับอยู่)')}</label>}
      </section>
    </main>
  );
}

function AccountRow({ account: a, s, check }: { account: Account; s: AccountStatus | undefined; check: () => Promise<AccountStatus | undefined> }) {
  const { state, fail, toast } = useApp();
  const what: What = { what: 'login', account: a.id };
  const [code, setCode] = useState(''), [other, setOther] = useState(false);
  // Who it was before, to tell when a new sign-in ends at the same account.
  const before = useRef('');
  const signing = state.errands.some((e) => e.what === 'login' && e.account === a.id), cli = a.agent === 'claude' ? 'claude' : 'codex';
  useEffect(() => { if (signing) before.current = s?.loggedIn ? s.detail : ''; }, [signing]);
  const remote = a.agent === 'codex' ? state.remotes.find((r) => r.agent === 'codex' && r.account === a.id) : undefined;
  return (
    <section className={`entry account b-${a.agent}`}>
      <div className="row grow">
        <h2>{a.label}</h2>
        <span className={`status s-${!s ? 'stopped' : s.loggedIn ? 'merged' : 'waiting'}`}>{!s ? tr('Checking', 'กำลังเช็ก') : s.loggedIn ? (a.local ? tr('Ready', 'พร้อมใช้') : tr('Signed in', 'ล็อกอินแล้ว')) : s.problem ? tr('Not working', 'ยังใช้ไม่ได้') : s.installed ? tr('Not signed in', 'ยังไม่ได้ล็อกอิน') : tr('CLI not installed', 'ยังไม่ได้ติดตั้ง CLI')}</span>
        {s && isFull(a) && <span className={`status s-${s.bridge ? 'merged' : 'stopped'}`}>{s.bridge ? tr('Bridge installed', 'ติดสะพานแล้ว') : tr('No bridge', 'ยังไม่ติดสะพาน')}</span>}
        {remote && <span className={`status s-${{ on: 'merged', you: 'waiting', starting: 'running', retrying: 'failed' }[remote.state]}`}>{tr('Remote ', 'รีโมต')}{REMOTE[remote.state]}</span>}
      </div>
      <p className="muted">{isFull(a) ? agentName(a.agent) : 'Antigravity'}{a.agent === 'codex' && a.billing === 'api' && tr(' with an API key', ' แบบ API key')}{s?.detail && `, ${s.detail}`}</p>
      {!isFull(a) && <p className="hint">{AGY}</p>}
      {s?.loggedIn && isFull(a) && !a.dir && a.billing === 'subscription' && <p className="hint">{tr('The same sign-in as ', 'ล็อกอินเดียวกับคำสั่ง ')}<code>{cli}</code>{tr(' in the terminal (', ' ใน terminal (')}<code>{s.home.replace(state.userHome, '~')}</code>){a.agent === 'claude' && tr('. The Claude app and claude.ai have their own', ' แยกจากล็อกอินของแอพ Claude และเว็บ claude.ai')}</p>}
      {s && !s.installed && !isFull(a) && <p className="queued">{tr('Install agy first, then press Check status ', 'ติดตั้ง agy ก่อน แล้วกดเช็กสถานะ ')}<a className="button" href="https://antigravity.google/docs/cli/install" target="_blank" rel="noreferrer">{tr('How to install', 'วิธีติดตั้ง')}</a></p>}
      {s?.loggedIn && <LimitList r={state.limits[a.id]} />}
      {a.local ? <Server a={a} now={a.local} check={check} /> : a.agent === 'claude' && <Auth a={a} s={s} check={check} />}
      {s?.problem && <p className="queued pre">{s.problem}</p>}
      {remote && remote.state !== 'starting' && remote.detail && <p className={remote.state === 'on' ? 'hint' : 'queued pre'}>{remote.detail}</p>}
      <div className="row">
        {s?.old && <Action className="primary" run={() => api('POST', `accounts/${a.id}/update`, {}).then(async () => { for (const e of state.errands) if (e.what === 'login' && e.account === a.id) await api('DELETE', `errands/${e.id}`, {}); await check(); toast(tr('agy is up to date. You can sign in now', 'อัปเดต agy แล้ว ล็อกอินต่อได้เลย')); }).catch(fail)}>{tr('Update agy', 'อัปเดต agy')}</Action>}
        {s?.installed && !a.local && !signing && (!s.loggedIn || remote?.need === 'account') && (a.agent === 'codex' || a.billing === 'subscription' && !s.problem || a.billing === 'api' && a.dir) && <Action className="primary" run={() => startErrand(what).catch(fail)}>{a.agent === 'claude' && a.billing === 'api' ? tr('Sign in through Console instead', 'ล็อกอินผ่าน Console แทน') : s.loggedIn ? tr('Sign in again', 'ล็อกอินใหม่') : tr('Sign in', 'ล็อกอิน')}</Action>}
        {s?.loggedIn && !s.problem && isFull(a) && a.billing === 'subscription' && !signing && remote?.need !== 'account' && <button type="button" aria-expanded={other} onClick={() => setOther(!other)}>{tr('Switch account', 'เปลี่ยนบัญชี')}</button>}
        {s?.installed && isFull(a) && <Action {...(s.loggedIn && !s.bridge ? { className: 'primary' } : {})} run={() => api('PUT', `accounts/${a.id}/bridge`, { on: !s.bridge }).then(() => { toast(s.bridge ? tr('Bridge removed', 'ถอดสะพานแล้ว') : tr('Bridge installed. Sessions that are open have to be opened again to see it', 'ติดสะพานแล้ว session ที่เปิดอยู่ต้องเปิดใหม่ถึงจะเห็น')); return check(); }, fail)}>{s.bridge ? tr('Remove bridge', 'ถอดสะพาน') : tr('Install bridge', 'ติดสะพาน')}</Action>}
        {s?.hook && <Action title={tr('It lets messages into the work of sessions in the ChatGPT app and in editors', 'ใช้แทรกข้อความระหว่างทำงานใน session ที่เปิดในแอพ ChatGPT และ editor')} run={() => api('PUT', `accounts/${a.id}/hook`, { on: false }).then(() => { toast(tr('Hook removed', 'ถอด hook แล้ว')); return check(); }, fail)}>{tr('Remove hook', 'ถอด hook')}</Action>}
        {a.agent === 'codex' && s?.loggedIn && !remote && a.billing === 'subscription' && <Action run={() => api('PUT', 'remotes', { agent: 'codex', account: a.id }).catch(fail)}>{tr('Open Codex remote', 'เปิดรีโมต Codex')}</Action>}
        {remote?.state === 'on' && <Action run={() => api<{ code: string }>('POST', `accounts/${a.id}/pair`, {}).then((r) => setCode(r.code), fail)}>{tr('Pair a phone', 'จับคู่มือถือ')}</Action>}
        {remote && (remote.state === 'you' || remote.state === 'retrying') && <Action run={() => api('POST', 'remotes/retry', { key: remote.key }).catch(fail)}>{tr('Try again', 'ลองใหม่')}</Action>}
        {remote && <Action run={() => api('DELETE', 'remotes', { key: remote.key }).catch(fail)}>{tr('Close remote', 'ปิดรีโมต')}</Action>}
        <Action run={() => Promise.all([check(), a.billing !== 'api' && !a.local && s?.loggedIn ? api('POST', `accounts/${a.id}/limits`, {}).catch(fail) : null])}>{tr('Check status', 'เช็กสถานะ')}{a.billing !== 'api' && !a.local && s?.loggedIn && tr(' and quota', 'และโควตา')}</Action>
        {(a.dir || !isFull(a)) && <Action run={() => api('DELETE', `accounts/${a.id}`, {}).then(() => toast(isFull(a) ? tr('Removed from the list. Its sign-in folder is still there', 'เอาออกจากรายการแล้ว โฟลเดอร์ล็อกอินยังอยู่') : tr('Removed from the list. The sign-in in agy is still there', 'เอาออกจากรายการแล้ว ล็อกอินใน agy ยังอยู่')), fail)}>{tr('Remove from the list', 'เอาออกจากรายการ')}</Action>}
      </div>
      {other && !signing && s?.loggedIn && <Other a={a} cli={cli} close={() => setOther(false)} />}
      {code && <p className="code">{tr('In the ChatGPT app, open Remote and enter this code: ', 'ในแอพ ChatGPT เปิดหน้า Remote แล้วใส่รหัสนี้ ')}<b>{code}</b>{tr('. It works only for a short time and lets its holder run Codex on this computer, so do not pass it on', ' รหัสใช้ได้ไม่นาน และให้สิทธิ์สั่ง Codex บนเครื่องนี้ อย่าส่งต่อ')}</p>}
      {!s?.old && <ErrandBox what={what} claude={a.agent === 'claude'} onDone={async () => { const now = await check(); if (now?.loggedIn && now.detail && now.detail === before.current) fail(new Error(tr(`${a.label} is still ${now.detail}. The browser picked the same account. Switch accounts on the website first, then press Switch account again`, `${a.label} ยังเป็น ${now.detail} เบราว์เซอร์เลือกบัญชีเดิมให้ สลับบัญชีในเว็บก่อน แล้วกดเปลี่ยนบัญชีอีกครั้ง`))); else toast(tr(`${a.label} is signed in`, `ล็อกอิน ${a.label} แล้ว`)); }} terminal={() => api('POST', `accounts/${a.id}/login`, {})} />}
    </section>
  );
}

/** Two ways to another login: beside this one, or in its place. */
function Other({ a, cli, close }: { a: Account; cli: string; close: () => void }) {
  const { fail, toast } = useApp(), [label, setLabel] = useState(tr(`${a.agent === 'claude' ? 'Claude' : 'Codex'} personal`, `${a.agent === 'claude' ? 'Claude' : 'Codex'} ส่วนตัว`));
  const beside = () => api<Account>('POST', 'accounts', { agent: a.agent, label, billing: 'subscription' }).then(async (n) => { close(); toast(tr(`${n.label} added. Sign in to it next`, `เพิ่ม ${n.label} แล้ว ล็อกอินต่อได้ที่บัญชีนั้น`)); await startErrand({ what: 'login', account: n.id }); }).catch(fail);
  return (
    <div className="other">
      <form onSubmit={(e) => { e.preventDefault(); void beside(); }}>
        <p><b>{tr('Use both accounts', 'ใช้ทั้งสองบัญชี')}</b>{tr(' Keep this one and add another. You pick which session uses which', ' เก็บบัญชีนี้ไว้แล้วเพิ่มอีกบัญชี เลือกได้ว่า session ไหนใช้บัญชีไหน')}</p>
        <div className="row bottom"><Field label={tr('A name you will remember', 'ชื่อที่จำง่าย')}><input value={label} onChange={(e) => setLabel(e.target.value)} /></Field><button className="primary" disabled={!label.trim()}>{tr('Add and sign in', 'เพิ่มและล็อกอิน')}</button></div>
      </form>
      <p><b>{tr('Switch this account', 'เปลี่ยนบัญชีนี้ไปเลย')}</b> {a.dir ? tr('Sessions that use this account', 'session ที่ใช้บัญชีนี้') : <>{tr('The ', 'คำสั่ง ')}<code>{cli}</code>{tr(' command in the terminal, and sessions that use this account,', ' ใน terminal และ session ที่ใช้บัญชีนี้')}</>}{tr(' will change too', ' จะเปลี่ยนตามด้วย')}</p>
      <div className="row"><Action run={() => startErrand({ what: 'login', account: a.id }).then(close, fail)}>{tr('Sign in to another account instead', 'ล็อกอินบัญชีอื่นแทน')}</Action><Action className="quiet" run={async () => close()}>{tr('Cancel', 'ยกเลิก')}</Action></div>
    </div>
  );
}

/** The server and model behind an account, which can be changed. */
function Server({ a, now, check }: { a: Account; now: Local; check: () => Promise<unknown> }) {
  const { fail, toast } = useApp(), [local, setLocal] = useState<Local | null>(null);
  if (!local) return <p className="row"><Action run={async () => setLocal(now)}>{tr('Change server or model', 'เปลี่ยน server หรือโมเดล')}</Action></p>;
  return <form onSubmit={(e) => { e.preventDefault(); api('PUT', `accounts/${a.id}/local`, local).then(() => { setLocal(null); toast(tr('Saved. Open sessions use it from the next message', 'บันทึกแล้ว session ที่เปิดอยู่จะใช้ค่าใหม่ตั้งแต่ข้อความถัดไป')); return check(); }).catch(fail); }}><LocalPick value={local} onChange={setLocal} /><div className="row"><button className="primary" disabled={!complete(local)}>{tr('Save', 'บันทึก')}</button><button type="button" onClick={() => setLocal(null)}>{tr('Cancel', 'ยกเลิก')}</button></div></form>;
}

const WAYS: { id: Billing; name: string; say: string; var?: string }[] = [
  { id: 'subscription', name: 'Subscription', say: tr('Sign in with a claude.ai account. Uses the plan quota, and can open a remote', 'ล็อกอินด้วยบัญชี claude.ai ใช้โควตาแพ็กเกจ เปิดรีโมตได้') },
  { id: 'token', name: 'OAuth token', say: tr('From claude setup-token. Uses the plan quota, but cannot open a remote', 'จาก claude setup-token ใช้โควตาแพ็กเกจ เปิดรีโมตไม่ได้'), var: 'CLAUDE_CODE_OAUTH_TOKEN' },
  { id: 'api', name: 'API key', say: tr('From Claude Console. Billed by use, and cannot open a remote', 'จาก Claude Console คิดเงินตามที่ใช้ เปิดรีโมตไม่ได้'), var: 'ANTHROPIC_API_KEY' },
];
/** How Claude signs in. The page only ever learns the name of a variable, never what is in it. */
function Auth({ a, s, check }: { a: Account; s: AccountStatus | undefined; check: () => Promise<unknown> }) {
  const { fail } = useApp();
  const [busy, setBusy] = useState(false);
  const way = WAYS.find((w) => w.id === a.billing)!;
  const now = a.var ?? way.var ?? '';
  const [name, setName] = useState(now);
  useEffect(() => setName(now), [now]);
  const save = async (billing: Billing, v?: string) => {
    setBusy(true);
    try { await api('PUT', `accounts/${a.id}`, { billing, var: v ?? null }); await check(); } catch (e) { fail(e); setName(now); } finally { setBusy(false); }
  };
  return (
    <fieldset className="choices" disabled={busy}>
      <legend className="label">{tr('How to sign in, for the sessions, helpers and remotes that Interline opens', 'วิธีล็อกอิน ใช้กับ session ผู้ช่วย และรีโมตที่ Interline เปิดให้')}</legend>
      {WAYS.map((w) => <label key={w.id}><input type="radio" name={`auth-${a.id}`} checked={a.billing === w.id} onChange={() => save(w.id)} /><span><b>{w.name}</b><small>{w.say}</small></span></label>)}
      {way.var && (
        <form className="from" onSubmit={(e) => { e.preventDefault(); void save(a.billing, name); }}>
          <Field label={tr('Read from a shell variable', 'อ่านจากตัวแปรใน shell')} hint={s?.keyFound ? tr('Found in your shell', 'เจอค่าใน shell แล้ว') : s?.keyFound === false ? tr('Not found in your shell', 'ยังไม่เจอค่าใน shell') : tr('Checking', 'กำลังเช็ก')}><input className="mono" value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} autoComplete="off" /></Field>
          {name.trim() !== now && <button>{tr('Use this variable', 'ใช้ตัวแปรนี้')}</button>}
        </form>
      )}
    </fieldset>
  );
}
