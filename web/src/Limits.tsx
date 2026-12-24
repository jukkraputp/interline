import type { ReactNode } from 'react';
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

/** Every limit of one account, on its own page. */
export function LimitList({ r }: { r: Reading | undefined }) {
  if (!r) return null;
  if (!r.windows.length) return r.note ? <p className="hint">{r.note}</p> : null;
  return <ul className="limits">{r.windows.map((w) => <li key={name(w)}><span>{name(w)}</span><Bar w={w} /><span>ใช้ไป {Math.round(used(w))}%{w.resetsAt && used(w) > 0 && <small> รีเซ็ต{until(w.resetsAt)}</small>}</span></li>)}</ul>;
}
/** In a few characters, beside an account's name. */
export function LimitNote({ id }: { id: string }) {
  const r = useApp().state.limits[id], w = r?.windows.filter((x) => !x.scope) ?? [];
  if (!w.length) return null;
  return <small className={w.some((x) => used(x) >= NEAR) ? 'bad' : ''}>ใช้ไป {w.map((x) => `${span(x.minutes)} ${Math.round(used(x))}%`).join(', ')}</small>;
}
/** At the foot of the sidebar, two at most: the windows of the account whose session is open, or else the fullest window of each account that new work would go to. */
export function LimitMeter({ account }: { account: string | undefined }) {
  const { state } = useApp();
  const ids = account ? [account] : (['claude', 'codex'] as const).map((g) => state.settings.accounts[g] ?? g);
  const cells = ids.flatMap((id) => {
    const a = state.accounts.find((x) => x.id === id), w = (state.limits[id]?.windows.filter((x) => !x.scope) ?? []).sort((x, y) => used(y) - used(x));
    return a ? w.slice(0, account ? 2 : 1).map((x) => ({ a, x, all: w })) : [];
  });
  if (!cells.length) return null;
  return <a className="meter quotas" href="#/accounts">{cells.map(({ a, x, all }) => <span key={a.id + name(x)} className={`quota c-${a.agent}`} title={[a.label, ...all.map(say)].join('\n')}><small className={used(x) >= NEAR ? 'bad' : ''}><i className={`bead c-${a.agent}`} /><span className="sr">โควตา {a.label} </span>{span(x.minutes)} {Math.round(used(x))}%</small><Bar w={x} /></span>)}</a>;
}
/** Over the message box, only when a limit is near. */
export function LimitWarning({ id, children }: { id: string; children?: ReactNode }) {
  const r = useApp().state.limits[id], w = r?.windows.filter((x) => used(x) >= NEAR).sort((a, b) => b.used - a.used)[0];
  if (!w) return null;
  return <p className="near-limit" role="status"><b className="bad">{used(w) >= 100 ? 'โควตาหมด' : 'โควตาใกล้หมด'}</b> {say(w)}{children}</p>;
}
