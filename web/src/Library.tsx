import { useEffect, useState } from 'react';
import { api, useApp } from './api.ts';
import { Action, Field } from './bits.tsx';

export function Roles({ id }: { id: string }) {
  const { state } = useApp();
  if (id) return <RoleEditor key={id} id={id} />;
  return (
    <main className="page">
      <header className="runhead"><h1>บทบาท</h1><a className="button primary" href="#/roles/new">สร้างบทบาท</a></header>
      <p className="muted">General ไม่มีคำสั่งเพิ่ม และเหมาะกับงานส่วนใหญ่ ใช้บทบาทเฉพาะกับงานที่ต้องการมุมมองหรือรูปแบบผลลัพธ์ที่ต่างออกไป เช่น รีวิว</p>
      {state.broken.filter((b) => b.kind === 'roles').map((b) => <p key={b.id} className="alert"><a href={`#/roles/${b.id}`}>{b.id}</a> ใช้ไม่ได้: {b.error}</p>)}
      {state.roles.map((r) => (
        <section key={r.id} className="entry"><h2><a href={`#/roles/${r.id}`}>{r.name}</a></h2><p>{r.description}</p>
          <p className="muted">{r.access === 'read' ? 'อ่านอย่างเดียว' : 'แก้ไฟล์ได้'}, {r.output === 'verdict' ? 'ตอบเป็นผ่าน/ไม่ผ่านพร้อมรายการปัญหา' : 'ตอบเป็นข้อความ'}</p></section>
      ))}
    </main>
  );
}
const TEMPLATE = `---
name: ชื่อบทบาท
description: ใช้เมื่อไหร่
access: read
output: text
---
บอกว่าให้ดูอะไร ตามลำดับไหน และอะไรที่ไม่ต้องรายงาน
`;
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
      <p><a href="#/roles">กลับไปที่บทบาท</a></p>
      <header className="runhead"><h1>{fresh ? 'บทบาทใหม่' : id}</h1><Action className="primary" run={() => api('PUT', `roles/${file}`, { source }).then(() => { setError(''); toast('บันทึกบทบาทแล้ว'); if (file !== id) location.hash = `#/roles/${file}`; }, (e) => setError(e.message))}>บันทึกบทบาท</Action></header>
      {error && <p className="alert" role="alert">{error}</p>}
      <Field label="ชื่อไฟล์"><input className="mono" value={file} onChange={(e) => setFile(e.target.value)} placeholder="db-reviewer" /></Field>
      <Field label="เนื้อหา" hint={<>access เป็น read หรือ write, output เป็น text หรือ verdict (ผ่าน/ไม่ผ่าน)</>}><textarea className="mono source" spellCheck={false} value={source} onChange={(e) => setSource(e.target.value)} /></Field>
      {!fresh && <div className="row foot">{sure ? <><span>ลบไฟล์ {id}.md?</span><Action className="danger" run={() => api('DELETE', `roles/${id}`, {}).then(() => { location.hash = '#/roles'; }, fail)}>ลบเลย</Action><button onClick={() => setSure(false)}>ไม่ลบ</button></> : <button onClick={() => setSure(true)}>ลบบทบาทนี้</button>}</div>}
    </main>
  );
}

export function Rules() {
  const { fail, toast } = useApp();
  const [source, setSource] = useState('');
  useEffect(() => { api<{ source: string }>('GET', 'rules').then((r) => setSource(r.source), fail); }, [fail]);
  return (
    <main className="page">
      <header className="runhead"><h1>กฎของผู้ช่วย</h1><Action className="primary" run={() => api('PUT', 'rules', { source }).then(() => toast('บันทึกกฎแล้ว'), fail)}>บันทึกกฎ</Action></header>
      <p className="muted">ใส่ให้ผู้ช่วยทุกตัวที่ถูกเรียกผ่านสะพาน กฎเฉพาะโปรเจกต์ใส่ที่ <code>.interline/rules.md</code> ในโปรเจกต์นั้น ส่วน session ที่คุณเปิดเองใช้ CLAUDE.md หรือ AGENTS.md ตามปกติ</p>
      <textarea className="mono source" aria-label="กฎของผู้ช่วย" spellCheck={false} value={source} onChange={(e) => setSource(e.target.value)} />
    </main>
  );
}
