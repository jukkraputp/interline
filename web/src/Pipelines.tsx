import { useEffect, useState } from 'react';
import YAML from 'yaml';
import type { Pipeline, Step, Worker } from './types.ts';
import { api, useApp } from './api.ts';
import { Action, Field } from './bits.tsx';
import { LineMap, agentName } from './LineMap.tsx';
import { tr } from './tr.ts';

export function Pipelines({ id }: { id: string }) {
  const { state } = useApp();
  if (id) return <Editor key={id} id={id} />;
  return (
    <main className="page">
      <header className="runhead"><h1>Playbook</h1><a className="button primary" href="#/pipelines/new">{tr('New playbook', 'สร้าง playbook')}</a></header>
      <p className="muted">{tr('A guide that a session you open reads and follows step by step. Say "Use the Feature playbook to ..." in any app. The files are in ', 'เป็นคู่มือให้ session ที่คุณเปิด อ่านแล้วพาทำทีละ step พิมพ์ในแอพว่า "ใช้ playbook Feature ทำ ..." ไฟล์อยู่ที่ ')}<code>{state.home}/pipelines</code></p>
      {state.broken.filter((b) => b.kind === 'pipelines').map((b) => <p key={b.id} className="alert"><a href={`#/pipelines/${b.id}`}>{b.id}</a>{tr(' does not work: ', ' ใช้ไม่ได้: ')}{b.error}</p>)}
      {state.pipelines.map((p) => (
        <section key={p.id} className="entry">
          <h2><a href={`#/pipelines/${p.id}`}>{p.name}</a></h2><p className="muted">{p.description}</p>{p.manual && <p className="muted">{tr('Used only when you name it', 'ใช้เมื่อคุณเรียกชื่อเท่านั้น')}</p>}
          <LineMap steps={p.steps} />
        </section>
      ))}
    </main>
  );
}

type Doc = Pick<Pipeline, 'name' | 'description' | 'manual' | 'steps'>;
const blank = (kind: Step['kind'], id: string): Step => {
  switch (kind) {
    case 'agent': return { id, title: tr('Work', 'ทำงาน'), kind, agent: 'codex', access: 'write', prompt: 'Do the task.', inputs: [] };
    case 'race': return { id, title: tr('Race', 'แข่งกันเขียน'), kind, prompt: 'Do the task.', inputs: [], workers: [{ agent: 'claude' }, { agent: 'codex' }] };
    case 'shell': return { id, title: tr('Test', 'เทสต์'), kind, run: '{{project.test}}' };
    case 'approve': return { id, title: tr('Approve', 'อนุมัติ'), kind };
  }
};
function toYaml(d: Doc): string {
  const clean = (o: object) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0)));
  return YAML.stringify(clean({ name: d.name, description: d.description, manual: d.manual || undefined, steps: d.steps.map((s) => clean(s.kind === 'race' ? { ...s, workers: s.workers.map(clean) } : s)) }), { lineWidth: 0 });
}

