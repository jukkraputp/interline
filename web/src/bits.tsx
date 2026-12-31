import { pieces, safe } from './links.ts';
import { Folder, Inline, Mentioned, Place } from './Files.tsx';
import { bare, likely } from './paths.ts';
import { Suspense, lazy, useContext, useEffect, useLayoutEffect, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import type { Agent } from './types.ts';
import { LOCALE, tr } from './tr.ts';

export function ago(t: number): string {
  const m = Math.floor((Date.now() - t) / 60000);
  if (m < 1) return tr('just now', 'เมื่อกี้');
  if (m < 60) return tr(`${m} min ago`, `${m} นาทีก่อน`);
  if (m < 1440) return tr(`${Math.floor(m / 60)} h ago`, `${Math.floor(m / 60)} ชม.ก่อน`);
  return new Date(t).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' });
}
export function took(from: number, to: number): string {
  const n = Math.round((to - from) / 1000);
  if (n < 1) return tr('under 1 s', 'ไม่ถึง 1 วิ');
  return n < 60 ? tr(`${n} s`, `${n} วิ`) : tr(`${Math.floor(n / 60)} min ${n % 60} s`, `${Math.floor(n / 60)} นาที ${n % 60} วิ`);
}
export const cliName = (a: Agent) => ({ claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', assistant: tr('API assistant', 'ผู้ช่วยแบบ API') })[a];
/** Holds sessions of its own, and not only helps. */
export const isFull = (a: { agent: Agent }) => a.agent === 'claude' || a.agent === 'codex';
/** A session that was given no folder works in an empty one of its own, which the engine keeps under this name. */
export const homeless = (p: string) => /[\\/]no-folder[\\/][^\\/]+$/.test(p);
/** A path without the folder it starts with. */
export const under = (p: string, folder: string) => (folder && p.length > folder.length + 1 && p.startsWith(folder) && /[\\/]/.test(p[folder.length]!) ? p.slice(folder.length + 1) : p);
/** A path in the person's own folder, the short way. */
export const short = (p: string, home: string) => { const r = under(p, home); return r === p ? p : `~${p.slice(home.length)}`; };
export const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
/** The first thing a helper's report says, and its verdict when it gave one. */
export function gist(report: string): { said: string; pass: boolean | null } {
  const lines = report.split('\n').map((s) => s.replace(/[#*`]/g, '').trim()).filter(Boolean), judged = /^Verdict: (PASS|FAIL)/.exec(lines[0] ?? '')?.[1];
  const first = lines[judged ? 1 : 0] ?? '';
  return { said: first.length > 160 ? `${first.slice(0, 159)}…` : first, pass: judged ? judged === 'PASS' : null };
}
export const Diff = ({ text }: { text: string }) => <pre className="box diff">{text.replace(/\n$/, '').split('\n').map((l, i) => <span key={i} className={l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : ''}>{l || ' '}</span>)}</pre>;
export const ram = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`);
export const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : String(n));

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <label className="field"><span className="label">{label}</span>{children}{hint && <span className="hint">{hint}</span>}</label>;
}
/** A number, with its unit in the same box. */
export function Amount({ unit, ...rest }: { unit: string } & InputHTMLAttributes<HTMLInputElement>) {
  return <span className="amount"><input type="number" inputMode="decimal" {...rest} /><span>{unit}</span></span>;
}
/** A quiet button with a panel. It closes on a choice, on Escape and on a press anywhere else.
 *  The panel stays inside the window: it opens to the side with room, and scrolls when neither has enough. */
export function Popover({ label, button, title, up, end, children }: { label: string; button: ReactNode; title?: string; up?: boolean; end?: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null), pop = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ up: boolean; max: number; back: number } | null>(null);
  useLayoutEffect(() => {
    const p = pop.current, from = p?.offsetParent;
    if (!open || !p || !from) { setFit(null); return; }
    const measure = () => {
      // Taken out of the page while it is measured, or its own height would bring in a scroll bar and move everything.
      const max = p.style.maxHeight;
      p.style.position = 'fixed'; p.style.maxHeight = 'none';
      const r = from.getBoundingClientRect(), wide = document.documentElement.clientWidth, under = innerHeight - r.bottom - 16, over = r.top - 16, want = p.offsetHeight;
      p.style.position = ''; p.style.maxHeight = max;
      const above = up ? want <= over || over >= under : want > under && over > under;
      setFit((f) => { const n = { up: above, max: Math.max(160, Math.floor(above ? over : under)), back: end ? Math.max(0, Math.ceil(p.offsetWidth + 8 - r.right)) : Math.max(0, Math.ceil(r.left + p.offsetWidth + 16 - wide)) }; return f?.up === n.up && f.max === n.max && f.back === n.back ? f : n; });
    };
    measure();
    // What is inside may arrive later, such as a list of models.
    const seen = new MutationObserver(measure); seen.observe(p, { childList: true, subtree: true });
    addEventListener('resize', measure);
    return () => { seen.disconnect(); removeEventListener('resize', measure); };
  }, [open, up, end]);
  const close = () => { setOpen(false); box.current?.querySelector('button')?.focus(); };
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener('pointerdown', away); return () => removeEventListener('pointerdown', away);
  }, [open]);
  return (
    <div className="picker" ref={box} onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.preventDefault(); close(); } }}>
      <button type="button" className="quiet" aria-expanded={open} aria-haspopup="dialog" aria-label={typeof button === 'string' ? `${label}: ${button}` : undefined} title={title} onClick={() => setOpen(!open)}>{button}</button>
      {open && <div ref={pop} className={`pop${fit?.up ?? up ? ' up' : ''}${end ? ' end' : ''}`} style={fit ? { maxHeight: fit.max, [end ? 'marginInlineEnd' : 'marginInlineStart']: -fit.back } : undefined} role="dialog" aria-label={label}>{children(close)}</div>}
    </div>
  );
}
/** A button that says it is busy and cannot be pressed twice. */
export function Action({ run, children, className = '', disabled, title }: { run: () => Promise<unknown>; children: ReactNode; className?: string; disabled?: boolean; title?: string }) {
  const [busy, setBusy] = useState(false);
  return <button type="button" className={className} title={title} disabled={busy || disabled} aria-busy={busy} onClick={async () => { setBusy(true); try { await run(); } finally { setBusy(false); } }}>{children}</button>;
}

const Diagram = lazy(() => import('./Diagram.tsx'));

const Out = ({ url, children }: { url: string; children: ReactNode }) => <a href={url} title={url} target="_blank" rel="noreferrer">{children}</a>;
/** Text as it is, with the addresses in it to press. */
export const Linked = ({ text }: { text: string }) => <>{pieces(text).map((p, i) => (typeof p === 'string' ? p : <Out key={i} url={p.url}>{p.url}</Out>))}</>;

/** Plain words of an agent, where a file it names can be pressed too. */
const Words = ({ text }: { text: string }) => <>{pieces(text).map((p, i) => (typeof p !== 'string' ? <Out key={i} url={p.url}>{p.url}</Out> : bare(p).map((b, k) => (typeof b === 'string' ? b : <Place key={`${i}.${k}`} name={b.file}>{b.file}</Place>))))}</>;

// A picture, code, then a link with words of its own, bold, and an address in angle brackets.
const MARKS = /(!\[[^\]\n]*\]\((?:[^()\n]|\([^()\n]*\))+\)|`[^`]+`|\[[^\]\n]+\]\((?:[^()\s]|\([^()\s]*\))+(?:\s+"[^"]*")?\)|\*\*.+?\*\*|<https?:\/\/[^\s<>]+>)/gi;
function inline(s: string): ReactNode[] {
  return s.split(MARKS).map((p, i) => {
    if (p.length > 2 && p.startsWith('`') && p.endsWith('`')) { const c = p.slice(1, -1), [only, more] = pieces(c); return <code key={i}>{only && !more && typeof only !== 'string' ? <Linked text={c} /> : likely(c) ? <Place name={c}>{c}</Place> : c}</code>; }
    const art = /^!\[([^\]]*)\]\((.+?)(?:\s+"[^"]*")?\)$/.exec(p);
    // One from the internet is only fetched when the person opens it, since loading it already tells its owner something.
    if (art) { const url = safe(art[2]!); return url ? <Out key={i} url={url}>{art[1] || url}</Out> : <Inline key={i} name={art[2]!} alt={art[1]!} />; }
    if (p.length > 4 && p.startsWith('**') && p.endsWith('**')) return <strong key={i}>{inline(p.slice(2, -2))}</strong>;
    const m = /^\[([^\]]+)\]\((\S+?)(?:\s+"[^"]*")?\)$/.exec(p);
    // One that leads to a file, or anywhere a browser should not go, says where in words.
    if (m) { const url = safe(m[2]!); return url ? <Out key={i} url={url}>{/* One address dressed up as another shows the real one. */ /^(https?:|www\.)/i.test(m[1]!) ? url : inline(m[1]!)}</Out> : <Leads key={i} words={m[1]!} to={m[2]!} />; }
    return <Words key={i} text={/^<https?:/i.test(p) ? p.slice(1, -1) : p} />;
  });
}
/** A link of an agent to a file. When it is not there, the words say where it was meant to lead. */
const Leads = ({ words, to }: { words: string; to: string }) => { const plain = words.replace(/`/g, ''), same = to.includes(plain); return <Place name={to} otherwise={<>{!same && <>{words} </>}<code>{to}</code></>}>{same && words.startsWith('`') ? <code>{plain}</code> : plain}</Place>; };
/** The cells of one row of a table. A bar after a backslash belongs to the words. */
const cells = (l: string) => l.replace(/\\\|/g, '\0').trim().replace(/^\||\|$/g, '').split('|').map((c) => c.replace(/\0/g, '|').trim());
const RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
/** Enough markdown for what agents write. Text is only ever rendered as text. */
export function Markdown({ text, files }: { text: string; /** It is finished, so what it names can be shown. */ files?: boolean }) {
  const folder = useContext(Folder);
  const out: ReactNode[] = [];
  const src = text.split('\n');
  for (let i = 0; i < src.length; i++) {
    const l = src[i]!;
    if (/^\s*```/.test(l)) {
      const code: string[] = [], kind = /^\s*```\s*(\w*)/.exec(l)![1]!.toLowerCase();
      while (++i < src.length && !/^\s*```/.test(src[i]!)) code.push(src[i]!);
      const plain = <pre key={i}><Linked text={code.join('\n')} /></pre>;
      // One that is still being written stays text until its last line is in.
      out.push(kind === 'mermaid' && i < src.length && code.some((c) => c.trim()) ? <Suspense key={i} fallback={plain}><Diagram code={code.join('\n')} /></Suspense> : plain);
    } else if (l.includes('|') && src[i + 1]?.includes('-') && RULE.test(src[i + 1]!) && cells(l).length === cells(src[i + 1]!).length) {
      const head = cells(l), end = cells(src[++i]!).map((c) => c.endsWith(':') && !c.startsWith(':')), rows: string[][] = [];
      while (src[i + 1]?.includes('|')) rows.push(cells(src[++i]!));
      const side = (k: number) => (end[k] ? { textAlign: 'end' as const } : undefined);
      out.push(<div key={i} className="scroll" tabIndex={0} role="group" aria-label={tr('Table', 'ตาราง')}><table><thead><tr>{head.map((c, k) => <th key={k} style={side(k)}>{inline(c)}</th>)}</tr></thead><tbody>{rows.map((r, n) => <tr key={n}>{head.map((_, k) => <td key={k} style={side(k)}>{inline(r[k] ?? '')}</td>)}</tr>)}</tbody></table></div>);
    } else if (/^#{1,4}\s/.test(l)) out.push(<h4 key={i}>{inline(l.replace(/^#+\s/, ''))}</h4>);
    else if (/^\s*([-*]|\d+[.)])\s/.test(l)) {
      const m = /^(\s*)([-*]|\d+[.)])\s+(.*)$/.exec(l);
      if (m) out.push(<p key={i} className="li" style={{ marginInlineStart: `${Math.min(m[1]!.length, 8) * 0.5}rem` }}><span>{/\d/.test(m[2]!) ? m[2] : '•'}</span><span>{inline(m[3]!)}</span></p>);
    } else if (l.trim()) out.push(<p key={i}>{inline(l)}</p>);
  }
  return <Folder.Provider value={files ? folder : null}><div className="md">{out}{files && <Mentioned text={text} />}</div></Folder.Provider>;
}
