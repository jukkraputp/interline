import { useState } from 'react';

const KEY = 'interline.drafts', KEPT = 60;
const all = (): [string, string][] => { try { const d: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]'); return Array.isArray(d) ? d as [string, string][] : []; } catch { return []; } };
/** Keeps what was typed and not sent, on this computer only. An empty text forgets it. */
export function keepDraft(id: string, text: string) {
  try { const rest = all().filter(([i]) => i !== id); localStorage.setItem(KEY, JSON.stringify([...rest, ...(text.trim() ? [[id, text]] : [])].slice(-KEPT))); } catch { /* without storage a draft lasts as long as the page */ }
}
export function useDraft(id: string): [string, (t: string) => void] {
  const [text, set] = useState(() => all().find(([i]) => i === id)?.[1] ?? '');
  return [text, (t) => { set(t); keepDraft(id, t); }];
}
