import { createRoot } from 'react-dom/client';
import '@fontsource/bai-jamjuree/latin-400.css';
import '@fontsource/bai-jamjuree/latin-500.css';
import '@fontsource/bai-jamjuree/latin-600.css';
import '@fontsource/bai-jamjuree/thai-400.css';
import '@fontsource/bai-jamjuree/thai-500.css';
import '@fontsource/bai-jamjuree/thai-600.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import './style.css';
import { AppContext, useAppState } from './api.ts';
import { FileView } from './Files.tsx';
import { Shell } from './Shell.tsx';
import { tr } from './tr.ts';

function Root() {
  const { app, error, notice } = useAppState();
  if (!app) return <main className="page"><p className="empty">{error || tr('Opening Interline', 'กำลังเปิด Interline')}</p></main>;
  return <AppContext.Provider value={app}><Shell error={error} /><FileView />{notice && <div className={`toast${notice.bad ? ' bad' : ''}`} role={notice.bad ? 'alert' : 'status'}>{notice.text}</div>}</AppContext.Provider>;
}
createRoot(document.getElementById('root')!).render(<Root />);
