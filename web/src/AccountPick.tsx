import { ChevronDown, Users } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Agent } from './types.ts';
import { useApp } from './api.ts';
import { LimitFigures, LimitHeads } from './Limits.tsx';
import { Field, Popover } from './bits.tsx';

/** Whose quota a session uses: the account it runs on, and those it may call helpers on. `onOwn` is left out once it runs. */
export function AccountPick({ agent, own, helpers, onOwn, onHelpers, up, note, letters }: { /** Whether other sessions may send it messages, for one that has started. */ letters?: { id: string; on: boolean; set: (on: boolean) => void; /** What other sessions read about it: written by the person, or else by itself. */ about: string; recent: string; write: (text: string) => void }; /** Why this account is the one that stands here. */ note?: string; agent: Agent; own: string | undefined; helpers: string[] | null; onOwn?: (id: string) => void; onHelpers: (h: string[] | null) => void; up?: boolean }) {
  const { state } = useApp();
  const mine = state.accounts.filter((a) => a.agent === agent), me = state.accounts.find((a) => a.id === own);
  // Unless something is picked here, a helper gets the account from the settings.
  const usual = (['claude', 'codex', 'agy'] as Agent[]).map((g) => state.settings.accounts[g] ?? g).filter((id) => state.accounts.some((a) => a.id === id));
  const on = helpers ?? usual;
  const flip = (id: string) => onHelpers(on.includes(id) ? on.filter((x) => x !== id) : [...on, id]);
  const none = helpers && !state.accounts.some((a) => helpers.includes(a.id));
  return (
    <Popover label="บัญชีของ session นี้" up={up ?? false} title="บัญชีของ session นี้" button={<><Users aria-hidden="true" /><span className="sr">บัญชี: </span>{onOwn || mine.length > 1 || helpers ? <span>{me?.label}{helpers && (none ? ', ไม่เรียกผู้ช่วย' : ', เลือกผู้ช่วยเอง')}</span> : <span className="sr">{me?.label}</span>}{letters?.on && <span>รับข้อความ</span>}<ChevronDown aria-hidden="true" className="chev" /></>}>{() => <>
      <section className="accts">
        <div className="acct"><h3>session นี้ใช้</h3><LimitHeads /></div>
        {onOwn ? mine.map((a) => <label key={a.id} className="acct pick"><input type="radio" name="own" checked={own === a.id} onChange={() => onOwn(a.id)} /><i className={`bead c-${a.agent}`} /><span>{a.label}</span><LimitFigures id={a.id} /></label>)
          : <div className="acct"><i className={`bead c-${agent}`} /><span>{me?.label ?? own}</span>{own && <LimitFigures id={own} />}</div>}
        {onOwn ? note && <small>{note}</small> : <small>เปลี่ยนหลังเริ่มแล้วไม่ได้ บทสนทนาอยู่ในบัญชีนี้</small>}
      </section>
      <section className="accts">
        <h3>เรียกผู้ช่วยจาก</h3>
        {state.accounts.map((a) => <label key={a.id} className="acct pick"><input type="checkbox" checked={on.includes(a.id)} onChange={() => flip(a.id)} /><i className={`bead c-${a.agent}`} /><span>{a.label}</span><LimitFigures id={a.id} /></label>)}
        <small>{none ? 'ไม่ได้เลือกเลย session นี้จะทำเองทั้งหมด' : helpers ? 'ใช้เฉพาะบัญชีที่เลือก แม้ playbook จะระบุบัญชีอื่น' : 'ตอนนี้ใช้ตามหน้าบัญชี ถ้า playbook ระบุบัญชีอื่นก็ใช้บัญชีนั้นได้'}</small>
        {helpers && <button type="button" onClick={() => onHelpers(null)}>ใช้ตามหน้าบัญชี</button>}
      </section>
      {letters && <section className="accts">
        <h3>session อื่น</h3>
        <label className="acct pick"><input type="checkbox" checked={letters.on} onChange={() => letters.set(!letters.on)} /><span>รับข้อความจาก session อื่น</span></label>
        <small>ทุกข้อความบอกว่าใครส่ง ไม่นับเป็นคำอนุมัติของคุณ และงานยังอยู่ในโหมดของ session นี้</small>
        {letters.on && <p><small>ให้อีก session ส่งมาที่ id นี้</small><br /><code className="pick-all">{letters.id}</code></p>}
        <About about={letters.about} recent={letters.recent} write={letters.write} />
      </section>}
    </>}</Popover>
  );
}

/** Kept as it is written, and at the latest when the menu closes. */
function About({ about, recent, write }: { about: string; recent: string; write: (text: string) => void }) {
  const [text, setText] = useState(about), now = useRef({ text, kept: about, write });
  now.current = { ...now.current, text, write };
  const keep = () => { const n = now.current; if (n.text.trim() !== n.kept.trim()) { n.kept = n.text; n.write(n.text); } };
  useEffect(() => { const t = setTimeout(keep, 600); return () => clearTimeout(t); }, [text]);
  useEffect(() => keep, []);
  return <Field label="คำอธิบาย" hint="session อื่นเห็นข้อความนี้ตอนดูรายการ session ถ้าเว้นว่างจะใช้คำสั่งและคำตอบล่าสุดแทน"><textarea rows={2} maxLength={500} value={text} placeholder={recent.replace(/^Last request: /m, 'สั่งล่าสุด: ').replace(/^Last answer: /m, 'ตอบล่าสุด: ')} onChange={(e) => setText(e.target.value)} /></Field>;
}
