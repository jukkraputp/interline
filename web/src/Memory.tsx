import { useCallback, useEffect, useState } from 'react';
import type { MemorySettings } from './types.ts';
import { api, useApp } from './api.ts';
import { Action, Amount, Field, ram } from './bits.tsx';
import { tr } from './tr.ts';

/** All of this computer's memory as one bar. The mark is where the agents' budget ends. */
function Bar() {
  const { memory: m } = useApp().state;
  const agents = m.items.reduce((n, i) => n + i.currentMb, 0);
  const others = Math.max(0, m.totalMb - m.availableMb - agents - m.interlineMb);
  const pct = (mb: number) => `${Math.min(100, (mb / Math.max(1, m.totalMb)) * 100)}%`;
  return (
    <div className="bar" role="img" aria-label={tr(`Agents use ${ram(agents)}, other programs ${ram(others)}, ${ram(m.availableMb)} of ${ram(m.totalMb)} is free`, `agent ใช้ ${ram(agents)} โปรแกรมอื่นใช้ ${ram(others)} เหลือ ${ram(m.availableMb)} จาก ${ram(m.totalMb)}`)}>
      <i className="agents" style={{ width: pct(agents) }} /><i className="others" style={{ width: pct(others) }} />
      <b style={{ insetInlineStart: pct(m.limits.budgetMb) }} />
    </div>
  );
}
export function Meter() {
  const { memory: m } = useApp().state;
  const agents = m.items.reduce((n, i) => n + i.currentMb, 0);
  const low = m.disk.freeMb < m.disk.reserveMb;
  // It is only in the way while there is room for everything.
  if (!low && !m.queue.length) return null;
  return (
    <a className="meter" href="#/memory">
      <Bar />
      <small>{tr('CLIs use ', 'CLI ใช้ ')}{ram(agents)}{tr(', free ', ', เครื่องเหลือ ')}{ram(m.availableMb)}{m.queue.length > 0 && <span className="you">{tr(', queued ', ', รอคิว ')}{m.queue.length}</span>}{low && <span className="you">{tr(', disk free ', ', ดิสก์เหลือ ')}{ram(m.disk.freeMb)}</span>}</small>
    </a>
  );
}

export function MemoryPage() {
  const { state, fail } = useApp();
  const m = state.memory;
  const sum = (remote: boolean) => m.items.filter((i) => i.remote === remote).reduce((n, i) => n + i.currentMb, 0);
  return (
    <main className="page">
      <h1>{tr('RAM and disk', 'RAM และดิสก์')}</h1>
      <Bar />
      <dl className="facts">
        <div><dt><i className="key agents" />{tr('Helpers', 'ผู้ช่วยที่ถูกเรียก')}</dt><dd>{ram(sum(false))}</dd></div>
        <div><dt><i className="key agents" />{tr('Remotes, and sessions opened here', 'รีโมต และ session ที่เปิดจากที่นี่')}</dt><dd>{ram(sum(true))}</dd></div>
        <div><dt><i className="key others" />{tr('Other programs', 'โปรแกรมอื่น')}</dt><dd>{ram(Math.max(0, m.totalMb - m.availableMb - sum(true) - sum(false) - m.interlineMb))}</dd></div>
        <div><dt><i className="key" />{tr('Free', 'ว่าง')}</dt><dd>{ram(m.availableMb)}</dd></div>
        <div><dt>{tr('Interline itself', 'ตัว Interline เอง')}</dt><dd>{ram(m.interlineMb)}</dd></div>
      </dl>
      {!!m.items.length && (
        <div className="scroll"><table>
          <thead><tr><th>{tr('Running', 'กำลังวิ่ง')}</th><th className="num">{tr('Now', 'ตอนนี้')}</th><th className="num">{tr('Peak', 'สูงสุด')}</th><th className="num">{tr('Processes', 'โปรเซส')}</th></tr></thead>
          <tbody>{m.items.map((i) => (
            <tr key={i.key} className={!i.remote && i.currentMb > m.limits.stepLimitMb * 0.8 ? 'hot' : ''}><td>{i.label}</td><td className="num">{ram(i.currentMb)}</td><td className="num">{ram(i.peakMb)}</td><td className="num">{i.processes}</td></tr>
          ))}</tbody>
        </table></div>
      )}
      {m.queue.map((q) => <div key={q.key} className="queued"><p><b>{q.label}</b>{tr(' is in the queue', ' รอคิว')}<br /><span className="muted">{q.reason}</span></p><Action run={() => api('POST', `asks/${q.key}/start`, {}).catch(fail)}>{tr('Start now', 'เริ่มเลย ไม่ต้องรอ')}</Action></div>)}
      <Limits key={JSON.stringify(m.settings)} settings={m.settings} auto={m.limits} total={m.totalMb} />
      <Disk />
    </main>
  );
}

