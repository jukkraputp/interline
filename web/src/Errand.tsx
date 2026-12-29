import { useEffect, useRef, useState } from 'react';
import type { Errand, What } from './types.ts';
import { api, useApp } from './api.ts';
import { Action, Field } from './bits.tsx';
import { tr } from './tr.ts';

const same = (e: Errand, w: What) => e.what === w.what && (w.what === 'remote' ? e.key_of === w.key : w.what === 'cloud' ? e.talk === w.talk : e.account === w.account && (w.what !== 'connector' || e.name === w.name));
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
  const screen = <pre className="box">{e.screen || tr('Nothing printed yet', 'ยังไม่มีข้อความ')}</pre>, last = e.screen.trimEnd().split('\n').pop() ?? '';
  if (e.state === 'away') return (
    <div className="stuck"><p role="status"><b>{tr('A terminal window has opened', 'เปิดหน้าต่าง terminal ให้แล้ว')}</b>{tr('. Do it there, then come back', ' ทำต่อที่นั่นแล้วกลับมาหน้านี้')}</p><p className="hint">{tr('If no window appeared, run this command yourself: ', 'ถ้าไม่มีหน้าต่างขึ้นมา รันคำสั่งนี้เอง ')}<code>{e.screen}</code></p>
      <div className="row"><Action className="primary" run={async () => { await done.current(); await end(); }}>{tr('Done', 'เรียบร้อย')}</Action></div></div>
  );
  if (e.state === 'failed') return (
    <div className="stuck" role="alert">
      <p><b>{what.what === 'cloud' ? tr('It did not start in the cloud', 'ยังเริ่มบน cloud ไม่ได้') : what.what === 'remote' ? tr('The remote could not open', 'ยังเปิดรีโมตไม่ได้') : tr('Sign-in failed', 'ล็อกอินไม่สำเร็จ')}</b>{tr('. The CLI says', ' CLI ตอบว่า')}</p>{screen}
      <div className="row"><Action className="primary" run={() => startErrand(what).catch(fail)}>{tr('Try again', 'ลองใหม่')}</Action><Action run={end}>{tr('Close', 'ปิด')}</Action>{what.what !== 'cloud' && <Action className="quiet" run={() => terminal().then((r) => setCommand(r.command), fail)}>{tr('Do it in Terminal instead', 'ทำใน Terminal แทน')}</Action>}</div>
      {command && <p className="hint">{tr('If no window appeared, run this command yourself: ', 'ถ้าไม่มีหน้าต่างขึ้นมา รันคำสั่งนี้เอง ')}<code>{command}</code></p>}
    </div>
  );
  if (what.what === 'remote' || what.what === 'cloud') return (
    <div className="stuck">
      <p>{what.what === 'cloud' ? <><b>{tr('Claude Code is starting it in the cloud', 'Claude Code กำลังเริ่มบน cloud')}</b>{tr('. If it asks something, answer it below', ' ถ้ามันถามอะไร ตอบได้ด้านล่าง')}</> : <><b>{tr('Claude Code asks before it opens a remote for the first time', 'Claude Code ถามก่อนเปิดรีโมตครั้งแรก')}</b>{tr('. Read it and answer for yourself. Your answer goes straight to Claude Code', ' อ่านแล้วตอบเอง คำตอบส่งให้ Claude Code โดยตรง')}</>}</p>{screen}
      {YES_NO.test(last) ? <div className="row"><Action className="primary" run={() => say('y\r')}>{tr('Yes', 'ใช่')}</Action><Action run={() => say('n\r')}>{tr('No', 'ไม่')}</Action><Action className="quiet" run={end}>{tr('Cancel', 'ยกเลิก')}</Action></div> : <>
        <form className="row bottom" onSubmit={(x) => { x.preventDefault(); void say(`${text}\r`); }}><Field label={tr('Answer', 'คำตอบ')}><input value={text} onChange={(x) => setText(x.target.value)} autoComplete="off" /></Field><button className="primary">{tr('Send', 'ส่ง')}</button><button type="button" aria-label={tr('Up', 'เลื่อนขึ้น')} onClick={() => say('\u001b[A')}>↑</button><button type="button" aria-label={tr('Down', 'เลื่อนลง')} onClick={() => say('\u001b[B')}>↓</button></form>
        <div className="row">{sent && what.what === 'remote' && <Action run={() => api('POST', `errands/${e.id}/answered`, {}).catch(fail)}>{tr('All answered, open the remote', 'ตอบครบแล้ว เปิดรีโมต')}</Action>}<Action className="quiet" run={end}>{tr('Cancel', 'ยกเลิก')}</Action></div>
      </>}
    </div>
  );
  return (
    <div className="stuck">
      {e.key ? (sent ? <p role="status">{tr('Sending it to Codex', 'กำลังส่งให้ Codex')}</p> : (
        <form className="row bottom" onSubmit={(x) => { x.preventDefault(); if (text.trim()) void say(text.trim()); }}>
          <Field label="OpenAI API key"><input type="password" className="mono" value={text} onChange={(x) => setText(x.target.value)} autoComplete="off" spellCheck={false} autoFocus /></Field>
          <button className="primary" disabled={!text.trim()}>{tr('Sign in', 'ล็อกอิน')}</button><Action run={end}>{tr('Cancel', 'ยกเลิก')}</Action>
        </form>)) : <>
        <p role="status">{e.url ? <><b>{tr('Sign in in the browser that just opened', 'ล็อกอินในเบราว์เซอร์ที่เปิดขึ้นมา')}</b>{tr(', then come back. This page goes on by itself', ' เสร็จแล้วกลับมาหน้านี้ มันจะไปต่อเอง')}</> : tr('Opening the sign-in page', 'กำลังเปิดหน้าล็อกอิน')}</p>
        {e.url && what.what === 'login' && <p className="hint">{tr('The browser picks the account you are signed in to on the web. Check the email on that page before you allow it. If it is not the one you want, switch accounts on the website first', 'เบราว์เซอร์จะเลือกบัญชีที่ล็อกอินเว็บค้างไว้ให้เอง ดูอีเมลในหน้านั้นก่อนกดอนุญาต ถ้าไม่ใช่บัญชีที่ต้องการ ให้สลับบัญชีในเว็บก่อน')}</p>}
        <div className="row">{e.url && <a className="button" href={e.url} target="_blank" rel="noreferrer">{tr('Open the sign-in page again', 'เปิดหน้าล็อกอินอีกครั้ง')}</a>}<Action className="quiet" run={end}>{tr('Cancel', 'ยกเลิก')}</Action></div>
        {claude && e.url && <form className="row bottom" onSubmit={(x) => { x.preventDefault(); if (text.trim()) void say(`${text.trim()}\r`); }}>
          <Field label={what.what === 'login' ? tr('If the website gives you a code, paste it here', 'ถ้าเว็บให้รหัสมา วางที่นี่') : tr('If the browser ends on a page that does not open, paste that page\'s address', 'ถ้าเบราว์เซอร์ค้างที่หน้าเปิดไม่ได้ วางที่อยู่ของหน้านั้น')}><input type="password" className="mono" value={text} onChange={(x) => setText(x.target.value)} autoComplete="off" spellCheck={false} /></Field><button disabled={!text.trim()}>{tr('Send', 'ส่ง')}</button>
        </form>}
        {sent && <p className="hint" role="status">{tr('Sent. Waiting for the CLI', 'ส่งแล้ว รอ CLI ตอบ')}</p>}
      </>}
      {e.key && !sent && <p className="hint">{tr('It goes straight to Codex, which keeps it. Interline does not store it', 'ส่งให้ Codex ทันที Codex เป็นคนเก็บ Interline ไม่บันทึกไว้')}</p>}
      <details className="settings"><summary>{tr('What the CLI printed', 'ข้อความจาก CLI')}</summary>{screen}</details>
    </div>
  );
}
