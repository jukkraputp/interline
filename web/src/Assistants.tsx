import { useEffect, useRef, useState } from 'react';
import type { Account, AccountStatus } from './types.ts';
import { api, useApp } from './api.ts';
import { Action, Field } from './bits.tsx';
import { tr } from './tr.ts';

/** The makers' own addresses. Everything else that speaks chat completions can be typed in. */
const SERVICES = [
  { name: 'DeepSeek', url: 'https://api.deepseek.com', var: 'DEEPSEEK_API_KEY', keys: 'https://platform.deepseek.com/api_keys' },
  { name: 'Kimi', url: 'https://api.moonshot.ai/v1', var: 'MOONSHOT_API_KEY', keys: 'https://platform.kimi.ai' },
  { name: 'GLM (Z.ai)', url: 'https://api.z.ai/api/paas/v4', var: 'ZAI_API_KEY', keys: 'https://z.ai/manage-apikey/apikey-list' },
  { name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', var: 'OPENROUTER_API_KEY', keys: 'https://openrouter.ai/keys' },
];
const OTHER = 'other';
const hostOf = (u: string) => u.replace(/^https?:\/\//, '').split('/')[0] ?? '';

/** Models that only answer: added with an address, a key and a word on what they are for. */
export function Assistants({ statuses, check }: { statuses: Record<string, AccountStatus>; check: (id: string) => Promise<AccountStatus | undefined> }) {
  const { state } = useApp(), all = state.accounts.filter((a) => a.agent === 'assistant'), [adding, setAdding] = useState(false);
  return (
    <section className="entry" id="assistants">
      <h2>{tr('API assistants', 'ผู้ช่วยแบบ API')}</h2>
      <p className="muted">{tr('A model you have an API key for, such as DeepSeek. Any session can ask it for an answer or a review. It has no CLI and no tools: it sees only the task, the files the session names and the diff, and these go to the company that runs it. Files such as .env are never sent', 'โมเดลที่คุณมี API key เช่น DeepSeek ให้ทุก session ถามหรือให้รีวิวได้ ไม่มี CLI และไม่มีเครื่องมือ เห็นแค่โจทย์ ไฟล์ที่ session ระบุ และ diff ซึ่งจะถูกส่งไปที่บริษัทเจ้าของโมเดล ไฟล์อย่าง .env ไม่ถูกส่ง')}</p>
      {all.map((a) => <One key={a.id} a={a} s={statuses[a.id]} check={() => check(a.id)} />)}
      {adding ? <Form done={() => setAdding(false)} check={check} /> : <button type="button" onClick={() => setAdding(true)}>{tr('Add an assistant', 'เพิ่มผู้ช่วย')}</button>}
    </section>
  );
}

function One({ a, s, check }: { a: Account; s: AccountStatus | undefined; check: () => Promise<AccountStatus | undefined> }) {
  const { fail, toast } = useApp(), [edit, setEdit] = useState(false), [sure, setSure] = useState(false);
  if (edit) return <Form a={a} done={() => setEdit(false)} check={check} />;
  return (
    <div className="helper">
      <div className="row grow">
        <h3><i className="bead c-assistant" />{a.label}</h3>
        <span className={`status s-${!s ? 'stopped' : s.loggedIn ? 'merged' : 'waiting'}`}>{!s ? tr('Checking', 'กำลังเช็ก') : s.loggedIn ? tr('Ready', 'พร้อมใช้') : tr('Not working', 'ยังใช้ไม่ได้')}</span>
      </div>
      <p className="muted"><code>{a.api!.model}</code>{tr(' at ', ' ที่ ')}{hostOf(a.api!.url)}</p>
      {a.api!.about && <p>{a.api!.about}</p>}
      {s?.problem && <p className="queued pre">{s.problem}</p>}
      <div className="row">
        <button type="button" onClick={() => setEdit(true)}>{tr('Edit', 'แก้ไข')}</button>
        <Action run={check}>{tr('Check status', 'เช็กสถานะ')}</Action>
        {sure ? <><Action className="danger" run={() => api('DELETE', `accounts/${a.id}`, {}).then(() => toast(tr(`${a.label} and its key are removed`, `ลบ ${a.label} และ key แล้ว`)), fail)}>{tr('Remove it and its key', 'ลบพร้อม key')}</Action><button type="button" onClick={() => setSure(false)}>{tr('Cancel', 'ยกเลิก')}</button></> : <button type="button" onClick={() => setSure(true)}>{tr('Remove', 'ลบ')}</button>}
      </div>
    </div>
  );
}

function Form({ a, done, check }: { a?: Account; done: () => void; check: (id: string) => Promise<unknown> }) {
  const { fail, toast } = useApp(), was = a?.api;
  const [service, setService] = useState(was ? SERVICES.find((s) => s.url === was.url)?.name ?? OTHER : SERVICES[0]!.name);
  const known = SERVICES.find((s) => s.name === service);
  const [url, setUrl] = useState(was?.url ?? SERVICES[0]!.url), [model, setModel] = useState(was?.model ?? ''), [label, setLabel] = useState(a?.label ?? SERVICES[0]!.name), [about, setAbout] = useState(was?.about ?? '');
  const [shell, setShell] = useState(!!a?.var), [key, setKey] = useState(''), [name, setName] = useState(a?.var ?? SERVICES[0]!.var);
  const [models, setModels] = useState<string[] | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), tried = useRef('');
  const kept = !!a && url === was?.url, secret = shell ? { var: name } : key.trim() ? { key } : {};
  const pick = (n: string) => { const s = SERVICES.find((x) => x.name === n); setService(n); setUrl(s?.url ?? ''); setModel(''); setModels(null); setError(''); setKey(''); if (s) { setName(s.var); if (!a) setLabel(s.name); } else if (!a) { setLabel(''); setName(''); } };
  const look = async () => {
    tried.current = JSON.stringify([url, secret]); setError('');
    try {
      const r = await api<{ url: string; models: string[] }>('POST', 'assistants/models', { url, ...secret, ...(a ? { id: a.id } : {}) });
      setModels(r.models); if (r.url !== url) setUrl(r.url);
      setModel((m) => m || (r.models.length === 1 ? r.models[0]! : ''));
    } catch (e) { setModels(null); setError((e as Error).message); }
  };
  // As soon as there is a key, the list is one thing less to ask for.
  const eager = () => { if (url.trim() && (shell ? name.trim() : key.trim().length > 7) && tried.current !== JSON.stringify([url, secret])) void look(); };
  useEffect(() => { if (kept) void look(); }, []);
  const save = async () => {
    setBusy(true);
    try {
      const x = await api<Account>(a ? 'PUT' : 'POST', a ? `assistants/${a.id}` : 'assistants', { label, url, model, about, ...secret });
      setKey(''); done(); toast(a ? tr('Saved', 'บันทึกแล้ว') : tr(`${x.label} added. Sessions opened from now on can ask it`, `เพิ่ม ${x.label} แล้ว session ที่เปิดใหม่จะถามได้`)); void check(x.id);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const near = /^http:\/\//.test(url.trim());
  return (
    <form className="helper" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="grid">
        <Field label={tr('Service', 'บริการ')}><select value={service} onChange={(e) => pick(e.target.value)}>{SERVICES.map((s) => <option key={s.name}>{s.name}</option>)}<option value={OTHER}>{tr('Another one', 'อื่นๆ')}</option></select></Field>
        {!known && <Field label={tr('Address', 'ที่อยู่')} hint={tr('Of an API that works like OpenAI\'s chat completions', 'ของ API ที่ใช้รูปแบบ chat completions แบบ OpenAI')}><input className="mono" value={url} placeholder="https://api.example.com/v1" spellCheck={false} autoComplete="off" onChange={(e) => { setUrl(e.target.value); setModels(null); }} onBlur={eager} /></Field>}
      </div>
      <div className="grid">
        {shell ? <Field label={tr('Shell variable that holds the key', 'ตัวแปรใน shell ที่เก็บ key')}><input className="mono" value={name} placeholder="DEEPSEEK_API_KEY" spellCheck={false} autoComplete="off" onChange={(e) => setName(e.target.value)} onBlur={eager} /></Field>
          : <Field label="API key" hint={tr('Kept in the password store of this computer, such as the Keychain. It is never shown again', 'เก็บในที่เก็บรหัสผ่านของเครื่อง เช่น Keychain และจะไม่แสดงอีก')}><input className="mono" type="password" value={key} placeholder={kept && !a?.var ? tr('Kept. Paste a new one to change it', 'มีอยู่แล้ว วางใหม่ถ้าจะเปลี่ยน') : 'sk-'} spellCheck={false} autoComplete="new-password" onChange={(e) => setKey(e.target.value)} onBlur={eager} /></Field>}
        <Field label={tr('Model', 'โมเดล')}>{models?.length ? <select value={model} onChange={(e) => setModel(e.target.value)}>{!models.includes(model) && <option value={model}>{model || tr('Pick a model', 'เลือกโมเดล')}</option>}{models.map((m) => <option key={m}>{m}</option>)}</select> : <input className="mono" value={model} spellCheck={false} autoComplete="off" placeholder={tr('Enter the key to see them', 'ใส่ key แล้วจะเห็นรายการ')} onChange={(e) => setModel(e.target.value)} />}</Field>
      </div>
      <p className="row"><button type="button" className="quiet" onClick={() => { setShell(!shell); setModels(null); }}>{shell ? tr('Paste the key instead', 'วาง key แทน') : tr('Read the key from a shell variable instead', 'อ่าน key จากตัวแปรใน shell แทน')}</button>{known && !shell && <a href={known.keys} target="_blank" rel="noreferrer">{tr(`Get a key from ${known.name}`, `ขอ key จาก ${known.name}`)}</a>}{!models && <Action className="quiet" disabled={!url.trim()} run={look}>{tr('See the models', 'ดูรายการโมเดล')}</Action>}</p>
      {error && <p className="bad" role="alert">{error}</p>}
      {models && !models.length && <p className="hint">{tr('This service gives no list of models. Type the name as its website has it', 'บริการนี้ไม่บอกรายการโมเดล พิมพ์ชื่อตามที่เว็บของเขาบอก')}</p>}
      <div className="grid">
        <Field label={tr('Name', 'ชื่อ')}><input value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} /></Field>
        <Field label={tr('What it is for', 'ใช้ทำอะไร')} hint={tr('Sessions ask it by themselves for this. Leave empty and they ask only when you name it', 'session จะถามเองเมื่อเจองานแบบนี้ เว้นว่างไว้จะถามเมื่อคุณเรียกชื่อเท่านั้น')}><input value={about} maxLength={300} placeholder={tr('Second opinion on algorithms', 'ขอความเห็นที่สองเรื่องอัลกอริทึม')} onChange={(e) => setAbout(e.target.value)} /></Field>
      </div>
      <div className="row"><button className="primary" disabled={busy || !label.trim() || !model.trim() || !url.trim() || !(kept || near || (shell ? name.trim() : key.trim()))}>{a ? tr('Save', 'บันทึก') : tr('Add', 'เพิ่ม')}</button><button type="button" onClick={done}>{tr('Cancel', 'ยกเลิก')}</button></div>
    </form>
  );
}
