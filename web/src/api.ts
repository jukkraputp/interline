import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { Account, Ask, Memory, Native, Pipeline, Project, Push, RemoteStatus, Role, Run, Settings } from './types.ts';

export interface AppState {
  home: string; userHome: string; mac: boolean; asks: Ask[]; runs: Run[]; sessions: Native[]; remotes: RemoteStatus[]; settings: Settings; accounts: Account[]; projects: Project[]; pipelines: Pipeline[]; roles: Role[]; memory: Memory;
  broken: { kind: string; id: string; source: string; error: string }[];
}
export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api/${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    .catch(() => { throw new Error('ต่อกับ Interline ไม่ได้ เช็กว่ายังเปิดอยู่ใน terminal'); });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j as T;
}

export interface App { state: AppState; online: boolean; reload(): Promise<void>; toast(s: string): void; fail(e: unknown): void }
export const AppContext = createContext<App>(null!);
export const useApp = () => useContext(AppContext);

export function useAppState(): { app: App | null; error: string; notice: { text: string; bad: boolean } | null } {
  const [state, setState] = useState<AppState | null>(null);
  const [online, setOnline] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ text: string; bad: boolean } | null>(null);
  const reload = useCallback(async () => {
    try { setState(await api<AppState>('GET', 'state')); setError(''); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => {
    const es = new EventSource('/api/live');
    es.onopen = () => { setOnline(true); void reload(); };
    es.onerror = () => { setOnline(false); setError('ต่อกับ Interline ไม่ได้ เช็กว่ายังเปิดอยู่ใน terminal'); };
    es.onmessage = (ev) => {
      const m = JSON.parse(ev.data) as Push;
      if (m.t === 'library') void reload();
      if (m.t === 'memory') setState((s) => s && { ...s, memory: m.memory });
      if (m.t === 'remotes') setState((s) => s && { ...s, remotes: m.remotes });
      if (m.t === 'run') setState((s) => s && { ...s, runs: s.runs.some((r) => r.id === m.run.id) ? s.runs.map((r) => (r.id === m.run.id ? m.run : r)) : [m.run, ...s.runs] });
      if (m.t === 'sessions') setState((s) => s && { ...s, sessions: m.sessions });
      if (m.t === 'ask') setState((s) => s && { ...s, asks: s.asks.some((a) => a.id === m.ask.id) ? s.asks.map((a) => (a.id === m.ask.id ? m.ask : a)) : [m.ask, ...s.asks] });
    };
    return () => es.close();
  }, [reload]);
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(null), notice.bad ? 9000 : 3500); return () => clearTimeout(t); }, [notice]);
  const toast = useCallback((text: string) => setNotice({ text, bad: false }), []);
  const fail = useCallback((e: unknown) => setNotice({ text: (e as Error).message, bad: true }), []);
  const app = useMemo(() => state && { state, online, reload, toast, fail }, [state, online, reload, toast, fail]);
  return { app, error, notice };
}
