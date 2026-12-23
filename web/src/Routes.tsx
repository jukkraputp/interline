/**
 * Where work comes from, what happens to it and where it goes next. Every session the person opened
 * is a line of its own. A job leaves it on a branch line to a helper and comes back to it, in the
 * order things happened. Only what crosses the bridge is known, and the page says so for the rest.
 */
import { useEffect, useState, type ReactNode } from 'react';
import type { Agent, Ask, Run, Step } from './types.ts';
import { api, useApp } from './api.ts';
import { Action, Markdown, ago, ram, tokens, took } from './bits.tsx';
import { LineMap } from './LineMap.tsx';

const full = (a: Agent) => (a === 'claude' ? 'Claude Code' : 'Codex');
const app = (a: Agent) => (a === 'claude' ? 'แอพ Claude' : 'แอพ ChatGPT');
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const clock = (t: number) => new Date(t).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
const isBusy = (a: Ask) => a.status === 'queued' || a.status === 'running';

interface Line { run: Run; asks: Ask[]; busy: boolean; last: number }
/** Sessions with their jobs. Jobs from before sessions were told apart are grouped by where they came from. */
function useLines(): Line[] {
  const { state } = useApp();
  const runs = new Map(state.runs.map((r) => [r.id, r]));
  const jobs = new Map<string, Ask[]>();
  for (const a of state.asks) {
    let id = a.run ?? '';
    if (!runs.has(id)) {
      id = `${a.from}:${a.folder}`;
      if (!runs.has(id)) runs.set(id, { id, from: a.from, agent: state.accounts.find((x) => x.id === a.from)?.agent ?? (a.agent === 'claude' ? 'codex' : 'claude'), folder: a.folder, openedAt: a.startedAt, closedAt: a.endedAt ?? a.startedAt, used: true, playbook: null, marks: [] });
    }
    jobs.set(id, [a, ...(jobs.get(id) ?? [])]);
  }
  return [...runs.values()].map((run) => {
    const asks = (jobs.get(run.id) ?? []).sort((x, y) => x.startedAt - y.startedAt);
    return { run, asks, busy: asks.some(isBusy), last: Math.max(run.openedAt, ...asks.map((a) => a.endedAt ?? a.startedAt), ...run.marks.map((m) => m.at)) };
  }).sort((x, y) => Number(y.busy) - Number(x.busy) || Number(!y.run.closedAt) - Number(!x.run.closedAt) || y.last - x.last);
}
const used = (l: Line) => l.asks.length > 0 || !!l.run.playbook;

export function Routes() {
  const lines = useLines();
  const open = lines.filter((l) => used(l) && (l.busy || !l.run.closedAt)), idle = lines.filter((l) => !used(l) && !l.run.closedAt), past = lines.filter((l) => used(l) && !l.busy && l.run.closedAt);
  return (
    <main className="page">
      <div><h1>เส้นทางงาน</h1><p className="muted">หนึ่งเส้นคือหนึ่ง session ที่คุณเปิด งานแยกออกไปหาผู้ช่วยแล้ววิ่งกลับมาที่เส้นเดิม สิ่งที่ session ทำเองดูได้ในแอพของมัน</p></div>
      {open.map((l) => <Route key={l.run.id} l={l} start />)}
      {!open.length && <p className="empty">ตอนนี้ไม่มีงานข้ามไปมา ลองพิมพ์ "ให้ Codex รีวิวที่แก้ไป" ใน session ของ Claude</p>}
      {idle.length > 0 && <section className="entry"><h2>เปิดอยู่ แต่ยังไม่ได้เรียกใคร</h2><ul className="idle">{idle.map(({ run }) => <li key={run.id}><i className={`bead c-${run.agent}`} /><span><b>{full(run.agent)}</b> ใน {base(run.folder)}</span><small>เปิดเมื่อ {clock(run.openedAt)}</small></li>)}</ul></section>}
      {past.length > 0 && <section className="entry"><h2>ก่อนหน้านี้</h2>{past.map((l) => <Route key={l.run.id} l={l} />)}</section>}
    </main>
  );
}
/** The part of it that is moving, for the overview. */
export function Now() {
  const lines = useLines().filter((l) => used(l) && (l.busy || !l.run.closedAt));
  return (
    <section className="entry">
      <div className="row grow"><h2>งานตอนนี้</h2><a className="button" href="#/routes">ดูเส้นทางทั้งหมด</a></div>
      {lines.slice(0, 3).map((l) => <Route key={l.run.id} l={l} start brief />)}
      {!lines.length && <p className="muted">ยังไม่มี งานจะขึ้นที่นี่เมื่อ session ฝั่งหนึ่งเรียกอีกฝั่ง</p>}
    </section>
  );
}

