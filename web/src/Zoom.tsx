import { Minus, Pause, Play, Plus } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { tr } from './tr.ts';

interface At { /** 1 is as large as fits. */ k: number; /** How far its middle is from the middle of the stage. */ x: number; y: number; /** Whether it gets there smoothly. */ soft: boolean }
const FIT: At = { k: 1, x: 0, y: 0, soft: false }, STEP = 1.5;
/** Safari, and so the window of the app, tells of a pinch on a trackpad in a way of its own. */
interface Pinch extends UIEvent { scale: number; clientX: number; clientY: number }

const play = (v: HTMLVideoElement) => { if (v.paused) void v.play().catch(() => {}); else v.pause(); };
/** Plays a video that is looked at closely, and goes through it. */
function Film({ of }: { of: () => HTMLVideoElement | null }) {
  const [, tick] = useState(0), v = of();
  useEffect(() => { const e = of(), off = new AbortController(); for (const n of ['play', 'pause', 'timeupdate', 'seeked', 'durationchange']) e?.addEventListener(n, () => tick((x) => x + 1), { signal: off.signal }); return () => off.abort(); }, []); // eslint-disable-line
  if (!v) return null;
  const all = Number.isFinite(v.duration) ? v.duration : 0, clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  return <div className="reel"><button type="button" className="quiet icon" aria-label={v.paused ? tr('Play', 'เล่น') : tr('Pause', 'หยุดชั่วคราว')} onClick={() => play(v)}>{v.paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}</button>
    <input type="range" min={0} max={all} step="any" value={v.currentTime} aria-label={tr('Position', 'ตำแหน่ง')} aria-valuetext={clock(v.currentTime)} onChange={(e) => { v.currentTime = Number(e.target.value); tick((x) => x + 1); }} onKeyDown={(e) => e.stopPropagation()} /><small>{clock(v.currentTime)} / {clock(all)}</small></div>;
}

/**
 * A stage for one picture, video or diagram, which can be looked at closely. A pinch, Ctrl or ⌘ with the wheel, a press, the
 * buttons or + and - bring it closer, and a drag or the wheel moves it. `natural` is its own width, when it cannot say so itself.
 */
