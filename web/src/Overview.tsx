import { useState } from 'react';
import type { Ask, RemoteStatus } from './types.ts';
import { api, useApp } from './api.ts';
import { Action, Markdown, ago, ram, tokens, took } from './bits.tsx';
import { agentName } from './LineMap.tsx';

export const REMOTE: Record<RemoteStatus['state'], string> = { starting: 'กำลังเปิด', on: 'เปิดอยู่', you: 'รอคุณ', retrying: 'หลุด กำลังลองใหม่' };

/**
 * Two lines and one interchange. Each vendor's line runs from its own app to its own CLI on this
 * computer. A stretch is coloured only when it really works, so the map is also the status.
 */
function Network({ bridged }: { bridged: { claude: boolean; codex: boolean } }) {
  const { state } = useApp();
  const row = (agent: 'claude' | 'codex', y: number, app: string, cli: string) => {
    const mine = state.remotes.filter((r) => r.agent === agent), on = mine.some((r) => r.state === 'on'), you = mine.some((r) => r.state === 'you');
    const text = on ? 'เปิดอยู่' : you ? 'รอคุณ' : mine.length ? 'กำลังเปิด' : 'ยังไม่เปิด';
    const below = agent === 'codex';
    const label = (x: number, name: string, sub: string, cls = '') => <><text className="name" x={x} y={below ? y + 38 : y - 40}>{name}</text><text className={`who ${cls}`} x={x} y={below ? y + 57 : y - 21}>{sub}</text></>;
    return (
      <g className={`station c-${agent}`}>
        <line x1={90} x2={560} y1={y} y2={y} className="track rest" />
        {on && <line x1={90} x2={560} y1={y} y2={y} className={`track c-${agent}`} />}
        {[90, 325].map((x) => <g key={x} transform={`translate(${x} ${y})`}><circle className="halo" r="15" /><circle className={`dot ${on ? `c-${agent} full` : you && x === 325 ? 'c-you' : 'c-off'}`} r="10" /></g>)}
        {label(90, app, 'มือถือและเว็บ')}{label(325, 'รีโมต', text, you ? 'you' : '')}{label(560, cli, 'บนเครื่องนี้')}
      </g>
    );
  };
  const both = bridged.claude && bridged.codex, half = bridged.claude || bridged.codex;
  return (
    <div className="linemap network">
      <svg viewBox="0 0 720 290" role="img" aria-label={`รีโมต Claude ${state.remotes.some((r) => r.agent === 'claude' && r.state === 'on') ? 'เปิดอยู่' : 'ไม่ได้เปิด'} รีโมต Codex ${state.remotes.some((r) => r.agent === 'codex' && r.state === 'on') ? 'เปิดอยู่' : 'ไม่ได้เปิด'} สะพาน${both ? 'พร้อมทั้งสองทาง' : half ? 'ติดแล้วฝั่งเดียว' : 'ยังไม่ได้ติด'}`}>
        {row('claude', 85, 'แอพ Claude', 'Claude Code')}
        {row('codex', 205, 'แอพ ChatGPT', 'Codex')}
        <g className="station">
          <rect x={542} y={67} width={36} height={156} rx={18} className={`bridge ${both ? 'up' : ''}`} />
          <circle cx={560} cy={85} r={9} className={`c-${bridged.claude ? 'claude' : 'off'} full dot`} /><circle cx={560} cy={205} r={9} className={`c-${bridged.codex ? 'codex' : 'off'} full dot`} />
          <text className="name start" x={594} y={142}>สะพาน</text><text className={`who start ${both ? '' : 'you'}`} x={594} y={161}>{both ? 'พร้อมทั้งสองทาง' : bridged.claude ? 'ฝั่ง Codex ยังไม่ติด' : bridged.codex ? 'ฝั่ง Claude ยังไม่ติด' : 'ยังไม่ได้ติด'}</text>
        </g>
      </svg>
    </div>
  );
}

const TRY = ['ให้ Codex รีวิวที่แก้ไปทั้งหมดก่อน commit', 'ถาม Claude ว่าแนวทางนี้มีจุดอ่อนตรงไหน', 'ใช้ playbook Feature ทำหน้า export เป็น CSV'];

