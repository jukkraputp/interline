/** Finds what may be a file in the words of an agent. The engine says which ones are there. */
import { pieces } from './links.ts';

export interface Spot { name: string; line: number | null }
/** Takes the line off the end, as in `src/main.rs:12`, `:12:3` and `#L12`. */
export function spot(raw: string): Spot {
  let name = raw.trim().replace(/^<|>$/g, '');
  const m = /(?::(\d+)(?:[:-]\d+)*|#L(\d+)(?:-L?\d+)?)$/.exec(name);
  if (m) name = name.slice(0, m.index);
  if (/%[0-9a-f]{2}/i.test(name)) try { name = decodeURIComponent(name); } catch { /* A percent sign of its own. */ }
  return { name: name.replace(/^file:\/\//, ''), line: m ? Number(m[1] ?? m[2]) : null };
}
const DRIVE = /^[A-Za-z]:[\\/][^\\/\s]/;
/** Whether it is worth asking for. A name needs a folder or an ending, and is no address, option or call. */
export function likely(s: string): boolean {
  const { name } = spot(s);
  // C:\code\app.ts, which the rest of this would take for a line number or an address.
  if (DRIVE.test(name)) return name.length < 400 && !/[\n*?|<>"`]/.test(name) && !/:/.test(name.slice(2));
  return name.length > 2 && name.length < 400 && !/[\n*?|<>"`]|:\/\/|^-|\(\)|^\/\/|&&/.test(name) && (!/\s-/.test(name) || MEDIA.test(name)) && (/[^\s/]\.[a-z][a-z0-9]{0,9}$/i.test(name) || /^(?:~|\.{1,2})?\/[^/\s]/.test(name) || /^[\w@.-]+(?:[\\/][\w@.-]+)+[\\/]?$/.test(name));
}
// In plain words only what holds a folder or a known ending counts, and Thai right behind it does not belong to it.
const BARE = /(?:(?:~|\.{1,2})?[\\/]|[A-Za-z]:[\\/])?(?:[\w@+-][\w@.+-]*[\\/])*[\w@+-][\w@.+-]*\.[a-z][a-z0-9]{0,9}(?::\d+(?::\d+)?)?(?![\w/\\])/gi;
export function bare(text: string): (string | { file: string })[] {
  const out: (string | { file: string })[] = [];
  let from = 0;
  for (const m of text.matchAll(BARE)) {
    // The end of something longer is no name. A look behind in the pattern would stop the page in an older Safari.
    if (/[\w/\\.~@:-]/.test(text[m.index - 1] ?? '')) continue;
    if (!/[\\/]/.test(m[0]) && !KNOWN.test(spot(m[0]).name)) continue;
    if (m.index > from) out.push(text.slice(from, m.index));
    out.push({ file: m[0] }); from = m.index + m[0].length;
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}
const MEDIA = /\.(png|jpe?g|gif|webp|avif|svg|bmp|mp4|m4v|webm|mov|ogv)$/i;
const KNOWN = /\.(png|jpe?g|gif|webp|avif|svg|bmp|mp4|m4v|webm|mov|ogv|md|txt|rs|tsx?|jsx?|mjs|cjs|py|go|java|kt|swift|c|h|cc|cpp|hpp|cs|rb|php|lua|luau|gd|sh|zsh|sql|json|jsonl|ya?ml|toml|ini|env|html|css|scss|vue|svelte|csv|log|pdf|zip|docx|xlsx|pptx|xml|plist|lock|tf|proto|ipynb)$/i;
/** The pictures and videos that a text names, each once. The ones it already shows in place are left out. */
export function mediaIn(text: string): string[] {
  const own = new Set<string>(), found = new Set<string>();
  const rest = text.replace(/^\s*```[\s\S]*?^\s*```/gm, '').replace(/!\[[^\]]*\]\(([^)]+)\)/g, (_, p: string) => { own.add(spot(p).name); return ' '; });
  const see = (s: string) => { const { name } = spot(s); if (MEDIA.test(name) && likely(s) && !own.has(name)) found.add(name); };
  const left = rest.replace(/`([^`\n]+)`/g, (_, c: string) => { see(c); return ' '; }).replace(/\[[^\]\n]+\]\(<([^>\n]+)>\)/g, (_, p: string) => { see(p); return ' '; }).replace(/\[[^\]\n]+\]\(([^)\s]+)\)/g, (_, p: string) => { if (!/^https?:/i.test(p)) see(p); return ' '; });
  for (const p of pieces(left)) if (typeof p === 'string') for (const b of bare(p)) if (typeof b !== 'string') see(b.file);
  return [...found];
}
