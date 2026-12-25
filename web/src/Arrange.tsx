/** Moving rows of the sidebar by hand: with the mouse, after a long press on a touch screen, or with Alt and the arrow keys. */
import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { tr } from './tr.ts';

/** What a move came to: a list in its new order, or a session that is no longer pinned. */
export type Move = { list: 'pins' | 'order'; ids: string[] } | { unpin: string };
/** Puts these in this order in the places they have in a list. Those without one follow the last of them. The server does the same. */
export function arrange(all: string[], ids: string[]): string[] {
  const last = all.findLastIndex((x) => ids.includes(x)), next = [...ids];
  return last < 0 ? [...ids, ...all] : all.flatMap((x, i) => [...(ids.includes(x) ? next.splice(0, 1) : [x]), ...(i === last ? next.splice(0) : [])]);
}
/** In the person's order. What they have not placed yet is new, and comes first. */
export const ordered = <T,>(all: T[], id: (t: T) => string, order: string[]): T[] => { const at = new Map(order.map((x, i) => [x, i])); return [...all].sort((a, b) => (at.get(id(a)) ?? -1) - (at.get(id(b)) ?? -1)); };

const PINS = 'pins', still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const all = (box: HTMLElement, set: string) => [...box.querySelectorAll<HTMLElement>('[data-set]')].filter((e) => e.dataset.set === set);
/** A row with the sub-sessions that stand under it. */
function block(el: HTMLElement): HTMLElement[] {
  const out = [el], depth = Number(el.dataset.depth ?? 0);
  if (el.tagName === 'LI') for (let n = el.nextElementSibling as HTMLElement | null; n && Number(n.dataset.depth ?? 0) > depth; n = n.nextElementSibling as HTMLElement | null) out.push(n);
  return out;
}
/** Where it stands in the list when nothing is moved out of the way. */
const span = (el: HTMLElement) => { const b = block(el), last = b[b.length - 1]!; return { top: el.offsetTop, bottom: last.offsetTop + last.offsetHeight }; };

