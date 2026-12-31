import { arrange, type Move } from './Arrange.tsx';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { base, cliName, homeless } from './bits.tsx';
import type { Habit, Account, Agent, Ask, Errand, Improve, Item, Memory, Native, Pipeline, Project, Push, RemoteStatus, Role, Run, Settings, Talk, Update, Reading, Said, People, Discord } from './types.ts';
import { thai, tr } from './tr.ts';

/** As many as the engine keeps (KEPT in bridge.rs). It says nothing more of older ones, so here they would seem at work for good. */
const ASKS_KEPT = 100;

export interface AppState {
  people: People; discord: Discord;
  /** By folder, or * for all: what sessions may do without asking. */ allowed: Record<string, string[]>;
  /** By folder: the accounts work there used last. */ habits: Record<string, Habit>;
  home: string; userHome: string; /** Editors on this computer: the start of their links, and their names. */ editors: [string, string][]; mac: boolean; windows: boolean; version: string; update: Update; improve: Improve; app: { running: boolean; made: boolean }; asks: Ask[]; runs: Run[]; sessions: Native[]; /** Sessions kept at the top, by the id in their address. */ pins: string[]; /** Sessions and folders in the order the person gave them. */ order: string[]; /** Sessions that take what comes while they work only after the turn. */ later: string[]; /** Codex accounts with the hook that lets messages into the work. */ hooks: string[]; said: Said[]; /** By account, once read. */ limits: Record<string, Reading>; talks: Talk[]; remotes: RemoteStatus[]; errands: Errand[]; settings: Settings; accounts: Account[]; projects: Project[]; pipelines: Pipeline[]; roles: Role[]; memory: Memory;
  broken: { kind: string; id: string; source: string; error: string }[];
}
export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api/${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    .catch(() => { throw new Error(tr('Cannot reach Interline. If you closed it, open it again', 'ต่อกับ Interline ไม่ได้ ถ้าปิดไปแล้วให้เปิดใหม่')); });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j as T;
}

export interface App { state: AppState; online: boolean; reload(): Promise<void>; /** Shows a move at once, and keeps it. */ move(m: Move): void; toast(s: string): void; fail(e: unknown): void }
export const AppContext = createContext<App>(null!);
export const useApp = () => useContext(AppContext);
/** Where a session runs, and on which account once there is more than one to tell apart. */
export function usePlace() {
  const { accounts } = useApp().state;
  /** `narrow` leaves out which CLI it is, where a bead beside it already says so. */
  return (agent: Agent, account: string, folder: string, narrow = false) => {
    const label = accounts.filter((a) => a.agent === agent).length > 1 && accounts.find((a) => a.id === account)?.label;
    const where = homeless(folder) ? tr('No folder', 'ไม่ใช้โฟลเดอร์') : base(folder);
    return label ? `${where}, ${label}` : narrow ? where : homeless(folder) ? `${cliName(agent)}, ${where}` : tr(`${cliName(agent)} in ${where}`, `${cliName(agent)} ใน ${where}`);
  };
}

/** Events that only an open conversation cares about. */
const listeners = new Set<(m: Push) => void>();
const upsert = <T extends { id: string }>(all: T[], x: T, first = false) => (all.some((o) => o.id === x.id) ? all.map((o) => (o.id === x.id ? x : o)) : first ? [x, ...all] : [...all, x]);

/** One conversation: what is on record, and what arrives while it is on screen. */
export function useTalk(path: string, watch: string | null, again: unknown): { items: Item[] | null; words: string; error: string } {
  const [got, setGot] = useState<{ items: Item[] | null; words: string; error: string }>({ items: null, words: '', error: '' });
  useEffect(() => { setGot({ items: null, words: '', error: '' }); }, [path]);
  useEffect(() => {
    let on = true;
    const early: Item[] = [];
    let ready = false;
    const hear = (m: Push) => {
      if (m.t === 'item' && m.talk === watch) { if (!ready) early.push(m.item); setGot((g) => ({ ...g, items: g.items && upsert(g.items, m.item), words: m.item.kind === 'text' ? '' : g.words })); }
      if (m.t === 'words' && m.talk === watch && ready) setGot((g) => ({ ...g, words: g.words + m.text }));
    };
    listeners.add(hear);
    api<{ items: Item[]; words: string }>('GET', path).then((r) => { if (!on) return; ready = true; setGot({ items: early.reduce((all, i) => upsert(all, i), r.items), words: r.words, error: '' }); }, (e: Error) => on && setGot((g) => ({ ...g, error: e.message })));
    return () => { on = false; listeners.delete(hear); };
  }, [path, watch, again]);
  return got;
}