function Editor({ id }: { id: string }) {
  const { state, fail, toast } = useApp();
  const fresh = id === 'new';
  const [doc, setDoc] = useState<Doc | null>(fresh ? { name: '', description: '', steps: [{ id: 'code', title: tr('Write', 'เขียน'), kind: 'agent', agent: 'claude', access: 'write', prompt: 'Do the task.', inputs: [] }] } : null);
  const [source, setSource] = useState('');
  const [raw, setRaw] = useState(false);
  const [file, setFile] = useState(fresh ? '' : id);
  const [error, setError] = useState('');
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (fresh) return;
    api<{ source: string; pipeline: Pipeline | null }>('GET', `pipelines/${id}`).then((r) => { setSource(r.source); if (r.pipeline) setDoc(r.pipeline); else setRaw(true); }, fail);
  }, [id, fresh, fail]);
  if (!doc && !raw) return <main className="page"><p className="empty">{tr('Opening', 'กำลังเปิด')}</p></main>;

  const steps = doc?.steps ?? [];
  const put = (i: number, s: Step) => {
    const old = steps[i]!.id;
    const swap = (x: string) => (x === old ? s.id : x);
    // Renaming a step keeps every reference to it.
    const next = steps.map((t, n) => (n === i ? s : old === s.id ? t : {
      ...t, ...('inputs' in t ? { inputs: t.inputs.map(swap) } : {}), ...('onFail' in t && t.onFail ? { onFail: { ...t.onFail, goto: swap(t.onFail.goto) } } : {}), ...(t.kind === 'approve' && t.onReject ? { onReject: swap(t.onReject) } : {}),
    } as Step));
    setDoc({ ...doc!, steps: next });
  };
  const move = (i: number, by: number) => { const a = [...steps]; const [s] = a.splice(i, 1); a.splice(i + by, 0, s!); setDoc({ ...doc!, steps: a }); };
  const add = (kind: Step['kind']) => { let n = steps.length + 1; while (steps.some((s) => s.id === `step-${n}`)) n++; setDoc({ ...doc!, steps: [...steps, blank(kind, `step-${n}`)] }); };
  const toggle = async () => {
    if (!raw) { setSource(toYaml(doc!)); setRaw(true); setError(''); return; }
    try { setDoc(await api<Pipeline>('POST', 'pipelines/check', { source })); setRaw(false); setError(''); } catch (e) { setError((e as Error).message); }
  };
  const save = async () => {
    try {
      await api('PUT', `pipelines/${file}`, { source: raw ? source : toYaml(doc!) });
      setError(''); toast(tr('Playbook saved', 'บันทึก playbook แล้ว'));
      if (file !== id) location.hash = `#/pipelines/${file}`;
    } catch (e) { setError((e as Error).message); }
  };

  return (
    <main className="page">
      <p><a href="#/pipelines">{tr('Back to playbooks', 'กลับไปที่ Playbook')}</a></p>
      <header className="runhead"><h1>{doc?.name || (fresh ? tr('New playbook', 'Playbook ใหม่') : id)}</h1>
        <div className="row"><button type="button" onClick={toggle}>{raw ? tr('Edit as a form', 'แก้แบบฟอร์ม') : tr('Edit as YAML', 'แก้เป็น YAML')}</button><Action className="primary" run={save}>{tr('Save playbook', 'บันทึก playbook')}</Action></div></header>
      {error && <p className="alert" role="alert">{error}</p>}
      <Field label={tr('File name', 'ชื่อไฟล์')} hint={tr('Save under another name to make a copy. Use a-z 0-9 and -', 'ใส่ชื่ออื่นแล้วบันทึกเพื่อทำสำเนา ใช้ a-z 0-9 และ -')}><input className="mono" value={file} onChange={(e) => setFile(e.target.value)} placeholder="my-pipeline" /></Field>
      {raw ? <textarea className="mono source" aria-label="YAML" spellCheck={false} value={source} onChange={(e) => setSource(e.target.value)} /> : <>
        <div className="two">
          <Field label={tr('Name', 'ชื่อ')}><input value={doc!.name} onChange={(e) => setDoc({ ...doc!, name: e.target.value })} /></Field>
          <Field label={tr('Description', 'คำอธิบาย')}><input value={doc!.description} onChange={(e) => setDoc({ ...doc!, description: e.target.value })} /></Field>
        </div>
        <label className="check"><input type="checkbox" checked={!!doc!.manual} onChange={(e) => setDoc({ ...doc!, manual: e.target.checked })} />{tr('Use only when I name it. Sessions do not pick it by themselves', 'ใช้เมื่อคุณเรียกชื่อเท่านั้น session จะไม่เลือกเอง')}</label>
        <LineMap steps={steps} />
        <ol className="steps">
          {steps.map((s, i) => <StepForm key={i} step={s} index={i} before={steps.slice(0, i)} count={steps.length} onChange={(n) => put(i, n)} onMove={(by) => move(i, by)} onRemove={() => setDoc({ ...doc!, steps: steps.filter((_, n) => n !== i) })} />)}
        </ol>
        <div className="row"><span className="label">{tr('Add a step', 'เพิ่ม step')}</span><button type="button" onClick={() => add('agent')}>Agent</button><button type="button" onClick={() => add('race')}>{tr('Race', 'แข่ง')}</button><button type="button" onClick={() => add('shell')}>{tr('Run a command', 'รันคำสั่ง')}</button><button type="button" onClick={() => add('approve')}>{tr('Wait for my approval', 'รอคุณอนุมัติ')}</button></div>
      </>}
      {!fresh && <div className="row foot">{sure ? <><span>{tr('Delete the file ', 'ลบไฟล์ ')}{id}.yaml?</span><Action className="danger" run={() => api('DELETE', `pipelines/${id}`, {}).then(() => { location.hash = '#/pipelines'; }, fail)}>{tr('Delete', 'ลบเลย')}</Action><button onClick={() => setSure(false)}>{tr('Cancel', 'ไม่ลบ')}</button></> : <button onClick={() => setSure(true)}>{tr('Delete this playbook', 'ลบ playbook นี้')}</button>}</div>}
      <datalist id="models-claude">{['opus', 'sonnet', 'haiku', 'fable'].map((m) => <option key={m} value={m} />)}</datalist>
      <datalist id="efforts">{['low', 'medium', 'high', 'xhigh', 'max'].map((m) => <option key={m} value={m} />)}</datalist>
    </main>
  );

  function WorkerFields({ w, onChange, lead }: { w: Worker; onChange: (w: Worker) => void; lead?: boolean }) {
    const set = (k: keyof Worker, v: string) => { const n = { ...w, [k]: v || undefined } as Worker; if (k === 'agent') { delete n.account; delete n.model; } onChange(n); };
    return (
      <div className="grid">
        <Field label={tr('Which CLI', 'ใช้อะไร')}><select value={w.agent} onChange={(e) => set('agent', e.target.value)}><option value="claude">Claude Code</option><option value="codex">Codex</option>{(w.agent === 'agy' || state.accounts.some((a) => a.agent === 'agy')) && <option value="agy">Antigravity</option>}{!lead && (w.agent === 'assistant' || state.accounts.some((a) => a.agent === 'assistant')) && <option value="assistant">{agentName('assistant')}</option>}</select></Field>
        <Field label={tr('Model', 'โมเดล')}><input value={w.model ?? ''} list={w.agent === 'claude' ? 'models-claude' : undefined} onChange={(e) => set('model', e.target.value)} placeholder={tr('CLI\'s default', 'ค่าเริ่มต้นของ CLI')} /></Field>
        <Field label="Effort"><input value={w.effort ?? ''} list="efforts" onChange={(e) => set('effort', e.target.value)} placeholder={tr('CLI\'s default', 'ค่าเริ่มต้นของ CLI')} /></Field>
        <Field label={tr('Role', 'บทบาท')}><select value={w.role ?? ''} onChange={(e) => set('role', e.target.value)}><option value="">General</option>{state.roles.filter((r) => !lead || r.output !== 'verdict').map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
        <Field label={tr('Account', 'บัญชี')}><select value={w.account ?? ''} onChange={(e) => set('account', e.target.value)}><option value="">{tr('As set on the accounts page', 'ตามที่ตั้งไว้ในหน้าบัญชี')}</option>{state.accounts.filter((a) => a.agent === w.agent).map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select></Field>
      </div>
    );
  }

  function StepForm({ step: s, index: i, before, count, onChange, onMove, onRemove }: { step: Step; index: number; before: Step[]; count: number; onChange: (s: Step) => void; onMove: (by: number) => void; onRemove: () => void }) {
    const lead = i === 0;
    const role = s.kind === 'agent' ? state.roles.find((r) => r.id === s.role) : undefined;
    const check = s.kind === 'shell' || (s.kind === 'agent' && (s.output ?? role?.output) === 'verdict');
    return (
      <li className={`stepform b-${s.kind === 'agent' ? s.agent : s.kind}`}>
        <div className="row grow">
          <h2>{i + 1}. {s.title}{lead && <em> orchestrator</em>}</h2>
          <button type="button" disabled={i === 0 || (i === 1 && s.kind !== 'agent')} onClick={() => onMove(-1)} aria-label={tr(`Move ${s.title} up`, `เลื่อน ${s.title} ขึ้น`)}>{tr('Up', 'ขึ้น')}</button>
          <button type="button" disabled={i === count - 1 || (i === 0 && steps[1]?.kind !== 'agent')} onClick={() => onMove(1)} aria-label={tr(`Move ${s.title} down`, `เลื่อน ${s.title} ลง`)}>{tr('Down', 'ลง')}</button>
          <button type="button" disabled={count === 1 || (i === 0 && steps[1]?.kind !== 'agent')} onClick={onRemove} aria-label={tr(`Delete ${s.title}`, `ลบ ${s.title}`)}>{tr('Delete', 'ลบ')}</button>
        </div>
        <div className="two">
          <Field label={tr('Step name', 'ชื่อ step')}><input value={s.title} onChange={(e) => onChange({ ...s, title: e.target.value })} /></Field>
          <Field label="id"><input className="mono" value={s.id} onChange={(e) => onChange({ ...s, id: e.target.value })} /></Field>
        </div>
        {s.kind === 'agent' && <>
          {WorkerFields({ w: s, lead, onChange: (w) => onChange({ ...s, ...w }) })}
          <Field label={tr('Access', 'สิทธิ์')}><select value={s.access ?? ''} onChange={(e) => { const n = { ...s }; if (e.target.value) n.access = e.target.value as 'read' | 'write'; else delete n.access; onChange(n); }}><option value="">{tr('As the role says (', 'ตามบทบาท (')}{(role?.access ?? 'read') === 'read' ? tr('read only', 'อ่านอย่างเดียว') : tr('may edit files', 'แก้ไฟล์ได้')})</option><option value="read">{tr('Read only', 'อ่านอย่างเดียว')}</option><option value="write">{tr('May edit files', 'แก้ไฟล์ได้')}</option></select></Field>
        </>}
        {s.kind === 'race' && s.workers.map((w, n) => <div key={n} className="racer"><div className="row grow"><b>{tr('Racer ', 'คนที่ ')}{n + 1}</b>{s.workers.length > 2 && <button type="button" onClick={() => onChange({ ...s, workers: s.workers.filter((_, x) => x !== n) })}>{tr('Remove', 'เอาออก')}</button>}</div>{WorkerFields({ w, onChange: (v) => onChange({ ...s, workers: s.workers.map((o, x) => (x === n ? v : o)) }) })}</div>)}
        {s.kind === 'race' && s.workers.length < 4 && <button type="button" onClick={() => onChange({ ...s, workers: [...s.workers, { agent: 'claude' }] })}>{tr('Add a racer', 'เพิ่มคนแข่ง')}</button>}
        {(s.kind === 'agent' || s.kind === 'race') && <>
          <Field label={tr('Instructions', 'คำสั่ง')}><textarea rows={3} value={s.prompt} onChange={(e) => onChange({ ...s, prompt: e.target.value })} /></Field>
          {!lead && <fieldset className="checks"><legend className="label">{tr('What it is given', 'ของที่ส่งให้')}</legend>{[...before.filter((b) => b.kind === 'agent' || b.kind === 'shell').map((b) => [b.id, b.title]), ['diff', tr('Diff of the whole job', 'Diff ทั้งงาน')]].map(([k, t]) => <label key={k}><input type="checkbox" checked={s.inputs.includes(k!)} onChange={(e) => onChange({ ...s, inputs: e.target.checked ? [...s.inputs, k!] : s.inputs.filter((x) => x !== k) })} />{t}</label>)}</fieldset>}
        </>}
        {s.kind === 'shell' && <>
          <Field label={tr('Command', 'คำสั่ง')} hint={tr('{{project.test}} is the test command set on the projects page', '{{project.test}} คือคำสั่งเทสต์ที่ตั้งไว้ในหน้าโปรเจกต์')}><input className="mono" value={s.run} onChange={(e) => onChange({ ...s, run: e.target.value })} /></Field>
        </>}
        {check && !lead && 'onFail' in ({ onFail: undefined, ...s }) && (s.kind === 'agent' || s.kind === 'shell') && (
          <div className="two">
            <Field label={tr('If it fails, go back to', 'ถ้าไม่ผ่าน กลับไปที่')}><select value={s.onFail?.goto ?? ''} onChange={(e) => { const n = { ...s }; if (e.target.value) n.onFail = { goto: e.target.value, max: s.onFail?.max ?? 3 }; else delete n.onFail; onChange(n); }}><option value="">{tr('Ask me', 'ถามคุณ')}</option>{before.filter((b) => b.kind === 'agent' || b.kind === 'race').map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}</select></Field>
            {s.onFail && <Field label={tr('Rounds at most', 'ไม่เกินกี่รอบ')}><input type="number" min={1} max={10} value={s.onFail.max} onChange={(e) => onChange({ ...s, onFail: { ...s.onFail!, max: Number(e.target.value) } })} /></Field>}
          </div>
        )}
        {s.kind === 'approve' && <Field label={tr('If I send it back, go to', 'ถ้าคุณส่งกลับ ให้กลับไปที่')}><select value={s.onReject ?? ''} onChange={(e) => { const n = { ...s }; if (e.target.value) n.onReject = e.target.value; else delete n.onReject; onChange(n); }}><option value="">{tr('The agent before it', 'agent ตัวก่อนหน้า')}</option>{before.filter((b) => b.kind === 'agent').map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}</select></Field>}
      </li>
    );
  }
}
