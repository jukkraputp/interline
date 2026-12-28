/** Files in a conversation: links to them, pictures and videos in place, and a view of what is in one. */
import { AppWindow, ChevronLeft, ChevronRight, FolderOpen, Maximize2, X } from 'lucide-react';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { api, useApp } from './api.ts';
import { Action, Markdown, base } from './bits.tsx';
import { mediaIn, spot } from './paths.ts';
import { noun, tr } from './tr.ts';
import { Zoom } from './Zoom.tsx';

export interface Found { path: string; kind: 'image' | 'video' | 'text' | 'folder' | 'other'; size: number; /** What to call it, when the file is a copy with a name of its own. */ title?: string }
/** The folder that short names are meant from. Without one, names stay words. */
export const Folder = createContext<string | null>(null);
/** The conversation is about another computer, where a file of the same name here is not the one that is meant. */
export const Foreign = createContext(false);
export const mediaUrl = (path: string) => `/api/files/media?path=${encodeURIComponent(path)}`;

// Every name is asked for once, and all of one moment together. A file that is not there may still come.
const known = new Map<string, { at: number; found: Found | null }>();
const waiting = new Map<string, Map<string, ((f: Found | null) => void)[]>>();
const key = (folder: string, name: string) => `${folder}\0${name}`;
function seen(folder: string, name: string): Found | null | undefined { const k = known.get(key(folder, name)); return k && (k.found || Date.now() - k.at < 20_000) ? k.found : undefined; }
function look(folder: string, name: string): Promise<Found | null> {
  const k = seen(folder, name);
  if (k !== undefined) return Promise.resolve(k);
  return new Promise((done) => {
    let names = waiting.get(folder);
    if (!names) { names = new Map(); waiting.set(folder, names); setTimeout(() => void ask(folder), 30); }
    names.set(name, [...(names.get(name) ?? []), done]);
  });
}
async function ask(folder: string) {
  const names = waiting.get(folder)!, all = [...names.keys()];
  waiting.delete(folder);
  for (let i = 0; i < all.length; i += 200) {
    const part = all.slice(i, i + 200), got = await api<Record<string, Found>>('POST', 'files/look', { folder, names: part }).catch(() => null);
    for (const n of part) { const found = got?.[n] ?? null; if (got) known.set(key(folder, n), { at: Date.now(), found }); names.get(n)!.forEach((f) => f(found)); }
  }
}
function useFound(names: string[]): (Found | null)[] {
  const here = useContext(Folder), far = useContext(Foreign), folder = far ? null : here, [, more] = useState(0), all = names.join('\0');
  useEffect(() => {
    if (!folder || !all) return;
    let on = true;
    void Promise.all(all.split('\0').map((n) => look(folder, n))).then((f) => { if (on && f.some(Boolean)) more((n) => n + 1); });
    return () => { on = false; };
  }, [folder, all]);
  return names.map((n) => (folder && n ? known.get(key(folder, n))?.found ?? null : null));
}

interface Open { file: Found; line: number | null; /** The pictures to go through from here, this one among them. */ set: Found[]; /** Where a video goes on from, in seconds. */ from?: number }
let show: ((o: Open) => void) | null = null;
/** Shows a file here. A folder, or something only another app can read, is shown in its place on this computer. `from` is what was pressed. */
const openFile = (file: Found, line: number | null, fail: (e: unknown) => void, from: Element) => { if (file.kind === 'folder' || file.kind === 'other') void api('POST', 'files/open', { path: file.path, with: 'folder' }).catch(fail); else show?.({ file, line, set: file.kind === 'image' ? round(from, file) : [] }); };
/** Every picture of the round that this one is in: from what the person said up to what they said next. Also those folded away. */
function round(from: Element, file: Found): Found[] {
  let li = from.closest('.talk > li');
  const parts: Element[] = li ? [li] : [from.closest('[data-pics]')].filter((e) => !!e);
  while (li && !li.classList.contains('mine') && (li = li.previousElementSibling)) parts.unshift(li);
  for (li = parts.at(-1)?.nextElementSibling ?? null; li && !li.classList.contains('mine') && parts[0]!.matches('.talk > li'); li = li.nextElementSibling) parts.push(li);
  const all = parts.flatMap((p) => [...(p.matches('[data-pics]') ? [p] : []), ...p.querySelectorAll('[data-pics]')]).flatMap((e) => JSON.parse((e as HTMLElement).dataset.pics!) as Found[]).filter((f) => f.kind === 'image');
  const set = all.filter((f, i) => all.findIndex((x) => x.path === f.path) === i);
  return set.some((f) => f.path === file.path) ? set : [];
}
const pics = (files: Found[]) => ({ 'data-pics': JSON.stringify(files) });
/** Pictures that are folded away, and still belong to the round. */
export const Folded = ({ files }: { files: Found[] }) => (files.length ? <span hidden {...pics(files)} /> : null);

