/**
 * Lists in a plain text box. A point shows as "•" while it is typed and goes out as "- ", the way agents write one.
 * Each function gives the change to make, or null to leave the key to the browser.
 */
export interface Edit { from: number; to: number; text: string; /** What is selected afterwards. */ at: [number, number] }

const POINT = /^([ \t]*)(?:([•*-])|(\d{1,3})([.)]))[ \t]+/;
const startOf = (v: string, at: number) => v.lastIndexOf('\n', at - 1) + 1;
const endOf = (v: string, at: number) => { const e = v.indexOf('\n', at); return e < 0 ? v.length : e; };

/** A new line in a list begins with the next point. On an empty point it ends the list, one level at a time. */
export function newLine(v: string, from: number, to: number): Edit | null {
  const s = startOf(v, from), line = v.slice(s, endOf(v, from)), m = POINT.exec(line);
  if (!m || from < s + m[0].length) return null;
  const [all, indent = '', sign, n, after = ''] = m;
  if (from === to && !line.slice(all.length).trim()) { const less = indent.length ? line.slice(Math.min(2, indent.length)) : ''; return { from: s, to: s + line.length, text: less, at: [s + less.length, s + less.length] }; }
  const text = `\n${indent}${sign ?? `${Number(n) + 1}${after}`} `;
  return { from, to, text, at: [from + text.length, from + text.length] };
}
/** The space after a dash that begins a line makes it a point. */
export function space(v: string, from: number, to: number): Edit | null {
  const s = startOf(v, from), m = /^([ \t]*)[*-]$/.exec(v.slice(s, from));
  if (!m || from !== to) return null;
  const at = s + m[1]!.length + 2;
  return { from: from - 1, to, text: '• ', at: [at, at] };
}
/** Right behind a point, backspace takes the point away and leaves the words. */
export function back(v: string, from: number, to: number): Edit | null {
  const s = startOf(v, from), m = /^([ \t]*)• $/.exec(v.slice(s, from));
  return m && from === to ? { from: s + m[1]!.length, to, text: '', at: [s + m[1]!.length, s + m[1]!.length] } : null;
}
/** Changes every line that the selection touches, and keeps the selection on the same words. */
function each(v: string, from: number, to: number, change: (line: string) => string): Edit | null {
  const s = startOf(v, from), e = endOf(v, Math.max(from, to > from && v[to - 1] === '\n' ? to - 1 : to)), was = v.slice(s, e).split('\n'), now = was.map(change), text = now.join('\n');
  if (text === v.slice(s, e)) return null;
  const first = now[0]!.length - was[0]!.length, a = Math.max(s, from + first);
  return { from: s, to: e, text, at: from === to ? [a, a] : [s, s + text.length] };
}
/** Tab moves points a level in, or out again. Anywhere else it goes on to the next control as usual. */
export function level(v: string, from: number, to: number, out: boolean): Edit | null {
  return POINT.test(v.slice(startOf(v, from), endOf(v, from))) ? each(v, from, to, (l) => (out ? l.replace(/^(\t| {1,2})/, '') : l && `  ${l}`)) : null;
}
/** Makes points of the lines, or plain lines again when they all are points already. */
export function toggle(v: string, from: number, to: number): Edit {
  const s = startOf(v, from), lines = v.slice(s, endOf(v, to)).split('\n'), on = lines.every((l) => POINT.test(l) || (!l.trim() && lines.length > 1));
  return each(v, from, to, (l) => (on ? l.replace(POINT, '$1') : POINT.test(l) || (!l.trim() && lines.length > 1) ? l : l.replace(/^([ \t]*)/, '$1• '))) ?? { from, to: from, text: '', at: [from, to] };
}
export const outgoing = (v: string) => v.replace(/^([ \t]*)• /gm, '$1- ');
export const shown = (v: string) => v.replace(/^([ \t]*)[-*] (?=\S)/gm, '$1• ');