export function Zoom({ children, natural, go, video, sides }: { children: ReactNode; natural?: number; /** To the one before or after it, by a swipe. */ go?: (by: number) => void; video?: boolean; /** What else stands over the stage. */ sides?: ReactNode }) {
  const stage = useRef<HTMLDivElement>(null), hold = useRef<HTMLDivElement>(null), now = useRef(FIT), [at, setAt] = useState(FIT), [own, setOwn] = useState(1), swipe = useRef(go);
  swipe.current = go;
  const item = () => hold.current?.firstElementChild as HTMLElement | null;
  /** The size it has where it just fits, and how much of its true size that is. */
  const size = useCallback(() => {
    const e = item(), w = e?.offsetWidth ?? 0, h = e?.offsetHeight ?? 0, true_ = natural ?? (e instanceof HTMLImageElement ? e.naturalWidth : e instanceof HTMLVideoElement ? e.videoWidth : 0);
    return { w, h, of: true_ && w ? w / true_ : 1 };
  }, [natural]);
  const put = useCallback((k: number, x: number, y: number, soft = false) => {
    const s = stage.current;
    if (!s) return;
    const { w, h, of } = size(), most = Math.max(8, 4 / of), z = Math.min(most, Math.max(1, k)), room = (all: number, seen: number) => Math.max(0, (all * z - seen) / 2);
    const [a, b] = [room(w, s.clientWidth), room(h, s.clientHeight)];
    now.current = z === 1 ? { ...FIT, soft } : { k: z, x: Math.min(a, Math.max(-a, x)), y: Math.min(b, Math.max(-b, y)), soft };
    setAt(now.current); setOwn(of);
  }, [size]);
  /** Closer to a point of the window, which stays where it is. Without one, to the middle. */
  const to = useCallback((k: number, px?: number, py?: number, soft = false) => {
    const r = stage.current!.getBoundingClientRect(), { k: from, x, y } = now.current, cx = px === undefined ? 0 : px - r.left - r.width / 2, cy = py === undefined ? 0 : py - r.top - r.height / 2;
    const { of } = size(), z = Math.min(Math.max(8, 4 / of), Math.max(1, k));
    put(z, cx - ((cx - x) * z) / from, cy - ((cy - y) * z) / from, soft);
  }, [put, size]);
  /** To its true size, or closer when it is shown at that already. And back. */
  const flip = useCallback((px?: number, py?: number) => { const { of } = size(); to(now.current.k > 1.01 ? 1 : of < 0.8 ? 1 / of : 2.5, px, py, true); }, [size, to]);

  // It is measured once it is there, and again when the window changes.
  useLayoutEffect(() => { const s = stage.current!, o = new ResizeObserver(() => { const { k, x, y } = now.current; put(k, x, y); }); o.observe(s); const e = item(); if (e) o.observe(e); return () => o.disconnect(); }, [put]);
  useEffect(() => {
    const s = stage.current!, box = s.closest('dialog')!, off = new AbortController(), on = { signal: off.signal, passive: false };
    let moved = false;
    s.addEventListener('wheel', (e) => {
      const { k, x, y } = now.current, unit = e.deltaMode === 1 ? 16 : 1;
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); to(k * Math.exp(-Math.max(-60, Math.min(60, e.deltaY * unit)) / 120), e.clientX, e.clientY); }
      else if (k > 1) { e.preventDefault(); put(k, x - e.deltaX * unit, y - e.deltaY * unit); }
    }, on);
    let base = 1, fingers = 0;
    s.addEventListener('gesturestart', (e) => { e.preventDefault(); base = now.current.k; }, on);
    s.addEventListener('gesturechange', (e) => { e.preventDefault(); const p = e as Pinch; if (!fingers) to(base * p.scale, p.clientX, p.clientY); }, on);
    s.addEventListener('gestureend', (e) => e.preventDefault(), on);

    // Fingers: one moves it, or goes to the next picture while it is not close. Two bring it closer.
    let was: { x: number; y: number; d: number; k: number } | null = null, first: { x: number; y: number } | null = null;
    const read = (t: TouchList) => { const [a, b] = [t[0]!, t[1]]; return b ? { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) } : { x: a.clientX, y: a.clientY, d: 0 }; };
    s.addEventListener('touchstart', (e) => { fingers = e.touches.length; moved = false; was = { ...read(e.touches), k: now.current.k }; first = fingers === 1 && was.k === 1 ? was : null; }, on);
    s.addEventListener('touchmove', (e) => {
      if (!was) return;
      const t = read(e.touches);
      if (e.touches.length > 1 && was.d) { e.preventDefault(); first = null; moved = true; to((now.current.k * t.d) / was.d, t.x, t.y); }
      if (now.current.k > 1) { e.preventDefault(); moved = true; const { k, x, y } = now.current; put(k, x + t.x - was.x, y + t.y - was.y); }
      was = { ...t, k: now.current.k };
    }, on);
    const end = (e: TouchEvent) => {
      fingers = e.touches.length;
      const t = e.changedTouches[0];
      if (e.type === 'touchend' && first && t && !fingers) { const x = t.clientX - first.x; if (Math.abs(x) > 48 && Math.abs(x) > 2 * Math.abs(t.clientY - first.y)) { moved = true; swipe.current?.(x < 0 ? 1 : -1); } }
      first = null; was = fingers ? { ...read(e.touches), k: now.current.k } : null;
    };
    s.addEventListener('touchend', end, on); s.addEventListener('touchcancel', end, on);

    // The mouse: it takes hold of what is close.
    let grip: { x: number; y: number; id: number } | null = null;
    s.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch' || e.button) return;
      moved = false;
      if (now.current.k > 1) grip = { x: e.clientX, y: e.clientY, id: e.pointerId };
    }, on);
    s.addEventListener('pointermove', (e) => {
      if (!grip || e.pointerId !== grip.id) return;
      const dx = e.clientX - grip.x, dy = e.clientY - grip.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved) { moved = true; s.setPointerCapture(e.pointerId); }
      const { k, x, y } = now.current; put(k, x + dx, y + dy); grip = { ...grip, x: e.clientX, y: e.clientY };
    }, on);
    for (const n of ['pointerup', 'pointercancel'] as const) s.addEventListener(n, () => { grip = null; }, on);
    s.addEventListener('click', (e) => {
      if (moved) { e.preventDefault(); e.stopPropagation(); moved = false; return; }
      if (video && now.current.k > 1) { e.preventDefault(); play(item() as HTMLVideoElement); }
      else if (!video && e.detail === 1 && item()?.contains(e.target as Node)) flip(e.clientX, e.clientY);
    }, { signal: off.signal, capture: true });

    box.addEventListener('keydown', (e) => {
      if (e.altKey) return;
      const { k, x, y } = now.current, far = 80, by = { ArrowLeft: [far, 0], ArrowRight: [-far, 0], ArrowUp: [0, far], ArrowDown: [0, -far] }[e.key];
      if (e.key === '+' || e.key === '=') to(k * STEP, undefined, undefined, true);
      else if (e.key === '-' || e.key === '_') to(k / STEP, undefined, undefined, true);
      else if (e.key === '0') to(1, undefined, undefined, true);
      else if (by && k > 1 && !e.ctrlKey && !e.metaKey && (e.shiftKey || (!video && (by[0] === 0 || !swipe.current)))) { e.stopPropagation(); put(k, x + by[0]!, y + by[1]!, true); }
      else return;
      e.preventDefault();
    }, on);
    return () => off.abort();
  }, [flip, put, to, video]);

  // The controls of the browser would grow along with the video, and out of sight. Close by, they stand below it instead.
  const close = at.k > 1;
  useEffect(() => { const v = item(); if (v instanceof HTMLVideoElement) v.controls = !close; }, [close]);
  const share = Math.round(at.k * own * 100);
  return <div className="look">
    <div className={`stage${at.k > 1 ? ' close' : ''}${at.soft ? ' soft' : ''}${video ? ' film' : ''}`} ref={stage}><div className="hold" ref={hold} style={{ transform: `translate(${at.x}px, ${at.y}px) scale(${at.k})` }}>{children}</div></div>
    {sides}
    {video && close && <Film of={() => item() as HTMLVideoElement | null} />}
    <div className="zoom" role="group" aria-label={tr('Zoom', 'ซูม')}>
      <button type="button" className="quiet icon" aria-disabled={at.k <= 1} aria-label={tr('Zoom out', 'ซูมออก')} title={tr('Zoom out (-)', 'ซูมออก (-)')} onClick={() => to(now.current.k / STEP, undefined, undefined, true)}><Minus aria-hidden="true" /></button>
      <button type="button" className="quiet share" title={at.k > 1 ? tr('Fit in the window (0)', 'พอดีหน้าต่าง (0)') : tr('Actual size', 'ขนาดจริง')} aria-label={at.k > 1 ? tr(`${share}%, fit in the window`, `${share}% ย่อให้พอดีหน้าต่าง`) : tr(`${share}%, look closer`, `${share}% ดูใกล้ขึ้น`)} onClick={() => flip()}>{share}%</button>
      <button type="button" className="quiet icon" aria-disabled={at.k >= Math.max(8, 4 / own) - 0.001} aria-label={tr('Zoom in', 'ซูมเข้า')} title={tr('Zoom in (+)', 'ซูมเข้า (+)')} onClick={() => to(now.current.k * STEP, undefined, undefined, true)}><Plus aria-hidden="true" /></button>
    </div>
  </div>;
}