interface Report { accounts: Record<string, number>; interlineMb: number; oldMb: number; oldPath: string }
function Disk() {
  const { state, fail, toast } = useApp();
  const v = state.memory.disk;
  const [r, setR] = useState<Report | null>(null);
  const [reserve, setReserve] = useState(gb(v.setMb));
  const look = useCallback(() => api<Report>('GET', 'disk').then(setR, fail), [fail]);
  useEffect(() => { void look(); }, [look]);
  return (
    <section className="entry">
      <h2>{tr('Disk', 'ดิสก์')}</h2>
      <p>{tr('Free: ', 'ว่าง ')}<b>{ram(v.freeMb)}</b>{tr(' of ', ' จาก ')}{ram(v.totalMb)}</p>
      {!r ? <p className="muted">{tr('Measuring the folders', 'กำลังวัดขนาดโฟลเดอร์')}</p> : (
        <div className="scroll"><table>
          <thead><tr><th>{tr('Used by', 'ใครใช้')}</th><th className="num">{tr('Size', 'ขนาด')}</th></tr></thead>
          <tbody>
            {state.accounts.map((a) => <tr key={a.id}><td>{a.label} <span className="muted">{tr('session history, plugins', 'ประวัติ session, ปลั๊กอิน')}{a.agent === 'codex' && tr(' and the remote\'s program', ' และตัวรีโมต')}</span></td><td className="num">{ram(r.accounts[a.id] ?? 0)}</td></tr>)}
            <tr><td>Interline</td><td className="num">{ram(r.interlineMb)}</td></tr>
            {r.oldMb > 0 && <tr><td>{tr('worktrees from before version 0.3 ', 'worktree จากเวอร์ชันก่อน 0.3 ')}<span className="muted">{r.oldPath}</span></td><td className="num">{ram(r.oldMb)}</td></tr>}
          </tbody>
        </table></div>
      )}
      <form className="setting" onSubmit={(e) => { e.preventDefault(); api('PUT', 'disk', { reserveMb: Math.round(Number(reserve || 0) * 1024) }).then(() => toast(tr('Reserved space saved', 'บันทึกพื้นที่ที่กันไว้แล้ว')), fail); }}>
        <label className="label" htmlFor="disk-reserve">{tr('Keep at least this much free', 'ต้องเหลือว่างอย่างน้อย')}</label>
        <div className="row"><Amount id="disk-reserve" aria-describedby="disk-reserve-about" unit="GB" min={0} step={0.5} value={reserve} onChange={(e) => setReserve(e.target.value)} placeholder={tr(`Automatic ${gb(v.reserveMb)}`, `อัตโนมัติ ${gb(v.reserveMb)}`)} /><button disabled={reserve === gb(v.setMb)}>{tr('Save', 'บันทึก')}</button></div>
        <p className="hint" id="disk-reserve-about">{tr('Below this, new helpers wait in the queue. When the disk is nearly full, running ones are stopped. Leave empty to work it out from this computer', 'ต่ำกว่านี้ผู้ช่วยตัวใหม่จะรอคิว และใกล้เต็มจะหยุดตัวที่วิ่งอยู่ เว้นว่างไว้เพื่อให้คำนวณจากเครื่องนี้')}</p>
      </form>
    </section>
  );
}

