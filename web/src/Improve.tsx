/**
 * Playbooks that get better a round at a time. The person picks bugs that were fixed before as the
 * measure, starts a run, and decides at the end whether its outcome is used.
 */
import { useEffect, useMemo, useState } from 'react';
import YAML from 'yaml';
import type { Case, Edit, Effort, Pipeline, Score } from './types.ts';
import { api, useApp } from './api.ts';
import { Action, Diff, Field, ago, base, took } from './bits.tsx';
import { tr } from './tr.ts';

const sum = (s: Score) => Object.values(s.cases).reduce(([p, n], [a, b]) => [p + a, n + b], [0, 0]) as [number, number];
const of = (s: Score) => { const [p, n] = sum(s); return tr(`${p} of ${n} passed`, `ผ่าน ${p} จาก ${n}`); };

export function ImprovePage() {
  const { state } = useApp();
  const { cases, efforts } = state.improve;
  const [adding, setAdding] = useState(false);
  const running = efforts.find((e) => e.stage === 'running'), past = efforts.filter((e) => e.stage !== 'running');
  return (
    <main className="page">
      <div><h1>{tr('Improve playbooks', 'ปรับปรุง playbook')}</h1><p className="muted">{tr('An agent rewrites the instructions of a playbook and its roles, one at a time, and tries them on bugs you have already fixed. Only what fixes more of them is kept. It can change words only, not tests, permissions or commands, and your files change only when you accept', 'ให้ agent ปรับคำสั่งของ playbook และบทบาททีละจุด แล้วลองกับ bug ที่คุณเคยแก้ไปแล้ว เก็บเฉพาะแบบที่แก้ได้มากขึ้น มันแก้ได้แค่ข้อความ ไม่แตะเทสต์ สิทธิ์ หรือคำสั่งที่รัน และไฟล์ของคุณเปลี่ยนเมื่อคุณกดรับเท่านั้น')}</p></div>
      {running ? <Report e={running} /> : <Begin good={cases.filter((c) => c.fit === 'good').length} />}
      <section className="entry">
        <div className="row grow"><div><h2>{tr('Test cases', 'งานทดสอบ')}</h2><p className="muted">{tr('Bugs that were fixed in a commit that also brought tests. Those tests are the judge, and the agent does not see them', 'bug ที่แก้แล้วและมีเทสต์มากับ commit เทสต์นั้นเป็นตัวตัดสิน และ agent จะไม่เห็น')}</p></div>{!adding && <button className={cases.length ? '' : 'primary'} onClick={() => setAdding(true)}>{tr('Add a test case', 'เพิ่มงานทดสอบ')}</button>}</div>
        {adding && <Add done={() => setAdding(false)} />}
        <ul className="now">{cases.map((c) => <CaseRow key={c.id} c={c} locked={!!running} />)}</ul>
      </section>
      {past.length > 0 && <section className="entry"><h2>{tr('Earlier runs', 'ที่ผ่านมา')}</h2>{past.map((e, i) => <details key={e.id} className="route" open={i === 0}><summary><span className="what"><b>{e.name}</b><small>{ago(e.startedAt)}</small></span><span className={`status s-${e.edits.length ? 'done' : e.stage === 'failed' ? 'failed' : 'stopped'}`}>{e.saved.length ? tr('Accepted', 'รับแล้ว') : e.edits.length ? tr('Better', 'ดีขึ้น') : e.stage === 'failed' ? tr('Failed', 'ไม่สำเร็จ') : e.stage === 'stopped' ? tr('Stopped early', 'หยุดก่อนจบ') : tr('No better', 'ไม่ดีขึ้น')}</span></summary><Report e={e} /></details>)}</section>}
    </main>
  );
}

function CaseRow({ c, locked }: { c: Case; locked: boolean }) {
  const { fail } = useApp();
  const [tone, say] = c.fit === 'good' ? ['done', tr('Works', 'ใช้ได้')] : c.fit === 'bad' ? ['failed', tr('Does not work', 'ใช้ไม่ได้')] : ['running', tr('Checking', 'กำลังตรวจ')];
  return <li className="place"><span className="what"><b>{c.name}</b><small>{base(c.folder)}, <code>{c.check}</code></small>{c.detail && <small className={c.fit === 'bad' ? 'bad pre' : ''} role={c.fit === 'checking' ? 'status' : undefined}>{c.detail}</small>}</span><span className={`status s-${tone}`}>{say}</span>{c.fit !== 'checking' && <Action className="quiet" disabled={locked} run={() => api('DELETE', `improve/cases/${c.id}`, {}).catch(fail)}>{tr('Delete', 'ลบ')}</Action>}</li>;
}