/** Words that may name a file. They become a link once the file turns out to be there. */
export function Place({ name, children, otherwise = children }: { name: string; children: ReactNode; otherwise?: ReactNode }) {
  const { fail } = useApp(), at = spot(name), [found] = useFound([at.name]);
  if (!found) return <>{otherwise}</>;
  // Inside a row that opens and closes, only the file opens.
  const go = (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); openFile(found, at.line, fail, e.currentTarget); };
  return <button type="button" className="file" title={found.path} onClick={go}>{children}</button>;
}

/** One picture or video. A picture opens large, unless it is already, and a video plays where it is. */
export function Media({ file, alt, large, alone, from }: { file: Found; alt?: string; large?: boolean; from?: number | undefined; /** Not one of a row, which speaks for all of its own. */ alone?: boolean }) {
  const { fail } = useApp(), [gone, setGone] = useState(false);
  if (gone) return <span className="muted">{tr('Could not open ', 'เปิด ')}{called(file)}{tr('', ' ไม่ได้')}</span>;
  const film = file.kind === 'video' && <video className={large ? 'pic' : 'shot'} controls playsInline preload="metadata" src={mediaUrl(file.path)} aria-label={alt || base(file.path)} onLoadedMetadata={(e) => { if (from) e.currentTarget.currentTime = from; }} onError={() => setGone(true)} />;
  if (film) return large ? film : <span className="film">{film}<button type="button" className="quiet" onClick={(e) => { const v = e.currentTarget.parentElement!.querySelector('video')!; v.pause(); show?.({ file, line: null, set: [], from: v.currentTime }); }}><Maximize2 aria-hidden="true" />{tr('Enlarge', 'ขยาย')}</button></span>;
  const img = <img className={large ? 'pic' : undefined} src={mediaUrl(file.path)} alt={alt || called(file)} draggable={false} onError={() => setGone(true)} />;
  if (large) return img;
  return <button type="button" className="shot" title={file.title ?? file.path} {...(alone ? pics([file]) : {})} onClick={(e) => openFile(file, null, fail, e.currentTarget)}>{img}</button>;
}
/** A picture that stands in the text itself. */
export function Inline({ name, alt }: { name: string; alt: string }) {
  const [found] = useFound([spot(name).name]);
  return found && (found.kind === 'image' || found.kind === 'video') ? <Media file={found} alt={alt} alone /> : <>{alt && <>{alt} </>}<code>{name}</code></>;
}
const MOST = 8;
export function Shots({ files }: { files: Found[] }) {
  const [all, setAll] = useState(false), shown = all ? files : files.slice(0, MOST);
  if (!files.length) return null;
  return <div className={`shots${files.length > 1 ? ' many' : ''}`} {...pics(files)}>{shown.map((f) => <Media key={f.path} file={f} />)}{shown.length < files.length && <button type="button" className="quiet" onClick={() => setAll(true)}>{tr('Show ', 'ดูอีก ')}{files.length - shown.length}{tr( ` ${noun(files.length - shown.length, 'more file', 'more files')}`, ' ไฟล์')}</button>}</div>;
}
/** Under a finished text, the pictures and videos it names. */
export function Mentioned({ text }: { text: string }) {
  const found = useFound(mediaIn(text)).filter((f): f is Found => !!f && (f.kind === 'image' || f.kind === 'video'));
  return <Shots files={found.filter((f, i) => found.findIndex((x) => x.path === f.path) === i)} />;
}
/** What a step brought back. It is a copy of what the agent saw, so it goes by the name of what was read. */
export const picture = (path: string, title?: string): Found => ({ path, kind: 'image', size: 0, ...(title ? { title } : {}) });
const called = (f: Found) => f.title ?? base(f.path);