/** The step the session was last heard of at. `over` once it has said that the playbook is finished. */
function where(l: Line): { step?: Step; next?: Step; back?: Step; over: boolean; asked: boolean; passed: Set<string> } {
  const steps = l.run.playbook?.steps ?? [];
  const heard = [...l.run.marks.map((m) => ({ id: m.step, at: m.at, asked: false })), ...l.asks.filter((a) => a.step && a.startedAt >= (l.run.playbook?.at ?? 0)).map((a) => ({ id: a.step!, at: a.startedAt, asked: true }))].sort((a, b) => a.at - b.at);
  const now = heard.at(-1), over = now?.id === 'done';
  const i = steps.findIndex((s) => s.id === now?.id), step = steps[i];
  const goto = step && 'onFail' in step ? step.onFail?.goto : undefined;
  const found = { over, asked: !!now?.asked, passed: new Set(over ? steps.map((s) => s.id) : steps.slice(0, Math.max(i, 0)).map((s) => s.id)) };
  const next = steps[i + 1], back = steps.find((s) => s.id === goto);
  return { ...found, ...(step ? { step, ...(next ? { next } : {}), ...(back ? { back } : {}) } : {}) };
}
const doer = (s: Step, me: Agent) => (s.kind === 'approve' ? 'คุณ' : s.kind === 'shell' ? full(me) : s.kind === 'race' ? s.workers.map((w) => full(w.agent)).join(' กับ ') : full(s.agent));

/** Where it goes from here, in one or two sentences. */
function Ahead({ l }: { l: Line }) {
  const { run, asks } = l, me = full(run.agent), w = where(l), busy = asks.filter(isBusy);
  const then = w.next ? <> จากนั้น <b>{w.next.title}</b> โดย {doer(w.next, run.agent)}{w.back && <> แต่ถ้าไม่ผ่าน กลับไป <b>{w.back.title}</b></>}</> : w.step && !w.over ? <> แล้วจบ playbook{w.back && <> แต่ถ้าไม่ผ่าน กลับไป <b>{w.back.title}</b></>}</> : null;
  if (busy.length) return <p>รอผู้ช่วย {[...new Set(busy.map((a) => full(a.agent)))].join(' กับ ')}{busy.length > 1 && ` ${busy.length} ตัว`} ส่งผลกลับ {me}{then}</p>;
  if (w.over) return <p>จบ playbook แล้ว{run.closedAt && ' และปิด session ไปแล้ว'}</p>;
  if (run.closedAt) return <p>ปิด session แล้ว{w.step && <> ค้างอยู่ที่ <b>{w.step.title}</b></>}</p>;
  if (w.step?.kind === 'approve') return <p><b className="you">รอคุณตอบใน{app(run.agent)}</b>{then}</p>;
  if (w.step) return <p>{w.asked ? <>{me} ได้ผลของ <b>{w.step.title}</b> แล้ว</> : <>{me} กำลังทำ <b>{w.step.title}</b></>}{then}</p>;
  return <p>งานอยู่ที่ {me} ซึ่งเป็นคนตัดสินใจว่าจะทำอะไรต่อ ดูได้ใน{app(run.agent)}</p>;
}

