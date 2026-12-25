/** Files that go with a message: pasted, dropped anywhere on the page, or picked. Each is copied into Interline as soon as it is there. */
import { FileText, Film, Paperclip, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useApp } from './api.ts';
import { base } from './bits.tsx';
import { tr } from './tr.ts';

interface One { id: number; name: string; kind: 'image' | 'video' | 'other'; path: string | null; view: string | null }
export interface Attached { list: One[]; busy: boolean; any: boolean; over: boolean; paths: () => string[]; add: (f: Iterable<File>) => void; drop: (id: number) => void; /** Empties it, and gives back a way to have it as it was. */ take: () => () => void }

/** What is not sent yet stays for as long as the page does, like the words beside it. */
const kept = new Map<string, One[]>();
let next = 0;
const MOST = 20, WIDE = 2000, HEAVY = 3_500_000, READS = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** A model takes only some kinds of picture, and none that is very large. Those are made into one that it takes. */
async function fit(f: File): Promise<{ blob: Blob; name: string }> {
  if (!f.type.startsWith('image/') || f.type === 'image/svg+xml' || f.type === 'image/gif') return { blob: f, name: f.name };
  const src = URL.createObjectURL(f);
  try {
    const img = new Image(); img.src = src; await img.decode();
    const scale = Math.min(1, WIDE / Math.max(img.naturalWidth, img.naturalHeight));
    if (scale === 1 && f.size <= HEAVY && READS.includes(f.type)) return { blob: f, name: f.name };
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.naturalWidth * scale)); c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    const as = (type: string) => new Promise<Blob | null>((ok) => c.toBlob(ok, type, 0.9)), stem = f.name.replace(/\.[^.]*$/, '') || 'image';
    // Words in a screenshot stay sharp as PNG. A photo would be too heavy for that.
    const png = f.type === 'image/png' ? await as('image/png') : null;
    if (png && png.size <= HEAVY) return { blob: png, name: `${stem}.png` };
    const jpg = await as('image/jpeg'); return jpg ? { blob: jpg, name: `${stem}.jpg` } : { blob: f, name: f.name };
  } catch { return { blob: f, name: f.name }; } finally { URL.revokeObjectURL(src); }
}
async function put(f: File): Promise<string> {
  const { blob, name } = await fit(f);
  // Not JSON, and not one of the types that another website could send here without asking.
  const r = await fetch(`/api/files/attach?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: blob });
  const j = await r.json() as { path?: string; error?: string };
  if (!r.ok || !j.path) throw new Error(j.error ?? tr(`Could not attach ${name}`, `แนบ ${name} ไม่ได้`));
  return j.path;
}
/** `key` is the message they belong to. The page has one message box at a time, so a file dropped anywhere is for that one. */
export function useAttached(key: string): Attached {
  const { fail } = useApp(), [, redraw] = useState(0), [over, setOver] = useState(false);
  const list = kept.get(key) ?? [];
  const set = (f: (was: One[]) => One[]) => { const now = f(kept.get(key) ?? []); if (now.length) kept.set(key, now); else kept.delete(key); redraw((n) => n + 1); };
  const add = (files: Iterable<File>) => {
    for (const f of files) {
      if ((kept.get(key)?.length ?? 0) >= MOST) { fail(new Error(tr(`Up to ${MOST} files in a message`, `แนบได้ไม่เกิน ${MOST} ไฟล์ต่อข้อความ`))); return; }
      const id = ++next, kind = f.type.startsWith('image/') ? 'image' : f.type.startsWith('video/') ? 'video' : 'other';
      set((was) => [...was, { id, name: f.name || tr('file', 'ไฟล์'), kind, path: null, view: kind === 'image' ? URL.createObjectURL(f) : null }]);
      put(f).then((path) => set((was) => was.map((o) => (o.id === id ? { ...o, path } : o))), (e) => { drop(id); fail(e); });
    }
  };
  const drop = (id: number) => set((was) => was.filter((o) => { if (o.id === id && o.view) URL.revokeObjectURL(o.view); return o.id !== id; }));
  const now = useRef(add); now.current = add;
  useEffect(() => {
    const files = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    // Without this the window would leave the page for the file.
    const on = (e: DragEvent) => { if (!files(e)) return; e.preventDefault(); e.dataTransfer!.dropEffect = 'copy'; setOver(true); };
    const off = (e: DragEvent) => { if (!e.relatedTarget) setOver(false); };
    const put = (e: DragEvent) => { if (!files(e)) return; e.preventDefault(); setOver(false); now.current(e.dataTransfer!.files); };
    addEventListener('dragover', on); addEventListener('dragleave', off); addEventListener('drop', put);
    return () => { removeEventListener('dragover', on); removeEventListener('dragleave', off); removeEventListener('drop', put); };
  }, []);
  return { list, over, any: list.length > 0, busy: list.some((o) => !o.path), add, drop, paths: () => list.flatMap((o) => o.path ?? []), take: () => { const was = list; set(() => []); return () => set((now) => [...was, ...now]); } };
}
/** The files of a paste, unless it is text that brings a picture of itself along, as spreadsheets do. */
export function pasted(d: DataTransfer): File[] { return d.types.includes('text/html') && d.getData('text/plain').trim() ? [] : [...d.files]; }

/** What goes along, over the words. */
export function Tray({ a }: { a: Attached }) {
  if (a.over) return <p className="drop-here" role="status"><Paperclip aria-hidden="true" />{tr('Drop to attach to this message', 'วางเพื่อแนบกับข้อความนี้')}</p>;
  if (!a.any) return null;
  return <ul className="tray" aria-label={tr('Attached files', 'ไฟล์ที่แนบ')}>{a.list.map((o) => (
    <li key={o.id} className={o.path ? '' : 'going'} title={o.name}>
      {o.view ? <img src={o.view} alt={o.name} /> : <span className="sheet">{o.kind === 'video' ? <Film aria-hidden="true" /> : <FileText aria-hidden="true" />}<span>{o.name}</span></span>}
      {!o.path && <span className="sr" role="status">{tr('Attaching ', 'กำลังแนบ ')}{o.name}</span>}
      <button type="button" aria-label={tr(`Remove ${o.name}`, `เอา ${o.name} ออก`)} onClick={() => a.drop(o.id)}><X aria-hidden="true" /></button>
    </li>))}</ul>;
}
export function AttachButton({ a }: { a: Attached }) {
  const pick = useRef<HTMLInputElement>(null);
  return <><input ref={pick} type="file" multiple hidden onChange={(e) => { if (e.target.files) a.add([...e.target.files]); e.target.value = ''; }} /><button type="button" className="quiet clip" aria-label={tr('Attach pictures, videos or files', 'แนบรูป วิดีโอ หรือไฟล์')} title={tr('Attach pictures, videos or files. You can also paste or drop them', 'แนบรูป วิดีโอ หรือไฟล์ วางหรือลากมาใส่ก็ได้')} onMouseDown={(e) => e.preventDefault()} onClick={() => pick.current?.click()}><Paperclip aria-hidden="true" /></button></>;
}
/** The name it had, without what was put before it to tell two of the same name apart. */
export const realName = (path: string) => base(path).replace(/^[0-9a-f]{10}-/, '');
