import { Fragment, type ReactNode } from 'react';
import { useApp } from './api.ts';
import type { Limit, Reading } from './types.ts';
import { qty, tr } from './tr.ts';

const NEAR = 90;
export function span(minutes: number): string {
  return minutes === 300 ? tr('5 h', '5 ชม.') : minutes === 10080 ? tr('This week', 'สัปดาห์นี้') : !minutes ? tr('This period', 'รอบนี้') : minutes % 1440 === 0 ? tr(`${minutes / 1440} days`, `${minutes / 1440} วัน`) : tr(`${Math.round(minutes / 60)} h`, `${Math.round(minutes / 60)} ชม.`);
}
export function until(t: number): string {
  const m = Math.max(1, Math.round((t - Date.now()) / 60000)), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return m < 60 ? tr(`in ${m} min`, `อีก ${m} นาที`) : h < 24 ? tr(`in ${h} h${m % 60 ? ` ${m % 60} min` : ''}`, `อีก ${h} ชม.${m % 60 ? ` ${m % 60} นาที` : ''}`) : tr(`in ${qty(d, 'day')}${h % 24 ? ` ${h % 24} h` : ''}`, `อีก ${d} วัน${h % 24 ? ` ${h % 24} ชม.` : ''}`);
}
/** A window that has started anew since it was read is empty again. */
const used = (w: Limit) => (w.resetsAt && w.resetsAt < Date.now() ? 0 : w.used);
const name = (w: Limit) => `${span(w.minutes)}${w.scope ? ` ${w.scope}` : ''}`;
const say = (w: Limit) => tr(`${name(w)}: ${Math.round(used(w))}% used${w.resetsAt && used(w) ? `, resets ${until(w.resetsAt)}` : ''}`, `${name(w)} ใช้ไป ${Math.round(used(w))}%${w.resetsAt && used(w) ? ` รีเซ็ต${until(w.resetsAt)}` : ''}`);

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
  return <ul className="limits">{sorted(r.windows).map((w) => <li key={name(w)}><span>{name(w)}</span><Bar w={w} /><span>{tr('Used ', 'ใช้ไป ')}{Math.round(used(w))}%{w.resetsAt && used(w) > 0 && <small>{tr(' resets ', ' รีเซ็ต')}{until(w.resetsAt)}</small>}</span></li>)}</ul>;
}
/** The two rows that every account is shown in: what fills up within a day or so, and what takes longer. */
const SPLIT = 2880;
const KINDS = [[300, (w: Limit) => w.minutes < SPLIT], [10080, (w: Limit) => w.minutes >= SPLIT]] as const;
/** One account's two limits, the fullest of each kind. A plan may have only one of them. */
const pair = (r: Reading | undefined, model?: string | null) => { const w = main(r, model); return KINDS.map(([, fits]) => w.filter(fits).sort((p, q) => used(q) - used(p))[0]); };
/** The same two as figures that stand in columns, so that accounts can be compared. */
export function LimitFigures({ id }: { id: string }) {
  const r = useApp().state.limits[id];
  return <>{pair(r).map((x, i) => <span key={i} className={`figure${x && used(x) >= NEAR ? ' bad' : ''}`} title={x && say(x)}>{x ? <><span className="sr">{span(x.minutes)}{tr(': used ', ' ใช้ไป ')}</span>{Math.round(used(x))}%</> : <span className="none">{r ? <><span aria-hidden="true">–</span><span className="sr">{tr('No limit: ', 'ไม่มีโควตา')}{span(KINDS[i]![0])}</span></> : null}</span>}</span>)}</>;
}
export const LimitHeads = () => <>{KINDS.map(([m]) => <small key={m} className="figure" aria-hidden="true">{span(m)}</small>)}</>;
/** Every account whose quota a session has used: its own first, then those of its helpers. */
export function useSpent(id: string | undefined, kind: 'talk' | 'native'): string[] {
  const { state } = useApp(), t = kind === 'talk' ? state.talks.find((x) => x.id === id) : undefined, n = kind === 'native' ? state.sessions.find((x) => x.id === id) : undefined;
  const own = (t ?? n)?.account, native = t ? t.native : n?.id;
  if (!own) return [];
  const runs = new Set(native ? state.runs.filter((r) => r.native === native).map((r) => r.id) : []);
  return [...new Set([own, ...(t?.helped ?? []), ...state.asks.filter((a) => a.run && runs.has(a.run) && !a.to).map((a) => a.account).reverse()])];
}
/** At the foot of the sidebar: how much is used, in the same form for every CLI. It is of the accounts that the open session has used, or else of each one that new work would go to. */
export function LimitMeter({ accounts, model }: { accounts: string[]; model?: string | null | undefined }) {
  const { state } = useApp();
  const ids = accounts.length ? accounts : (['claude', 'codex'] as const).map((g) => state.settings.accounts[g] ?? g);
  const rows = ids.flatMap((id, i) => { const a = state.accounts.find((x) => x.id === id), m = accounts.length && !i ? model : null, w = main(state.limits[id], m); return a && w.length ? [{ a, w, two: pair(state.limits[id], m) }] : []; });
  if (!rows.length) return null;
  const many = rows.length > 1;
  return <a className={`quotas${many ? ' many' : ''}`} href="#/accounts" title={rows.map(({ a, w }) => [a.label, ...w.map(say)].join('\n')).join('\n\n')}>
    {many && <span className="quota heads" aria-hidden="true">{KINDS.map(([m]) => <small key={m}>{span(m)}</small>)}</span>}
    {rows.map(({ a, w, two }) => {
      // The one that fills up first is the one to know the end of. Among several accounts only what is nearly used up needs that.
      const next = w.filter((x) => x.resetsAt && used(x) > (many ? NEAR - 1 : 0)).sort((p, q) => p.minutes - q.minutes)[0], alone = state.accounts.filter((x) => x.agent === a.agent).length < 2;
      return <span key={a.id} className={`quota c-${a.agent}`}>
        <span className="who">{many && <i className={`bead c-${a.agent}`} />}<b><span className="sr">{tr('Quota used, ', 'โควตาที่ใช้ไปของ ')}</span>{alone ? { claude: 'Claude', codex: 'Codex', agy: 'AGY', assistant: a.label }[a.agent] : a.label}</b>{next && <small>{tr('resets ', 'รีเซ็ต')}{until(next.resetsAt!)}</small>}</span>
        {two.map((x, i) => {
          const name = span(x ? x.minutes : KINDS[i]![0]);
          // Not every plan has both. An empty bar would say that nothing was used.
          return <Fragment key={i}><small className={many ? 'sr' : ''}>{name}</small>{x ? <><Bar w={x} /><b className={used(x) >= NEAR ? 'bad' : ''}>{Math.round(used(x))}%</b></> : <small className="none">{tr('none', 'ไม่มี')}</small>}</Fragment>;
        })}
      </span>;
    })}
  </a>;
}
/** Over the message box, only when a limit is near. */
export function LimitWarning({ id, model, children }: { id: string; model?: string | null | undefined; children?: ReactNode }) {
  const r = useApp().state.limits[id], w = (r?.windows.some((x) => !x.scope) ? r.windows : main(r, model)).filter((x) => used(x) >= NEAR).sort((a, b) => b.used - a.used)[0];
  if (!w) return null;
  return <p className="near-limit" role="status"><b className="bad">{used(w) >= 100 ? tr('Quota used up', 'โควตาหมด') : tr('Quota nearly used up', 'โควตาใกล้หมด')}</b> {say(w)}{children}</p>;
}
