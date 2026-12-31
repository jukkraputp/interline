/** The bot that brings sessions into a channel of Discord: how to get one, where it goes, and whose words it takes in. */
import { X } from 'lucide-react';
import { useState } from 'react';
import { api, useApp } from './api.ts';
import { Action, Field } from './bits.tsx';
import { Picker } from './Home.tsx';
import { tr } from './tr.ts';

const PORTAL = 'https://discord.com/developers/applications';
export function DiscordPage() {
  const { state: { discord: d, userHome }, fail, toast } = useApp(), [token, setToken] = useState(''), [other, setOther] = useState(false);
  const connect = () => api('PUT', 'discord', { token }).then(() => { setToken(''); setOther(false); }, fail);
  const place = d.places.find((p) => p.id === d.channel), servers = [...new Map(d.places.map((p) => [p.guild, p.server]))], server = place?.guild ?? '';
  // Discord calls the role that everybody has by the id of the server.
  const role = (x: { id: string; name: string }) => (x.id === server ? tr('Everyone in the channel', 'ทุกคนใน channel') : x.name), more = d.roles.filter((x) => !d.open.some((y) => y.id === x.id)).sort((a, b) => Number(b.id === server) - Number(a.id === server));
  const allowed = [...d.open.map((p) => ({ p, kind: 'roles', name: p.id === server ? role(p) : `@${p.name}` })), ...d.trusted.map((p) => ({ p, kind: 'people', name: p.name }))];
  const folders = (all: string[]) => api('PUT', 'discord/folders', all).catch(fail);
  const ask = <form className="row bottom" onSubmit={(e) => { e.preventDefault(); void connect(); }}><Field label={tr('Bot token, kept only on this computer', 'Token ของบอท เก็บในเครื่องนี้เท่านั้น')}><input type="password" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} /></Field><Action className="primary" disabled={!token.trim()} run={connect}>{tr('Connect', 'เชื่อมต่อ')}</Action></form>;
  return <main className="page">
    <h1>Discord</h1>
    <section className="entry">
      <div><h2>{tr('Sessions in a channel', 'Session ใน channel')}</h2><p className="muted">{tr('Each session you put there gets a thread. You write to it and answer its requests from Discord, also on your phone. This works while Interline is open on this computer', 'แต่ละ session ที่คุณส่งเข้าไปจะมี thread ของตัวเอง คุณสั่งงานและตอบคำขอจาก Discord ได้ บนมือถือก็ได้ ใช้ได้ตอนที่ Interline เปิดอยู่ในเครื่องนี้')}</p></div>
      {!d.on ? <>
        <ol className="todo">
          <li>{tr('Open the ', 'เปิด ')}<a href={PORTAL} target="_blank" rel="noreferrer">Discord Developer Portal</a>{tr(', press New Application and give it a name', ' กด New Application แล้วตั้งชื่อ')}</li>
          <li>{tr('Open Bot. Switch on Message Content Intent and press Save Changes', 'ไปที่หน้า Bot เปิด Message Content Intent แล้วกด Save Changes')}</li>
          <li>{tr('On the same page press Reset Token, copy the token and paste it here', 'ในหน้าเดียวกันกด Reset Token คัดลอก token มาวางที่นี่')}</li>
        </ol>
        {ask}
      </> : <>
        <p role="status">{d.error ? <span className="bad">{d.error}</span> : d.ready ? <><span className="status s-done">{tr('Connected', 'เชื่อมต่อแล้ว')}</span> <small>{tr(`${d.bot}, takes orders from ${d.owner}`, `${d.bot} รับคำสั่งจาก ${d.owner}`)}</small></> : <span className="status s-running">{tr('Connecting', 'กำลังเชื่อมต่อ')}</span>}</p>
        {other && ask}
        <div className="row">
          {!d.up && <Action className="primary" run={() => api('PUT', 'discord', {}).catch(fail)}>{tr('Connect again', 'เชื่อมต่ออีกครั้ง')}</Action>}
          <button type="button" aria-expanded={other} onClick={() => setOther(!other)}>{tr('Another token', 'เปลี่ยน token')}</button>
          <Action className="quiet" run={() => api('DELETE', 'discord', {}).then(() => toast(tr('Disconnected, and the token is deleted here', 'เลิกเชื่อมต่อและลบ token ในเครื่องแล้ว')), fail)}>{tr('Disconnect', 'เลิกเชื่อมต่อ')}</Action>
        </div>
      </>}
    </section>
    {d.on && d.ready && <section className="entry">
      <div><h2>Channel</h2><p className="muted">{d.places.length ? tr('Everyone who can read this channel can read the threads in it. Pick one for people who may see your work', 'ทุกคนที่อ่าน channel นี้ได้จะอ่าน thread ในนั้นได้ เลือก channel ของคนที่เห็นงานคุณได้') : tr('The bot is in no server yet. You need the right Manage Server to add it', 'บอทยังไม่อยู่ใน server ไหน คุณต้องมีสิทธิ์ Manage Server จึงจะเพิ่มได้')}</p></div>
      {d.places.length > 0 && <Field label={tr('Threads go to', 'เปิด thread ใน')} hint={d.channel ? tr('In another channel the sessions start without threads', 'ถ้าเปลี่ยน channel ต้องส่ง session เข้าไปใหม่') : tr('The bot says hello there, to see whether it may write', 'บอทจะทักใน channel นั้นเพื่อเช็กว่าเขียนได้')}><select value={place?.id ?? ''} onChange={(e) => void api('PUT', `discord/channel/${e.target.value}`, {}).catch(fail)}>{!place && <option value="" disabled>{tr('Pick a channel', 'เลือก channel')}</option>}{servers.map(([id, name]) => <optgroup key={id} label={name}>{d.places.filter((p) => p.guild === id).map((p) => <option key={p.id} value={p.id}>#{p.name}</option>)}</optgroup>)}</select></Field>}
      <div className="row"><a className={`button${d.places.length ? '' : ' primary'}`} href={d.invite} target="_blank" rel="noreferrer">{d.places.length ? tr('Add to another server', 'เพิ่มใน server อื่น') : tr('Add the bot to a server', 'เพิ่มบอทใน server')}</a></div>
    </section>}
    {d.channel && <section className="entry">
      <div><h2>{tr('How to use it', 'วิธีใช้')}</h2></div>
      <ul className="todo">
        <li>{tr('Open a session here, press Share, then Show in the channel. Or type ', 'เปิด session ที่นี่ กดแชร์ แล้วกดส่งเข้า channel หรือพิมพ์ ')}<code>/interline add</code>{tr(' there', ' ใน Discord')}</li>
        <li><code>/interline new</code>{tr(' starts one from Discord. ', ' เริ่ม session ใหม่จาก Discord ส่วน ')}<code>/interline stop</code>{tr(' in its thread stops the work', ' ใน thread หยุดงานที่ทำอยู่')}</li>
        <li>{tr('A session started from Discord reads the last 50 messages of the channel first. One that has a thread there finds and writes to the others that do, and to any that wrote to it first', 'session ที่เริ่มจาก Discord จะอ่าน 50 ข้อความล่าสุดใน channel ก่อน ส่วน session ที่มี thread จะเห็นและส่งข้อความได้เฉพาะ session ที่มี thread ด้วยกัน กับ session ที่เคยส่งข้อความมาหามันก่อน')}</li>
        <li>{tr('What you write in a thread goes to the session as your own words', 'สิ่งที่คุณพิมพ์ใน thread จะเข้า session เป็นคำสั่งของคุณ')}</li>
        <li>{tr('Others can read. What they write waits for you to let it in, unless you allow them below', 'คนอื่นอ่านได้ ข้อความของเขารอคุณกดรับ เว้นแต่คุณอนุญาตไว้ด้านล่าง')}</li>
        <li>{tr('What looks like a key or token is left out, but do not rely on that', 'สิ่งที่ดูเหมือน key หรือ token จะถูกตัดออก แต่อย่าพึ่งส่วนนี้อย่างเดียว')}</li>
      </ul>
    </section>}
    {d.channel && <section className="entry">
      <div><h2>{tr('Folders to work in', 'Folder ที่ให้ใช้งาน')}</h2><p className="muted">{tr('/interline new starts only in one of these, for you as well. The others you let give orders can also show only sessions that work in them', '/interline new เริ่มได้เฉพาะใน folder เหล่านี้ รวมถึงตอนคุณสั่งเอง คนอื่นที่คุณให้สั่งงานก็เอาเข้ามาได้เฉพาะ session ที่ทำงานในนี้')}</p></div>
      {d.folders.length > 0 && <ul className="folk levels">{d.folders.map((f) => { const name = f.split(/[\\/]/).filter(Boolean).pop() ?? f; return <li key={f} className="row grow"><div className="what"><b>{name}</b><small className="path">{f.startsWith(userHome) ? `~${f.slice(userHome.length)}` : f}</small></div><span /><button type="button" className="quiet icon" title={tr(`Take ${name} off the list`, `เอา ${name} ออก`)} aria-label={tr(`Take ${name} off the list`, `เอา ${name} ออก`)} onClick={() => void folders(d.folders.filter((x) => x !== f))}><X aria-hidden="true" /></button></li>; })}</ul>}
      {!d.folders.length && <p><span className="status s-waiting">{tr('Add a folder first. Until then nothing can start from Discord', 'เพิ่ม folder ก่อน ระหว่างนี้เริ่ม session จาก Discord ไม่ได้')}</span></p>}
      <div className="row"><Picker up={false} folder="" add={tr('Add a folder', 'เพิ่ม folder')} onPick={(p) => void folders([...d.folders, p])} /></div>
      <label className="check"><input type="checkbox" checked={d.free} onChange={(e) => void api('PUT', 'discord/free', { on: e.target.checked }).catch(fail)} />{tr('Sessions that start here never ask me for permission', 'session ที่เริ่มจากที่นี่ไม่ต้องรอฉันอนุญาต')}</label>
      <p className="muted">{d.free ? tr('They run any command and change any file on this computer without a check. For people below who are set to ask you first, you are still asked', 'จะรันคำสั่งและแก้ไฟล์ไหนก็ได้ในเครื่องนี้โดยไม่มีตัวตรวจ ส่วนคนด้านล่างที่ตั้งเป็นถามคุณก่อน ยังต้องรอคุณกดเหมือนเดิม') : <>{tr('To allow only some things, such as uploads to Roblox Studio, use ', 'ถ้าอยากอนุญาตแค่บางอย่าง เช่น อัปโหลดขึ้น Roblox Studio ตั้งที่ ')}<a href="#/allowed">{tr('Permissions', 'สิทธิ์')}</a></>}</p>
      <p className="muted">{tr('These sessions follow only the CLAUDE.md or AGENTS.md of the folder, and not the ones for this whole computer', 'session พวกนี้ใช้เฉพาะ CLAUDE.md หรือ AGENTS.md ของ folder นั้น ไม่ใช้ไฟล์ส่วนกลางของเครื่อง')}</p>
    </section>}
    {d.channel && <section className="entry">
      <div><h2>{tr('Who can write without asking', 'ใครส่งข้อความได้เลยโดยไม่ต้องขอ')}</h2><p className="muted">{tr('Their messages go straight into the session and use your quota. Requests for permission are only ever yours to answer', 'ข้อความของเขาเข้า session ทันทีและใช้โควตาของคุณ ส่วนคำขออนุญาตมีแค่คุณที่ตอบได้')}</p></div>
      {allowed.length > 0 && <ul className="folk levels">{allowed.map(({ p, kind, name }) => <li key={p.id} className="row grow"><div className="what"><b>{name}</b></div>
        <select aria-label={tr(`What ${name} may do`, `${name} ทำได้แค่ไหน`)} value={p.full ? 'own' : 'ask'} onChange={(e) => void api('PUT', `discord/people/${p.id}`, { on: e.target.value === 'own' }).catch(fail)}><option value="ask">{tr('Ask me first', 'ถามฉันก่อนแก้')}</option><option value="own">{tr('Same as my orders', 'เหมือนฉันสั่งเอง')}</option></select>
        <button type="button" className="quiet icon" title={tr(`Take ${name} off the list`, `เอา ${name} ออก`)} aria-label={tr(`Take ${name} off the list`, `เอา ${name} ออก`)} onClick={() => void api('DELETE', `discord/${kind}/${p.id}`, {}).catch(fail)}><X aria-hidden="true" /></button></li>)}</ul>}
      {allowed.length > 0 && <ul className="todo">
        <li><b>{tr('Ask me first', 'ถามฉันก่อนแก้')}</b> {tr('The agent asks you before it changes a file or runs a command for them. In sessions of other apps you let each message in first', 'agent ถามคุณก่อนแก้ไฟล์หรือรันคำสั่งจากข้อความของเขา ส่วน session ในแอพอื่น คุณกดรับทีละข้อความก่อน')}</li>
        <li><b>{tr('Same as my orders', 'เหมือนฉันสั่งเอง')}</b> {tr('The session\'s own mode decides, in every app. In auto it changes files and runs commands on this computer without asking you, and they can start sessions, add open ones and stop work with /interline. Give this only to people you would hand the keyboard to', 'ขึ้นกับโหมดของ session นั้นในทุกแอพ ถ้าเป็นโหมด auto จะแก้ไฟล์และรันคำสั่งในเครื่องนี้โดยไม่ถามคุณ และเขาใช้ /interline เริ่ม session เอา session ที่เปิดอยู่เข้ามา และหยุดงานได้ ให้เฉพาะคนที่คุณยอมให้นั่งใช้เครื่องคุณได้')}</li>
      </ul>}
      <Field label={tr('Add a role', 'เพิ่มเป็น role')} hint={<>{tr('For one person, type ', 'ถ้าเพิ่มทีละคน พิมพ์ ')}<code>/interline allow</code>{tr(' in Discord', ' ใน Discord')}</>}><select value="" disabled={!more.length} onChange={(e) => void api('PUT', `discord/roles/${e.target.value}`, {}).catch(fail)}><option value="" disabled>{more.length ? tr('Pick a role', 'เลือก role') : tr('No other role in this server', 'ไม่มี role อื่นใน server นี้')}</option>{more.map((x) => <option key={x.id} value={x.id}>{role(x)}</option>)}</select></Field>
    </section>}
    <section className="entry">
      <div><h2>{tr('On your profile', 'บนโปรไฟล์ของคุณ')}</h2><p className="muted">{tr('While your agents work, Discord shows Interline under your name: which CLIs, how many sessions, for how long, and a button to its page on GitHub. Names of sessions and folders are never shown', 'ระหว่างที่ agent ทำงาน Discord จะแสดง Interline ใต้ชื่อคุณ: ใช้ CLI ไหน กี่ session นานเท่าไร พร้อมปุ่มไปหน้า GitHub ชื่อ session และโฟลเดอร์ไม่ถูกแสดง')}</p></div>
      <label className="check"><input type="checkbox" checked={d.profile.on} disabled={!d.profile.can && !d.profile.on} onChange={(e) => void api('PUT', 'discord/profile', { on: e.target.checked }).catch(fail)} /><span>{tr('Show Interline on my profile', 'แสดง Interline บนโปรไฟล์ของฉัน')}</span></label>
      {!d.profile.can ? <small>{tr('Connect a bot first. Discord shows this only for an application that it knows', 'เชื่อมต่อบอทก่อน Discord แสดงส่วนนี้ให้เฉพาะแอปที่มันรู้จัก')}</small>
        : d.profile.on && <p role="status">{d.profile.error ? <span className="bad">{tr('Discord says: ', 'Discord บอกว่า: ')}{d.profile.error}</span> : d.profile.shown ? <span className="status s-done">{tr('Connected to the Discord app', 'เชื่อมกับแอพ Discord แล้ว')}</span> : d.profile.away ? <span className="status s-stopped">{tr('Open the Discord app on this computer. It does not work with Discord in a browser', 'เปิดแอพ Discord ในเครื่องนี้ ใช้กับ Discord ในเบราว์เซอร์ไม่ได้')}</span> : <span className="status s-running">{tr('Connecting', 'กำลังเชื่อมต่อ')}</span>}</p>}
      {d.profile.on && <small>{tr('It goes away ten minutes after the last work. Nothing shows if Discord is set not to share your activity', 'หายไปเองหลังงานสุดท้ายจบ 10 นาที ถ้าปิดการแชร์กิจกรรมไว้ใน Discord จะไม่แสดง')}</small>}
    </section>
  </main>;
}
