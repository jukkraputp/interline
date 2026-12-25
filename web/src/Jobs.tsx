import { Bot, Layers, SquareTerminal } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Agent, Ask, Job } from './types.ts';
import { api, useApp } from './api.ts';
import { Action, Linked, Markdown, cliName, took, tokens } from './bits.tsx';
import { tr } from './tr.ts';

const ENDED: Record<Exclude<Job['state'], 'running'>, [string, string]> = { done: ['done', tr('Done', 'เสร็จแล้ว')], failed: ['failed', tr('Failed', 'ไม่สำเร็จ')], stopped: ['stopped', tr('Stopped', 'ถูกหยุด')] };
export const running = (all: Job[]) => all.filter((j) => j.state === 'running').length;

/** The helpers of the other vendor that a session is waiting for or has left at work. */
export function useHelpers(native: string | null): Ask[] {
  const { state } = useApp();
  if (!native) return [];
  const runs = new Set(state.runs.filter((r) => r.native === native).map((r) => r.id));
  return state.asks.filter((a) => a.run && runs.has(a.run) && !a.endedAt);
}

/** What a session does beside the conversation: its subagents, the commands it left running, and helpers it called through Interline. */
export function Jobs({ jobs, helpers, talk, agent }: { jobs: Job[]; helpers: Ask[]; /** Left out for a session that is only watched. */ talk?: string; agent: Agent }) {
  const live = jobs.filter((j) => j.state === 'running'), over = jobs.filter((j) => j.state !== 'running').reverse(), n = live.length + helpers.length;
  const [, tick] = useState(0);
  useEffect(() => { if (!n) return; const t = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(t); }, [n]);
  if (!n && !over.length) return null;
  return (
    <details className="jobs">
      <summary><Layers aria-hidden="true" /><span className={n ? 'status s-running' : 'status s-stopped'}>{n ? tr(`${n} in the background`, `เบื้องหลัง ${n} งาน`) : tr(`${over.length} done in the background`, `งานเบื้องหลังจบแล้ว ${over.length} งาน`)}</span><span className="names">{[...live.map((j) => j.name), ...helpers.map((a) => a.task.split('\n')[0])].join(', ')}</span></summary>
      <JobList jobs={jobs} helpers={helpers} talk={talk} />
      {!talk && n > 0 && <p className="hint">{tr('Read from the record of ', 'อ่านจากบันทึกของ ')}{cliName(agent)}{tr('. To stop one, use the window where this session is open', ' ถ้าจะหยุดงานไหน ให้หยุดจากหน้าต่างที่เปิด session นี้')}</p>}
    </details>
  );
}
export const JobList = ({ jobs, helpers, talk }: { jobs: Job[]; helpers: Ask[]; talk?: string | undefined }) => <ul>
  {jobs.filter((j) => j.state === 'running').map((j) => <Row key={j.id} j={j} talk={talk} />)}
  {helpers.map((a) => <Helper key={a.id} a={a} />)}
  {jobs.filter((j) => j.state !== 'running').reverse().map((j) => <Row key={j.id} j={j} talk={talk} />)}
</ul>;
function Row({ j, talk }: { j: Job; talk: string | undefined }) {
  const { fail } = useApp();
  const [open, setOpen] = useState(false), [text, setText] = useState<string | null>(null);
  const live = j.state === 'running', prints = j.kind === 'command' && !!talk;
  useEffect(() => {
    if (!open || !prints) return;
    let on = true;
    const read = () => api<{ text: string }>('GET', `talks/${talk}/jobs/${encodeURIComponent(j.id)}/output`).then((r) => on && setText(r.text), () => {});
    void read();
    const t = live ? setInterval(read, 2000) : undefined;
    return () => { on = false; clearInterval(t); };
  }, [open, prints, live, talk, j.id]);
  const Icon = j.kind === 'command' ? SquareTerminal : j.kind === 'agent' ? Bot : Layers;
  const facts = [j.kind === 'agent' ? `sub-agent${j.who ? ` ${j.who}` : ''}` : j.kind === 'command' ? tr('command', 'คำสั่ง') : tr('task', 'งาน'), j.startedAt > 0 && took(j.startedAt, j.endedAt ?? Date.now()), j.tokens > 0 && `${tokens(j.tokens)} ${tr('tokens', 'token')}`].filter(Boolean).join(', ');
  return (
    <li className="job-row">
      <Icon aria-hidden="true" />
      <div className="what">
        <b>{j.name}</b>
        <small>{facts}</small>
        {live && j.doing && <small className="now-doing"><code>{j.doing}</code></small>}
        <details onToggle={(e) => setOpen(e.currentTarget.open)} className="more"><summary>{tr('Details', 'รายละเอียด')}</summary><div className="paper">
          {j.about && j.about !== j.name && <pre>{j.about}</pre>}
          {!!j.steps.length && <ol className="steps-done">{j.steps.map((s, i) => <li key={i}><code>{s}</code></li>)}</ol>}
          {prints && <pre className="printed">{text === null ? tr('Reading', 'กำลังอ่าน') : text.trimEnd() ? <Linked text={text.trimEnd()} /> : tr('Nothing printed yet', 'ยังไม่ได้พิมพ์อะไรออกมา')}</pre>}
          {j.result && <Markdown text={j.result} />}
          {!prints && !j.steps.length && !j.result && !(j.about && j.about !== j.name) && <p className="muted">{tr('No details yet', 'ยังไม่มีรายละเอียด')}</p>}
        </div></details>
      </div>
      {live ? talk && j.canStop && <Action className="quiet" run={() => api('POST', `talks/${talk}/jobs/${encodeURIComponent(j.id)}/stop`, {}).catch(fail)}>{tr('Stop', 'หยุด')}<span className="sr"> {j.name}</span></Action> : <span className={`status s-${ENDED[j.state as 'done'][0]}`}>{ENDED[j.state as 'done'][1]}</span>}
    </li>
  );
}
function Helper({ a }: { a: Ask }) {
  const { fail } = useApp();
  return (
    <li className="job-row"><i className={`bead c-${a.agent} live`} /><div className="what"><b>{a.task.split('\n')[0]}</b><small>{a.to ? tr(`Waiting for an answer from a ${cliName(a.agent)} session`, `รอคำตอบจาก session ของ ${cliName(a.agent)}`) : tr(`${cliName(a.agent)}, called through Interline`, `${cliName(a.agent)} มาช่วยผ่าน Interline`)}, {took(a.startedAt, Date.now())}</small>{a.activity && <small className="now-doing">{a.activity}</small>}</div>
      {(!a.post || a.post.waits || a.post.got === 'no') && <Action className="quiet" run={() => api('POST', `asks/${a.id}/stop`, {}).catch(fail)}>{a.to ? tr('Stop waiting', 'เลิกรอ') : <>{tr('Stop', 'หยุด')}<span className="sr">{tr(' the helper', ' ผู้ช่วย')}</span></>}</Action>}</li>
  );
}