/** `brief` leaves out what is over and done with. */
function Route({ l, start = false, brief = false }: { l: Line; start?: boolean; brief?: boolean }) {
  const [open, setOpen] = useState(start);
  const [, tick] = useState(0);
  useEffect(() => { if (!l.busy) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [l.busy]);
  const { run, asks } = l, w = where(l), book = run.playbook;
  const waiting = !l.busy && !run.closedAt && w.step?.kind === 'approve';
  const say = l.busy ? ['running', 'กำลังทำ'] : waiting ? ['waiting', 'รอคุณ'] : run.closedAt ? ['stopped', ago(l.last)] : ['merged', 'เปิดอยู่'];
  return (
    <details className="route" open={open} onToggle={(e) => { if (e.target === e.currentTarget) setOpen(e.currentTarget.open); }}>
      <summary>
        <i className={`bead c-${run.agent}`} />
        <span className="what"><b>{full(run.agent)} ใน {base(run.folder)}</b><small>{[book && `playbook ${book.name}`, asks.length ? `เรียกผู้ช่วย ${asks.length} ครั้ง` : 'ยังไม่ได้เรียกผู้ช่วย'].filter(Boolean).join(', ')}</small></span>
        <span className={`status s-${say[0]}`}>{say[1]}</span>
      </summary>
      {open && <>
        {book && <LineMap steps={book.steps} at={w.over ? undefined : w.step?.id} passed={w.passed} />}
        <Track l={l} brief={brief} />
      </>}
    </details>
  );
}

type Event = { at: number; kind: 'open' } | { at: number; kind: 'mark'; step: Step } | { at: number; kind: 'out' | 'back'; ask: Ask };
const X = (lane: number) => 14 + lane * 26, Y = 20;

function Track({ l, brief }: { l: Line; brief: boolean }) {
  const { run, asks } = l, steps = run.playbook?.steps ?? [];
  const past: Event[] = [
    ...run.marks.flatMap((m): Event[] => { const step = steps.find((s) => s.id === m.step); return step ? [{ at: m.at, kind: 'mark', step }] : []; }),
    ...asks.flatMap((ask): Event[] => [{ at: ask.startedAt, kind: 'out', ask }, ...(ask.endedAt ? [{ at: ask.endedAt, kind: 'back' as const, ask }] : [])]),
  ].sort((a, b) => a.at - b.at || (a.kind === 'back' ? -1 : 1));
  const live = past.filter((e) => e.kind === 'out' && isBusy(e.ask));
  const events: Event[] = [{ at: run.openedAt, kind: 'open' }, ...(brief ? (live.length ? live : past.slice(-1)) : past)];
  // Helpers that work at the same time each get a branch line of their own.
  const lanes = new Map<string, number>(), free: boolean[] = [];
  let most = 0;
  const rows = events.map((e) => {
    const before = [...lanes].map(([id, lane]) => ({ lane, agent: asks.find((a) => a.id === id)!.agent }));
    let lane = 0;
    if (e.kind === 'out') { lane = 1; while (free[lane] === false) lane++; free[lane] = false; lanes.set(e.ask.id, lane); most = Math.max(most, lane); }
    if (e.kind === 'back') { lane = lanes.get(e.ask.id) ?? 1; free[lane] = true; lanes.delete(e.ask.id); most = Math.max(most, lane); }
    return { e, lane, through: before.filter((b) => b.lane !== lane) };
  });
  const still = [...lanes].map(([id, lane]) => ({ lane, agent: asks.find((a) => a.id === id)!.agent }));
  const width = X(most) + 16, me = run.agent;
  const rail = (lane: number, agent: Agent, y1: number | string, y2: number | string, dash = false) => <line key={`${lane}-${y1}`} x1={X(lane)} x2={X(lane)} y1={y1} y2={y2} className={`rail c-${agent}${dash ? ' soon' : ''}`} />;
  return (
    <ol className="track-rows">
      {rows.map(({ e, lane, through }, i) => {
        const a = e.kind === 'out' || e.kind === 'back' ? e.ask : null;
        return (
          <li key={i} style={{ paddingInlineStart: width }}>
            <svg width={width} aria-hidden="true">
              {rail(0, me, i ? -1 : Y, '100%')}
              {through.map((t) => rail(t.lane, t.agent, -1, '100%'))}
              {a && e.kind === 'out' && <><path className={`rail c-${a.agent}`} d={`M${X(0)} 0 C${X(0)} ${Y - 4},${X(lane)} 0,${X(lane)} ${Y}`} />{rail(lane, a.agent, Y, '100%')}</>}
              {a && e.kind === 'back' && <path className={`rail c-${a.agent}`} d={`M${X(lane)} 0 C${X(lane)} ${Y},${X(0)} 0,${X(0)} ${Y}`} />}
              <circle cx={X(e.kind === 'out' ? lane : 0)} cy={Y} r={e.kind === 'mark' ? 4 : 7} className={`dot c-${e.kind === 'out' ? a!.agent : me}${a && isBusy(a) ? ' live' : ' full'}`} />
            </svg>
            {e.kind === 'open' ? <Stop at={run.openedAt}><p>คุณเปิด session ของ <b>{full(me)}</b></p></Stop> : e.kind === 'mark' ? <Stop at={e.at}><p><b>{e.step.title}</b>{e.step.kind === 'approve' ? ` ถามคุณใน${app(me)}` : ` ${full(me)} ทำเอง`}</p></Stop> : e.kind === 'out' ? <Out a={e.ask} me={me} steps={steps} /> : <Back a={e.ask} me={me} />}
          </li>
        );
      })}
      <li className="ahead" style={{ paddingInlineStart: width }}>
        <svg width={width} aria-hidden="true">
          {rail(0, me, rows.length ? 0 : Y, Y, !!still.length || !run.closedAt)}
          {still.map((s) => <path key={s.lane} className={`rail soon c-${s.agent}`} d={`M${X(s.lane)} 0 C${X(s.lane)} ${Y},${X(0)} 0,${X(0)} ${Y}`} />)}
          <circle cx={X(0)} cy={Y} r="7" className={`dot c-${me}${run.closedAt ? ' full' : ''}`} />
        </svg>
        <div className="stop"><small>{run.closedAt ? 'จบ' : 'ต่อไป'}</small><Ahead l={l} /></div>
      </li>
    </ol>
  );
}
function Stop({ at, children }: { at: number; children: ReactNode }) { return <div className="stop"><small>{clock(at)}</small><div>{children}</div></div>; }

/** A job on its way to a helper, and what the helper is doing with it. */
function Out({ a, me, steps }: { a: Ask; me: Agent; steps: Step[] }) {
  const { state, fail } = useApp();
  const now = state.memory.items.find((i) => i.key === a.id), step = steps.find((s) => s.id === a.step), role = state.roles.find((r) => r.id === a.role)?.name ?? a.role;
  const [first = '', ...rest] = a.task.trim().split('\n');
  const long = rest.join('').trim() || first.length > 140;
  return (
    <Stop at={a.startedAt}>
      <p>{full(me)} ส่งงานให้<b>ผู้ช่วย {full(a.agent)}</b>{role && <> ในบทบาท <b>{role}</b></>}{step && <> สำหรับ step <b>{step.title}</b></>}</p>
      <p className="job">{first.length > 140 ? `${first.slice(0, 139)}…` : first}</p>
      <small>{[a.access === 'write' ? 'แก้ไฟล์ได้' : 'อ่านอย่างเดียว', state.accounts.filter((x) => x.agent === a.agent).length > 1 && state.accounts.find((x) => x.id === a.account)?.label, a.model].filter(Boolean).join(', ')}</small>
      {isBusy(a) && <div className="doing" role="status">
        <span><b>{a.status === 'queued' ? 'รอคิว' : 'ตอนนี้'}</b> {a.activity || 'กำลังเริ่ม'}</span>
        <small>{[took(a.startedAt, Date.now()), now && ram(now.currentMb)].filter(Boolean).join(', ')}</small>
        <span className="row">{a.status === 'queued' && <Action run={() => api('POST', `asks/${a.id}/start`, {}).catch(fail)}>เริ่มเลย ไม่ต้องรอ</Action>}<Action run={() => api('POST', `asks/${a.id}/stop`, {}).catch(fail)}>หยุด</Action></span>
      </div>}
      {long && <details className="more"><summary>อ่านโจทย์เต็ม</summary><div className="paper"><Markdown text={a.task} /></div></details>}
    </Stop>
  );
}
/** The report back to the session, and what it leaves behind. */
function Back({ a, me }: { a: Ask; me: Agent }) {
  const files = a.changed.split('\n').filter((s) => s.trim()).length, fail = a.status === 'failed', off = a.status === 'stopped';
  const said = a.output.split('\n').map((s) => s.replace(/[#*`]/g, '').trim()).filter(Boolean);
  const judged = /^Verdict: (PASS|FAIL)/.exec(said[0] ?? '')?.[1], gist = said[judged ? 1 : 0] ?? '';
  return (
    <Stop at={a.endedAt!}>
      <p>{off ? <><b>ผู้ช่วย {full(a.agent)}</b> ถูกหยุดกลางทาง</> : fail ? <><b className="bad">ผู้ช่วย {full(a.agent)} ทำไม่สำเร็จ</b> แจ้งกลับ {full(me)}</> : <><b>ผู้ช่วย {full(a.agent)}</b> ส่งผลกลับ {full(me)}{judged && <> <span className={`status s-${judged === 'PASS' ? 'merged' : 'failed'}`}>{judged === 'PASS' ? 'ผ่าน' : 'ไม่ผ่าน'}</span></>}</>}</p>
      {gist && <p className="job">{gist.length > 160 ? `${gist.slice(0, 159)}…` : gist}</p>}
      <small>{[`ใช้เวลา ${took(a.startedAt, a.endedAt!)}`, files > 0 && `แก้ ${files} ไฟล์`, a.usage && `${tokens(a.usage.input + a.usage.output)} token`, a.peakMb && `RAM สูงสุด ${ram(a.peakMb)}`].filter(Boolean).join(', ')}</small>
      {a.branch && <p>งานไปอยู่ที่ branch <code>{a.branch}</code></p>}
      {a.blocked.length > 0 && <p>ฝากให้ {full(me)} ทำต่อ {a.blocked.length} อย่าง เพราะเกินสิทธิ์ผู้ช่วย</p>}
      {(a.output || files > 0) && <details className="more"><summary>อ่านรายงาน{files > 0 && 'และไฟล์ที่แก้'}</summary>
        {a.output && <div className="paper"><Markdown text={a.output} /></div>}
        {files > 0 && <pre className="paper">{a.changed.trim()}</pre>}
        {a.blocked.length > 0 && <pre className="paper">{a.blocked.join('\n')}</pre>}
      </details>}
    </Stop>
  );
}
