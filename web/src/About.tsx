import { Download, RefreshCw } from 'lucide-react';
import { api, useApp } from './api.ts';
import { Action, ago } from './bits.tsx';
import { qty, tr } from './tr.ts';

const REPO = 'https://github.com/jukkraputp/interline';

export function About() {
  const { state, fail, toast } = useApp();
  const { update: u, version, app, mac, settings } = state;
  const busy = state.talks.filter((t) => t.state !== 'idle').length + state.asks.filter((a) => a.status === 'running' && !state.talks.some((t) => t.state !== 'idle' && t.account === a.from)).length;
  return (
    <main className="page">
      <h1>{tr('App and updates', 'แอพและอัปเดต')}</h1>
      <section className="entry">
        <div className="row grow">
          <div><h2>Interline {version}</h2><p className="muted">{u.stage === 'checking' ? tr('Checking', 'กำลังเช็ก') : u.latest ? tr(`Version ${u.latest} is out`, `มีเวอร์ชัน ${u.latest} แล้ว`) : u.checkedAt ? tr(`${u.tagged ? `The latest tagged version is ${u.tagged}` : 'GitHub has no version tag yet, so there is nothing to update to'}. Checked ${ago(u.checkedAt)}`, `${u.tagged ? `เวอร์ชันล่าสุดที่มีแท็กคือ ${u.tagged}` : 'ใน GitHub ยังไม่มีแท็กเวอร์ชัน จึงยังไม่มีอะไรให้อัปเดต'} เช็กเมื่อ ${ago(u.checkedAt)}`) : tr('Not checked yet', 'ยังไม่ได้เช็ก')}</p></div>
          {!u.latest && <Action disabled={u.stage === 'checking'} run={() => api('POST', 'update/check', {}).catch(fail)}><RefreshCw aria-hidden="true" />{tr('Check for updates', 'เช็กอัปเดต')}</Action>}
          {u.latest && (u.stage === 'idle' || u.stage === 'failed') && !u.blocked && <Action className="primary" run={() => api('POST', 'update/install', {}).catch(fail)}><Download aria-hidden="true" />{u.stage === 'failed' ? tr('Try again', 'ลองใหม่') : tr(`Update to ${u.latest}`, `อัปเดตเป็น ${u.latest}`)}</Action>}
          {u.stage === 'ready' && <Action className="primary" run={() => api('POST', 'update/restart', {}).catch(fail)}>{tr('Restart as ', 'เปิดใหม่เป็น ')}{u.latest}</Action>}
        </div>
        {u.latest && <p><a href={`${REPO}/compare/v${version}...v${u.latest}`} target="_blank" rel="noreferrer">{tr('See what changed', 'ดูว่าเปลี่ยนอะไรบ้าง')}</a></p>}
        {u.latest && u.blocked && <p className="queued calm">{u.blocked}</p>}
        {u.stage === 'building' && <div role="status"><p>{tr('Getting the new version ready. You can go on working. If it has to be built on this computer it takes a few minutes', 'กำลังเตรียมเวอร์ชันใหม่ ใช้งานต่อได้ตามปกติ ถ้าต้อง build บนเครื่องนี้จะใช้เวลาไม่กี่นาที')}</p><p className="muted mono">{u.detail}</p></div>}
        {u.stage === 'ready' && <p>{busy > 0 ? tr(`${qty(busy, 'session')} at work. Restarting now stops them. The conversations are kept and can go on`, `มี ${busy} งานกำลังทำอยู่ ถ้าเปิดใหม่ตอนนี้งานจะหยุด บทสนทนายังอยู่และทำต่อได้`) : tr('Ready. Sessions and remotes close for a moment and come back', 'พร้อมแล้ว session และรีโมตจะปิดสักครู่แล้วกลับมา')}</p>}
        {(u.stage === 'failed' || (u.stage === 'idle' && u.detail)) && <p className="alert" role="alert">{u.detail}</p>}
        <label className="check"><input type="checkbox" checked={!settings.skipUpdates} onChange={(e) => { void api('PUT', 'settings', { ...settings, skipUpdates: !e.target.checked }).catch(fail); }} /><span>{tr('Check once a day ', 'เช็กเองวันละครั้ง ')}<small>{tr('Asks GitHub whether there is a new version, and sends nothing else', 'ถาม GitHub ว่ามีเวอร์ชันใหม่ไหม ไม่ส่งข้อมูลอื่น')}</small></span></label>
      </section>
      <section className="entry">
        <div><h2>{tr('Language', 'ภาษา')}</h2><p className="muted">{tr('For this page, the app and its menus. Agents answer in the language you write in', 'ของหน้านี้ แอพ และเมนู ส่วน agent ตอบเป็นภาษาที่คุณพิมพ์')}</p></div>
        <div className="pair" role="radiogroup" aria-label={tr('Language', 'ภาษา')}>{([['en', 'English', false], ['th', 'ไทย', true]] as const).map(([code, name, on]) => <label key={code} lang={code}><input type="radio" name="language" checked={settings.thai === on} onChange={() => { void api('PUT', 'settings', { ...settings, thai: on }).catch(fail); }} />{name}</label>)}</div>
      </section>
      <section className="entry">
        <div><h2>{tr('When the quota runs out', 'เมื่อโควตาหมด')}</h2><p className="muted">{tr('The session stops and waits. You can let one go on by itself above its message box, or all of them here', 'session จะหยุดรอ คุณเปิดให้ทำต่อเองทีละ session ได้เหนือช่องพิมพ์ หรือเปิดไว้ทุก session ที่นี่')}</p></div>
        <label className="check"><input type="checkbox" checked={settings.goOn} onChange={(e) => { void api('PUT', 'settings', { ...settings, goOn: e.target.checked }).catch(fail); }} /><span>{tr('Every session goes on by itself when the quota resets ', 'ทำต่อเองทุก session เมื่อโควตารีเซ็ต ')}<small>{tr('On the same account, never another one. Interline has to be running. If the Mac sleeps, it goes on when it wakes', 'ใช้บัญชีเดิม ไม่สลับบัญชี Interline ต้องเปิดอยู่ ถ้า Mac หลับจะทำต่อเมื่อตื่น')}</small></span></label>
      </section>
      <section className="entry">
        <div><h2>{tr('Suggested messages', 'ข้อความที่แนะนำ')}</h2><p className="muted">{tr('After each turn the message box suggests what you may say next. Press Tab to use it', 'เมื่อทำเสร็จแต่ละรอบ ช่องพิมพ์จะแนะนำสิ่งที่คุณอาจพูดต่อ กด Tab เพื่อใช้')}</p></div>
        <label className="check"><input type="checkbox" checked={!settings.skipSuggestions} onChange={(e) => { void api('PUT', 'settings', { ...settings, skipSuggestions: !e.target.checked }).catch(fail); }} /><span>{tr('Suggest the next message ', 'แนะนำข้อความถัดไป ')}<small>{tr('The CLI thinks once more after each turn, which uses some quota. Applies when a session starts its program again', 'ให้ CLI คิดเพิ่มหนึ่งครั้งหลังจบแต่ละรอบ จึงใช้โควตาเพิ่ม มีผลเมื่อ session เริ่มโปรแกรมใหม่')}</small></span></label>
      </section>
      {mac && <section className="entry">
        <div className="row grow">
          <div><h2>{tr('Mac app', 'แอพบน Mac')}</h2><p className="muted">{app.running ? tr('You are using the app. You can close the window, and work goes on until you quit', 'กำลังใช้แอพอยู่ ปิดหน้าต่างได้ งานจะทำต่อจนกว่าจะออกจากแอพ') : app.made ? tr('The app is in your Applications folder', 'มีแอพอยู่ใน Applications ของคุณแล้ว') : tr('Opens from the Dock in its own window, with no terminal left open', 'เปิดจาก Dock มีหน้าต่างของตัวเอง ไม่ต้องเปิด terminal ค้างไว้')}</p></div>
          {!app.running && <Action {...(app.made ? {} : { className: 'primary' })} run={() => api<{ said: string }>('POST', 'app', {}).then((r) => toast(r.said), fail)}>{app.made ? tr('Open the app', 'เปิดแอพ') : tr('Make the app', 'สร้างแอพ')}</Action>}
        </div>
        <label className="check"><input type="checkbox" checked={!settings.hideBar} onChange={(e) => { void api('PUT', 'settings', { ...settings, hideBar: !e.target.checked }).catch(fail); }} /><span>{tr('Show in the menu bar ', 'แสดงบน menu bar ')}<small>{tr('Shows how many sessions wait for you. Click it to see them and open one. Only while the app is open', 'บอกจำนวน session ที่รอคุณ กดเพื่อดูรายชื่อแล้วเปิดต่อ เฉพาะตอนที่แอพเปิดอยู่')}</small></span></label>
      </section>}
    </main>
  );
}
