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

/** One subagent, command or other thing that runs by itself. */
export function Row({ j, talk }: { j: Job; talk: string | undefined }) {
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
/** A helper at work, or a message that has yet to be answered. */
export function Helper({ a }: { a: Ask }) {
  const { state, fail } = useApp(), line = a.task.trim().split('\n')[0]!, first = line.length > 90 ? `${line.slice(0, 88).trimEnd()}…` : line, post = a.to ? a.post : null;
  const to = post && !a.to?.includes('.') && (state.talks.find((t) => t.id === a.to || t.native === a.to) ?? state.sessions.find((n) => n.id === a.to));
  const name = !to ? post?.title : 'title' in to ? to.title : to.name ?? to.asked ?? post?.title, since = took(a.startedAt, Date.now());
  const says = !post ? tr(`Called through Interline, ${since}`, `เรียกผ่าน Interline ${since}`) : post.got === 'yes' ? tr(`Read, at work on it, ${since}`, `อ่านแล้ว กำลังทำ ${since}`) : tr(`Not read yet, ${since}`, `ยังไม่ได้อ่าน ${since}`);
  return (
    <li className="job-row"><i className={`bead c-${a.agent}${!post || post.got === 'yes' ? ' live' : ''}`} /><div className="what">
      <b>{post ? <>{tr('To ', 'ถึง ')}{to ? <a href={`#/${'title' in to ? 's' : 'n'}/${to.id}`}>{name}</a> : name}</> : cliName(a.agent)}</b>
      <small>{says}</small>
      {a.activity && (post ? post.got !== 'yes' && <small>{a.activity}</small> : <small className="now-doing">{a.activity}</small>)}
      <details className="more"><summary>{first}</summary><div className="paper"><Markdown text={a.task} /></div></details>
    </div>
      {(!a.post || a.post.waits || a.post.got === 'no') && <Action className="quiet" run={() => api('POST', `asks/${a.id}/stop`, {}).catch(fail)}>{post ? tr('Stop waiting', 'เลิกรอ') : <>{tr('Stop', 'หยุด')}<span className="sr">{tr(' the helper', ' ผู้ช่วย')}</span></>}</Action>}</li>
  );
}
