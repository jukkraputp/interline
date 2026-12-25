import { Ellipsis, Plus } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { Account, Connector, KitEntry, Plugin, Shop } from './types.ts';
import { api, useApp } from './api.ts';
import { isFull, Action, Field, Popover, cliName } from './bits.tsx';
import { ErrandBox, startErrand } from './Errand.tsx';
import { qty, tr } from './tr.ts';

type Files = 'skills' | 'agents';
const WORD: Record<Files, string> = { skills: 'Skill', agents: 'Agent' };
const NEXT = tr('Applies to sessions opened from now on', 'มีผลกับ session ที่เปิดใหม่');

/** The account these pages show stays the same from tab to tab, and until next time. */
let last = '';
try { last = localStorage.getItem('kit-account') ?? ''; } catch { /* the page works without it */ }
function useAccount(): [Account | undefined, (id: string) => void] {
  const accounts = useApp().state.accounts.filter(isFull);
  const [id, set] = useState(last);
  return [accounts.find((a) => a.id === id) ?? accounts[0], (x) => { last = x; set(x); try { localStorage.setItem('kit-account', x); } catch { /* same */ } }];
}
function AccountPicker({ value, onPick }: { value: Account; onPick: (id: string) => void }) {
  const accounts = useApp().state.accounts.filter(isFull);
  if (accounts.length > 4) return <Field label={tr('Account', 'บัญชี')}><select value={value.id} onChange={(e) => onPick(e.target.value)}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.label} ({cliName(a.agent)})</option>)}</select></Field>;
  return <div className="pair wrap" role="radiogroup" aria-label={tr('Account', 'บัญชี')}>{accounts.map((a) => <label key={a.id}><input type="radio" name="kit-account" checked={a.id === value.id} onChange={() => onPick(a.id)} /><i className={`bead c-${a.agent}`} />{a.label}</label>)}</div>;
}
/** What the CLI answers for one account. An answer that comes after another account was picked is dropped. */
function useKit<T>(path: string): { data: T | null; error: string; reload: () => Promise<void>; set: (v: T) => void } {
  const [got, setGot] = useState<{ path: string; data: T | null; error: string }>({ path, data: null, error: '' });
  const reload = useCallback(() => api<T>('GET', path).then((data) => setGot({ path, data, error: '' }), (e: Error) => setGot({ path, data: null, error: e.message })), [path]);
  useEffect(() => { let on = true; setGot({ path, data: null, error: '' }); api<T>('GET', path).then((data) => on && setGot({ path, data, error: '' }), (e: Error) => on && setGot({ path, data: null, error: e.message })); return () => { on = false; }; }, [path]);
  const now = got.path === path;
  return { data: now ? got.data : null, error: now ? got.error : '', reload, set: (data) => setGot({ path, data, error: '' }) };
}
const Loading = ({ error, again }: { error: string; again: () => Promise<void> }) => error ? <div className="alert" role="alert"><p>{error}</p><Action run={again}>{tr('Try again', 'ลองใหม่')}</Action></div> : <p className="empty" role="status">{tr('Asking the CLI', 'กำลังถาม CLI')}</p>;

