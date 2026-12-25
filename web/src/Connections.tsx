import type { AccountStatus, Agent, RemoteStatus } from './types.ts';
import { useApp } from './api.ts';
import { isFull } from './bits.tsx';
import { agentName } from './LineMap.tsx';
import { tr } from './tr.ts';

export const REMOTE: Record<RemoteStatus['state'], string> = { starting: tr('starting', 'กำลังเปิด'), on: tr('open', 'เปิดอยู่'), you: tr('waiting for you', 'รอคุณ'), retrying: tr('lost, trying again', 'หลุด กำลังลองใหม่') };

/**
 * One line for each account, from the CLI signed in to it on this computer out to the vendor's app,
 * and one interchange where the accounts with the bridge meet. A stretch is coloured only when it really works.
 */
function Network({ statuses }: { statuses: Record<string, AccountStatus> }) {
  const { state } = useApp();
  const rows = state.accounts.filter(isFull).sort((a, b) => Number(a.agent === 'codex') - Number(b.agent === 'codex')).map((a) => {
    const mine = state.remotes.filter((r) => r.agent === a.agent && r.account === a.id), open = mine.filter((r) => r.state === 'on').length, s = statuses[a.id];
    return {
      a, on: open > 0, you: mine.some((r) => r.state === 'you'), bridge: !!s?.bridge,
      remote: open > 1 ? tr(`open for ${open} projects`, `เปิดอยู่ ${open} โปรเจกต์`) : open ? tr('open', 'เปิดอยู่') : mine.some((r) => r.state === 'you') ? tr('waiting for you', 'รอคุณ') : mine.length ? tr('starting', 'กำลังเปิด') : a.billing === 'subscription' ? tr('closed', 'ยังไม่เปิด') : tr('not with this sign-in', 'วิธีล็อกอินนี้เปิดไม่ได้'),
      say: !s ? tr('Checking', 'กำลังเช็ก') : !s.loggedIn ? tr('Not signed in', 'ยังไม่ได้ล็อกอิน') : s.bridge ? ((state.settings.accounts[a.agent] ?? a.agent) === a.id ? tr('Bridge installed, used for helpers', 'ติดสะพานแล้ว เป็นผู้ช่วย') : tr('Bridge installed', 'ติดสะพานแล้ว')) : tr('No bridge', 'ยังไม่ติดสะพาน'),
      ready: !!s?.loggedIn && s.bridge,
    };
  });
  const y = (i: number) => 40 + i * 88, last = y(rows.length - 1);
  return (
    <div className="linemap network">
      <svg viewBox={`0 0 760 ${last + 52}`} role="img" aria-label={rows.map((r) => tr(`${r.a.label}: remote ${r.remote}, ${r.say}`, `${r.a.label}: รีโมต${r.remote} ${r.say}`)).join(', ')}>
        {rows.map((r, i) => (
          <g key={r.a.id} className={`station c-${r.a.agent}`}>
            <line x1={224} x2={660} y1={y(i)} y2={y(i)} className={`track ${r.on ? `c-${r.a.agent}` : 'rest'}`} />
            {[660, 440].map((x) => <g key={x} transform={`translate(${x} ${y(i)})`}><circle className="halo" r="14" /><circle className={`dot ${r.on ? `c-${r.a.agent} full` : r.you && x === 440 ? 'c-you' : 'c-off'}`} r="9" /></g>)}
            <text className="name" x={660} y={y(i) + 32}>{r.a.agent === 'claude' ? tr('Claude app', 'แอพ Claude') : tr('ChatGPT app', 'แอพ ChatGPT')}</text>
            <text className="name" x={440} y={y(i) + 32}>{tr('Remote', 'รีโมต')}</text><text className={`who ${r.you ? 'you' : ''}`} x={440} y={y(i) + 50}>{r.remote}</text>
          </g>
        ))}
        {rows.length > 0 && <rect x={208} y={y(0) - 18} width={32} height={last - y(0) + 36} rx={16} className={`bridge ${(['claude', 'codex'] as const).every((g) => rows.some((r) => r.a.agent === g && r.ready)) ? 'up' : ''}`} />}
        {rows.map((r, i) => (
          <g key={r.a.id} className="station">
            <circle cx={224} cy={y(i)} r={8} className={`c-${r.bridge ? r.a.agent : 'off'} full dot`} />
            <text className="name start" x={0} y={y(i) - 2}>{r.a.label.length > 24 ? `${r.a.label.slice(0, 23)}…` : r.a.label}</text><text className={`who start ${r.ready || !statuses[r.a.id] ? '' : 'you'}`} x={0} y={y(i) + 17}>{r.say}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}

const TRY = [tr('Have Codex review everything I changed before I commit', 'ให้ Codex รีวิวที่แก้ไปทั้งหมดก่อน commit'), tr('Ask Claude where this approach is weak', 'ถาม Claude ว่าแนวทางนี้มีจุดอ่อนตรงไหน'), tr('Use the Feature playbook to build a CSV export page', 'ใช้ playbook Feature ทำหน้า export เป็น CSV')];

export function Connections({ statuses }: { statuses: Record<string, AccountStatus> }) {
  const { state } = useApp();
  const has = (g: Agent) => state.accounts.some((a) => a.agent === g && statuses[a.id]?.bridge), known = state.accounts.filter(isFull).every((a) => statuses[a.id]);
  const you = state.remotes.filter((r) => r.state === 'you');
  return (
    <main className="page">
      <div><h1>{tr('Connections', 'การเชื่อมต่อ')}</h1><p className="muted">{tr('One line is one account, in colour while its remote is open. Accounts with the bridge can call each other', 'หนึ่งเส้นคือหนึ่งบัญชี เส้นมีสีเมื่อรีโมตเปิดอยู่ บัญชีที่ติดสะพานเรียกหากันได้')}</p></div>
      <Network statuses={statuses} />
      {known && !(has('claude') && has('codex')) && <p className="queued">{tr('Install the bridge in both CLIs, so that they can call each other ', 'ติดสะพานให้ทั้งสอง CLI ก่อน จะได้เรียกหากันได้ ')}<a className="button primary" href="#/accounts">{tr('Go to accounts', 'ไปที่บัญชี')}</a></p>}
      {!state.remotes.length && <p className="queued calm">{tr('No remote is open. Claude opens one for each project, Codex one for the whole account ', 'ยังไม่ได้เปิดรีโมต Claude เปิดทีละโปรเจกต์ ส่วน Codex เปิดทั้งบัญชี ')}<span className="row"><a className="button" href="#/projects">{tr('Open Claude remote', 'เปิดรีโมต Claude')}</a><a className="button" href="#/accounts">{tr('Open Codex remote', 'เปิดรีโมต Codex')}</a></span></p>}
      {you.map((r) => <p key={r.key} className="queued"><span><b>{tr('The remote of ', 'รีโมต ')}{state.accounts.find((a) => a.id === r.account)?.label ?? agentName(r.agent)}{tr(' is waiting for you', ' รอคุณ')}</b><br />{r.detail}</span><a className="button" href={r.agent === 'claude' ? '#/projects' : '#/accounts'}>{tr('Go and fix it', 'ไปแก้')}</a></p>)}

      <section className="entry">
        <h2>{tr('Try typing this in any session', 'ลองพิมพ์ใน session ไหนก็ได้')}</h2>
        <ul className="try">{TRY.map((t) => <li key={t}>{t}</li>)}</ul>
      </section>
    </main>
  );
}
