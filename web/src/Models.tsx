import { Check, ChevronDown, ChevronLeft, ChevronRight, TriangleAlert } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Level, Model } from './types.ts';
import { api, useApp } from './api.ts';
import { Popover } from './bits.tsx';
import { split } from './families.ts';
import { tr } from './tr.ts';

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
  low: tr('Fast and thinks little, for plain work', 'ตอบเร็ว คิดน้อย เหมาะกับงานตรงไปตรงมา'), medium: tr('A balance of speed and care', 'สมดุลระหว่างความเร็วกับความละเอียด'), high: tr('Thinks more, for complex work', 'คิดละเอียดขึ้น เหมาะกับงานซับซ้อน'),
  xhigh: tr('Thinks longer than high, for long and hard work', 'คิดนานกว่า high เหมาะกับงานยาวและยาก'), max: tr('Thinks the longest. Slow, and uses the most quota', 'คิดนานที่สุด ช้าและใช้โควตามากที่สุด'),
  ultra: tr('Thinks as much as it can and splits work among sub-agents by itself, so it uses a lot of quota', 'คิดเต็มที่ และแบ่งงานให้ sub-agent เองด้วย จึงใช้โควตามาก'), persistent: tr('Works on for a long time, so it uses a lot of quota', 'ทำงานยาวต่อเนื่อง จึงใช้โควตามาก'),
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
/** The CLI's own word for a level, written the way Claude Code writes it. */
const level = (id: string) => (id === 'xhigh' ? 'Extra' : id.charAt(0).toUpperCase() + id.slice(1));
const COSTLY = ['max', 'ultra', 'persistent'];