export function Overview({ bridged }: { bridged: { claude: boolean; codex: boolean } }) {
  const { state } = useApp();
  const you = state.remotes.filter((r) => r.state === 'you');
  return (
    <main className="page">
      <h1>ภาพรวม</h1>
      <Network bridged={bridged} />
      {!(bridged.claude && bridged.codex) && <p className="queued">ติดสะพานให้ทั้งสอง CLI ก่อน จะได้เรียกหากันได้ <a className="button primary" href="#/accounts">ไปที่บัญชี</a></p>}
      {!state.remotes.length && <p className="queued">ยังไม่ได้เปิดรีโมต Claude เปิดทีละโปรเจกต์ ส่วน Codex เปิดทั้งบัญชี <span className="row"><a className="button" href="#/projects">เปิดรีโมต Claude</a><a className="button" href="#/accounts">เปิดรีโมต Codex</a></span></p>}
      {you.map((r) => <p key={r.key} className="queued"><span><b>รีโมต {agentName(r.agent)} รอคุณ</b><br />{r.detail}</span><a className="button" href={r.agent === 'claude' ? '#/projects' : '#/accounts'}>ไปแก้</a></p>)}

      <section className="entry">
        <h2>ลองพิมพ์ในแอพของแต่ละเจ้า</h2>
        <ul className="try">{TRY.map((t) => <li key={t}>{t}</li>)}</ul>
      </section>
      <section className="entry">
        <h2>งานที่ข้ามสะพาน</h2>
        {!state.asks.length && <p className="muted">ยังไม่มี งานจะขึ้นที่นี่เมื่อ session ฝั่งหนึ่งเรียกอีกฝั่ง</p>}
        {state.asks.map((a) => <AskRow key={a.id} a={a} />)}
      </section>
    </main>
  );
}

const ASK = { queued: 'รอคิว', running: 'กำลังทำ', done: 'เสร็จ', failed: 'ไม่สำเร็จ', stopped: 'หยุดแล้ว' } as const;
const TONE = { queued: 'waiting', running: 'running', done: 'merged', failed: 'failed', stopped: 'stopped' } as const;
function AskRow({ a }: { a: Ask }) {
  const { state, fail } = useApp();
  const [open, setOpen] = useState(false);
  const from = state.accounts.find((x) => x.id === a.from), busy = a.status === 'queued' || a.status === 'running';
  const now = state.memory.items.find((i) => i.key === a.id);
  return (
    <details className="askrow" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span className="hop"><i className={`bead c-${from?.agent ?? 'shell'}`} /><i className="wire" /><i className={`bead c-${a.agent} ${busy ? 't-running' : ''}`} /></span>
        <span className="what"><b>{a.task.split('\n')[0]}</b><small>{[`${from ? agentName(from.agent) : a.from} เรียก ${agentName(a.agent)}`, a.role, a.folder.split(/[\\/]/).pop(), a.endedAt ? `${took(a.startedAt, a.endedAt)}, ${ago(a.endedAt)}` : a.activity || 'กำลังเริ่ม', now && ram(now.currentMb)].filter(Boolean).join(', ')}</small></span>
        <span className={`status s-${TONE[a.status]}`}>{ASK[a.status]}</span>
      </summary>
      {open && <div className="askbody">
        {busy && <div className="row">{a.status === 'queued' && <Action run={() => api('POST', `asks/${a.id}/start`, {}).catch(fail)}>เริ่มเลย ไม่ต้องรอ</Action>}<Action run={() => api('POST', `asks/${a.id}/stop`, {}).catch(fail)}>หยุดผู้ช่วยตัวนี้</Action></div>}
        <h3>โจทย์ที่ส่งไป</h3><div className="paper"><Markdown text={a.task} /></div>
        {a.output && <><h3>{a.status === 'failed' ? 'สาเหตุ' : 'รายงานกลับ'}</h3><div className="paper"><Markdown text={a.output} /></div></>}
        {a.branch && <p>งานอยู่ที่ branch <code>{a.branch}</code></p>}
        {a.changed && <><h3>ไฟล์ที่เปลี่ยน</h3><pre className="log">{a.changed}</pre></>}
        {a.blocked.length > 0 && <><h3>สิ่งที่ผู้ช่วยทำเองไม่ได้ ส่งกลับให้ session หลัก</h3><pre className="log">{a.blocked.join('\n')}</pre></>}
        <p className="muted">{[a.access === 'write' ? 'แก้ไฟล์ได้' : 'อ่านอย่างเดียว', state.accounts.find((x) => x.id === a.account)?.label, a.model, a.usage && `${tokens(a.usage.input + a.usage.output)} token`, a.peakMb && `RAM สูงสุด ${ram(a.peakMb)}`].filter(Boolean).join(', ')}</p>
      </div>}
    </details>
  );
}
