import type { RemoteStatus } from './types.ts';
import { useApp } from './api.ts';
import { agentName } from './LineMap.tsx';
import { Now } from './Routes.tsx';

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

      <Now />
      <section className="entry">
        <h2>ลองพิมพ์ในแอพของแต่ละเจ้า</h2>
        <ul className="try">{TRY.map((t) => <li key={t}>{t}</li>)}</ul>
      </section>
    </main>
  );
}
