import { Fragment, type ReactNode } from 'react';
import { useApp } from './api.ts';
import type { Limit, Reading } from './types.ts';

const NEAR = 90;
export function span(minutes: number): string {
  return minutes === 300 ? '5 ชม.' : minutes === 10080 ? 'สัปดาห์นี้' : !minutes ? 'รอบนี้' : minutes % 1440 === 0 ? `${minutes / 1440} วัน` : `${Math.round(minutes / 60)} ชม.`;
}
export function until(t: number): string {
  const m = Math.max(1, Math.round((t - Date.now()) / 60000)), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return m < 60 ? `อีก ${m} นาที` : h < 24 ? `อีก ${h} ชม.${m % 60 ? ` ${m % 60} นาที` : ''}` : `อีก ${d} วัน${h % 24 ? ` ${h % 24} ชม.` : ''}`;
}
/** A window that has started anew since it was read is empty again. */
const used = (w: Limit) => (w.resetsAt && w.resetsAt < Date.now() ? 0 : w.used);
const name = (w: Limit) => `${span(w.minutes)}${w.scope ? ` ${w.scope}` : ''}`;
const say = (w: Limit) => `${name(w)} ใช้ไป ${Math.round(used(w))}%${w.resetsAt && used(w) ? ` รีเซ็ต${until(w.resetsAt)}` : ''}`;

const Bar = ({ w }: { w: Limit }) => <span className={`gauge${used(w) >= NEAR ? ' near' : ''}`} aria-hidden="true"><i style={{ width: `${Math.min(100, used(w))}%` }} /></span>;

/** The same order for every CLI: what all work counts against, then the rest by name, and the shorter window first. */
const sorted = (all: Limit[]) => [...all].sort((a, b) => (a.scope ?? '').localeCompare(b.scope ?? '') || a.minutes - b.minutes);
/** The limits that all work counts against. AGY has a pair for each family of models and none for all, so there it is the pair of the model in use, and Gemini's until that is known. */
function main(r: Reading | undefined, model?: string | null): Limit[] {
  const all = sorted(r?.windows ?? []), whole = all.filter((x) => !x.scope);
  return whole.length ? whole : all.filter((x) => family(x) === (!model || /gemini/i.test(model)));
}
/** Whether a limit of AGY's is Gemini's. */
const family = (x: Limit) => /gemini/i.test(x.scope ?? '');
/** Every limit of one account, on its own page. */
export function LimitList({ r }: { r: Reading | undefined }) {
  if (!r) return null;
  if (!r.windows.length) return r.note ? <p className="hint">{r.note}</p> : null;
  return <ul className="limits">{sorted(r.windows).map((w) => <li key={name(w)}><span>{name(w)}</span><Bar w={w} /><span>ใช้ไป {Math.round(used(w))}%{w.resetsAt && used(w) > 0 && <small> รีเซ็ต{until(w.resetsAt)}</small>}</span></li>)}</ul>;
}
/** In a few characters, beside an account's name. */
export function LimitNote({ id }: { id: string }) {
  const w = main(useApp().state.limits[id]);
  if (!w.length) return null;
  return <small className={w.some((x) => used(x) >= NEAR) ? 'bad' : ''}>ใช้ไป {w.map((x) => `${span(x.minutes)} ${Math.round(used(x))}%`).join(', ')}</small>;
}
/** The two rows that every account is shown in: what fills up within a day or so, and what takes longer. */
const SPLIT = 2880;
const KINDS = [[300, (w: Limit) => w.minutes < SPLIT], [10080, (w: Limit) => w.minutes >= SPLIT]] as const;
/** At the foot of the sidebar: how much is used, in the same form for every CLI. It is of the account whose session is open, or else of each one that new work would go to. */
export function LimitMeter({ account, model }: { account: string | undefined; model?: string | null | undefined }) {
  const { state } = useApp();
  const ids = account ? [account] : (['claude', 'codex'] as const).map((g) => state.settings.accounts[g] ?? g);
  const rows = ids.flatMap((id) => { const a = state.accounts.find((x) => x.id === id), w = main(state.limits[id], model); return a && w.length ? [{ a, w }] : []; });
  if (!rows.length) return null;
  return <a className="quotas" href="#/accounts" title={rows.map(({ a, w }) => [a.label, ...w.map(say)].join('\n')).join('\n\n')}>{rows.map(({ a, w }) => {
    // The one that fills up first is the one to know the end of.
    const next = [...w].filter((x) => x.resetsAt && used(x) > 0).sort((p, q) => p.minutes - q.minutes)[0], alone = state.accounts.filter((x) => x.agent === a.agent).length < 2;
    return <span key={a.id} className={`quota c-${a.agent}`}>
      <span className="who"><b><span className="sr">โควตาที่ใช้ไปของ </span>{alone ? { claude: 'Claude', codex: 'Codex', agy: 'AGY' }[a.agent] : a.label}</b>{next && <small>รีเซ็ต{until(next.resetsAt!)}</small>}</span>
      {KINDS.map(([m, fits]) => {
        const x = w.filter(fits).sort((p, q) => used(q) - used(p))[0];
        // Not every plan has both. An empty bar would say that nothing was used.
        return <Fragment key={m}><small>{x ? span(x.minutes) : span(m)}</small>{x ? <><Bar w={x} /><b className={used(x) >= NEAR ? 'bad' : ''}>{Math.round(used(x))}%</b></> : <small className="none">ไม่มี</small>}</Fragment>;
      })}
    </span>;
  })}</a>;
}
/** Over the message box, only when a limit is near. */
export function LimitWarning({ id, model, children }: { id: string; model?: string | null | undefined; children?: ReactNode }) {
  const r = useApp().state.limits[id], w = (r?.windows.some((x) => !x.scope) ? r.windows : main(r, model)).filter((x) => used(x) >= NEAR).sort((a, b) => b.used - a.used)[0];
  if (!w) return null;
  return <p className="near-limit" role="status"><b className="bad">{used(w) >= 100 ? 'โควตาหมด' : 'โควตาใกล้หมด'}</b> {say(w)}{children}</p>;
}
