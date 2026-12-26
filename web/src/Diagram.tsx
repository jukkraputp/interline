import { Maximize2 } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { quoteMarks } from './marks.ts';
import { parse, readable, type Rgba } from './tones.ts';
import { tr } from './tr.ts';
import { Zoom } from './Zoom.tsx';

let count = 0;
const dark = () => matchMedia('(prefers-color-scheme: dark)');

/** The page's own colours, so a diagram looks like it belongs. */
function theme() {
  const s = getComputedStyle(document.documentElement), v = (n: string) => s.getPropertyValue(n).trim();
  const bg = v('--bg'), card = v('--card'), sunk = v('--sunk'), ink = v('--ink'), soft = v('--soft'), edge = v('--edge'), tint = v('--tint'), you = v('--you-bg');
  return {
    darkMode: dark().matches, background: bg, fontFamily: "'Bai Jamjuree', 'Noto Sans Thai', system-ui, sans-serif", fontSize: '15px',
    primaryColor: card, primaryTextColor: ink, primaryBorderColor: edge, secondaryColor: sunk, secondaryTextColor: ink, secondaryBorderColor: edge, tertiaryColor: tint, tertiaryTextColor: ink, tertiaryBorderColor: edge,
    lineColor: soft, textColor: ink, mainBkg: card, nodeBorder: edge, clusterBkg: sunk, clusterBorder: edge, titleColor: ink, edgeLabelBackground: bg,
    noteBkgColor: you, noteTextColor: ink, noteBorderColor: edge, actorBkg: card, actorBorder: edge, actorTextColor: ink, signalColor: soft, signalTextColor: ink, labelBoxBkgColor: sunk, labelTextColor: ink, activationBkgColor: tint, activationBorderColor: edge,
  };
}
/** The browser's own word for a colour, such as "aqua". */
function named(name: string): Rgba | null {
  const c = document.createElement('canvas').getContext('2d');
  if (!c || !CSS.supports('color', name)) return null;
  c.fillStyle = name;
  return parse(c.fillStyle);
}
/** The library is large, so it is fetched only when there is something to draw. */
async function draw(code: string): Promise<string> {
  const { default: mermaid } = await import('mermaid');
  await document.fonts.load("15px 'Bai Jamjuree'", 'กa').catch(() => {}); // boxes are sized by the letters in them
  // What an agent wrote is not trusted: at this level there are no links, clicks or HTML from it, and it cannot change these settings itself.
  mermaid.initialize({ startOnLoad: false, securityLevel: 'stricter', theme: 'base', themeVariables: theme() });
  const t = theme(), ink = parse(t.textColor), back = parse(t.secondaryColor);
  const make = async (text: string) => (await mermaid.render(`diagram-${++count}`, ink && back ? readable(text, { ink, back, dark: t.darkMode, named }) : text)).svg;
  try { return await make(code); } catch (e) {
    const again = quoteMarks(code);
    if (again === null) throw e;
    return make(again).catch(() => { throw e; });
  }
}

export default function Diagram({ code }: { code: string }) {
  const [svg, setSvg] = useState(''), [error, setError] = useState(''), [look, setLook] = useState(0), [asCode, setAsCode] = useState(false), [wide, setWide] = useState(false);
  const full = useRef<HTMLDialogElement>(null);
  useEffect(() => { const m = dark(), f = () => setLook((n) => n + 1); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  useEffect(() => {
    let on = true;
    draw(code).then((s) => { if (on) { setSvg(s); setError(''); } }, (e: Error) => { if (on) { setSvg(''); setError(e.message.split('\n').slice(0, 4).join('\n')); } });
    return () => { on = false; };
  }, [code, look]);
  if (error) return <div className="diagram"><p className="hint">{tr('This diagram could not be drawn, because it is not written correctly', 'วาดแผนภาพไม่ได้ เพราะเขียนไม่ถูกรูปแบบ')}</p><pre>{code}</pre><details className="more"><summary>{tr('Error', 'ข้อผิดพลาด')}</summary><pre>{error}</pre></details></div>;
  if (!svg) return <pre aria-busy="true">{code}</pre>;
  const art = { __html: svg }, [w = 800, h = 600] = /viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/.exec(svg)?.slice(1).map(Number) ?? [];
  return (
    <figure className="diagram">
      {asCode ? <pre>{code}</pre> : <div className="art" role="img" aria-label={tr('Diagram', 'แผนภาพ')} dangerouslySetInnerHTML={art} />}
      <figcaption className="row"><button type="button" className="quiet" onClick={() => { setWide(true); full.current?.showModal(); }}><Maximize2 aria-hidden="true" />{tr('Enlarge', 'ขยาย')}</button><button type="button" className="quiet" aria-pressed={asCode} onClick={() => setAsCode(!asCode)}>{asCode ? tr('Show diagram', 'ดูแผนภาพ') : tr('Show code', 'ดูโค้ด')}</button></figcaption>
      <dialog ref={full} className="diagram-full" onClose={() => setWide(false)} onKeyDown={(e) => { /* Elsewhere the same key stops the work of a session. */ if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.currentTarget.close(); } }} aria-label={tr('Diagram at full size', 'แผนภาพขนาดเต็ม')} onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
        <form method="dialog"><button autoFocus>{tr('Close', 'ปิด')}</button></form>
        {wide && <Zoom natural={w}><div className="pic art" style={{ '--ratio': w / h } as CSSProperties} dangerouslySetInnerHTML={art} /></Zoom>}
      </dialog>
    </figure>
  );
}