function Limits({ settings, auto, total }: { settings: MemorySettings; auto: MemorySettings; total: number }) {
  const { toast, fail } = useApp();
  const [d, setD] = useState(() => ({ budgetMb: gb(settings.budgetMb), stepLimitMb: gb(settings.stepLimitMb), reserveMb: gb(settings.reserveMb), maxAgents: settings.maxAgents ? String(settings.maxAgents) : '' }));
  const mb = (s: string) => Math.round(Number(s || 0) * 1024);
  const size = (k: 'budgetMb' | 'stepLimitMb' | 'reserveMb', label: string, hint: string) => (
    <Field label={label} hint={hint}><Amount unit="GB" min={0} max={Math.floor(total / 1024)} step={0.25} value={d[k]} onChange={(e) => setD({ ...d, [k]: e.target.value })} placeholder={settings[k] ? tr('Automatic', 'อัตโนมัติ') : tr(`Automatic ${gb(auto[k])}`, `อัตโนมัติ ${gb(auto[k])}`)} /></Field>
  );
  return (
    <form className="entry" onSubmit={(e) => { e.preventDefault(); api('PUT', 'memory', { budgetMb: mb(d.budgetMb), stepLimitMb: mb(d.stepLimitMb), reserveMb: mb(d.reserveMb), maxAgents: Number(d.maxAgents || 0) }).then(() => toast(tr('RAM limits saved', 'บันทึกขีดจำกัด RAM แล้ว')), fail); }}>
      <h2>{tr('RAM limits for helpers', 'ขีดจำกัด RAM ของผู้ช่วย')}</h2>
      <p className="muted">{tr('Only for helpers called over the bridge. Sessions you open yourself are never stopped. Leave empty to work it out from this computer', 'ใช้กับผู้ช่วยที่ถูกเรียกผ่านสะพานเท่านั้น session ที่คุณเปิดเองไม่ถูกหยุด เว้นว่างไว้เพื่อให้คำนวณจากเครื่องนี้')}</p>
      <div className="two">
        {size('budgetMb', tr('Total', 'งบรวม'), tr('Remotes count too. A new helper that would go over it waits in the queue', 'รวมรีโมตด้วย ผู้ช่วยตัวใหม่ที่จะทำให้เกินต้องรอคิว'))}
        {size('stepLimitMb', tr('Limit per helper', 'เพดานต่อผู้ช่วย'), tr('Counts everything it starts. It is stopped above this', 'นับทุกอย่างที่มันเปิด เกินแล้วหยุด'))}
        {size('reserveMb', tr('Kept for the computer', 'กันไว้ให้เครื่อง'), tr('New helpers do not start while less than this is free', 'ถ้าเครื่องเหลือน้อยกว่านี้ ผู้ช่วยตัวใหม่จะยังไม่เริ่ม'))}
        <Field label={tr('At once', 'วิ่งพร้อมกันไม่เกิน')} hint={tr('Helpers only', 'นับเฉพาะผู้ช่วย')}><Amount unit={tr('helpers', 'ตัว')} min={0} max={16} value={d.maxAgents} onChange={(e) => setD({ ...d, maxAgents: e.target.value })} placeholder={tr(`Automatic ${auto.maxAgents}`, `อัตโนมัติ ${auto.maxAgents}`)} /></Field>
      </div>
      <button className="primary">{tr('Save limits', 'บันทึกขีดจำกัด')}</button>
    </form>
  );
}
const gb = (mb: number) => (mb ? String(Math.round((mb / 1024) * 100) / 100) : '');