/** The one view that every link opens. */
export function FileView() {
  const { state, fail } = useApp(), [open, setOpen] = useState<Open | null>(null), box = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState<{ text: string; cut: boolean } | null>(null), [error, setError] = useState(''), [raw, setRaw] = useState(false);
  const body = useRef<HTMLDivElement>(null), mark = useRef<HTMLSpanElement>(null);
  useEffect(() => { show = setOpen; return () => { show = null; }; }, []);
  useEffect(() => {
    if (!open) return;
    if (!box.current?.open) box.current?.showModal();
    setText(null); setError(''); setRaw(open.line !== null);
    if (open.file.kind !== 'text') return;
    let on = true;
    api<{ text: string; cut: boolean }>('GET', `files/text?path=${encodeURIComponent(open.file.path)}`).then((t) => { if (on) setText(t); }, (e: Error) => { if (on) setError(e.message); });
    return () => { on = false; };
  }, [open]);
  useLayoutEffect(() => { if (text) { const b = body.current, m = mark.current; if (b) b.scrollTop = m ? m.offsetTop - b.clientHeight / 3 : 0; } }, [text]);
  const set = open?.set ?? [], at = set.findIndex((x) => x.path === open?.file.path), many = set.length > 1 && at >= 0;
  const go = (by: number) => { const to = many ? set[at + by] : undefined; if (to) setOpen({ file: to, line: null, set }); };
  // The ones beside it are fetched ahead.
  useEffect(() => { if (many) for (const n of [set[at + 1], set[at - 1]]) if (n) new Image().src = mediaUrl(n.path); }, [open]); // eslint-disable-line
  const turn = (by: -1 | 1) => <button type="button" className={`turn icon ${by < 0 ? 'back' : 'on'}`} aria-disabled={!set[at + by]} aria-label={by < 0 ? tr('Previous picture', 'รูปก่อนหน้า') : tr('Next picture', 'รูปถัดไป')} onClick={() => go(by)}>{by < 0 ? <ChevronLeft aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}</button>;
  const f = open?.file, home = `${state.userHome}/`, written = !!f && /\.(md|mdx|markdown)$/i.test(f.path);
  const start = (app: string) => api('POST', 'files/open', { path: f!.path, with: app, line: open!.line }).catch(fail);
  const lines = text ? text.text.replace(/\n$/, '').split('\n').length : 0;
  return <dialog ref={box} className={`file-view${f && f.kind !== 'text' ? ' media' : ''}`} aria-label={f ? called(f) : undefined} onClose={() => setOpen(null)} onKeyDown={(e) => { /* Elsewhere the same key stops the work of a session. */ if (e.key === 'Escape') { e.preventDefault(); e.currentTarget.close(); } if (many && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.metaKey && !e.altKey && !e.ctrlKey) { e.preventDefault(); go(e.key === 'ArrowLeft' ? -1 : 1); } }} onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>{f && <div className={`file-in${f.kind === 'text' ? '' : ' media'}${many ? ' many' : ''}`}>
    <header><div><h2>{called(f)}{many && <small role="status">{tr(`${at + 1} of ${set.length}`, `${at + 1} จาก ${set.length}`)}</small>}</h2><p className="path">{f.path.startsWith(home) ? `~/${f.path.slice(home.length)}` : f.path}</p></div>
      <button type="button" className="quiet icon" aria-label={tr('Close', 'ปิด')} onClick={() => box.current?.close()}><X aria-hidden="true" /></button>
      <div className="row">{written && text && <button type="button" className="quiet" onClick={() => setRaw(!raw)}>{raw ? tr('Formatted', 'ดูแบบจัดหน้า') : tr('Source', 'ดูต้นฉบับ')}</button>}
        {f.kind === 'text' && state.editors.map(([id, name]) => <Action key={id} className="quiet" run={() => start(id)}><AppWindow aria-hidden="true" />{tr('Open in ', 'เปิดใน ')}{name.replace('Visual Studio', 'VS')}</Action>)}
        {(f.kind !== 'text' || !state.editors.length) && <Action className="quiet" run={() => start('app')}><AppWindow aria-hidden="true" />{tr('Open in its app', 'เปิดในแอพ')}</Action>}
        <Action className="quiet" run={() => start('folder')}><FolderOpen aria-hidden="true" />{state.mac ? tr('Show in Finder', 'แสดงใน Finder') : tr('Show in folder', 'แสดงในโฟลเดอร์')}</Action></div></header>
    {f.kind === 'image' || f.kind === 'video' ? <Zoom key={f.path} video={f.kind === 'video'} {...(many ? { go } : {})} sides={many && <>{turn(-1)}{turn(1)}</>}><Media file={f} large from={open!.from} /></Zoom> : <div className="file-body" ref={body} tabIndex={0}>
      {error ? <p className="alert" role="alert">{error}</p> : !text ? <p className="empty">{tr('Opening the file', 'กำลังเปิดไฟล์')}</p>
        : written && !raw ? <Folder.Provider value={f.path.replace(/[\\/][^\\/]*$/, '') || '/'}><Markdown text={text.text} files /></Folder.Provider>
        : <div className="numbered"><pre aria-hidden="true">{Array.from({ length: lines }, (_, i) => i + 1).join('\n')}</pre><pre>{text.text}</pre>{open!.line !== null && open!.line <= lines && <span ref={mark} className="mark" style={{ top: `${(open!.line - 1) * 1.25}rem` }}><span className="sr">{tr('Line ', 'บรรทัด ')}{open!.line}</span></span>}</div>}
      {text?.cut && <p className="note">{tr('Only the first 1 MB is shown', 'แสดงแค่ 1 MB แรก')}</p>}
    </div>}</div>}</dialog>;
}
