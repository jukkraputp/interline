import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/anuphan';
import '@fontsource/jetbrains-mono/latin-400.css';
import './style.css';
import { AppContext, useAppState, type App as AppValue } from './api.ts';
import type { AccountStatus } from './types.ts';
import { api } from './api.ts';
import { Accounts } from './Accounts.tsx';
import { Roles, Rules } from './Library.tsx';
import { Meter, MemoryPage } from './Memory.tsx';
import { Overview } from './Overview.tsx';
import { Pipelines } from './Pipelines.tsx';
import { Projects } from './Projects.tsx';
import { Routes } from './Routes.tsx';

function useRoute(): [string, string] {
  const read = (): [string, string] => { const [, a = '', b = ''] = location.hash.split('/'); return [a || 'home', decodeURIComponent(b)]; };
  const [r, set] = useState(read);
  useEffect(() => { const f = () => { set(read()); scrollTo(0, 0); }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  return r;
}

function Root() {
  const { app, error, notice } = useAppState();
  if (!app) return <main className="page"><p className="empty">{error || 'กำลังเปิด Interline'}</p></main>;
  return <AppContext.Provider value={app}><Shell app={app} error={error} />{notice && <div className={`toast${notice.bad ? ' bad' : ''}`} role={notice.bad ? 'alert' : 'status'}>{notice.text}</div>}</AppContext.Provider>;
}
const NAV = [['home', 'ภาพรวม'], ['routes', 'เส้นทางงาน'], ['projects', 'โปรเจกต์'], ['accounts', 'บัญชี'], ['pipelines', 'Playbook'], ['roles', 'บทบาท'], ['rules', 'กฎของผู้ช่วย'], ['memory', 'RAM และดิสก์']] as const;

function Shell({ app, error }: { app: AppValue; error: string }) {
  const [page, id] = useRoute();
  const [statuses, setStatuses] = useState<Record<string, AccountStatus>>({});
  const check = useCallback((a: string) => api<AccountStatus>('GET', `accounts/${a}/status`).then((s) => setStatuses((all) => ({ ...all, [a]: s })), () => {}), []);
  const ids = app.state.accounts.map((a) => a.id).join();
  useEffect(() => { for (const a of ids.split(',')) if (a) void check(a); }, [ids, check]);
  const has = (agent: string) => app.state.accounts.some((a) => a.agent === agent && statuses[a.id]?.bridge);
  const waits = app.state.sessions.filter((s) => s.state === 'waiting').length;
  const busy = app.state.asks.filter((a) => a.status === 'running').length;
  return (
    <div className="shell">
      <nav className="side" aria-label="หลัก">
        <ul className="links">{NAV.map(([k, t]) => <li key={k}><a href={`#/${k}`} aria-current={page === k ? 'page' : undefined}>{t}{k === 'routes' && (waits > 0 || busy > 0) && <span className="you"> {waits > 0 ? `${waits} รอคุณ` : `${busy} งานกำลังทำ`}</span>}</a></li>)}</ul>
        <Meter />
      </nav>
      <div className="content">
        {!app.online && error && <p className="alert offline" role="alert">{error}</p>}
        {page === 'routes' ? <Routes /> : page === 'projects' ? <Projects /> : page === 'pipelines' ? <Pipelines id={id} /> : page === 'roles' ? <Roles id={id} /> : page === 'accounts' ? <Accounts statuses={statuses} check={check} /> : page === 'rules' ? <Rules /> : page === 'memory' ? <MemoryPage /> : <Overview bridged={{ claude: has('claude'), codex: has('codex') }} />}
      </div>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<Root />);