interface Commit { sha: string; subject: string; at: number; tests: string[] }
function Add({ done }: { done: () => void }) {
  const { state, fail } = useApp();
  const [folder, setFolder] = useState(state.projects[0]?.path ?? '');
  const [found, setFound] = useState<Commit[] | null>(null);
  const [error, setError] = useState('');
  const [pick, setPick] = useState<Commit | null>(null);
  const [prompt, setPrompt] = useState('');
  const [check, setCheck] = useState('');
  useEffect(() => {
    if (!folder) return;
    let on = true;
    setFound(null); setPick(null); setError(''); setCheck(state.projects.find((p) => p.path === folder)?.test ?? '');
    api<Commit[]>('POST', 'improve/commits', { folder }).then((c) => { if (on) setFound(c); }, (e: Error) => { if (on) setError(e.message); });
    return () => { on = false; };
  }, [folder]);
  if (!state.projects.length) return <p className="queued calm"><span>{tr('Add a project first, then pick a bug from its history', 'เพิ่มโปรเจกต์ก่อน แล้วเลือก bug จากประวัติของโปรเจกต์นั้น')}</span><a className="button" href="#/projects">{tr('Go to projects', 'ไปที่โปรเจกต์')}</a></p>;
  return (
    <form className="finder" onSubmit={(e) => e.preventDefault()}>
      <Field label={tr('Project', 'โปรเจกต์')}><select value={folder} onChange={(e) => setFolder(e.target.value)}>{state.projects.map((p) => <option key={p.path} value={p.path}>{base(p.path)}</option>)}</select></Field>
      {error && <p className="alert" role="alert">{error}</p>}
      {!found && !error && <p className="muted" role="status">{tr('Reading the history', 'กำลังอ่านประวัติ')}</p>}
      {found && !found.length && <p className="muted">{tr('No commit among the latest 400 changes code and adds tests at the same time. The tests have to be in files of their own, such as ', 'ไม่พบ commit ที่แก้โค้ดและเพิ่มเทสต์พร้อมกันใน 400 commit ล่าสุด เทสต์ต้องอยู่ในไฟล์แยก เช่น ')}<code>client.test.ts</code>{tr(', or in a folder named ', ' หรือในโฟลเดอร์ ')}<code>tests</code></p>}
      {!!found?.length && !pick && <ul className="fixes">{found.map((c) => <li key={c.sha}><button type="button" className="plain" onClick={() => { setPick(c); setPrompt(''); }}><span className="what"><b>{c.subject}</b><small>{ago(c.at)}, {c.tests.map(base).join(', ')}</small></span></button></li>)}</ul>}
      {pick && <>
        <div className="row grow"><span className="what"><b>{pick.subject}</b><small>{pick.tests.join(', ')}</small></span><button type="button" onClick={() => setPick(null)}>{tr('Pick another commit', 'เลือก commit อื่น')}</button></div>
        <Field label={tr('The task for the agent', 'โจทย์ที่จะให้ agent')} hint={tr('Describe what you saw when you met the bug. If you say how to fix it, the result does not show whether the playbook got better', 'เขียนอาการเหมือนตอนที่คุณเจอ bug ถ้าบอกวิธีแก้ไปด้วย จะวัดไม่ได้ว่า playbook ดีขึ้น')}><textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={tr('Paying while the server answers 503 shows an error at once. The payment should go through when the server is back', 'กดจ่ายเงินตอน server ตอบ 503 แล้วขึ้น error ทันที ควรจ่ายสำเร็จเมื่อ server กลับมา')} /></Field>
        <Field label={tr('Check command', 'คำสั่งตรวจ')} hint={tr('Passes when it ends with code 0. Runs on your computer outside the sandbox, as when you run tests yourself. Naming only this bug\'s test file is faster', 'ผ่านเมื่อจบด้วยรหัส 0 รันบนเครื่องคุณนอก sandbox เหมือนรันเทสต์เอง เจาะจงไฟล์เทสต์ของ bug นี้จะเร็วกว่า')}><input className="mono" value={check} onChange={(e) => setCheck(e.target.value)} placeholder="npm test -- client.test.ts" /></Field>
        <div className="row"><Action className="primary" disabled={!prompt.trim() || !check.trim()} run={() => api('POST', 'improve/cases', { folder, commit: pick.sha, prompt, check }).then(done, fail)}>{tr('Add and check that it works', 'เพิ่มและตรวจว่าใช้ได้')}</Action><button type="button" onClick={done}>{tr('Do not add', 'ไม่เพิ่ม')}</button></div>
      </>}
      {!pick && <div className="row"><button type="button" onClick={done}>{tr('Close', 'ปิด')}</button></div>}
    </form>
  );
}

