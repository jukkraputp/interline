import { Check } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Pending, Question } from './types.ts';
import { Action } from './bits.tsx';
import { tr } from './tr.ts';

/**
 * What an agent asks, one question at a time, the way Claude Code does it in a terminal: numbered answers, a press
 * takes one and goes on, and with several questions the last page is a look at all the answers before they go.
 */
export function Questions({ p, who, answer }: { p: Pending; who: string; answer: (a: object) => Promise<unknown> }) {
  const all = p.questions, several = all.length > 1;
  const [at, setAt] = useState(0), [picked, setPicked] = useState<Record<string, string[]>>({}), [typed, setTyped] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false), [shown, setShown] = useState<string | null>(null);
  const box = useRef<HTMLElement>(null);
  const q = all[at], rows = () => [...(box.current?.querySelectorAll<HTMLElement>('[data-row]') ?? [])];
  const of = (x: Question, pick = picked, words = typed) => [...(pick[x.id] ?? []), ...(words[x.id]?.trim() ? [words[x.id]!.trim()] : [])];
  const open = all.filter((x) => !of(x).length);

  // The keys go to the question, unless the person is in the middle of writing something.
  useEffect(() => { const a = document.activeElement; if (!a || a === document.body || (a instanceof HTMLTextAreaElement && !a.value)) rows()[0]?.focus({ preventScroll: true }); }, []); // eslint-disable-line
  const moved = useRef(false);
  useEffect(() => { setShown(null); if (!moved.current) return; moved.current = false; const r = rows(); (r.find((x) => x.getAttribute('aria-checked') === 'true') ?? r[0])?.focus(); }, [at]);
  const go = (n: number) => { moved.current = true; setAt(Math.max(0, Math.min(n, several ? all.length : 0))); };
  const send = async (pick = picked, words = typed) => { setSending(true); try { await answer({ yes: true, answers: Object.fromEntries(all.map((x) => [x.id, of(x, pick, words)])) }); } finally { setSending(false); } };
  const next = (pick = picked, words = typed) => (several ? go(at + 1) : void send(pick, words));

  const take = (label: string) => {
    if (!q || sending) return;
    if (q.many) { const had = picked[q.id] ?? []; setPicked({ ...picked, [q.id]: had.includes(label) ? had.filter((x) => x !== label) : [...had, label] }); return; }
    const pick = { ...picked, [q.id]: [label] }, words = { ...typed, [q.id]: '' };
    setPicked(pick); setTyped(words); next(pick, words);
  };
  const write = (t: string) => { if (!q) return; setTyped({ ...typed, [q.id]: t }); if (!q.many && t.trim()) setPicked({ ...picked, [q.id]: [] }); };
  const keys = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    const field = e.target instanceof HTMLInputElement ? e.target : null, inField = !!field, r = rows(), i = r.indexOf(e.target as HTMLElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); r[(i + (e.key === 'ArrowDown' ? 1 : -1) + r.length) % r.length]?.focus(); }
    else if (several && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !field?.value) { e.preventDefault(); go(at + (e.key === 'ArrowRight' ? 1 : -1)); }
    else if (!inField && /^[1-9]$/.test(e.key) && r[Number(e.key) - 1]) { e.preventDefault(); const x = r[Number(e.key) - 1]!; x.focus(); if (!(x instanceof HTMLInputElement)) x.click(); }
    else if (inField && e.key === 'Enter') { e.preventDefault(); if (q && of(q).length && !sending) next(); }
  };
  const preview = q?.options.find((o) => o.label === (shown ?? picked[q.id]?.[0] ?? q.options[0]?.label))?.preview;

  return (
    <section className="decide asks" ref={box} aria-label={tr('Questions waiting for you', 'คำถามรอคุณ')} onKeyDown={keys}>
      {several ? <nav className="q-tabs" aria-label={tr('All questions', 'คำถามทั้งหมด')}>
        {all.map((x, n) => <button key={x.id} type="button" className="quiet" aria-current={at === n ? 'step' : undefined} onClick={() => go(n)}><i className={of(x).length ? 'ok' : ''}>{of(x).length > 0 && <Check aria-label={tr('Answered', 'ตอบแล้ว')} />}</i>{x.head || tr(`Question ${n + 1}`, `ข้อ ${n + 1}`)}</button>)}
        <button type="button" className="quiet" aria-current={at === all.length ? 'step' : undefined} onClick={() => go(all.length)}>{tr('Check and send', 'ตรวจแล้วส่ง')}</button>
      </nav> : <p className="from">{who}{tr(' asks', ' ถาม')}{q?.head ? <>{tr(' about ', ' เรื่อง ')}{q.head}</> : ''}</p>}
      {q ? <>
        <h2 id={`${p.id}q`}>{q.text}</h2>
        <div className={preview ? 'with-preview' : ''}>
          <div className="answers" role={q.many ? 'group' : 'radiogroup'} aria-labelledby={`${p.id}q`}>
            {q.options.map((o, n) => { const on = picked[q.id]?.includes(o.label) ?? false; return (
              <button key={o.label} type="button" data-row role={q.many ? 'checkbox' : 'radio'} aria-checked={on} disabled={sending} onClick={() => take(o.label)} onFocus={() => setShown(o.label)} onPointerEnter={() => setShown(o.label)}>
                {q.many ? <i className={on ? 'ok' : ''}>{on && <Check aria-hidden="true" />}</i> : <kbd aria-hidden="true">{n + 1}</kbd>}<span>{o.label}{o.about && <small>{o.about}</small>}</span>{!q.many && on && <Check aria-hidden="true" />}
              </button>); })}
            <label className="other">{!q.many && q.options.length > 0 && <kbd aria-hidden="true">{q.options.length + 1}</kbd>}{q.many && <i className={typed[q.id]?.trim() ? 'ok' : ''}>{typed[q.id]?.trim() && <Check aria-hidden="true" />}</i>}
              <input data-row type={q.secret ? 'password' : 'text'} autoComplete="off" aria-label={tr(`Another answer to ${q.text}`, `คำตอบอื่นของ ${q.text}`)} placeholder={q.options.length ? tr('Type your own answer', 'พิมพ์คำตอบเอง') : tr('Type an answer', 'พิมพ์คำตอบ')} value={typed[q.id] ?? ''} onChange={(e) => write(e.target.value)} /></label>
          </div>
          {preview && <pre className="preview">{preview}</pre>}
        </div>
      </> : <>
        <h2>{tr('Check your answers', 'ตรวจคำตอบก่อนส่ง')}</h2>
        <dl className="answers-all">{all.map((x, n) => <div key={x.id}><dt>{x.text}</dt><dd>{of(x).length ? (x.secret ? '••••••' : of(x).join(', ')) : <span className="you">{tr('Not answered yet', 'ยังไม่ได้ตอบ')}</span>}<button type="button" className="quiet" onClick={() => go(n)}>{tr('Change', 'แก้')}<span className="sr"> {x.text}</span></button></dd></div>)}</dl>
      </>}
      <div className="row foot">
        <small className="keys">{q ? <><kbd>↑</kbd> <kbd>↓</kbd>{tr(' move, ', ' เลื่อน, ')}<kbd>Enter</kbd> {q.many ? tr('pick or unpick', 'เลือกหรือยกเลิก') : tr('pick', 'เลือก')}{several && <>, <kbd>←</kbd> <kbd>→</kbd>{tr(' other question', ' เปลี่ยนข้อ')}</>}</> : ''}</small>
        <Action className="quiet" run={() => answer({ yes: false })}>{tr('Do not answer', 'ไม่ตอบ')}</Action>
        {!q ? <button type="button" data-row className="primary" disabled={open.length > 0 || sending} onClick={() => void send()}>{tr('Send answers', 'ส่งคำตอบ')}</button>
          : (q.many || of(q).length > 0 || !q.options.length) && <button type="button" className="primary" disabled={!of(q).length || sending} onClick={() => next()}>{several ? tr('Next', 'ถัดไป') : tr('Send answer', 'ส่งคำตอบ')}</button>}
      </div>
    </section>
  );
}
