import { useState } from 'react';
import { X } from 'lucide-react';
import { api, useApp } from './api.ts';
import { Action, Field, base, short } from './bits.tsx';
import { Picker } from './Home.tsx';
import { tr } from './tr.ts';

const ALL = '*';
/** What a rule covers, in words. */
export function ruleName(r: string): string {
  if (r.startsWith('run:')) return r.slice(4);
  const [server = '', tool] = r.replace(/^mcp__/, '').split(/__(.*)/s);
  return tool ? `${server} ${tool}` : tr(`every tool of ${server}`, `ทุกเครื่องมือของ ${server}`);
}
const serverOf = (r: string) => (r.startsWith('mcp__') && r.slice(5).includes('__') ? r.slice(5).split('__')[0]! : null);

/** What sessions may do without asking, by folder. */
export function Allowed() {
  const { state, fail, toast } = useApp(), rules = Object.entries(state.allowed);
  const [kind, setKind] = useState<'mcp' | 'run'>('mcp'), [text, setText] = useState(''), [folder, setFolder] = useState(ALL);
  const change = (method: 'POST' | 'DELETE', folder: string, rule: string) => api(method, 'allowed', { folder, rule });
  const widen = (f: string, r: string, server: string) => change('POST', f, `mcp__${server}`).then(async () => { for (const x of state.allowed[f] ?? []) if (serverOf(x) === server) await change('DELETE', f, x); toast(tr(`Every tool of ${server} is allowed`, `อนุญาตทุกเครื่องมือของ ${server} แล้ว`)); }).catch(fail);
  return (
    <main className="page">
      <h1>{tr('Permissions', 'สิทธิ์')}</h1>
      <p className="muted">{tr('What sessions on this page and in Discord may do without waiting for you. When a session asks, press Always in this folder and it stands here. For no questions at all, set the session to Never ask beside its message box', 'สิ่งที่ session ในหน้านี้และใน Discord ทำได้เลยโดยไม่ต้องรอคุณ ตอน session ขออนุญาต กด อนุญาตตลอดใน folder นี้ แล้วจะมาอยู่ที่นี่ ถ้าไม่อยากให้ถามเลย ตั้ง session เป็น ไม่ต้องถาม ที่ข้างช่องพิมพ์')}</p>
      {rules.map(([f, all]) => (
        <section key={f} className="entry">
          <div><h2>{f === ALL ? tr('Every folder', 'ทุก folder') : base(f)}</h2>{f !== ALL && <p className="muted path">{short(f, state.userHome)}</p>}</div>
          <ul className="folk levels">{all.map((r) => { const server = serverOf(r), name = ruleName(r); return (
            <li key={r} className="row grow"><div className="what"><b className={r.startsWith('run:') ? 'mono' : undefined}>{name}</b><small>{r.startsWith('run:') ? tr('Commands that begin like this', 'คำสั่งที่ขึ้นต้นแบบนี้') : server ? tr('One tool of a connector', 'เครื่องมือเดียวของ connector') : tr('The whole connector', 'ทั้ง connector')}</small></div>
              {server ? <Action title={tr(`Allow every tool of ${server}`, `อนุญาตทุกเครื่องมือของ ${server}`)} run={() => widen(f, r, server)}>{tr('Allow all of it', 'ทั้งหมด')}</Action> : <span />}
              <button type="button" className="quiet icon" title={tr(`Ask about ${name} again`, `กลับไปถามเรื่อง ${name}`)} aria-label={tr(`Ask about ${name} again`, `กลับไปถามเรื่อง ${name}`)} onClick={() => void change('DELETE', f, r).catch(fail)}><X aria-hidden="true" /></button></li>
          ); })}</ul>
        </section>
      ))}
      {!rules.length && <p className="hint">{tr('Nothing yet. Sessions ask as their mode says', 'ยังไม่มี session จะถามตามโหมดของมัน')}</p>}
      <form className="entry" onSubmit={(e) => { e.preventDefault(); void change('POST', folder, kind === 'run' ? `run:${text}` : `mcp__${text.trim()}`).then(() => { setText(''); toast(tr('Allowed', 'อนุญาตแล้ว')); }, fail); }}>
        <h2>{tr('Allow something beforehand', 'อนุญาตไว้ล่วงหน้า')}</h2>
        <div className="grid">
          <Field label={tr('What', 'อะไร')}><select value={kind} onChange={(e) => setKind(e.target.value as 'mcp' | 'run')}><option value="mcp">{tr('Every tool of a connector', 'ทุกเครื่องมือของ connector')}</option><option value="run">{tr('Commands that begin with', 'คำสั่งที่ขึ้นต้นด้วย')}</option></select></Field>
          <Field label={kind === 'mcp' ? tr('Name of the connector', 'ชื่อ connector') : tr('Command', 'คำสั่ง')}><input className="mono" value={text} placeholder={kind === 'mcp' ? 'Roblox_Studio' : 'rojo upload'} spellCheck={false} autoComplete="off" onChange={(e) => setText(e.target.value)} /></Field>
        </div>
        <div className="row"><span className="label">{tr('Where', 'ที่ไหน')}</span>{folder === ALL ? <span>{tr('Every folder', 'ทุก folder')}</span> : <><span title={folder}>{base(folder)}</span><button type="button" onClick={() => setFolder(ALL)}>{tr('Every folder', 'ทุก folder')}</button></>}<Picker folder="" add={tr('Pick a folder', 'เลือก folder')} up onPick={setFolder} /></div>
        <p className="hint">{tr('This holds for you, for your other sessions, and for people whose orders count like yours. Others are still asked about. A yes here is also a yes when an agent has been misled by something it read, so allow what can be undone', 'ใช้กับคุณ session อื่นของคุณ และคนที่คุณให้สั่งได้เหมือนคุณ คนอื่นยังต้องรอคุณกด การอนุญาตนี้ใช้ได้แม้ agent ถูกหลอกจากสิ่งที่อ่านเจอ จึงควรอนุญาตเฉพาะเรื่องที่ย้อนกลับได้')}</p>
        <div className="row"><button className="primary" disabled={!text.trim()}>{tr('Allow', 'อนุญาต')}</button></div>
      </form>
    </main>
  );
}