function Begin({ good }: { good: number }) {
  const { state, fail } = useApp();
  const usable = state.pipelines.filter((p) => p.source === 'personal' && !p.steps.some((s) => s.kind === 'race'));
  const [id, setId] = useState(usable[0]?.id ?? '');
  const [repeats, setRepeats] = useState(2), [rounds, setRounds] = useState(3), [own, setMax] = useState<number | null>(null);
  const p = usable.find((x) => x.id === id), agents = p?.steps.filter((s) => s.kind === 'agent').length ?? 0;
  if (!good) return null;
  // Before anything, once a round, and once more to confirm. Going back after a review costs more.
  const about = good * repeats * agents * (rounds + 2) + rounds, max = own ?? Math.min(500, Math.ceil((about * 1.5) / 10) * 10);
  return (
    <section className="entry">
      <h2>{tr('Start a run', 'เริ่มปรับ')}</h2>
      <div className="grid">
        <Field label="Playbook"><select value={id} onChange={(e) => setId(e.target.value)}>{usable.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
        <Field label={tr('Tries for each case', 'ลองงานละกี่ครั้ง')}><input type="number" min={1} max={5} value={repeats} onChange={(e) => setRepeats(Number(e.target.value))} /></Field>
        <Field label={tr('Rounds at most', 'ปรับไม่เกินกี่รอบ')}><input type="number" min={1} max={10} value={rounds} onChange={(e) => setRounds(Number(e.target.value))} /></Field>
        <Field label={tr('Agent calls at most', 'เรียก agent ไม่เกินกี่ครั้ง')}><input type="number" min={1} max={500} value={max} onChange={(e) => setMax(Number(e.target.value))} /></Field>
      </div>
      <p className="muted">{tr('All rounds together call an agent at least about ', 'ถ้าครบทุกรอบจะเรียก agent อย่างน้อยประมาณ ')}{about}{tr(' times, on the quota of the accounts the playbook names. It stops as soon as the limit is reached.', ' ครั้ง ใช้โควตาของบัญชีที่ playbook ตั้งไว้ ถึงเพดานแล้วจะหยุดทันที')}{about > max && <b className="you">{tr(' The limit is lower than that now, so it may stop before it finds anything', ' เพดานตอนนี้น้อยกว่าที่ต้องใช้ อาจหยุดก่อนได้ผล')}</b>}</p>
      {good < 5 && <p className="muted">{tr('There are ', 'ตอนนี้มี ')}{good}{tr(' cases now, so a difference may be luck alone. 5 to 10 give a better answer', ' งาน ผลที่ต่างกันอาจเป็นแค่ความบังเอิญ 5 ถึง 10 งานจะเชื่อถือได้มากกว่า')}</p>}
      <Action className="primary" disabled={!p} run={() => api('POST', 'improve', { playbook: id, repeats, rounds, maxTurns: max }).catch(fail)}>{tr('Start', 'เริ่มปรับ')}</Action>
    </section>
  );
}

function Report({ e }: { e: Effort }) {
  const { state, fail, toast } = useApp();
  const live = e.stage === 'running';
  const [, tick] = useState(0);
  useEffect(() => { if (!live) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [live]);
  const name = (t: string) => { const [kind, id] = t.split(':') as [string, string]; return kind === 'role' ? tr(`Role ${state.roles.find((r) => r.id === id)?.name ?? id}`, `บทบาท ${state.roles.find((r) => r.id === id)?.name ?? id}`) : `step ${state.pipelines.find((p) => p.id === e.playbook)?.steps.find((s) => s.id === id)?.title ?? id}`; };
  const take = async () => {
    try { await api('POST', `improve/${e.id}/take`, { files: await files(e) }); toast(tr(`${e.name} now uses the new version`, `${e.name} ใช้แบบใหม่แล้ว`)); } catch (x) { fail(x); }
  };
  // A role may be shared, and the change was only tried in this playbook.
  const shared = useMemo(() => state.pipelines.filter((p) => p.id !== e.playbook && p.steps.some((s) => s.kind === 'agent' && e.edits.some((x) => x.target === `role:${s.role}`))).map((p) => p.name), [state.pipelines, e]);
  return (
    <section className={live ? 'entry effort' : 'effort'}>
      {live && <div className="row grow"><div><h2>{tr('Improving ', 'กำลังปรับ ')}{e.name}</h2><p role="status">{e.activity}</p></div><Action run={() => api('POST', 'improve/stop', {}).catch(fail)}>{tr('Stop', 'หยุด')}</Action></div>}
      <p className="muted">{tr('Agent calls: ', 'เรียก agent แล้ว ')}{e.turns}{tr(' of ', ' จาก ')}{e.maxTurns}{tr('. Time: ', ' ครั้ง ใช้เวลา ')}{took(e.startedAt, e.endedAt ?? Date.now())}</p>
      {e.base && <ol className="tries">
        <li><b>{tr('Original', 'แบบเดิม')}</b><Bar s={e.base} /><span>{of(e.base)}</span></li>
        {e.attempts.map((a, i) => <li key={i} className={a.kept ? '' : 'dropped'}><b>{tr('Round ', 'รอบ ')}{i + 1}</b>{a.score ? <Bar s={a.score} /> : <span />}<span>{a.score ? of(a.score) : tr('Not tried', 'ไม่ได้ลอง')}{a.kept ? tr(', kept', ', เก็บ') : tr(', dropped', ', ไม่เก็บ')}</span><details className="more"><summary>{name(a.target)}: {a.why}</summary>{a.refused && <p className="bad">{a.refused}</p>}<Diff text={lines(a)} /></details></li>)}
        {e.last && <li><b>{tr('Again', 'ลองซ้ำ')}</b><Bar s={e.last} /><span>{of(e.last)}</span></li>}
      </ol>}
      {e.note && <p className={e.stage === 'failed' ? 'alert' : 'queued calm'}>{e.note}</p>}
      {e.edits.length > 0 && <>
        <p>{tr('Still better than the original when tried again', 'ลองซ้ำแล้วยังดีกว่าเดิม')}{e.chance !== null && <>{tr('. If nothing had really improved, luck alone would do this in about ', ' ถ้าไม่มีอะไรดีขึ้นจริง ผลต่างขนาดนี้ก็ยังเกิดเองได้ราว ')}{Math.max(1, Math.round(e.chance * 100))}%{e.chance > 0.1 && <b className="you">{tr(', which is still a lot. More test cases would make it surer', ' ซึ่งยังสูง เพิ่มงานทดสอบจะมั่นใจกว่านี้')}</b>}</>}</p>
        {e.edits.map((x) => <div key={x.target}><h3>{name(x.target)}</h3><Diff text={lines(x)} /></div>)}
        {shared.length > 0 && !e.saved.length && <p className="queued calm">{tr('This role is also used in ', 'บทบาทนี้ใช้ใน ')}{shared.join(', ')}{tr(', which was not tried in this run', ' ด้วย ซึ่งไม่ได้ลองในรอบนี้')}</p>}
        <div className="row">{e.saved.length ? <><span className="status s-done">{tr('In use', 'ใช้อยู่')}</span><Action run={() => api('POST', `improve/${e.id}/undo`, {}).then(() => toast(tr('Back to the original', 'กลับไปใช้แบบเดิมแล้ว')), fail)}>{tr('Undo', 'ย้อนกลับ')}</Action></> : <Action className="primary" run={take}>{tr('Use the new version', 'ใช้แบบใหม่')}</Action>}</div>
      </>}
    </section>
  );
}
const Bar = ({ s }: { s: Score }) => { const [p, n] = sum(s); return <span className="score" aria-hidden="true"><i style={{ width: `${n ? (p / n) * 100 : 0}%` }} /></span>; };

/** Whole lines, those that stay in place included. */
function lines(e: Edit): string {
  const a = e.before.trim().split('\n'), b = e.after.trim().split('\n');
  const same = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) same[i]![j] = a[i] === b[j] ? same[i + 1]![j + 1]! + 1 : Math.max(same[i + 1]![j]!, same[i]![j + 1]!);
  const out: string[] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { out.push(`  ${a[i]}`); i++; j++; }
    else if (j >= b.length || (i < a.length && same[i + 1]![j]! >= same[i]![j + 1]!)) out.push(`- ${a[i++]}`);
    else out.push(`+ ${b[j++]}`);
  }
  return out.join('\n');
}
/** The files with the tested words in them and all else kept, comments too. */
async function files(e: Effort) {
  const out: { kind: 'pipelines' | 'roles'; id: string; source: string }[] = [];
  const steps = e.edits.filter((x) => x.target.startsWith('step:'));
  if (steps.length) {
    const { source } = await api<{ source: string; pipeline: Pipeline | null }>('GET', `pipelines/${e.playbook}`);
    const doc = YAML.parseDocument(source), all = (doc.toJS() as { steps: { id: string }[] }).steps;
    const text = (t: string) => { const n = new YAML.Scalar(t); if (t.includes('\n')) n.type = 'BLOCK_LITERAL'; return n; };
    for (const x of steps) doc.setIn(['steps', all.findIndex((s) => s.id === x.target.slice(5)), 'prompt'], text(x.after));
    out.push({ kind: 'pipelines', id: e.playbook, source: doc.toString({ lineWidth: 0 }) });
  }
  for (const x of e.edits.filter((y) => y.target.startsWith('role:'))) {
    const id = x.target.slice(5), { source } = await api<{ source: string }>('GET', `roles/${id}`);
    const head = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(source)?.[0] ?? '';
    out.push({ kind: 'roles', id, source: `${head}${x.after}\n` });
  }
  return out;
}