export function useArrange(box: RefObject<HTMLElement | null>, say: RefObject<HTMLElement | null>, moved: (m: Move) => void) {
  const done = useRef(moved); done.current = moved;
  useEffect(() => {
    const root = box.current; if (!root) return;
    let held: { el: HTMLElement; grab: number; by: number; y: number; to: Move | null; pointer: number } | null = null;
    let ready: { el: HTMLElement; x: number; y: number; pointer: number; touch: boolean; timer: number } | null = null, frame = 0;

    const name = (el: HTMLElement) => el.querySelector('b, summary span')?.textContent ?? '';
    const tell = (t: string) => { if (say.current) say.current.textContent = t; };
    /** Lets the rows slide from where they stood to where they stand now. */
    const settle = (was: Map<string, number>, focus?: string) => requestAnimationFrame(() => {
      for (const el of root.querySelectorAll<HTMLElement>('[data-id]')) {
        const before = was.get(el.dataset.id!), by = before === undefined ? 0 : before - el.getBoundingClientRect().top;
        // A session moves along with its folder.
        if (by && !still() && !(el.tagName === 'LI' && el.closest('details'))) el.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }], { duration: 160, easing: 'cubic-bezier(.2, 0, 0, 1)' });
        if (el.dataset.id === focus) el.querySelector<HTMLElement>('a, summary')?.focus();
      }
    });
    const places = () => new Map([...root.querySelectorAll<HTMLElement>('[data-id]')].map((e) => [e.dataset.id!, e.getBoundingClientRect().top]));

    /** Rows and sections that make room for the one that is held. */
    let aside = new Set<HTMLElement>();
    const room = (by: Map<HTMLElement, number>) => { for (const e of aside) if (!by.has(e)) e.style.translate = ''; for (const [e, n] of by) e.style.translate = `0 ${n}px`; aside = new Set(by.keys()); };

    const drop = (go: boolean) => {
      cancelAnimationFrame(frame);
      if (ready) { clearTimeout(ready.timer); ready = null; }
      if (!held) return;
      const { el, to } = held, was = places();
      held = null;
      document.documentElement.classList.remove('moving'); delete el.dataset.say; room(new Map());
      for (const e of block(el)) { e.classList.remove('held'); e.style.translate = ''; }
      // The click that ends a move opens nothing.
      const stop = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
      addEventListener('click', stop, { capture: true, once: true }); setTimeout(() => removeEventListener('click', stop, true), 50);
      if (go && to) done.current(to);
      settle(was);
    };
    const follow = () => {
      if (!held) return;
      const { el, y, grab } = held, rows = block(el), set = el.dataset.set!, id = el.dataset.id!;
      if (!el.isConnected) { drop(false); return; }
      const edge = root.getBoundingClientRect(), pull = y < edge.top + 32 ? y - edge.top - 32 : y > edge.bottom - 32 ? y - edge.bottom + 32 : 0;
      if (pull) root.scrollTop += Math.max(-10, Math.min(10, pull / 3));
      held.by += y - grab - el.getBoundingClientRect().top;
      for (const e of rows) e.style.translate = `0 ${held.by}px`;
      // Only a session can go in and out of the pinned ones.
      const own = span(el), high = own.bottom - own.top, at = y - edge.top + root.scrollTop, zone = root.querySelector<HTMLElement>(`[data-zone="${PINS}"]`);
      const pinned = set.split('>')[0] === PINS, out = pinned && at > zone!.offsetTop + zone!.offsetHeight + 6;
      const pin = !pinned && el.tagName === 'LI' && !!zone && at < zone.offsetTop + zone.offsetHeight + (el.dataset.say ? high / 2 : 0), into = pin ? PINS : set;
      const others = all(root, into).filter((e) => !rows.includes(e)), was = all(root, set).indexOf(el), by = new Map<HTMLElement, number>();
      // It has passed another row once it covers half of it.
      const past = (e: HTMLElement, n: number) => { const s = span(e), mid = (s.top + s.bottom) / 2; return pin ? mid < at : n < was ? mid < at - grab : mid < at - grab + high; };
      const to = out ? was : others.filter(past).length, ids = others.map((e) => e.dataset.id!); ids.splice(to, 0, id);
      others.forEach((e, n) => { const go = pin ? (n >= to ? high : 0) : n >= was && n < to ? -high : n >= to && n < was ? high : 0; if (go) for (const x of block(e)) by.set(x, go); });
      if (pin) for (let n = zone.nextElementSibling as HTMLElement | null; n; n = n.nextElementSibling as HTMLElement | null) by.set(n, high);
      room(by);
      held.to = out ? { unpin: id } : !pin && to === was ? null : { list: into.split('>')[0] === PINS ? 'pins' : 'order', ids };
      if (out) el.dataset.say = tr('Unpin', 'เลิกปักหมุด'); else if (pin) el.dataset.say = tr('Pin', 'ปักหมุด'); else delete el.dataset.say;
      frame = requestAnimationFrame(follow);
    };
    const lift = () => {
      if (!ready) return;
      const { el, y, pointer } = ready; clearTimeout(ready.timer); ready = null;
      held = { el, grab: y - el.getBoundingClientRect().top, by: 0, y, to: null, pointer };
      for (const e of block(el)) e.classList.add('held');
      document.documentElement.classList.add('moving'); getSelection()?.removeAllRanges(); follow();
    };

    const down = (e: PointerEvent) => {
      const t = e.target as HTMLElement, el = t.closest<HTMLElement>('[data-id]');
      if (e.button !== 0 || !e.isPrimary || e.ctrlKey || e.metaKey || !el || !t.closest('a, summary')) return;
      const touch = e.pointerType === 'touch';
      ready = { el, x: e.clientX, y: e.clientY, pointer: e.pointerId, touch, timer: touch ? window.setTimeout(lift, 350) : 0 };
    };
    const move = (e: PointerEvent) => {
      if (held?.pointer === e.pointerId) { held.y = e.clientY; return; }
      if (ready?.pointer !== e.pointerId) return;
      const far = Math.hypot(e.clientX - ready.x, e.clientY - ready.y);
      // A finger that moves at once scrolls.
      if (ready.touch) { if (far > 10) drop(false); } else if (far > 5) { lift(); if (held) (held as { y: number }).y = e.clientY; }
    };
    const up = (e: PointerEvent) => { if (held?.pointer === e.pointerId || ready?.pointer === e.pointerId) { if (held) { held.y = e.clientY; follow(); } drop(true); } };
    const cancel = () => drop(false);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && held) { e.preventDefault(); e.stopPropagation(); drop(false); return; }
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-id]');
      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || !el || held || !root.contains(el)) return;
      e.preventDefault();
      const set = el.dataset.set!, ids = all(root, set).map((x) => x.dataset.id!), i = ids.indexOf(el.dataset.id!), to = i + (e.key === 'ArrowUp' ? -1 : 1);
      if (to < 0 || to >= ids.length) return;
      ids.splice(to, 0, ...ids.splice(i, 1));
      const was = places(); done.current({ list: set.split('>')[0] === PINS ? 'pins' : 'order', ids }); settle(was, el.dataset.id); tell(tr(`${name(el)} is now number ${to + 1} of ${ids.length}`, `${name(el)} ไปอยู่ลำดับที่ ${to + 1} จาก ${ids.length}`));
    };
    const hold = (e: Event) => { if (held || (ready?.touch && e.type === 'contextmenu')) e.preventDefault(); }, never = (e: Event) => e.preventDefault();
    root.addEventListener('pointerdown', down); root.addEventListener('dragstart', never); root.addEventListener('touchmove', hold, { passive: false }); root.addEventListener('contextmenu', hold);
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', cancel); addEventListener('blur', cancel); addEventListener('keydown', key, true);
    return () => {
      drop(false);
      root.removeEventListener('pointerdown', down); root.removeEventListener('dragstart', never); root.removeEventListener('touchmove', hold); root.removeEventListener('contextmenu', hold);
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', cancel); removeEventListener('blur', cancel); removeEventListener('keydown', key, true);
    };
  }, [box, say]);
}
