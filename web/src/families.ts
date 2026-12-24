import type { Model } from './types.ts';

/** The latest of each family, in the CLI's own order, and those that came before them. "GPT-5.6 mini" and "GPT-5.6" are two families. */
export function split(list: Model[], keep?: string): { now: Model[]; older: Model[] } {
  const parts = (m: Model) => { const x = /^(.*?)(\d+(?:\.\d+)*)(.*)$/.exec(m.name); return { family: (x ? `${x[1]}|${x[3]}` : m.name).toLowerCase().replace(/[\s-]+/g, ' ').trim(), version: (x?.[2] ?? '0').split('.').map(Number) }; };
  const newer = (a: number[], b: number[]) => { for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0); return false; };
  const best = new Map<string, Model>();
  // Codex says itself which ones it only still has.
  for (const m of list) { if (/^legacy\b/i.test(m.about)) continue; const p = parts(m), b = best.get(p.family); if (!b || newer(p.version, parts(b).version)) best.set(p.family, m); }
  // One that is in use stays in sight, however old it is. A single old one is not worth a button.
  const now = list.filter((m) => best.get(parts(m).family) === m || m.id === keep), older = list.filter((m) => !now.includes(m));
  return older.length > 1 ? { now, older } : { now: list, older: [] };
}
