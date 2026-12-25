import { useEffect, useRef, useState } from 'react';
import type { Errand, What } from './types.ts';
import { api, useApp } from './api.ts';
import { Action, Field } from './bits.tsx';

const same = (e: Errand, w: What) => e.what === w.what && (w.what === 'remote' ? e.key_of === w.key : e.account === w.account && (w.what !== 'connector' || e.name === w.name));
export const startErrand = (w: What) => api<Errand>('POST', 'errands', w);
const YES_NO = /\((y\/n)\)|\[y\/n\]/i;

/** Signing in, or a remote's first questions, done here instead of in a terminal window. Empty when nothing of the kind is going on. */
export function ErrandBox({ what, claude, onDone, terminal }: { what: What; claude: boolean; onDone: () => unknown; terminal: () => Promise<{ opened: boolean; command: string }> }) {
  const { state, fail } = useApp();
  const e = state.errands.find((x) => same(x, what));
  const [text, setText] = useState(''), [sent, setSent] = useState(false), [command, setCommand] = useState('');
  const done = useRef(onDone); done.current = onDone;
  const id = e?.id, over = e?.state === 'done';
  useEffect(() => { setText(''); setSent(false); setCommand(''); }, [id]);
  useEffect(() => { if (over && id) { void done.current(); void api('DELETE', `errands/${id}`, {}).catch(() => {}); } }, [over, id]);
  if (!e || over) return null;
  const say = (t: string) => api('POST', `errands/${e.id}`, { text: t }).then(() => { setText(''); setSent(true); }, fail);
  const end = () => api('DELETE', `errands/${e.id}`, {}).catch(fail);
  const screen = <pre className="box">{e.screen || 'ยังไม่มีข้อความ'}</pre>, last = e.screen.trimEnd().split('\n').pop() ?? '';
  if (e.state === 'failed') return (
    <div className="stuck" role="alert">
      <p><b>{what.what === 'remote' ? 'ยังเปิดรีโมตไม่ได้' : 'ล็อกอินไม่สำเร็จ'}</b> CLI ตอบว่า</p>{screen}
      <div className="row"><Action className="primary" run={() => startErrand(what).catch(fail)}>ลองใหม่</Action><Action run={end}>ปิด</Action><Action className="quiet" run={() => terminal().then((r) => setCommand(r.command), fail)}>ทำใน Terminal แทน</Action></div>
      {command && <p className="hint">ถ้าไม่มีหน้าต่างขึ้นมา รันคำสั่งนี้เอง <code>{command}</code></p>}
    </div>
  );
  if (what.what === 'remote') return (
    <div className="stuck">
      <p><b>Claude Code ถามก่อนเปิดรีโมตครั้งแรก</b> อ่านแล้วตอบเอง คำตอบส่งให้ Claude Code โดยตรง</p>{screen}
      {YES_NO.test(last) ? <div className="row"><Action className="primary" run={() => say('y\r')}>ใช่</Action><Action run={() => say('n\r')}>ไม่</Action><Action className="quiet" run={end}>ยกเลิก</Action></div> : <>
        <form className="row bottom" onSubmit={(x) => { x.preventDefault(); void say(`${text}\r`); }}><Field label="คำตอบ"><input value={text} onChange={(x) => setText(x.target.value)} autoComplete="off" /></Field><button className="primary">ส่ง</button><button type="button" aria-label="เลื่อนขึ้น" onClick={() => say('\u001b[A')}>↑</button><button type="button" aria-label="เลื่อนลง" onClick={() => say('\u001b[B')}>↓</button></form>
        <div className="row">{sent && <Action run={() => api('POST', `errands/${e.id}/answered`, {}).catch(fail)}>ตอบครบแล้ว เปิดรีโมต</Action>}<Action className="quiet" run={end}>ยกเลิก</Action></div>
      </>}
    </div>
  );
  return (
    <div className="stuck">
      {e.key ? (sent ? <p role="status">กำลังส่งให้ Codex</p> : (
        <form className="row bottom" onSubmit={(x) => { x.preventDefault(); if (text.trim()) void say(text.trim()); }}>
          <Field label="OpenAI API key"><input type="password" className="mono" value={text} onChange={(x) => setText(x.target.value)} autoComplete="off" spellCheck={false} autoFocus /></Field>
          <button className="primary" disabled={!text.trim()}>ล็อกอิน</button><Action run={end}>ยกเลิก</Action>
        </form>)) : <>
        <p role="status">{e.url ? <><b>ล็อกอินในเบราว์เซอร์ที่เปิดขึ้นมา</b> เสร็จแล้วกลับมาหน้านี้ มันจะไปต่อเอง</> : 'กำลังเปิดหน้าล็อกอิน'}</p>
        {e.url && what.what === 'login' && <p className="hint">เบราว์เซอร์จะเลือกบัญชีที่ล็อกอินเว็บค้างไว้ให้เอง ดูอีเมลในหน้านั้นก่อนกดอนุญาต ถ้าไม่ใช่บัญชีที่ต้องการ ให้สลับบัญชีในเว็บก่อน</p>}
        <div className="row">{e.url && <a className="button" href={e.url} target="_blank" rel="noreferrer">เปิดหน้าล็อกอินอีกครั้ง</a>}<Action className="quiet" run={end}>ยกเลิก</Action></div>
        {claude && e.url && <form className="row bottom" onSubmit={(x) => { x.preventDefault(); if (text.trim()) void say(`${text.trim()}\r`); }}>
          <Field label={what.what === 'login' ? 'ถ้าเว็บให้รหัสมา วางที่นี่' : 'ถ้าเบราว์เซอร์ค้างที่หน้าเปิดไม่ได้ วางที่อยู่ของหน้านั้น'}><input type="password" className="mono" value={text} onChange={(x) => setText(x.target.value)} autoComplete="off" spellCheck={false} /></Field><button disabled={!text.trim()}>ส่ง</button>
        </form>}
        {sent && <p className="hint" role="status">ส่งแล้ว รอ CLI ตอบ</p>}
      </>}
      {e.key && !sent && <p className="hint">ส่งให้ Codex ทันที Codex เป็นคนเก็บ Interline ไม่บันทึกไว้</p>}
      <details className="settings"><summary>ข้อความจาก CLI</summary>{screen}</details>
    </div>
  );
}
