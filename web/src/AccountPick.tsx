import { ChevronDown, Users } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Agent } from './types.ts';
import { useApp } from './api.ts';
import { LimitFigures, LimitHeads } from './Limits.tsx';
import { Field, Popover } from './bits.tsx';
import { tr } from './tr.ts';

/** Whose quota a session uses: the account it runs on, and those it may call helpers on. `onOwn` is left out once it runs. */
export function AccountPick({ agent, own, helpers, onOwn, onHelpers, up, note, about }: { /** What other sessions read about it, for one that has started: written by the person, or else by itself. */ about?: { id: string; text: string; recent: string; write: (text: string) => void }; /** Why this account is the one that stands here. */ note?: string; agent: Agent; own: string | undefined; helpers: string[] | null; onOwn?: (id: string) => void; onHelpers: (h: string[] | null) => void; up?: boolean }) {
  const { state } = useApp();
  const mine = state.accounts.filter((a) => a.agent === agent), me = state.accounts.find((a) => a.id === own);
  // Unless something is picked here, a helper gets the account from the settings.
  const usual = (['claude', 'codex', 'agy'] as Agent[]).map((g) => state.settings.accounts[g] ?? g).filter((id) => state.accounts.some((a) => a.id === id)).concat(state.accounts.filter((a) => a.agent === 'assistant').map((a) => a.id));
  const on = helpers ?? usual;
  const flip = (id: string) => onHelpers(on.includes(id) ? on.filter((x) => x !== id) : [...on, id]);
  const none = helpers && !state.accounts.some((a) => helpers.includes(a.id));
  return (
    <Popover label={tr('Accounts of this session', 'บัญชีของ session นี้')} up={up ?? false} title={tr('Accounts of this session', 'บัญชีของ session นี้')} button={<><Users aria-hidden="true" /><span className="sr">{tr('Account: ', 'บัญชี: ')}</span>{onOwn || mine.length > 1 || helpers ? <span>{me?.label}{helpers && (none ? tr(', calls no helpers', ', ไม่เรียกผู้ช่วย') : tr(', helpers picked by you', ', เลือกผู้ช่วยเอง'))}</span> : <span className="sr">{me?.label}</span>}<ChevronDown aria-hidden="true" className="chev" /></>}>{() => <>
      <section className="accts">
        <div className="acct"><h3>{tr('This session uses', 'session นี้ใช้')}</h3><LimitHeads /></div>
        {onOwn ? mine.map((a) => <label key={a.id} className="acct pick"><input type="radio" name="own" checked={own === a.id} onChange={() => onOwn(a.id)} /><i className={`bead c-${a.agent}`} /><span>{a.label}</span><LimitFigures id={a.id} /></label>)
          : <div className="acct"><i className={`bead c-${agent}`} /><span>{me?.label ?? own}</span>{own && <LimitFigures id={own} />}</div>}
        {onOwn ? note && <small>{note}</small> : <small>{tr('Cannot be changed once started. The conversation is kept in this account', 'เปลี่ยนหลังเริ่มแล้วไม่ได้ บทสนทนาอยู่ในบัญชีนี้')}</small>}
      </section>
      <section className="accts">
        <h3>{tr('Call helpers on', 'เรียกผู้ช่วยจาก')}</h3>
        {state.accounts.map((a) => <label key={a.id} className="acct pick"><input type="checkbox" checked={on.includes(a.id)} onChange={() => flip(a.id)} /><i className={`bead c-${a.agent}`} /><span>{a.label}</span><LimitFigures id={a.id} /></label>)}
        <small>{none ? tr('None picked. This session does everything itself', 'ไม่ได้เลือกเลย session นี้จะทำเองทั้งหมด') : helpers ? tr('Only the accounts picked here, even when a playbook names another', 'ใช้เฉพาะบัญชีที่เลือก แม้ playbook จะระบุบัญชีอื่น') : tr('Follows the accounts page now. A playbook can name another account', 'ตอนนี้ใช้ตามหน้าบัญชี ถ้า playbook ระบุบัญชีอื่นก็ใช้บัญชีนั้นได้')}</small>
        {helpers && <button type="button" onClick={() => onHelpers(null)}>{tr('Follow the accounts page', 'ใช้ตามหน้าบัญชี')}</button>}
      </section>
      {about && <section className="accts">
        <h3>{tr('How other sessions find it', 'ให้ session อื่นหาเจอ')}</h3>
        <About about={about.text} recent={about.recent} write={about.write} />
        <p><small>id </small><code className="pick-all">{about.id}</code></p>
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
  return <Field label={tr('Description', 'คำอธิบาย')} hint={tr('Leave empty to use the latest request and answer instead', 'เว้นว่างไว้จะใช้คำสั่งและคำตอบล่าสุดแทน')}><textarea rows={2} maxLength={500} value={text} placeholder={recent.replace(/^Last request: /m, tr('Latest request: ', 'สั่งล่าสุด: ')).replace(/^Last answer: /m, tr('Latest answer: ', 'ตอบล่าสุด: '))} onChange={(e) => setText(e.target.value)} /></Field>;
}