function Switch({ on, name, run }: { on: boolean; name: string; run: (on: boolean) => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  return <label className="switch"><input type="checkbox" role="switch" aria-label={name} checked={on} disabled={busy} onChange={async (e) => { setBusy(true); try { await run(e.target.checked); } finally { setBusy(false); } }} /><span aria-hidden="true">{on ? tr('On', 'เปิด') : tr('Off', 'ปิด')}</span></label>;
}
/** The things done less often. What cannot be taken back asks once more, in the same place. */
function More({ name, children }: { name: string; children: (close: () => void) => ReactNode }) {
  return <Popover label={tr(`${name}: more`, `${name}: เพิ่มเติม`)} title={tr('More', 'เพิ่มเติม')} end button={<><Ellipsis aria-hidden="true" /><span className="sr">{name}{tr(': more', ': เพิ่มเติม')}</span></>}>{(close) => <section>{children(close)}</section>}</Popover>;
}
function Remove({ label, warn, run }: { label: string; warn: string; run: () => Promise<unknown> }) {
  const [sure, setSure] = useState(false);
  return sure ? <><small>{warn}</small><div className="row"><Action className="danger" run={run}>{tr(label, `${label}เลย`)}</Action><button type="button" onClick={() => setSure(false)}>{tr('Cancel', `ไม่${label}`)}</button></div></> : <button type="button" className="quiet item" onClick={() => setSure(true)}>{label}</button>;
}
const short = (p: string, home: string) => (p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p);
/** A long list gets a box to look through it. */
const seek = <T,>(all: T[], q: string, of: (x: T) => string) => { const w = q.trim().toLowerCase().split(/\s+/); return q.trim() ? all.filter((x) => { const t = of(x).toLowerCase(); return w.every((y) => t.includes(y)); }) : all; };

export function KitFiles({ kind, id }: { kind: Files; id: string }) {
  if (id) { const cut = id.indexOf(':'); return <Editor key={id} kind={kind} account={id.slice(0, cut)} path={id.slice(cut + 1)} />; }
  return <FileList kind={kind} />;
}
function FileList({ kind }: { kind: Files }) {
  const { state, fail, toast } = useApp();
  const [account, pick] = useAccount();
  const at = `accounts/${account?.id}/kit/${kind}`;
  const { data, error, reload } = useKit<KitEntry[]>(at);
  const [q, setQ] = useState('');
  if (!account) return <main className="page"><h1>{WORD[kind]}</h1><p className="empty">{tr('No account yet. ', 'ยังไม่มีบัญชี ')}<a href="#/accounts">{tr('Add an account', 'เพิ่มบัญชี')}</a></p></main>;
  const word = kind === 'skills' ? 'skill' : 'agent', shown = seek(data ?? [], q, (e) => `${e.name} ${e.about} ${e.plugin ?? ''}`);
  const others = state.accounts.filter((a) => isFull(a) && a.id !== account.id && (kind === 'skills' || a.agent === account.agent));
  const groups = [['own', tr('Of this account', 'ของบัญชีนี้')], ['shared', tr('Shared by every Codex account', 'ใช้ร่วมกันทุกบัญชี Codex')], ['plugin', tr('From plugins', 'จากปลั๊กอิน')], ['cli', tr(`Included with ${cliName(account.agent)}`, `มากับ ${cliName(account.agent)}`)]] as const;
  const row = (e: KitEntry) => (
    <li key={e.path} className="place">
      <span className="what"><b><a href={`#/${kind}/${encodeURIComponent(`${account.id}:${e.path}`)}`}>{e.name}</a></b><small className="clamp">{e.about}</small>{e.plugin && <small>{tr('Plugin ', 'ปลั๊กอิน ')}{e.plugin}</small>}{e.problem && <small className="bad">{e.problem}</small>}</span>
      {e.canSwitch ? <Switch on={e.on} name={tr(`Use ${e.name}`, `ใช้ ${e.name}`)} run={(on) => api('POST', `${at}/switch`, { path: e.path, on }).then(() => { toast(tr(`${e.name} is ${on ? 'on' : 'off'}. ${NEXT}`, `${on ? 'เปิด' : 'ปิด'} ${e.name} แล้ว ${NEXT}`)); return reload(); }, fail)} /> : !e.on && <span className="status s-stopped">{tr('Off', 'ปิดอยู่')}</span>}
      <More name={e.name}>{(close) => <>
        <a className="button quiet item" href={`#/${kind}/${encodeURIComponent(`${account.id}:${e.path}`)}`}>{e.from === 'own' || e.from === 'shared' ? tr('Edit', 'แก้ไข') : tr('View', 'ดูเนื้อหา')}</a>
        {!!others.length && <><h3>{tr('Copy to', 'คัดลอกไปที่')}</h3>{others.map((o) => <Action key={o.id} className="quiet item" run={() => api('POST', `${at}/copy`, { path: e.path, to: [o.id] }).then(() => { toast(tr(`${e.name} copied to ${o.label}. ${NEXT}`, `คัดลอก ${e.name} ไปที่ ${o.label} แล้ว ${NEXT}`)); close(); }, fail)}><i className={`bead c-${o.agent}`} />{o.label}</Action>)}</>}
        {(e.from === 'own' || e.from === 'shared') && <Remove label={tr('Delete', 'ลบ')} warn={tr(`${e.from === 'shared' ? 'Goes from every Codex account. ' : ''}The files move to ${short(state.home, state.userHome)}/backups`, `${e.from === 'shared' ? 'หายจากทุกบัญชี Codex ' : ''}ไฟล์ย้ายไปเก็บที่ ${short(state.home, state.userHome)}/backups`)} run={() => api('DELETE', at, { path: e.path }).then(() => { toast(tr(`${e.name} deleted`, `ลบ ${e.name} แล้ว`)); return reload(); }, fail)} />}
      </>}</More>
    </li>);
  return (
    <main className="page">
      <header className="runhead"><h1>{WORD[kind]}</h1><a className="button primary" href={`#/${kind}/${encodeURIComponent(`${account.id}:`)}`}><Plus aria-hidden="true" />{tr('New ', 'สร้าง ')}{word}</a></header>
      <AccountPicker value={account} onPick={pick} />
      <p className="muted">{kind === 'skills' ? tr('Ways of working that a session picks up by itself when they fit the job', 'วิธีทำงานที่ session หยิบมาใช้เองเมื่อตรงกับงาน') : tr('Helpers that a session can call inside the same CLI. To call the other side, use a role in a playbook', 'ผู้ช่วยที่ session เรียกได้ภายใน CLI เดียวกัน ถ้าอยากเรียกข้ามค่ายใช้บทบาทใน Playbook')}{tr('. This page shows only what works in every project. What belongs to one project is in that project\'s folder', ' หน้านี้แสดงเฉพาะที่ใช้ได้ทุกโปรเจกต์ ของเฉพาะโปรเจกต์อยู่ในโฟลเดอร์ของโปรเจกต์นั้น')}</p>
      {!data ? <Loading error={error} again={reload} /> : <>
        {data.length > 10 && <input type="search" aria-label={tr(`Search ${word}s`, `ค้นหา ${word}`)} placeholder={tr(`Search ${data.length} items`, `ค้นหาใน ${data.length} รายการ`)} value={q} onChange={(e) => setQ(e.target.value)} />}
        {!data.some((e) => e.from === 'own') && !q && <p className="empty">{tr('This account has no ', 'บัญชีนี้ยังไม่มี ')}{word}{tr('s of its own', ' ของตัวเอง')}</p>}
        {q && !shown.length && <p className="empty">{tr('No ', 'ไม่พบ ')}{word}{tr(' matches "', ' ที่ตรงกับ "')}{q}"</p>}
        {groups.map(([from, name]) => { const list = shown.filter((e) => e.from === from); if (!list.length) return null;
          return from === 'cli' && !q ? <details key={from} className="entry settings"><summary>{tr(`${name} (${list.length})`, `${name} ${list.length} รายการ`)}</summary><ul className="now">{list.map(row)}</ul></details>
            : <section key={from}><h2>{name}</h2><ul className="now">{list.map(row)}</ul></section>; })}
      </>}
    </main>
  );
}

const MD = (body: string) => `---\nname: \ndescription: \n---\n${body}\n`;
const template = (kind: Files, a: Account) => (kind === 'skills' ? MD(tr('Say which steps to take, and what not to do\n', 'บอกขั้นตอนที่ต้องทำ และสิ่งที่ห้ามทำ')) : a.agent === 'claude' ? tr('---\nname: \ndescription: \ntools: Read, Grep, Glob\n---\nSay what to look at, and what form to answer in\n', '---\nname: \ndescription: \ntools: Read, Grep, Glob\n---\nบอกว่าให้ดูอะไร และตอบกลับมาในรูปแบบไหน\n') : tr('name = ""\ndescription = ""\nsandbox_mode = "read-only"\ndeveloper_instructions = """\nSay what to look at, and what form to answer in\n"""\n', 'name = ""\ndescription = ""\nsandbox_mode = "read-only"\ndeveloper_instructions = """\nบอกว่าให้ดูอะไร และตอบกลับมาในรูปแบบไหน\n"""\n'));
/** The name is asked for once and written into the head of the file too. */
const named = (source: string, name: string) => source.replace(/^name: *$/m, `name: ${name}`).replace(/^name = ""$/m, `name = "${name}"`);
function Editor({ kind, account: id, path }: { kind: Files; account: string; path: string }) {
  const { state, fail, toast } = useApp();
  const account = state.accounts.find((a) => a.id === id), at = `accounts/${id}/kit/${kind}`;
  const [open, setOpen] = useState<{ entry: KitEntry; source: string; files: string[] } | null>(null);
  const [name, setName] = useState('');
  const [source, setSource] = useState(() => (path || !account ? '' : template(kind, account)));
  const [error, setError] = useState('');
  useEffect(() => { if (path) api<{ entry: KitEntry; source: string; files: string[] }>('POST', `${at}/open`, { path }).then((r) => { setOpen(r); setSource(r.source); }, (e: Error) => setError(e.message)); }, [at, path]);
  const mine = !path || open?.entry.from === 'own' || open?.entry.from === 'shared', word = kind === 'skills' ? 'skill' : 'agent';
  const save = () => api<{ path: string }>('PUT', at, path ? { path, source } : { name, source: named(source, name) }).then((r) => {
    setError(''); toast(tr(`Saved. ${NEXT}`, `บันทึกแล้ว ${NEXT}`));
    if (path) setOpen((o) => o && { ...o, source }); else location.hash = `#/${kind}/${encodeURIComponent(`${id}:${r.path}`)}`;
  }, (e: Error) => setError(e.message));
  return (
    <main className="page">
      <p><a href={`#/${kind}`}>{tr('Back to ', 'กลับไปที่ ')}{WORD[kind]}</a></p>
      <header className="runhead"><h1>{path ? open?.entry.name ?? tr('Opening', 'กำลังเปิด') : tr(`New ${word} in ${account?.label ?? id}`, `${word} ใหม่ใน ${account?.label ?? id}`)}</h1>{mine && (!path || open) && <Action className="primary" disabled={path ? source === open?.source : !name.trim()} run={save}>{tr('Save', 'บันทึก')}</Action>}</header>
      {error && <p className="alert" role="alert">{error}</p>}
      {!path && <Field label={tr('Name', 'ชื่อ')} hint={tr('a-z 0-9 and -, such as release-notes', 'a-z 0-9 และ - เช่น release-notes')}><input className="mono" value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === 'skills' ? 'release-notes' : 'db-reader'} /></Field>}
      {path && open && <p className="muted path">{mine ? '' : tr(`Read only. From ${open.entry.plugin ? `the plugin ${open.entry.plugin}` : account ? cliName(account.agent) : 'the CLI'} `, `อ่านอย่างเดียว มาจาก${open.entry.plugin ? `ปลั๊กอิน ${open.entry.plugin}` : ` ${account ? cliName(account.agent) : 'CLI'}`} `)}<code>{short(path, state.userHome)}</code></p>}
      {(!path || open) && <Field label={tr('Content', 'เนื้อหา')} hint={tr('Sessions decide by the description when to call it, so say clearly what kind of job it is for', 'description คือสิ่งที่ session ใช้ตัดสินว่าจะเรียกเมื่อไหร่ เขียนให้ชัดว่าใช้กับงานแบบไหน')}><textarea className="mono source" spellCheck={false} readOnly={!mine} value={source} onChange={(e) => setSource(e.target.value)} /></Field>}
      {!!open?.files.length && <details className="settings"><summary>{tr('Other files in this folder: ', 'ไฟล์อื่นในโฟลเดอร์นี้ ')}{open.files.length}{tr('', ' ไฟล์')}</summary><ul className="mono">{open.files.map((f) => <li key={f}>{f}</li>)}</ul></details>}
    </main>
  );
}

const brings = (p: Plugin) => p.parts && [[p.parts.skills, 'skill'], [p.parts.agents, 'agent'], [p.parts.commands, tr('command', 'คำสั่ง')], [p.parts.connectors, 'connector']].filter(([n]) => n).map(([n, w]) => `${n} ${w}`).concat(p.parts.hooks ? [tr('hook that runs by itself', 'hook ที่รันเอง')] : []).join(', ');
export function Plugins() {
  const { fail, toast } = useApp();
  const [account, pick] = useAccount();
  const at = `accounts/${account?.id}/kit`;
  const { data, error, reload } = useKit<Shop>(`${at}/plugins`);
  const [q, setQ] = useState(''), [more, setMore] = useState(12), [asking, setAsking] = useState(''), [source, setSource] = useState('');
  useEffect(() => { setMore(12); setAsking(''); }, [account?.id, q]);
  if (!account) return <main className="page"><h1>Plugin</h1><p className="empty">{tr('No account yet. ', 'ยังไม่มีบัญชี ')}<a href="#/accounts">{tr('Add an account', 'เพิ่มบัญชี')}</a></p></main>;
  const act = (p: Plugin, what: string, said: string) => api('POST', `${at}/plugins`, { id: p.id, what }).then(() => { toast(`${said} ${NEXT}`); setAsking(''); return reload(); }, fail);
  const market = (id: string, what: string, said: string) => api('POST', `${at}/markets`, { id, what }).then(() => { toast(said); if (what === 'add') setSource(''); return reload(); }, fail);
  const have = data?.plugins.filter((p) => p.installed) ?? [], rest = seek(data?.plugins.filter((p) => !p.installed) ?? [], q, (p) => `${p.name} ${p.about} ${p.id}`);
  return (
    <main className="page">
      <h1>Plugin</h1>
      <AccountPicker value={account} onPick={pick} />
      <p className="muted">{tr('Sets of skills, agents, hooks and connectors. They are installed with the own command of ', 'ชุดที่รวม skill, agent, hook และ connector ไว้ด้วยกัน ติดตั้งผ่านคำสั่งของ ')}{cliName(account.agent)}{tr('', ' เอง')}</p>
      {!data ? <Loading error={error} again={reload} /> : <>
        {data.problems.map((p) => <p key={p} className="alert">{tr('Could not read this source: ', 'อ่านแหล่งนี้ไม่ได้ ')}{p}</p>)}
        <section><h2>{tr('Installed', 'ติดตั้งแล้ว')}</h2>
          {!have.length && <p className="empty">{tr('No plugins installed in this account', 'ยังไม่ได้ติดตั้งปลั๊กอินในบัญชีนี้')}</p>}
          <ul className="now">{have.map((p) => <li key={p.id} className="place">
            <span className="what"><b>{p.name} <em>{p.version}</em></b><small className="clamp">{p.about}</small><small>{brings(p) || tr('Nothing found inside', 'ไม่พบว่ามีอะไรข้างใน')}{tr(' from ', ' จาก ')}{p.id.split('@')[1]}</small></span>
            {p.project ? <span className="status s-stopped">{tr('Of one project', 'ของโปรเจกต์หนึ่ง')}</span> : <>
              <Switch on={p.on} name={tr(`Use ${p.name}`, `ใช้ ${p.name}`)} run={(on) => act(p, on ? 'on' : 'off', tr(`${p.name} is ${on ? 'on' : 'off'}`, `${on ? 'เปิด' : 'ปิด'} ${p.name} แล้ว`))} />
              <More name={p.name}>{(close) => <>
                <Action className="quiet item" run={() => act(p, 'update', tr(`${p.name} updated`, `อัปเดต ${p.name} แล้ว`)).then(close)}>{tr('Update', 'อัปเดต')}</Action>
                <Remove label={tr('Uninstall', 'ถอนออก')} warn={tr('What the plugin has stored may go too', 'ข้อมูลที่ปลั๊กอินเก็บไว้อาจหายไปด้วย')} run={() => act(p, 'remove', tr(`${p.name} uninstalled`, `ถอน ${p.name} แล้ว`))} />
              </>}</More></>}
          </li>)}</ul>
        </section>
        <section className="entry"><h2>{tr('Install more', 'ติดตั้งเพิ่ม')}</h2>
          <input type="search" aria-label={tr('Search plugins', 'ค้นหาปลั๊กอิน')} placeholder={tr('Search by name or what it does', 'ค้นหาจากชื่อหรือสิ่งที่ทำได้')} value={q} onChange={(e) => setQ(e.target.value)} />
          {!rest.length && <p className="empty">{q ? tr(`No plugin matches "${q}"`, `ไม่พบปลั๊กอินที่ตรงกับ "${q}"`) : tr('No plugins to install. Add a source below first', 'ไม่มีปลั๊กอินให้ติดตั้ง เพิ่มแหล่งด้านล่างก่อน')}</p>}
          <ul className="now">{rest.slice(0, more).map((p) => <li key={p.id}>
            <div className="place"><span className="what"><b>{p.name}</b><small className="clamp">{p.about}</small></span>{asking !== p.id && <button type="button" aria-label={tr(`Install ${p.name}`, `ติดตั้ง ${p.name}`)} onClick={() => setAsking(p.id)}>{tr('Install', 'ติดตั้ง')}</button>}</div>
            {asking === p.id && <div className="queued"><p>{tr('A plugin can run commands on this computer with your rights. Install it only if you trust where it comes from', 'ปลั๊กอินรันคำสั่งบนเครื่องนี้ได้ด้วยสิทธิ์ของคุณ ติดตั้งเมื่อเชื่อใจที่มาเท่านั้น')}<br />{tr('From ', 'จาก ')}{p.id.split('@')[1]} <code>{p.source}</code></p><span className="row"><Action className="primary" run={() => act(p, 'install', tr(`${p.name} installed`, `ติดตั้ง ${p.name} แล้ว`))}>{tr('Install ', 'ติดตั้ง ')}{p.name}</Action><button type="button" onClick={() => setAsking('')}>{tr('Do not install', 'ไม่ติดตั้ง')}</button></span></div>}
          </li>)}</ul>
          {rest.length > more && <button type="button" onClick={() => setMore(more + 24)}>{tr('Show more of ', 'แสดงเพิ่ม จากทั้งหมด ')}{rest.length}</button>}
        </section>
        <section className="entry"><h2>{tr('Plugin sources', 'แหล่งปลั๊กอิน')}</h2>
          <ul className="now">{data.markets.map((m) => <li key={m.name} className="place"><span className="what"><b>{m.name}</b><small>{m.source}</small></span>
            <Action className="quiet" run={() => market(m.name, 'update', tr(`The list of ${m.name} is up to date`, `อัปเดตรายการของ ${m.name} แล้ว`))}>{tr('Update list', 'อัปเดตรายการ')}</Action>
            {m.own && <More name={m.name}>{() => <Remove label={tr('Remove', 'เอาออก')} warn={tr('Plugins installed from this source may be uninstalled too', 'ปลั๊กอินที่ติดตั้งจากแหล่งนี้อาจถูกถอนไปด้วย')} run={() => market(m.name, 'remove', tr(`${m.name} removed`, `เอา ${m.name} ออกแล้ว`))} />}</More>}</li>)}</ul>
          <form className="row bottom" onSubmit={(e) => e.preventDefault()}><Field label={tr('Add a source', 'เพิ่มแหล่ง')}><input value={source} onChange={(e) => setSource(e.target.value)} placeholder={tr('owner/repo, a git URL or a folder', 'owner/repo, URL ของ git หรือโฟลเดอร์')} /></Field><Action disabled={!source.trim()} run={() => market(source, 'add', tr('Source added', 'เพิ่มแหล่งแล้ว'))}>{tr('Add source', 'เพิ่มแหล่ง')}</Action></form>
        </section>
      </>}
    </main>
  );
}

type Links = { connectors: Connector[]; missing: string[] };
const STATE: Record<NonNullable<Connector['state']>, [string, string]> = { ok: ['done', tr('Connected', 'ต่อได้')], auth: ['waiting', tr('Needs sign-in', 'ต้องล็อกอิน')], failed: ['failed', tr('Not connected', 'ต่อไม่ได้')], waiting: ['stopped', tr('No answer yet', 'ยังไม่ตอบ')] };
export function Connectors() {
  const { state, fail, toast } = useApp();
  const [account, pick] = useAccount();
  const at = `accounts/${account?.id}/kit/connectors`;
  const { data, error, reload, set } = useKit<Links>(at);
  const [adding, setAdding] = useState(false), [checked, setChecked] = useState('');
  if (!account) return <main className="page"><h1>Connector</h1><p className="empty">{tr('No account yet. ', 'ยังไม่มีบัญชี ')}<a href="#/accounts">{tr('Add an account', 'เพิ่มบัญชี')}</a></p></main>;
  const check = () => api<Links>('POST', `${at}/check`, {}).then((r) => { set(r); setChecked(account.id); }, fail);
  // Once checked, a change is followed by another look, so what is shown stays true.
  const after = () => (checked === account.id ? check() : reload());
  const login = (c: Connector) => startErrand({ what: 'connector', account: account.id, name: c.name }).catch(fail);
  const vendor = account.agent === 'claude' ? 'claude.ai' : 'ChatGPT';
  const groups = [['own', tr('Of this account', 'ของบัญชีนี้')], ['plugin', tr('From plugins', 'จากปลั๊กอิน')], ['vendor', tr(`From ${vendor}`, `จาก ${vendor}`)], ['bridge', tr('Interline\'s own', 'ของ Interline')]] as const;
  return (
    <main className="page">
      <header className="runhead"><h1>Connector</h1><span className="row"><Action disabled={!data} run={check}>{tr('Check connections', 'เช็กการเชื่อมต่อ')}</Action><button type="button" className="primary" aria-expanded={adding} onClick={() => setAdding(!adding)}><Plus aria-hidden="true" />{tr('Add connector', 'เพิ่ม connector')}</button></span></header>
      <AccountPicker value={account} onPick={pick} />
      <p className="muted">{tr('MCP servers that every session of this account can use. The check really starts each of them, as a new session does, and also shows those from ', 'MCP server ที่ทุก session ของบัญชีนี้ใช้ได้ การเช็กจะเปิดทุกตัวจริงเหมือนตอนเริ่ม session และแสดงตัวที่มาจาก ')}{vendor}{tr('', ' ด้วย')}</p>
      {adding && <AddConnector account={account} done={() => { setAdding(false); return after(); }} close={() => setAdding(false)} />}
      {!!data?.missing.length && <p className="queued"><span>{tr('Not found in your shell: ', 'ไม่พบ ')}<code>{data.missing.join(', ')}</code>{tr('. Connectors that use it may not work. Add it to ', ' ใน shell ของคุณ connector ที่ใช้ตัวแปรนี้อาจใช้ไม่ได้ เพิ่มใน ')}<code>~/.zshrc</code>{tr(' and check the connections', ' แล้วกดเช็กการเชื่อมต่อ')}</span></p>}
      {!data ? <Loading error={error} again={reload} /> : <>
        {!data.connectors.some((c) => c.from === 'own') && <p className="empty">{tr('This account has no connectors of its own', 'บัญชีนี้ยังไม่มี connector ที่เพิ่มเอง')}</p>}
        {groups.map(([from, name]) => { const list = data.connectors.filter((c) => c.from === from); return !!list.length && <section key={from}><h2>{name}</h2><ul className="now">{list.map((c) => { const s = c.state && c.on ? STATE[c.state] : null; return (
          <li key={c.name}><div className="place">
            <span className="what"><b>{c.name}</b>{c.at && <small className={from === 'vendor' ? 'clamp' : 'mono'}>{c.at}</small>}{!!c.given.length && <small>{tr('Gets ', 'ได้รับ ')}{c.given.join(', ')}</small>}{c.plugin && <small>{tr('Plugin ', 'ปลั๊กอิน ')}{c.plugin}</small>}{c.detail && <small className="bad">{c.detail}</small>}</span>
            {s && <span className={`status s-${s[0]}`}>{s[1]}{c.tools !== null && c.state === 'ok' && tr(`, ${c.tools} tools`, `, ${c.tools} เครื่องมือ`)}</span>}
            {c.state === 'auth' && c.on && from !== 'vendor' && !state.errands.some((e) => e.account === account.id && e.name === c.name) && <Action run={() => login(c)}>{tr('Sign in', 'ล็อกอิน')}</Action>}
            {c.canSwitch ? <Switch on={c.on} name={tr(`Use ${c.name}`, `ใช้ ${c.name}`)} run={(on) => api('PUT', at, { name: c.name, on }).then(() => { toast(tr(`${c.name} is ${on ? 'on' : 'off'}. ${NEXT}`, `${on ? 'เปิด' : 'ปิด'} ${c.name} แล้ว ${NEXT}`)); return after(); }, fail)} /> : !c.on && <span className="status s-stopped">{tr('Off', 'ปิดอยู่')}</span>}
            {from === 'own' && <More name={c.name}>{(close) => <>
              {c.remote && <Action className="quiet item" run={() => login(c).then(close)}>{tr('Sign in again', 'ล็อกอินใหม่')}</Action>}
              <Remove label={tr('Delete', 'ลบ')} warn={tr('The settings of this connector are lost for good', 'ค่าที่ตั้งไว้ใน connector นี้หายไป เอาคืนไม่ได้')} run={() => api('DELETE', at, { name: c.name }).then(() => { toast(tr(`${c.name} deleted`, `ลบ ${c.name} แล้ว`)); return after(); }, fail)} />
            </>}</More>}
            {from === 'bridge' && <a className="button quiet" href="#/accounts">{tr('Manage on the accounts page', 'จัดการที่หน้าบัญชี')}</a>}
          </div><ErrandBox what={{ what: 'connector', account: account.id, name: c.name }} claude={account.agent === 'claude'} onDone={() => { toast(tr(`Signed in to ${c.name}`, `ล็อกอิน ${c.name} แล้ว`)); return check(); }} terminal={() => api('POST', `${at}/login`, { name: c.name })} /></li>); })}</ul>{from === 'vendor' && <p className="hint">{tr('Add or remove these in the app of ', 'เพิ่มหรือถอนได้ในแอพของ ')}{vendor}</p>}</section>; })}
      </>}
      {state.accounts.filter(isFull).length > 1 && !!data?.connectors.length && <p className="hint">{tr('Keys and tokens in the CLI\'s files are not read or shown here, only the names of variables', 'คีย์และ token ที่อยู่ในไฟล์ของ CLI ไม่ถูกอ่านมาแสดงที่นี่ เห็นแค่ชื่อตัวแปร')}</p>}
    </main>
  );
}
function AddConnector({ account, done, close }: { account: Account; done: () => Promise<unknown>; close: () => void }) {
  const { state, toast } = useApp();
  const [name, setName] = useState(''), [target, setTarget] = useState(''), [vars, setVars] = useState(''), [error, setError] = useState('');
  const [to, setTo] = useState([account.id]);
  useEffect(() => setTo([account.id]), [account.id]);
  const url = /^https?:\/\//.test(target.trim());
  const add = async () => {
    const ok: string[] = [];
    setError('');
    for (const id of to) {
      const label = state.accounts.find((a) => a.id === id)?.label ?? id;
      try { await api('POST', `accounts/${id}/kit/connectors`, { name, target, vars: vars.split(/[\s,]+/).filter(Boolean) }); ok.push(id); }
      // The ones that worked are not asked for again when the person tries once more.
      catch (e) { setTo((all) => all.filter((x) => !ok.includes(x))); setError(`${ok.length ? tr(`Added to ${qty(ok.length, 'account')}, but `, `เพิ่มให้ ${ok.length} บัญชีแล้ว แต่ `) : ''}${label}: ${(e as Error).message}`); return; }
    }
    toast(tr(`${name} added. ${NEXT}`, `เพิ่ม ${name} แล้ว ${NEXT}`)); await done();
  };
  return (
    <form className="finder" onSubmit={(e) => e.preventDefault()}>
      <div className="two">
        <Field label={tr('Name', 'ชื่อ')}><input className="mono" value={name} onChange={(e) => setName(e.target.value)} placeholder="sentry" /></Field>
        <Field label={tr('URL or command', 'URL หรือคำสั่ง')}><input className="mono" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="https://mcp.sentry.dev/mcp" /></Field>
      </div>
      <Field label={url ? tr('Variable that holds the token (optional)', 'ตัวแปรที่เก็บ token (ไม่บังคับ)') : tr('Variables to pass on (optional)', 'ตัวแปรที่ต้องส่งให้ (ไม่บังคับ)')} hint={<>{tr('Only the name of a shell variable, such as ', 'ใส่แค่ชื่อตัวแปรใน shell เช่น ')}<code>SENTRY_TOKEN</code>{tr('. Interline does not take or store its value. ', ' Interline ไม่รับและไม่บันทึกค่า ')}{url && tr('Leave it empty to sign in through the browser instead', 'ถ้าเว้นไว้จะล็อกอินผ่านเบราว์เซอร์แทน')}</>}><input className="mono" value={vars} onChange={(e) => setVars(e.target.value)} /></Field>
      <fieldset className="choices"><legend className="label">{tr('Add to accounts', 'เพิ่มให้บัญชี')}</legend><div className="checks">{state.accounts.filter(isFull).map((a) => <label key={a.id}><input type="checkbox" checked={to.includes(a.id)} onChange={() => setTo(to.includes(a.id) ? to.filter((x) => x !== a.id) : [...to, a.id])} /><i className={`bead c-${a.agent}`} />{a.label}</label>)}</div></fieldset>
      {error && <p className="alert" role="alert">{error}</p>}
      <p className="hint">{url ? tr('This server sees what the session sends to it. Add it only if you trust its owner', 'Server นี้จะเห็นสิ่งที่ session ส่งไป เพิ่มเมื่อเชื่อใจเจ้าของเท่านั้น') : tr('This command runs on your computer with your rights each time a session opens', 'คำสั่งนี้จะรันบนเครื่องด้วยสิทธิ์ของคุณทุกครั้งที่เปิด session')}</p>
      <div className="row"><Action className="primary" disabled={!name.trim() || !target.trim() || !to.length} run={add}>{tr('Add', 'เพิ่ม')}</Action><button type="button" onClick={close}>{tr('Close', 'ปิด')}</button></div>
    </form>
  );
}
