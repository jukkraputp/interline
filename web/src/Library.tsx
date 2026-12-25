import { useEffect, useState } from 'react';
import { api, useApp } from './api.ts';
import { Action, Field } from './bits.tsx';
import { tr } from './tr.ts';

export function Roles({ id }: { id: string }) {
  const { state } = useApp();
  if (id) return <RoleEditor key={id} id={id} />;
  return (
    <main className="page">
      <header className="runhead"><h1>{tr('Roles', 'บทบาท')}</h1><a className="button primary" href="#/roles/new">{tr('New role', 'สร้างบทบาท')}</a></header>
      <p className="muted">{tr('General has no extra instructions and suits most work. Use a role for work that needs another point of view or another form of answer, such as a review', 'General ไม่มีคำสั่งเพิ่ม และเหมาะกับงานส่วนใหญ่ ใช้บทบาทเฉพาะกับงานที่ต้องการมุมมองหรือรูปแบบผลลัพธ์ที่ต่างออกไป เช่น รีวิว')}</p>
      {state.broken.filter((b) => b.kind === 'roles').map((b) => <p key={b.id} className="alert"><a href={`#/roles/${b.id}`}>{b.id}</a>{tr(' does not work: ', ' ใช้ไม่ได้: ')}{b.error}</p>)}
      {state.roles.map((r) => (
        <section key={r.id} className="entry"><h2><a href={`#/roles/${r.id}`}>{r.name}</a></h2><p>{r.description}</p>
          <p className="muted">{r.access === 'read' ? tr('Read only', 'อ่านอย่างเดียว') : tr('May edit files', 'แก้ไฟล์ได้')}, {r.output === 'verdict' ? tr('answers pass or fail, with a list of problems', 'ตอบเป็นผ่าน/ไม่ผ่านพร้อมรายการปัญหา') : tr('answers in text', 'ตอบเป็นข้อความ')}</p></section>
      ))}
    </main>
  );
}
const TEMPLATE = tr('---\nname: Name of the role\ndescription: When to use it\naccess: read\noutput: text\n---\nSay what to look at, in which order, and what need not be reported\n', `---
name: ชื่อบทบาท
description: ใช้เมื่อไหร่
access: read
output: text
---
บอกว่าให้ดูอะไร ตามลำดับไหน และอะไรที่ไม่ต้องรายงาน
`);
function RoleEditor({ id }: { id: string }) {
  const { fail, toast } = useApp();
  const fresh = id === 'new';
  const [file, setFile] = useState(fresh ? '' : id);
  const [source, setSource] = useState(fresh ? TEMPLATE : '');
  const [error, setError] = useState('');
  const [sure, setSure] = useState(false);
  useEffect(() => { if (!fresh) api<{ source: string }>('GET', `roles/${id}`).then((r) => setSource(r.source), fail); }, [id, fresh, fail]);
  return (
    <main className="page">
      <p><a href="#/roles">{tr('Back to roles', 'กลับไปที่บทบาท')}</a></p>
      <header className="runhead"><h1>{fresh ? tr('New role', 'บทบาทใหม่') : id}</h1><Action className="primary" run={() => api('PUT', `roles/${file}`, { source }).then(() => { setError(''); toast(tr('Role saved', 'บันทึกบทบาทแล้ว')); if (file !== id) location.hash = `#/roles/${file}`; }, (e) => setError(e.message))}>{tr('Save role', 'บันทึกบทบาท')}</Action></header>
      {error && <p className="alert" role="alert">{error}</p>}
      <Field label={tr('File name', 'ชื่อไฟล์')}><input className="mono" value={file} onChange={(e) => setFile(e.target.value)} placeholder="db-reviewer" /></Field>
      <Field label={tr('Content', 'เนื้อหา')} hint={<>{tr('access is read or write, output is text or verdict (pass or fail)', 'access เป็น read หรือ write, output เป็น text หรือ verdict (ผ่าน/ไม่ผ่าน)')}</>}><textarea className="mono source" spellCheck={false} value={source} onChange={(e) => setSource(e.target.value)} /></Field>
      {!fresh && <div className="row foot">{sure ? <><span>{tr('Delete the file ', 'ลบไฟล์ ')}{id}.md?</span><Action className="danger" run={() => api('DELETE', `roles/${id}`, {}).then(() => { location.hash = '#/roles'; }, fail)}>{tr('Delete', 'ลบเลย')}</Action><button onClick={() => setSure(false)}>{tr('Cancel', 'ไม่ลบ')}</button></> : <button onClick={() => setSure(true)}>{tr('Delete this role', 'ลบบทบาทนี้')}</button>}</div>}
    </main>
  );
}

export function Rules() {
  const { fail, toast } = useApp();
  const [source, setSource] = useState('');
  useEffect(() => { api<{ source: string }>('GET', 'rules').then((r) => setSource(r.source), fail); }, [fail]);
  return (
    <main className="page">
      <header className="runhead"><h1>{tr('Helper rules', 'กฎของผู้ช่วย')}</h1><Action className="primary" run={() => api('PUT', 'rules', { source }).then(() => toast(tr('Rules saved', 'บันทึกกฎแล้ว')), fail)}>{tr('Save rules', 'บันทึกกฎ')}</Action></header>
      <p className="muted">{tr('Given to every helper called over the bridge. Rules for one project go in ', 'ใส่ให้ผู้ช่วยทุกตัวที่ถูกเรียกผ่านสะพาน กฎเฉพาะโปรเจกต์ใส่ที่ ')}<code>.interline/rules.md</code>{tr(' in that project. Sessions you open yourself use CLAUDE.md or AGENTS.md as usual', ' ในโปรเจกต์นั้น ส่วน session ที่คุณเปิดเองใช้ CLAUDE.md หรือ AGENTS.md ตามปกติ')}</p>
      <textarea className="mono source" aria-label={tr('Helper rules', 'กฎของผู้ช่วย')} spellCheck={false} value={source} onChange={(e) => setSource(e.target.value)} />
    </main>
  );
}
