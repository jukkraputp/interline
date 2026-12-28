/** The bot that brings sessions into a channel of Discord: how to get one, where it goes, and whose words it takes in. */
import { X } from 'lucide-react';
import { useState } from 'react';
import { api, useApp } from './api.ts';
import { Action, Field } from './bits.tsx';
import { tr } from './tr.ts';

const PORTAL = 'https://discord.com/developers/applications';
export function DiscordPage() {
  const { state: { discord: d }, fail, toast } = useApp(), [token, setToken] = useState(''), [other, setOther] = useState(false);
  const connect = () => api('PUT', 'discord', { token }).then(() => { setToken(''); setOther(false); }, fail);
  const place = d.places.find((p) => p.id === d.channel), servers = [...new Map(d.places.map((p) => [p.guild, p.server]))];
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
        <li>{tr('What you write in a thread goes to the session as your own words', 'สิ่งที่คุณพิมพ์ใน thread จะเข้า session เป็นคำสั่งของคุณ')}</li>
        <li>{tr('Others can read. What they write waits for you to let it in, and uses your quota', 'คนอื่นอ่านได้ ข้อความของเขารอคุณกดรับ และใช้โควตาของคุณ')}</li>
        <li>{tr('What looks like a key or token is left out, but do not rely on that', 'สิ่งที่ดูเหมือน key หรือ token จะถูกตัดออก แต่อย่าพึ่งส่วนนี้อย่างเดียว')}</li>
      </ul>
    </section>}
    {d.trusted.length > 0 && <section className="entry">
      <div><h2>{tr('Let in without asking', 'เข้าได้โดยไม่ต้องกดรับ')}</h2><p className="muted">{tr('The session asks you first for anything it does with their messages. In a session that is open in another app you are still asked to let them in', 'session จะถามคุณก่อนทุกครั้งที่ทำอะไรจากข้อความของเขา ส่วน session ที่เปิดในแอพอื่นยังต้องกดรับ')}</p></div>
      <ul className="folk">{d.trusted.map((p) => <li key={p.id} className="row grow"><div className="what"><b>{p.name}</b></div><Action className="quiet" run={() => api('DELETE', `discord/people/${p.id}`, {}).catch(fail)}><X aria-hidden="true" />{tr('Ask me again', 'ให้ถามก่อน')}</Action></li>)}</ul>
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
