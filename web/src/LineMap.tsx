/**
 * A pipeline drawn as a rail line. The trunk is the orchestrator's session and keeps its colour from
 * end to end. Stations are steps: circle for an agent, square for a command, diamond for the person.
 * A race runs on parallel tracks. A loop back is an arc over the line.
 */
import { useEffect, useRef } from 'react';
import type { Step } from './types.ts';
import { tr } from './tr.ts';

const GAP = 132, PAD = 66;

export function LineMap({ steps, at, passed }: { steps: Step[]; at?: string | undefined; passed?: Set<string> }) {
  const box = useRef<HTMLDivElement>(null), here = steps.findIndex((s) => s.id === at);
  // On a narrow screen the station that matters may be out of sight.
  useEffect(() => { if (box.current && here >= 0) box.current.scrollLeft = PAD + here * GAP - box.current.clientWidth / 2; }, [here]);
  if (!steps.length) return null;
  const first = steps[0]!;
  const trunk = first.kind === 'agent' ? first.agent : 'none';
  const x = (i: number) => PAD + i * GAP;
  const loops = steps.flatMap((s, i) => ('onFail' in s && s.onFail ? [{ from: i, to: steps.findIndex((t) => t.id === s.onFail!.goto), max: s.onFail.max }] : [])).filter((l) => l.to >= 0);
  const depth = (l: { from: number; to: number }) => l.from - l.to;
  const rise = (l: { from: number; to: number }) => 20 + depth(l) * 28;
  const top = loops.length ? 38 + Math.max(...loops.map(rise)) * 0.75 : 30;
  const w = PAD * 2 + (steps.length - 1) * GAP, h = top + 78;

  return (
    <div className="linemap" ref={box}>
      <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} role="group" aria-label={at ? tr(`Now at ${steps.find((s) => s.id === at)?.title}`, `กำลังอยู่ที่ ${steps.find((s) => s.id === at)?.title}`) : tr('The steps of the pipeline in order', 'ลำดับ step ของ pipeline')}>
        {steps.length > 1 && <line x1={x(0)} x2={x(steps.length - 1)} y1={top} y2={top} className={`track c-${trunk}`} />}
        {loops.map((l) => {
          const a = x(l.from), b = x(l.to), y = top - 17, r = rise(l);
          return (
            <g key={`${l.from}-${l.to}`} className="loop">
              <path d={`M${a} ${y} C${a} ${y - r}, ${b} ${y - r}, ${b} ${y - 5}`} />
              <path className="tip" d={`M${b - 5} ${y - 7} L${b} ${y + 1} L${b + 5} ${y - 7}Z`} />
              <text x={b + (a - b) * 0.66} y={y - r * 0.75 - 4}>{tr('up to ', 'ไม่เกิน ')}{l.max}{tr(' rounds', ' รอบ')}</text>
            </g>
          );
        })}
        {steps.map((s, i) => (
          <g key={s.id} className={`station${at === s.id ? ' here' : passed && !passed.has(s.id) ? ' ahead' : ''}`}>
            <title>{s.title}</title>
            {at === s.id && <circle className="ring" cx={x(i)} cy={top} r="23" />}
            <g transform={`translate(${x(i)} ${top})`}><Shape step={s} lead={i === 0} /></g>
            <text className="name" x={x(i)} y={top + 41}>{s.title.length > 17 ? `${s.title.slice(0, 16)}…` : s.title}</text>
            <text className="who" x={x(i)} y={top + 59}>{at === s.id ? tr('here', 'อยู่ตรงนี้') : who(s, i === 0)}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}

function Shape({ step, lead }: { step: Step; lead: boolean }) {
  switch (step.kind) {
    case 'agent': return <><circle className="halo" r={lead ? 19 : 15} /><circle className={`dot c-${step.agent}`} r={lead ? 14 : 10} />{lead && <circle className={`core c-${step.agent}`} r="6" />}</>;
    case 'shell': return <><rect className="halo" x="-15" y="-15" width="30" height="30" rx="3" /><rect className="dot c-shell" x="-9" y="-9" width="18" height="18" rx="2" /></>;
    case 'approve': return <><rect className="halo" x="-13" y="-13" width="26" height="26" rx="2" transform="rotate(45)" /><rect className="dot c-you" x="-8" y="-8" width="16" height="16" rx="1" transform="rotate(45)" /></>;
    case 'race': {
      const n = step.workers.length, y = (i: number) => (i - (n - 1) / 2) * 20;
      return <><rect className="halo" x="-32" y={y(0) - 12} width="64" height={(n - 1) * 20 + 24} rx="12" />
        {step.workers.map((wk, i) => <g key={i}><path className={`branch c-${wk.agent}`} d={`M-34 0 C-24 0,-26 ${y(i)},-14 ${y(i)} H14 C26 ${y(i)},24 0,34 0`} /><circle className={`dot c-${wk.agent}`} cy={y(i)} r="7" /></g>)}</>;
    }
  }
}
export const agentName = (a: string) => (a === 'claude' ? 'Claude' : a === 'agy' ? 'AGY' : a === 'assistant' ? tr('API assistant', 'ผู้ช่วยแบบ API') : 'Codex');
function who(s: Step, lead: boolean): string {
  switch (s.kind) {
    case 'agent': return lead ? tr(`${agentName(s.agent)}${s.model ? ` ${s.model}` : ''} leads`, `${agentName(s.agent)}${s.model ? ` ${s.model}` : ''} คุมงาน`) : `${agentName(s.agent)}${s.model ? ` ${s.model}` : ''}`;
    case 'race': return s.workers.map((w) => agentName(w.agent)).join(tr(' and ', ' กับ '));
    case 'shell': return tr('command', 'รันคำสั่ง');
    case 'approve': return tr('You', 'คุณ');
  }
}
