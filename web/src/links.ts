/** Plain text cut where it holds an address. Only http and https: anything else in an answer stays text. */
export type Piece = string | { url: string };

// Thai is often written right after an address, and never stands inside one as it is.
const URL_AT = /https?:\/\/[^\s<>"'`|\\^{}“”‘’…\u0e00-\u0e7f]+/gi;

/** Without what ends the sentence and not the address: a full stop, or a bracket that was opened before it. */
function trimmed(u: string): string {
  for (;;) {
    const last = u.at(-1)!, open = { ')': '(', ']': '[' }[last];
    if (/[.,;:!?*_~]/.test(last) || (open && u.split(open).length < u.split(last).length)) u = u.slice(0, -1); else return u;
  }
}
export function safe(u: string): string | null {
  try { const { protocol, host } = new URL(u); return (protocol === 'http:' || protocol === 'https:') && host ? u : null; } catch { return null; }
}
export function pieces(text: string): Piece[] {
  const out: Piece[] = [];
  let from = 0;
  for (const m of text.matchAll(URL_AT)) {
    const url = trimmed(m[0]);
    if (!safe(url)) continue;
    if (m.index > from) out.push(text.slice(from, m.index));
    out.push({ url }); from = m.index + url.length;
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}
