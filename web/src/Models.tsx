import { Check, ChevronDown } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { Level, Model } from './types.ts';
import { api } from './api.ts';
import { Popover } from './bits.tsx';

const known = new Map<string, Model[]>();
/** The models of one account, as its own CLI lists them. */
export function useModels(account: string | undefined): { list: Model[] | null; error: string } {
  const [got, setGot] = useState<{ account?: string | undefined; list: Model[] | null; error: string }>({ list: null, error: '' });
  useEffect(() => {
    if (!account) return;
    let on = true;
    api<Model[]>('GET', `accounts/${account}/models`).then((list) => { known.set(account, list); if (on) setGot({ account, list, error: '' }); }, (e: Error) => { if (on) setGot({ account, list: null, error: e.message }); });
    return () => { on = false; };
  }, [account]);
  return got.account === account ? got : { list: (account && known.get(account)) || null, error: '' };
}

/** What the levels mean. A level that is not here is explained in the CLI's own words. */
const HARD: Record<string, string> = {
  low: 'ตอบเร็ว คิดน้อย เหมาะกับงานตรงไปตรงมา', medium: 'สมดุลระหว่างความเร็วกับความละเอียด', high: 'คิดละเอียดขึ้น เหมาะกับงานซับซ้อน',
  xhigh: 'คิดนานกว่า high เหมาะกับงานยาวและยาก', max: 'คิดนานที่สุด ช้าและใช้โควตามากที่สุด',
  ultra: 'คิดเต็มที่ และแบ่งงานให้ sub-agent เองด้วย จึงใช้โควตามาก', persistent: 'ทำงานยาวต่อเนื่อง จึงใช้โควตามาก',
};
/** The levels of the model in use. While nobody knows which that is, only those that every model has. */
function levels(list: Model[] | null, model: string | null | undefined): Level[] {
  const m = list?.find((x) => x.id === model || x.full === model);
  return m ? m.efforts : (list?.[0]?.efforts ?? []).filter((e) => list!.every((x) => x.efforts.some((y) => y.id === e.id)));
}
/** What becomes of the level when the model changes: kept where the new model has it, or else what that model begins with. */
export function kept(list: Model[] | null, model: string | null, effort: string | null): string | null {
  if (!effort || !list || levels(list, model).some((e) => e.id === effort)) return effort;
  return list.find((x) => x.id === model)?.effort ?? null;
}

interface Pick {
  account: string | undefined; up?: boolean;
  /** `using` is what the CLI chose when nothing is picked here. After a pick there is no way back to that in the same session. */
  value: string | null; using?: string | null; effort: string | null; usingEffort?: string | null;
  onPick: (model: string | null, effort: string | null) => void; onEffort: (id: string | null) => void;
}
export function ModelPick({ account, value, using, effort, usingEffort, onPick, onEffort, up }: Pick) {
  const { list, error } = useModels(account);
  const group = useId();
  const model = list?.find((m) => m.id === (value ?? using) || m.full === (value ?? using));
  const name = (id: string) => list?.find((m) => m.id === id || m.full === id)?.name ?? id;
  const own = !value || using === undefined, ownEffort = !effort || usingEffort === undefined;
  const all = levels(list, value ?? using), now = effort ?? usingEffort ?? model?.effort ?? null;
  const about = (id: string) => HARD[id] ?? all.find((e) => e.id === id)?.about ?? '';
  return (
    <Popover label="โมเดลและ effort" up={up ?? false} title="เลือกโมเดลและ effort" button={<><span className="sr">โมเดล: </span><span>{value ? name(value) : using ? name(using) : 'โมเดลตาม CLI'}</span>{now && <span className="level"><span className="sr">effort: </span>{now}</span>}<ChevronDown aria-hidden="true" className="chev" /></>}>{(close) => <>
      {!list && !error && <p className="muted" role="status">กำลังถามจาก CLI</p>}
      {error && <p className="bad">{error}</p>}
      {all.length > 0 && <section>
        <h3 id={`${group}h`}>Effort</h3>
        <span className="pair wrap" role="radiogroup" aria-labelledby={`${group}h`}>
          {ownEffort && <label><input type="radio" name={group} checked={!effort} onChange={() => onEffort(null)} />ตาม CLI</label>}
          {all.map((e) => <label key={e.id}><input type="radio" name={group} checked={effort === e.id} onChange={() => onEffort(e.id)} />{e.id}</label>)}
        </span>
        <small>{effort ? about(effort) : now ? `ตอนนี้คือ ${now}` : 'ใช้ค่าที่ตั้งไว้ใน CLI ของบัญชีนี้'}</small>
        {effort && usingEffort && usingEffort !== effort && <small className="bad">CLI ยังใช้ {usingEffort} เพราะค่าที่ตั้งไว้ในเครื่องหรือโมเดลนี้ไม่ให้เปลี่ยน</small>}
      </section>}
      {list && <section className="models"><h3>โมเดล</h3><ul>
        {own && <Row on={!value} name="ตามที่ตั้งใน CLI" about={using ? `ตอนนี้คือ ${name(using)}` : 'ใช้ค่าที่ตั้งไว้ใน CLI ของบัญชีนี้'} pick={() => { if (value) onPick(null, kept(list, null, effort)); close(); }} />}
        {list.map((m) => <Row key={m.id} on={value === m.id} name={m.name} about={m.about} pick={() => { if (value !== m.id) onPick(m.id, kept(list, m.id, effort)); close(); }} />)}
      </ul></section>}
    </>}</Popover>
  );
}
const Row = ({ on, name, about, pick }: { on: boolean; name: string; about: string; pick: () => void }) => <li><button type="button" aria-pressed={on} onClick={pick}><span>{name}<small>{about}</small></span>{on && <Check aria-hidden="true" />}</button></li>;
