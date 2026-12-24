import { ChevronDown, Users } from 'lucide-react';
import type { Agent } from './types.ts';
import { useApp } from './api.ts';
import { LimitNote } from './Limits.tsx';
import { Popover } from './bits.tsx';

/** Whose quota a session uses: the account it runs on, and those it may call helpers on. `onOwn` is left out once it runs. */
export function AccountPick({ agent, own, helpers, onOwn, onHelpers, up, note }: { /** Why this account is the one that stands here. */ note?: string; agent: Agent; own: string | undefined; helpers: string[] | null; onOwn?: (id: string) => void; onHelpers: (h: string[] | null) => void; up?: boolean }) {
  const { state } = useApp();
  const mine = state.accounts.filter((a) => a.agent === agent), me = state.accounts.find((a) => a.id === own);
  // Unless something is picked here, a helper gets the account from the settings.
  const usual = (['claude', 'codex', 'agy'] as Agent[]).map((g) => state.settings.accounts[g] ?? g).filter((id) => state.accounts.some((a) => a.id === id));
  const on = helpers ?? usual;
  const flip = (id: string) => onHelpers(on.includes(id) ? on.filter((x) => x !== id) : [...on, id]);
  const none = helpers && !state.accounts.some((a) => helpers.includes(a.id));
  return (
    <Popover label="บัญชีของ session นี้" up={up ?? false} title="บัญชีของ session นี้" button={<><Users aria-hidden="true" /><span className="sr">บัญชี: </span>{onOwn || mine.length > 1 || helpers ? <span>{me?.label}{helpers && (none ? ', ไม่เรียกผู้ช่วย' : ', เลือกผู้ช่วยเอง')}</span> : <span className="sr">{me?.label}</span>}<ChevronDown aria-hidden="true" className="chev" /></>}>{() => <>
      <section>
        <h3>session นี้ใช้</h3>
        {note && <small>{note}</small>}
        {onOwn ? mine.map((a) => <label key={a.id} className="option"><input type="radio" name="own" checked={own === a.id} onChange={() => onOwn(a.id)} /><span>{a.label}<LimitNote id={a.id} /></span></label>) : <p>{me?.label ?? own} {own && <LimitNote id={own} />} <small>เปลี่ยนไม่ได้หลังเริ่มแล้ว เพราะบทสนทนาอยู่ในบัญชีนี้</small></p>}
      </section>
      <section>
        <h3>เรียกผู้ช่วยจากบัญชีไหนได้บ้าง</h3>
        {state.accounts.map((a) => <label key={a.id} className="option"><input type="checkbox" checked={on.includes(a.id)} onChange={() => flip(a.id)} /><i className={`bead c-${a.agent}`} /><span>{a.label}<LimitNote id={a.id} /></span></label>)}
        <small>{none ? 'ไม่ได้เลือกเลย session นี้จะทำเองทั้งหมด' : helpers ? 'บัญชีที่ไม่ได้เลือกจะไม่ถูกใช้ แม้ playbook จะระบุไว้' : 'ตอนนี้ใช้ตามหน้าบัญชี ถ้า playbook ระบุบัญชีอื่นก็ใช้บัญชีนั้นได้'}</small>
        {helpers && <button type="button" onClick={() => onHelpers(null)}>กลับไปใช้ตามหน้าบัญชี</button>}
      </section>
    </>}</Popover>
  );
}