export function useAppState(): { app: App | null; error: string; notice: { text: string; bad: boolean } | null } {
  const [state, setState] = useState<AppState | null>(null);
  const [online, setOnline] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ text: string; bad: boolean } | null>(null);
  const version = useRef('');
  const reload = useCallback(async () => {
    try {
      const s = await api<AppState>('GET', 'state');
      // After an update this page is still the old one.
      if (version.current && version.current !== s.version || s.settings.thai !== thai) { location.reload(); return; }
      version.current = s.version;
      setState(s); setError('');
    } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => {
    const es = new EventSource('/api/live');
    es.onopen = () => { setOnline(true); void reload(); };
    es.onerror = () => { setOnline(false); setError(tr('Cannot reach Interline. If you closed it, open it again', 'ต่อกับ Interline ไม่ได้ ถ้าปิดไปแล้วให้เปิดใหม่')); };
    es.onmessage = (ev) => {
      const m = JSON.parse(ev.data) as Push;
      for (const f of listeners) f(m);
      if (m.t === 'library') void reload();
      if (m.t === 'people') setState((s) => s && { ...s, people: m.people });
      if (m.t === 'improve') setState((s) => s && { ...s, improve: m.improve });
      if (m.t === 'errands') setState((s) => s && { ...s, errands: m.errands });
      if (m.t === 'update') setState((s) => s && { ...s, update: m.update });
      if (m.t === 'talk') setState((s) => s && { ...s, talks: upsert(s.talks, m.talk, true) });
      if (m.t === 'talkgone') setState((s) => s && { ...s, talks: s.talks.filter((t) => t.id !== m.id) });
      if (m.t === 'memory') setState((s) => s && { ...s, memory: m.memory });
      if (m.t === 'remotes') setState((s) => s && { ...s, remotes: m.remotes });
      if (m.t === 'run') setState((s) => s && { ...s, runs: s.runs.some((r) => r.id === m.run.id) ? s.runs.map((r) => (r.id === m.run.id ? m.run : r)) : [m.run, ...s.runs] });
      if (m.t === 'limits') setState((s) => s && { ...s, limits: m.limits });
      if (m.t === 'discord') setState((s) => s && { ...s, discord: m.discord });
      if (m.t === 'said') setState((s) => s && { ...s, said: m.said });
      if (m.t === 'pins') setState((s) => s && { ...s, pins: m.pins, order: m.order, later: m.later });
      if (m.t === 'sessions') setState((s) => s && { ...s, sessions: m.sessions });
      if (m.t === 'ask') setState((s) => s && { ...s, asks: s.asks.some((a) => a.id === m.ask.id) ? s.asks.map((a) => (a.id === m.ask.id ? m.ask : a)) : [m.ask, ...s.asks].slice(0, ASKS_KEPT) });
    };
    return () => es.close();
  }, [reload]);
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(null), notice.bad ? 9000 : 3500); return () => clearTimeout(t); }, [notice]);
  const toast = useCallback((text: string) => setNotice({ text, bad: false }), []);
  const fail = useCallback((e: unknown) => setNotice({ text: (e as Error).message, bad: true }), []);
  const move = useCallback((m: Move) => {
    const failed = (e: unknown) => { fail(e); void reload(); };
    if ('unpin' in m) { setState((s) => s && { ...s, pins: s.pins.filter((p) => p !== m.unpin) }); api('PUT', `pins/${m.unpin}`, { on: false }).catch(failed); return; }
    setState((s) => s && { ...s, [m.list]: arrange(s[m.list], m.ids) }); api('PUT', 'order', m).catch(failed);
  }, [fail, reload]);
  const app = useMemo(() => state && { state, online, reload, move, toast, fail }, [state, online, reload, move, toast, fail]);
  return { app, error, notice };
}
