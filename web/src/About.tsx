import { Download, RefreshCw } from 'lucide-react';
import { api, useApp } from './api.ts';
import { Action, ago } from './bits.tsx';

const REPO = 'https://github.com/jukkraputp/interline';

export function About() {
  const { state, fail, toast } = useApp();
  const { update: u, version, app, mac, settings } = state;
  const busy = state.talks.filter((t) => t.state !== 'idle').length + state.asks.filter((a) => a.status === 'running' && !state.talks.some((t) => t.state !== 'idle' && t.account === a.from)).length;
  return (
    <main className="page">
      <h1>แอพและอัปเดต</h1>
      <section className="entry">
        <div className="row grow">
          <div><h2>Interline {version}</h2><p className="muted">{u.stage === 'checking' ? 'กำลังเช็ก' : u.latest ? `มีเวอร์ชัน ${u.latest} แล้ว` : u.checkedAt ? `${u.tagged ? `เวอร์ชันล่าสุดที่มีแท็กคือ ${u.tagged}` : 'ใน GitHub ยังไม่มีแท็กเวอร์ชัน จึงยังไม่มีอะไรให้อัปเดต'} เช็กเมื่อ ${ago(u.checkedAt)}` : 'ยังไม่ได้เช็ก'}</p></div>
          {!u.latest && <Action disabled={u.stage === 'checking'} run={() => api('POST', 'update/check', {}).catch(fail)}><RefreshCw aria-hidden="true" />เช็กอัปเดต</Action>}
          {u.latest && (u.stage === 'idle' || u.stage === 'failed') && !u.blocked && <Action className="primary" run={() => api('POST', 'update/install', {}).catch(fail)}><Download aria-hidden="true" />{u.stage === 'failed' ? 'ลองใหม่' : `อัปเดตเป็น ${u.latest}`}</Action>}
          {u.stage === 'ready' && <Action className="primary" run={() => api('POST', 'update/restart', {}).catch(fail)}>เปิดใหม่เป็น {u.latest}</Action>}
        </div>
        {u.latest && <p><a href={`${REPO}/compare/v${version}...v${u.latest}`} target="_blank" rel="noreferrer">ดูว่าเปลี่ยนอะไรบ้าง</a></p>}
        {u.latest && u.blocked && <p className="queued calm">{u.blocked}</p>}
        {u.stage === 'building' && <div role="status"><p>กำลังเตรียมเวอร์ชันใหม่ ใช้งานต่อได้ตามปกติ ถ้าต้อง build บนเครื่องนี้จะใช้เวลาไม่กี่นาที</p><p className="muted mono">{u.detail}</p></div>}
        {u.stage === 'ready' && <p>{busy > 0 ? `มี ${busy} งานกำลังทำอยู่ ถ้าเปิดใหม่ตอนนี้งานจะหยุด บทสนทนายังอยู่และทำต่อได้` : 'พร้อมแล้ว session และรีโมตจะปิดสักครู่แล้วกลับมา'}</p>}
        {(u.stage === 'failed' || (u.stage === 'idle' && u.detail)) && <p className="alert" role="alert">{u.detail}</p>}
        <label className="check"><input type="checkbox" checked={!settings.skipUpdates} onChange={(e) => { void api('PUT', 'settings', { ...settings, skipUpdates: !e.target.checked }).catch(fail); }} /><span>เช็กเองวันละครั้ง <small>ถาม GitHub ว่ามีเวอร์ชันใหม่ไหม ไม่ส่งข้อมูลอื่น</small></span></label>
      </section>
      <section className="entry">
        <div><h2>เมื่อโควตาหมด</h2><p className="muted">session จะหยุดรอ คุณเปิดให้ทำต่อเองทีละ session ได้เหนือช่องพิมพ์ หรือเปิดไว้ทุก session ที่นี่</p></div>
        <label className="check"><input type="checkbox" checked={settings.goOn} onChange={(e) => { void api('PUT', 'settings', { ...settings, goOn: e.target.checked }).catch(fail); }} /><span>ทำต่อเองทุก session เมื่อโควตารีเซ็ต <small>ใช้บัญชีเดิม ไม่สลับบัญชี Interline ต้องเปิดอยู่ ถ้า Mac หลับจะทำต่อเมื่อตื่น</small></span></label>
      </section>
      <section className="entry">
        <div><h2>ข้อความที่แนะนำ</h2><p className="muted">เมื่อทำเสร็จแต่ละรอบ ช่องพิมพ์จะแนะนำสิ่งที่คุณอาจพูดต่อ กด Tab เพื่อใช้</p></div>
        <label className="check"><input type="checkbox" checked={!settings.skipSuggestions} onChange={(e) => { void api('PUT', 'settings', { ...settings, skipSuggestions: !e.target.checked }).catch(fail); }} /><span>แนะนำข้อความถัดไป <small>ให้ CLI คิดเพิ่มหนึ่งครั้งหลังจบแต่ละรอบ จึงใช้โควตาเพิ่ม มีผลเมื่อ session เริ่มโปรแกรมใหม่</small></span></label>
      </section>
      {mac && <section className="entry">
        <div className="row grow">
          <div><h2>แอพบน Mac</h2><p className="muted">{app.running ? 'กำลังใช้แอพอยู่ ปิดหน้าต่างได้ งานจะทำต่อจนกว่าจะออกจากแอพ' : app.made ? 'มีแอพอยู่ใน Applications ของคุณแล้ว' : 'เปิดจาก Dock มีหน้าต่างของตัวเอง ไม่ต้องเปิด terminal ค้างไว้'}</p></div>
          {!app.running && <Action {...(app.made ? {} : { className: 'primary' })} run={() => api<{ said: string }>('POST', 'app', {}).then((r) => toast(r.said), fail)}>{app.made ? 'เปิดแอพ' : 'สร้างแอพ'}</Action>}
        </div>
        <label className="check"><input type="checkbox" checked={!settings.hideBar} onChange={(e) => { void api('PUT', 'settings', { ...settings, hideBar: !e.target.checked }).catch(fail); }} /><span>แสดงบน menu bar <small>บอกจำนวน session ที่รอคุณ กดเพื่อดูรายชื่อแล้วเปิดต่อ เฉพาะตอนที่แอพเปิดอยู่</small></span></label>
      </section>}
    </main>
  );
}
