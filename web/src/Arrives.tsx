/** How a session takes what comes while it works: into the work at once, or after the turn. */
import { ChevronDown, CornerDownRight, ListPlus } from 'lucide-react';
import { api, useApp } from './api.ts';
import { Action, Popover } from './bits.tsx';
import { tr } from './tr.ts';
import type { Agent } from './types.ts';

export const useLater = (id: string) => useApp().state.later.includes(id);
export function Arrives({ id, agent, account, app }: { id: string; agent: Agent; account: string; /** Where it is open, for one that is not run from here. */ app?: string | null }) {
  const { state, fail, toast } = useApp(), later = useLater(id);
  // Only Codex cannot be reached from outside while it works in an app of its own.
  const shut = app !== undefined && app !== 'Interline' && agent === 'codex' && !state.hooks.includes(account);
  const pick = (on: boolean) => { if (on !== later) void api('PUT', `later/${id}`, { on }).catch(fail); };
  const hook = () => api('PUT', `accounts/${account}/hook`, { on: true }).then(() => toast(tr('Hook added. Sessions that are open have to be opened again to use it', 'เพิ่ม hook แล้ว session ที่เปิดอยู่ต้องเปิดใหม่ถึงจะใช้ได้')), fail);
  const row = (on: boolean, name: string, about: string) => <label className="acct pick to"><input type="radio" name={`later-${id}`} checked={later === on} onChange={() => pick(on)} /><span>{name}<small>{about}</small></span></label>;
  return <Popover up label={tr('Messages while it works', 'ข้อความที่มาระหว่างทำงาน')} title={tr('Messages while it works', 'ข้อความที่มาระหว่างทำงาน')} button={<>{later ? <ListPlus aria-hidden="true" /> : <CornerDownRight aria-hidden="true" />}<span className="sr">{tr('Messages while it works: ', 'ข้อความที่มาระหว่างทำงาน: ')}</span><span>{later ? tr('Queue', 'ต่อคิว') : tr('Steer', 'แทรก')}</span><ChevronDown aria-hidden="true" className="chev" /></>}>{() => <>
    <section className="accts">
      <h3>{tr('Messages while it works', 'ข้อความที่มาระหว่างทำงาน')}</h3>
      {row(false, tr('Steer', 'แทรกเข้างานเลย'), tr('It reads them after the step that runs now', 'อ่านทันทีที่จบขั้นที่ทำอยู่'))}
      {row(true, tr('Queue', 'ต่อคิว'), tr('It reads them after the turn, one at a time', 'รอจบรอบนี้ แล้วอ่านทีละข้อความ'))}
      <small>{tr('For yours and for those of other sessions. What other people send always waits for the end of the turn', 'ใช้กับทั้งข้อความของคุณและของ session อื่น ส่วนข้อความจากคนอื่นรอจบรอบเสมอ')}</small>
    </section>
    {shut && !later && <section className="accts">
      <h3>{tr('In the ChatGPT app and in editors', 'ในแอพ ChatGPT และ editor')}</h3>
      {state.windows ? <small>{tr('Codex lets nothing in there while it works, so messages wait in its queue', 'Codex ไม่เปิดให้แทรกระหว่างทำงาน ข้อความจึงรอในคิวของมัน')}</small> : <>
        <small>{tr('Codex lets messages in there only through a hook. This one runs Interline after every step, to see whether a message is waiting. Without it they wait in Codex\'s queue', 'Codex เปิดให้แทรกผ่าน hook เท่านั้น ตัวนี้เรียก Interline หลังจบทุกขั้นเพื่อดูว่ามีข้อความรออยู่ไหม ถ้าไม่มี hook ข้อความจะรอในคิวของ Codex')}</small>
        <Action run={hook}>{tr('Add the hook to Codex', 'เพิ่ม hook ใน Codex')}</Action></>}
    </section>}
  </>}</Popover>;
}