export function ModelPick(pick: Pick) {
  const { account, value, using, effort, usingEffort, up } = pick;
  const { list, error } = useModels(account);
  const model = list?.find((m) => m.id === (value ?? using) || m.full === (value ?? using));
  const name = value ? model?.name ?? value : using ? model?.name ?? using : tr('CLI\'s model', 'โมเดลตาม CLI'), own = useApp().state.accounts.find((a) => a.id === account)?.local, now = own ? null : effort ?? usingEffort ?? model?.effort ?? null;
  return (
    <Popover label={tr('Model and effort', 'โมเดลและ effort')} up={up ?? false} title={tr('Pick model and effort', 'เลือกโมเดลและ effort')} button={<><span className="sr">{tr('Model: ', 'โมเดล: ')}</span><span>{name}</span>{now && <span className="level"><span className="sr">effort: </span>{level(now)}</span>}<ChevronDown aria-hidden="true" className="chev" /></>}>{(close) => <ModelMenu {...pick} list={list} error={error} model={model} now={now} close={close} />}</Popover>
  );
}
function ModelMenu({ value, using, effort, usingEffort, onPick, onEffort, list, error, model, now, close }: Pick & { list: Model[] | null; error: string; model: Model | undefined; now: string | null; close: () => void }) {
  const box = useRef<HTMLDivElement>(null), wait = useRef(0);
  const [open, setOpen] = useState<'effort' | 'older' | null>(null);
  const { now: latest, older } = split(list ?? [], model?.id);
  const all = levels(list, value ?? using), ownEffort = !effort || usingEffort === undefined;
  const take = (id: string | null) => { if (value !== id) onPick(id, kept(list, id, effort)); close(); };
  const think = (id: string | null) => { if (effort !== id) onEffort(id); close(); };
  // Once it runs, the CLI has said which model that is, and the model itself carries the mark.
  const top: (Model | null)[] = [...((!value || using === undefined) && !(model && !value) ? [null] : []), ...latest];
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))) return;
      const here = document.activeElement as HTMLElement | null, sub = here?.closest<HTMLElement>('.fly'), items = [...(sub ?? box.current)!.querySelectorAll<HTMLElement>(sub ? 'button' : ':scope > ul > li > button, :scope > button')], at = items.indexOf(here!);
      const n = Number(e.key);
      if (n >= 1 && n <= top.length) { e.preventDefault(); take(top[n - 1]?.id ?? null); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(at < 0 ? (e.key === 'ArrowDown' ? 0 : items.length - 1) : at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus(); }
      else if (e.key === 'ArrowRight' && here?.dataset.opens) { e.preventDefault(); setOpen(here.dataset.opens as 'effort'); requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('.fly [aria-pressed=true], .fly button')?.focus()); }
      else if (e.key === 'Escape' && !open) { e.preventDefault(); e.stopPropagation(); close(); }
      else if ((e.key === 'ArrowLeft' && sub) || (e.key === 'Escape' && open)) { e.preventDefault(); e.stopPropagation(); setOpen(null); box.current?.querySelector<HTMLElement>(`[data-opens=${open}]`)?.focus(); }
    };
    addEventListener('keydown', f, true);
    return () => removeEventListener('keydown', f, true);
  });
  useEffect(() => () => clearTimeout(wait.current), []);
  // A mouse that only passes by on its way to the other panel does not switch it.
  const near = (to: typeof open) => ({ onPointerEnter: (e: React.PointerEvent) => { if (e.pointerType === 'mouse') { clearTimeout(wait.current); wait.current = window.setTimeout(() => setOpen(to), 160); } }, onPointerLeave: () => clearTimeout(wait.current) });
  const row = (m: Model | null, n?: number) => { const on = m ? (value ? value === m.id : model === m) : !value; return <li key={m?.id ?? ''} {...(n ? near(null) : {})}><Row on={on} name={m?.name ?? tr('As set in the CLI', 'ตามที่ตั้งใน CLI')} title={m?.about} tag={m && !value && on ? tr('As the CLI', 'ตาม CLI') : ''} n={n} pick={() => take(m?.id ?? null)} /></li>; };
  const opens = (what: 'effort' | 'older', name: string, says: string) => <button type="button" data-opens={what} aria-expanded={open === what} aria-haspopup="true" {...near(what)} onClick={() => { clearTimeout(wait.current); setOpen(open === what && !matchMedia('(hover: hover)').matches ? null : what); }}><span>{name}</span><small>{says}</small><ChevronRight aria-hidden="true" className="chev" /></button>;
  if (!list) return <p className={error ? 'bad' : 'muted'} role="status">{error || tr('Asking the CLI', 'กำลังถามจาก CLI')}</p>;
  return (
    <div className="modelmenu" ref={box}>
      <ul>{top.map((m, i) => row(m, i + 1))}</ul>
      {all.length > 0 && <><hr />{opens('effort', 'Effort', now ? level(now) : tr('As the CLI', 'ตาม CLI'))}</>}
      {older.length > 0 && <><hr />{opens('older', tr('Earlier models', 'รุ่นก่อนหน้า'), '')}</>}
      {open === 'effort' && <Fly key="effort" name="Effort" back={() => setOpen(null)}>
        <p>{tr('Higher is more careful, but slower and uses the quota faster', 'ยิ่งสูงยิ่งละเอียด แต่ช้าลงและใช้โควตาเร็วขึ้น')}</p>
        <ul>
          {ownEffort && !(now && !effort) && <li><Row on={!effort} name={tr('As set in the CLI', 'ตามที่ตั้งใน CLI')} pick={() => think(null)} /></li>}
          {all.map((e) => <li key={e.id}><Row on={now === e.id} name={level(e.id)} title={HARD[e.id] ?? e.about} tag={now === e.id && !effort ? tr('As the CLI', 'ตาม CLI') : ''} warn={COSTLY.includes(e.id) ? tr('uses a lot of quota', 'ใช้โควตามาก') : ''} pick={() => think(e.id)} /></li>)}
        </ul>
        {effort && usingEffort && usingEffort !== effort && <p className="bad">{tr('The CLI still uses ', 'CLI ยังใช้ ')}{level(usingEffort)}{tr(', because of a setting on this computer or because this model does not let it change', ' เพราะค่าที่ตั้งไว้ในเครื่องหรือโมเดลนี้ไม่ให้เปลี่ยน')}</p>}
      </Fly>}
      {open === 'older' && <Fly key="older" name={tr('Earlier models', 'รุ่นก่อนหน้า')} back={() => setOpen(null)}><ul>{older.map((m) => row(m))}</ul></Fly>}
    </div>
  );
}
/** A second panel beside the menu, on the side with room. Where neither has any it takes the menu's place, with a way back. */
function Fly({ name, back, children }: { name: string; back: () => void; children: ReactNode }) {
  const me = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ side: 'right' | 'left' | 'over'; top: number } | null>(null);
  useLayoutEffect(() => {
    const p = me.current, menu = p?.closest('.pop')?.getBoundingClientRect(), from = p?.parentElement?.querySelector('[data-opens][aria-expanded=true]')?.getBoundingClientRect();
    if (!p || !menu || !from) return;
    const side = menu.right + p.offsetWidth + 12 <= innerWidth ? 'right' : menu.left - p.offsetWidth - 12 >= 0 ? 'left' : 'over';
    // Level with the row that opened it, as far as the window allows.
    const top = Math.max(8, Math.min(from.top - 6, innerHeight - p.offsetHeight - 8));
    setAt({ side, top: top - menu.top });
  }, []);
  return <div ref={me} className={`fly fly-${at?.side ?? 'right'}`} role="group" aria-label={name} style={at ? (at.side === 'over' ? {} : { top: at.top }) : { visibility: 'hidden' }}>
    {at?.side === 'over' && <button type="button" className="fly-back" onClick={back}><ChevronLeft aria-hidden="true" className="chev" /><span>{name}</span></button>}
    {children}
  </div>;
}
const Row = ({ on, name, title, tag, warn, n, pick }: { on: boolean; name: string; title?: string | undefined; tag?: string; warn?: string; n?: number | undefined; pick: () => void }) => <button type="button" aria-pressed={on} title={title || undefined} onClick={pick}><span>{name}</span>{tag && <em>{tag}</em>}{warn && <em><TriangleAlert aria-hidden="true" />{warn}</em>}{on ? <Check aria-hidden="true" className="end" /> : n ? <kbd className="end" aria-hidden="true">{n}</kbd> : null}</button>;
