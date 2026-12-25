import { useEffect, useId, useState } from 'react';
import type { Local } from './types.ts';
import { api } from './api.ts';
import { Action, Amount, Field } from './bits.tsx';
import { tr } from './tr.ts';

interface Server { name: string; url: string; models: string[] }
export const NEW: Local = { url: '', model: '', context: 64000 };
/** Which server, which model, and how much it takes in. Servers on this computer are found by themselves. */
export function LocalPick({ value, onChange }: { value: Local; onChange: (l: Local) => void }) {
  const [found, setFound] = useState<Server[] | null>(null), [error, setError] = useState(''), list = useId();
  const ask = (url: string) => { setError(''); return api<Server[]>('GET', `local${url ? `?url=${encodeURIComponent(url)}` : ''}`).then((s) => {
    setFound((was) => (url ? [...(was ?? []).filter((x) => x.url !== s[0]!.url), ...s] : s));
    const one = s.find((x) => x.url === value.url) ?? s[0];
    if (one && (!value.url || url)) onChange({ ...value, url: one.url, model: one.models.includes(value.model) ? value.model : one.models[0] ?? '' });
  }, (e: Error) => { setFound((was) => was ?? []); setError(e.message); }); };
  useEffect(() => { void ask(value.url); }, []);
  const server = found?.find((s) => s.url === value.url), models = server?.models ?? [];
  return (
    <div className="local">
      <div className="grid">
        <Field label={tr('Server address', 'ที่อยู่ของ server')}><input className="mono" value={value.url} list={list} placeholder="http://127.0.0.1:11434" spellCheck={false} autoComplete="off" onChange={(e) => { const url = e.target.value, s = found?.find((x) => x.url === url); onChange({ ...value, url, model: s?.models[0] ?? '' }); }} /></Field>
        <Field label={tr('Model', 'โมเดล')}>{models.length ? <select value={value.model} onChange={(e) => onChange({ ...value, model: e.target.value })}>{!models.includes(value.model) && <option value={value.model}>{value.model ? tr(`${value.model} (no longer found)`, `${value.model} (ไม่พบแล้ว)`) : tr('Pick a model', 'เลือกโมเดล')}</option>}{models.map((m) => <option key={m}>{m}</option>)}</select> : <input value={value.model} placeholder={found ? tr('Models not known yet', 'ยังไม่รู้ว่ามีโมเดลอะไร') : tr('Looking', 'กำลังหา')} onChange={(e) => onChange({ ...value, model: e.target.value })} />}</Field>
        <Field label="context"><Amount unit="token" min={32000} step={1000} value={value.context ?? ''} onChange={(e) => onChange({ ...value, context: e.target.value ? Number(e.target.value) : null })} /></Field>
      </div>
      <datalist id={list}>{found?.map((s) => <option key={s.url} value={s.url}>{s.name}</option>)}</datalist>
      {!server && !!value.url.trim() && <p className="row"><Action run={() => ask(value.url)}>{tr('See its models', 'ดูว่ามีโมเดลอะไร')}</Action></p>}
      {error ? <p className="bad" role="alert">{error}</p> : found && !found.length && !value.url && <p className="hint">{tr('No running Ollama or LM Studio was found. Open one, then ', 'ไม่พบ Ollama หรือ LM Studio ที่เปิดอยู่ เปิดก่อนแล้ว ')}<button type="button" className="quiet" onClick={() => void ask('')}>{tr('look again', 'หาใหม่')}</button>{tr(', or type the address', ' หรือใส่ที่อยู่เอง')}</p>}
      {server?.models.length === 0 && <p className="hint">{tr('This server has no models yet. Get one first, for example with ollama pull qwen3-coder', 'server นี้ยังไม่มีโมเดล โหลดมาก่อน เช่น ollama pull qwen3-coder')}</p>}
      <p className="hint">{tr('Set the context to what the server is set to, best at least 64,000. If it is more than the server takes, long sessions break halfway. Use a model that can call tools', 'ตั้ง context ให้ตรงกับที่ตั้งไว้ใน server และควรได้อย่างน้อย 64,000 ถ้าใส่มากกว่าที่ server รับ session ยาวๆ จะพังกลางทาง ใช้โมเดลที่เรียกเครื่องมือได้')}</p>
    </div>
  );
}
export const complete = (l: Local) => !!l.url.trim() && !!l.model.trim() && (l.context === null || l.context >= 32000);
