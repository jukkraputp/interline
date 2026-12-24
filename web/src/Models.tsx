import { Check, ChevronDown } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Model } from './types.ts';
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

/** `using` is what the CLI chose when nothing is picked here. After a pick there is no way back to that in the same session. */
export function ModelPick({ account, value, using, onPick, up }: { account: string | undefined; value: string | null; using?: string | null; onPick: (id: string | null) => void; up?: boolean }) {
  const { list, error } = useModels(account);
  const name = (id: string) => list?.find((m) => m.id === id || m.full === id)?.name ?? id;
  const own = !value || using === undefined;
  return (
    <Popover label="โมเดล" up={up ?? false} title="เลือกโมเดล" button={<><span className="sr">โมเดล: </span><span>{value ? name(value) : using ? name(using) : 'โมเดลตาม CLI'}</span><ChevronDown aria-hidden="true" className="chev" /></>}>{(close) => <>
      {!list && !error && <p className="muted" role="status">กำลังถามจาก CLI</p>}
      {error && <p className="bad">{error}</p>}
      <ul>
        {own && <Row on={!value} name="ตามที่ตั้งใน CLI" about={using ? `ตอนนี้คือ ${name(using)}` : 'ใช้ค่าที่ตั้งไว้ใน CLI ของบัญชีนี้'} pick={() => { if (value) onPick(null); close(); }} />}
        {list?.map((m) => <Row key={m.id} on={value === m.id} name={m.name} about={m.about} pick={() => { if (value !== m.id) onPick(m.id); close(); }} />)}
      </ul>
    </>}</Popover>
  );
}
const Row = ({ on, name, about, pick }: { on: boolean; name: string; about: string; pick: () => void }) => <li><button type="button" aria-pressed={on} onClick={pick}><span>{name}<small>{about}</small></span>{on && <Check aria-hidden="true" />}</button></li>;
