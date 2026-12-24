/**
 * Agents write colours into diagrams for a white page. On a dark one the words then vanish, and the other way round.
 * A fill that the page's own words cannot be read on is kept in its hue and turned as light or dark as the page.
 */
export interface Rgba { r: number; g: number; b: number; a: number }
export interface Page { /** Colour of words and of what lies behind a diagram. */ ink: Rgba; back: Rgba; dark: boolean; /** Names such as "aqua", which only a browser knows. */ named?: (s: string) => Rgba | null }

export function parse(s: string, named?: (s: string) => Rgba | null): Rgba | null {
  const t = s.trim().toLowerCase(), h = /^#([0-9a-f]{3,8})$/.exec(t)?.[1];
  if (h && [3, 4, 6, 8].includes(h.length)) { const x = h.length < 5 ? [...h].map((c) => c + c).join('') : h, n = (i: number) => parseInt(x.slice(i, i + 2), 16); return { r: n(0), g: n(2), b: n(4), a: x.length === 8 ? n(6) / 255 : 1 }; }
  const f = /^(rgb|hsl)a?\(([^)]*)\)$/.exec(t);
  if (!f) return /^[a-z]+$/.test(t) && t !== 'none' && t !== 'transparent' ? named?.(t) ?? null : null;
  const v = f[2]!.split(/[\s,/]+/).filter(Boolean), num = (x: string | undefined, full: number) => (x?.endsWith('%') ? parseFloat(x) / 100 * full : parseFloat(x ?? ''));
  const a = v[3] === undefined ? 1 : num(v[3], 1), c = f[1] === 'rgb' ? { r: num(v[0], 255), g: num(v[1], 255), b: num(v[2], 255), a } : { ...hsl(parseFloat(v[0]!), num(v[1], 1), num(v[2], 1)), a };
  return Object.values(c).every(Number.isFinite) ? c : null;
}
function hsl(h: number, s: number, l: number): Omit<Rgba, 'a'> {
  const f = (n: number) => { const k = (n + h / 30) % 12; return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
  return { r: f(0), g: f(8), b: f(4) };
}
function hueOf({ r, g, b }: Rgba): [number, number] {
  const x = [r / 255, g / 255, b / 255] as const, hi = Math.max(...x), lo = Math.min(...x), d = hi - lo, l = (hi + lo) / 2;
  if (!d) return [0, 0];
  return [60 * (hi === x[0] ? ((x[1] - x[2]) / d + 6) % 6 : hi === x[1] ? (x[2] - x[0]) / d + 2 : (x[0] - x[1]) / d + 4), d / (1 - Math.abs(2 * l - 1))];
}
const over = (c: Rgba, b: Rgba): Rgba => ({ r: c.r * c.a + b.r * (1 - c.a), g: c.g * c.a + b.g * (1 - c.a), b: c.b * c.a + b.b * (1 - c.a), a: 1 });
const light = ({ r, g, b }: Rgba) => { const f = (x: number) => (x /= 255) <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
export const contrast = (a: Rgba, b: Rgba) => { const [x, y] = [light(a), light(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const out = ({ r, g, b }: Omit<Rgba, 'a'>) => `#${[r, g, b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')}`;

/** The fill to use instead, or null when the words can be read on it as it is. */
export function fill(s: string, page: Page, words: Rgba = page.ink): string | null {
  const c = parse(s, page.named);
  if (!c || contrast(over(c, page.back), words) >= 4.5) return null;
  const [h, sat] = hueOf(c), dark = light(words) > 0.4;
  return out(hsl(h, Math.min(sat, dark ? 0.28 : 0.7), dark ? 0.2 : 0.92));
}
/** Changes the colours in a diagram's own text, where Mermaid takes them: regions of a sequence, styles and classes. */
export function readable(code: string, page: Page): string {
  const COLOR = /#[0-9a-f]{3,8}\b|(?:rgb|hsl)a?\([^)]*\)|[a-z]+/i.source;
  return code.split('\n').map((l) => {
    const region = new RegExp(`^(\\s*(?:rect|box)\\s+)(${COLOR})(.*)$`, 'i').exec(l);
    if (region) { const f = fill(region[2]!, page); return f ? `${region[1]}${f.replace(/^#(..)(..)(..)$/, (_, r: string, g: string, b: string) => `rgb(${[r, g, b].map((x) => parseInt(x, 16)).join(', ')})`)}${region[3]}` : l; }
    if (!/^\s*(style|classDef)\s/.test(l)) return l;
    const own = new RegExp(`(?:^|[^-\\w])color:\\s*(${COLOR})`, 'i').exec(l)?.[1], words = own ? parse(own, page.named) : null;
    // Words with a colour of their own were chosen with the fill they stand on.
    return l.replace(new RegExp(`(\\bfill:\\s*)(${COLOR})`, 'i'), (all, head: string, c: string) => { const f = fill(c, page, words ?? page.ink); return f ? head + f : all; });
  }).join('\n');
}
