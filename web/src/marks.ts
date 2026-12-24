/** Mermaid takes a bare name such as `ดี` for a mistake: its names may hold letters, but not the marks that Thai puts
 *  above and below them. In quotes the same words are fine, so this writes them that way. Used only when a drawing failed. */
export function quoteMarks(code: string): string | null {
  const kind = /^\s*(?:%%.*\n|---[\s\S]*?\n---\s*\n|\s*\n)*\s*(flowchart|graph|classDiagram)/.exec(code)?.[1];
  if (!kind || !/\p{M}/u.test(code)) return null;
  const word = /[\p{L}\p{M}\p{N}_]*\p{M}[\p{L}\p{M}\p{N}_]*/uy, ids = new Map<string, string>();
  const asClass = (w: string) => `\`${w}\``;
  const asNode = (w: string, next: string, quiet: boolean) => {
    const known = ids.get(w), id = known ?? `th${ids.size + 1}`;
    ids.set(w, id);
    return known || quiet || /[[({>]/.test(next) ? id : `${id}["${w}"]`;
  };
  let inside = false; // what a class holds is written freely
  return code.split('\n').map((l) => {
    if (kind === 'classDiagram') { if (inside) { if (/^\s*}/.test(l)) inside = false; return l; } inside = /\{\s*$/.test(l); }
    const group = kind !== 'classDiagram' && /^(\s*subgraph\s+)([^"[\]]*\p{M}[^"[\]]*?)\s*(\[.*)?$/u.exec(l);
    if (group) { const id = asNode(group[2]!, '[', false); return `${group[1]}${id}${group[3] ?? `["${group[2]}"]`}`; }
    const quiet = /^\s*(style|class|click|linkStyle|classDef)\s/.test(l) && kind !== 'classDiagram';
    let out = '', shut = '';
    for (let i = 0; i < l.length;) {
      const c = l[i]!;
      if (shut) { if (l.startsWith(shut, i)) { out += shut; i += shut.length; shut = ''; } else { out += c; i++; } continue; }
      // Words inside these are labels, and may be anything already.
      const open = c === '"' ? '"' : c === '`' ? '`' : c === '|' ? '|' : c === '[' ? ']' : c === '{' ? '}' : c === '(' ? ')' : l.startsWith('%%', i) || kind === 'classDiagram' && c === ':' && l[i + 1] !== ':' ? '\n' : '';
      if (open) { shut = open; out += c; i++; continue; }
      const edge = kind !== 'classDiagram' && /^(--|==|-\.)\s+[^->=.|]+?\s*(-->|---|==>|===|\.->|-\.-)/.exec(l.slice(i));
      if (edge) { out += edge[0]; i += edge[0].length; continue; }
      word.lastIndex = i;
      const w = word.exec(l)?.[0];
      // Not from the middle of a longer word.
      if (w && !/[\p{L}\p{M}\p{N}_]/u.test(l[i - 1] ?? '')) { out += kind === 'classDiagram' ? asClass(w) : asNode(w, l[i + w.length] ?? '', quiet); i += w.length; } else { out += c; i++; }
    }
    return out;
  }).join('\n');
}
