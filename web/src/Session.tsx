/**
 * One conversation, with its line beside it. The line belongs to the session's own CLI. When a job goes
 * to a helper it leaves the line in the helper's colour and comes back, where it happened in the talk.
 */
import { AppWindow, ArrowDown, ArrowUp, ChevronDown, CircleHelp, CornerDownRight, ExternalLink, Eye, FilePen, FileText, Image, List, ListPlus, ListTree, ListChecks, Pencil, Pin, PinOff, Plus, Search, Slash, Square, SquareTerminal, Terminal, Wrench, X, type LucideIcon } from 'lucide-react';
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { matches, token, useCalls } from './calls.ts';
import type { Agent, Ask, Call, Item, Mode, Native, Needs, Pending, People, Talk, Said } from './types.ts';
import { ruleName } from './Allowed.tsx';
import { AccountPick } from './AccountPick.tsx';
import { running, useHelpers } from './Jobs.tsx';
import { Incoming, Outgoing, Share } from './People.tsx';
import { ModelPick } from './Models.tsx';
import { LimitWarning, until } from './Limits.tsx';
import { Questions } from './Questions.tsx';
import { api, useApp, useTalk, usePlace } from './api.ts';
import { NEEDS, clock, standing } from './turn.ts';
import { keepDraft, useDraft } from './draft.ts';
import { back, level, newLine, outgoing, shown as points, space, toggle, type Edit } from './list.ts';
import { CloudBar } from './Cloud.tsx';
import { Folded, Folder, Place, Shots, picture, type Found } from './Files.tsx';
import { AttachButton, Tray, pasted, realName, useAttached, type Attached } from './Attach.tsx';
import { Arrives, useLater } from './Arrives.tsx';
import { Side, SideButton, useSide } from './Side.tsx';
import { Action, Diff, Linked, Markdown, Field, Popover, base, cliName, gist, homeless, ram, took, under } from './bits.tsx';
import { qty, tr } from './tr.ts';

/** As wide as the words it shows. A bare select is as wide as its longest option in Safari, and in the app. */
export const ModePick = ({ value, onPick }: { value: Mode; onPick: (m: Mode) => void }) => <span className="fit"><span aria-hidden="true">{MODES.find(([k]) => k === value)?.[1]}</span><ChevronDown aria-hidden="true" className="chev" /><select aria-label={tr('What it may do without asking', 'ทำได้แค่ไหนโดยไม่ต้องถาม')} value={value} onChange={(e) => onPick(e.target.value as Mode)}>{MODES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></span>;
export const MODES: [Mode, string][] = [['auto', 'Auto'], ['ask', tr('Ask first', 'ถามก่อนทุกครั้ง')], ['edit', tr('Edit freely', 'แก้ไฟล์ได้เลย')], ['plan', tr('Plan first', 'วางแผนก่อน')], ['free', tr('Never ask', 'ไม่ต้องถาม')]];
/** Words with the session's own folder left out of its paths. */
const inside = (s: string, folder: string) => (folder ? s.split(`${folder}/`).join('').split(`${folder}\\`).join('') : s);
const isAgent = (s: string): s is Agent => s === 'claude' || s === 'codex' || s === 'agy';
const other = (a: Agent): Agent => (a === 'claude' ? 'codex' : 'claude');

/** The name of a session, which can be changed where it stands. */
function Name({ title, rename }: { title: string; rename: ((title: string) => Promise<unknown>) | undefined }) {
  const { fail } = useApp(), [text, setText] = useState<string | null>(null), over = useRef(false);
  if (!rename) return <h1>{title}</h1>;
  if (text === null) return <h1><button type="button" className="name" title={tr('Rename', 'เปลี่ยนชื่อ')} onClick={() => { over.current = false; setText(title); }}><span>{title}</span><Pencil aria-hidden="true" /><span className="sr">{tr(', rename', ', เปลี่ยนชื่อ')}</span></button></h1>;
  const keep = () => { if (over.current) return; over.current = true; const t = text.trim(); setText(null); if (t && t !== title) void rename(t).catch(fail); };
  return <form onSubmit={(e) => { e.preventDefault(); keep(); }}><input className="name-field" autoFocus aria-label={tr('Session name', 'ชื่อ session')} maxLength={100} value={text} onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} onBlur={keep} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); over.current = true; setText(null); } }} /></form>;
}
function Head({ id, agent, account, title, folder, state, jobs, children, rename }: { rename?: (title: string) => Promise<unknown>; id: string; agent: Agent; account: string; title: string; folder: string; state: Talk['state']; jobs: number; children?: ReactNode }) {
  const place = usePlace(), { state: app, fail } = useApp(), pinned = app.pins.includes(id);
  const parent = app.talks.find((t) => t.id === app.talks.find((x) => x.id === id)?.parent);
  const [tone, say] = state === 'waiting' ? ['waiting', tr('Waiting for you', 'รอคุณ')] : state === 'working' ? ['running', tr('Working', 'กำลังทำ')] : jobs ? ['running', tr(`${jobs} in the background`, `เบื้องหลัง ${jobs} งาน`)] : ['stopped', tr('Idle', 'ว่าง')];
  return (
    <header className="head">
      <div className="what"><Name key={id} title={title} rename={rename} /><small title={folder}>{place(agent, account, folder)}{parent && <>{tr(', under ', ' ย่อยของ ')}<a href={`#/s/${parent.id}`}>{parent.title}</a></>}</small></div>
      <span className={`status s-${tone}`} role="status">{say}</span>
      <Action className="quiet" title={pinned ? tr('Unpin', 'เลิกปักหมุด') : tr('Pin', 'ปักหมุด')} run={() => api('PUT', `pins/${id}`, { on: !pinned }).catch(fail)}>{pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}<span className="button-text">{pinned ? tr('Unpin', 'เลิกปักหมุด') : tr('Pin', 'ปักหมุด')}</span></Action>
      {children}
    </header>
  );
}

/** The sessions that are a part of this one, and what it is a part of itself. */
function Family({ talk }: { talk: Talk }) {
  const { state, fail } = useApp(), under = (id: string) => state.talks.filter((t) => t.parent === id), mine = under(talk.id);
  const inside = (id: string): string[] => [id, ...under(id).flatMap((t) => inside(t.id))], not = inside(talk.id);
  return (
    <Popover label={tr('Sub-sessions', 'session ย่อย')} title={tr('Sub-sessions', 'session ย่อย')} end button={<><ListTree aria-hidden="true" /><span className={mine.length ? 'count' : 'button-text'}>{mine.length ? <><span className="button-text">{tr('Sub-sessions ', 'ย่อย ')}</span>{mine.length}</> : tr('Sub-sessions', 'ย่อย')}</span></>}>{(close) => <>
      <section>
        <h3>{tr('Sub-sessions', 'session ย่อย')}</h3>
        {mine.length ? <ul className="kin">{mine.map((t) => { const s = standing(t); return <li key={t.id}><a href={`#/s/${t.id}`} onClick={close}><i className={`bead c-${t.agent}${s === 'working' ? ' live' : ''}`} /><span>{t.title}<small className={s === 'waiting' ? 'you' : ''}>{s === 'waiting' ? tr('Waiting for you', 'รอคุณ') : s === 'working' ? tr('Working', 'กำลังทำ') : tr('Idle', 'ว่าง')}</small></span></a></li>; })}</ul>
          : <small>{tr('Do a part of the work in another session, or tell this one to open it', 'แยกงานส่วนหนึ่งไปทำในอีก session ได้ หรือสั่งให้ session นี้เปิดเอง')}</small>}
        <a className="button" href={`#/home/${talk.id}`}><Plus aria-hidden="true" />{tr('Open sub-session', 'เปิด session ย่อย')}</a>
      </section>
      <section>
        <Field label={tr('Under', 'อยู่ใต้')}><select value={state.talks.some((t) => t.id === talk.parent) ? talk.parent! : ''} onChange={(e) => void api('PUT', `talks/${talk.id}/parent`, { parent: e.target.value || null }).catch(fail)}><option value="">{tr('Not under any session', 'ไม่อยู่ใต้ session ไหน')}</option>{state.talks.filter((t) => !not.includes(t.id)).map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select></Field>
      </section>
    </>}</Popover>
  );
}

export function TalkPage({ id }: { id: string }) {
  const { state, online, fail, toast } = useApp();
  const talk = state.talks.find((t) => t.id === id);
  const away = !!talk?.away, [tick, setTick] = useState(0);
  useEffect(() => { if (!away) return; const t = setInterval(() => setTick((n) => n + 1), 4000); return () => clearInterval(t); }, [away]);
  const { items, words, error } = useTalk(`talks/${id}`, id, `${online}${away}${tick}`);
  const [sure, setSure] = useState(false);
  const [line, setLine] = useState('');
  const busy = !!talk && (talk.state !== 'idle' || running(talk.jobs) > 0), helpers = useHelpers(talk?.native ?? null), sides = useSide(items, talk?.jobs ?? [], helpers, talk?.account ?? '');
  useEffect(() => setSure(false), [busy]);
  // Seen once it is on a screen that somebody looks at.
  const fresh = talk?.needs === 'look';
  useEffect(() => {
    if (!fresh) return;
    const see = () => { if (!document.hidden && document.hasFocus()) void api('POST', `talks/${id}/seen`, {}).catch(() => {}); };
    see(); addEventListener('focus', see); return () => removeEventListener('focus', see);
  }, [fresh, id]);
  if (line) return <main className="page"><h1>{tr('Moved to the terminal', 'ย้ายไป terminal แล้ว')}</h1><p>{tr('If no window appeared, run this command yourself', 'ถ้าไม่มีหน้าต่างขึ้นมา รันคำสั่งนี้เอง')}</p><pre className="box">{line}</pre><p><a href="#/home">{tr('Start a new session', 'เริ่ม session ใหม่')}</a></p></main>;
  if (!talk) return <main className="page"><h1>{tr('This session is no longer in Interline', 'session นี้ไม่ได้อยู่ใน Interline แล้ว')}</h1><p>{tr('The conversation is still in the CLI. Go on with that CLI\'s resume command', 'บทสนทนายังอยู่ใน CLI เปิดต่อได้ด้วยคำสั่ง resume ของ CLI นั้น')}</p><p><a href="#/home">{tr('Start a new session', 'เริ่ม session ใหม่')}</a></p></main>;
  const close = () => api('DELETE', `talks/${id}`).then(() => { keepDraft(id, ''); location.hash = '#/home'; toast(tr(`Closed. The conversation is still in ${cliName(talk.agent)}`, `ปิดแล้ว บทสนทนายังอยู่ใน ${cliName(talk.agent)}`)); }, fail);
  const side = sides.shown && !!items;
  return (
    <main className={`session${side ? ' with-side' : ''}`}>
      <Head rename={(text) => api('PUT', `talks/${id}/title`, { text })} id={id} agent={talk.agent} account={talk.account} title={talk.title} folder={talk.folder} state={standing(talk)} jobs={running(talk.jobs)}>
        <SideButton side={sides} />
        <Share id={id} native={talk.native} />
        <Family talk={talk} />
        <Elsewhere talk={talk} busy={busy} onTerminal={setLine} />
        {sure ? <Action className="danger" run={close}><X aria-hidden="true" /><span className="button-text">{tr('Stop and close', 'หยุดงานแล้วปิด')}</span></Action> : <button className="quiet" title={tr('Close', 'ปิด')} onClick={() => (busy ? setSure(true) : void close())}><X aria-hidden="true" /><span className="button-text">{tr('Close', 'ปิด')}</span></button>}
      </Head>
      <Conversation live held={{ snag: talk.snag, quiet: talk.quiet, again: () => api('POST', `talks/${id}/again`, {}).catch(fail) }} native={talk.native} agent={talk.agent} account={talk.account} folder={talk.folder} items={items} words={words} error={error} busy={talk.state === 'working'} waits={talk.state === 'waiting'} trouble={talk.full ? null : talk.error} mark={talk.pending[0]?.id} dock={away ? <Away talk={talk} /> : <Dock key={id} talk={talk} />} />
      {side && <Side side={sides} folder={talk.folder} talk={id} agent={talk.agent} />}
    </main>
  );
}

const appOf = (a: Agent) => (a === 'claude' ? tr('the Claude app', 'แอพ Claude') : tr('the Codex app', 'แอพ Codex'));
/** The other places where this session can go on. */
function Elsewhere({ talk, busy, onTerminal }: { talk: Talk; busy: boolean; onTerminal: (line: string) => void }) {
  const { state, fail, toast } = useApp();
  const [going, setGoing] = useState(false);
  const a = state.accounts.find((x) => x.id === talk.account), app = appOf(talk.agent), apart = !!a?.dir, key = !!a?.local || (talk.agent === 'claude' && a?.billing === 'api');
  const go = (close: () => void, run: () => Promise<unknown>) => { close(); setGoing(true); void run().catch(fail).finally(() => setGoing(false)); };
  if (!talk.native || talk.forkFrom || talk.cloud) return null;
  return (
    <Popover label={tr('Continue elsewhere', 'เปิดต่อที่อื่น')} title={tr('Continue elsewhere', 'เปิดต่อที่อื่น')} end button={<><ExternalLink aria-hidden="true" /><span className="button-text">{going ? tr('Opening', 'กำลังเปิด') : tr('Continue in', 'เปิดต่อใน')}</span></>}>{(close) => <>
      {busy && <p className="muted">{tr('Wait until it is done, or stop it, before you move it', 'รอให้ทำเสร็จหรือหยุดก่อน จึงย้ายได้')}</p>}
      <ul>
        {!key && talk.agent !== 'agy' && <li><button type="button" disabled={busy || going} onClick={() => go(close, () => api('POST', `talks/${talk.id}/app`, {}).then(() => toast(tr(`Moved to ${app}`, `ย้ายไป${app}แล้ว`))))}><AppWindow aria-hidden="true" /><span>{tr(talk.agent === 'claude' ? 'Claude app' : 'Codex app', app)}<small>{talk.agent === 'claude' ? tr('Goes on with this conversation, with a browser and the iOS Simulator built in', 'ทำบทสนทนานี้ต่อ มีเบราว์เซอร์และ iOS Simulator ในตัว') : tr('Goes on with this conversation, with a browser built in', 'ทำบทสนทนานี้ต่อ มีเบราว์เซอร์ในตัว')}{apart && tr('. This account keeps its files in another folder, so the app may not find it', ' แต่บัญชีนี้เก็บไฟล์แยกโฟลเดอร์ แอพอาจหาไม่เจอ')}</small></span></button></li>}
        {talk.agent !== 'agy' && <li><button type="button" disabled={busy || going} onClick={() => go(close, () => api('POST', `talks/${talk.id}/app`, { fresh: true }))}><Plus aria-hidden="true" /><span>{tr('New session in ', 'session ใหม่ใน')}{app}<small>{tr('Opens this folder with a message to read this conversation first. You press send', 'เปิดโฟลเดอร์นี้ พร้อมข้อความให้อ่านบทสนทนาเดิมก่อน คุณเป็นคนกดส่ง')}</small></span></button></li>}
        <li><button type="button" disabled={busy || going} onClick={() => go(close, () => api<{ opened: boolean; command: string }>('POST', `talks/${talk.id}/terminal`, {}).then((r) => onTerminal(r.command)))}><SquareTerminal aria-hidden="true" /><span>Terminal<small>{tr('Leaves Interline and goes on in ', 'ย้ายออกจาก Interline ไปทำต่อใน ')}{cliName(talk.agent)}</small></span></button></li>
      </ul>
      {talk.agent !== 'agy' && <p className="muted">{tr('The app uses the account it is signed in to, so the quota is that account\'s', 'แอพใช้บัญชีที่ล็อกอินไว้ในแอพเอง โควตาจึงมาจากบัญชีนั้น')}</p>}
    </>}</Popover>
  );
}
/** In place of the message box while the session is in the app. */
function Away({ talk }: { talk: Talk }) {
  const { fail } = useApp();
  return <div className="outside"><AppWindow aria-hidden="true" /><p>{tr('Going on in ', 'กำลังทำต่อใน')}{appOf(talk.agent)}{tr('. To come back here, stop it in the app first. Two at once would overwrite each other', ' ถ้าจะกลับมาทำที่นี่ ให้หยุดในแอพก่อน สองที่พร้อมกันจะเขียนทับกัน')}</p>
    <Action className="primary" run={() => api('DELETE', `talks/${talk.id}/app`, {}).catch(fail)}>{tr('Take it back here', 'กลับมาทำต่อที่นี่')}</Action></div>;
}

/** A session that is open somewhere else. It can be read here, and carried on as a copy. */
export function NativePage({ id }: { id: string }) {
  const { state, fail, toast } = useApp();
  const n = state.sessions.find((s) => s.id === id);
  const [tick, setTick] = useState(0);
  const working = n?.state === 'working';
  useEffect(() => { if (!working) return; const t = setInterval(() => setTick((x) => x + 1), 4000); return () => clearInterval(t); }, [working]);
  const { items, error } = useTalk(`sessions/${id}`, null, `${tick}${n?.state}${n?.doing}${n?.asked}`);
  const last = useRef<Native | undefined>(n);
  if (n) last.current = n;
  const helpers = useHelpers(id), sides = useSide(items, n?.jobs ?? [], helpers, n?.account ?? '');
  const s = n ?? last.current;
  if (!s) return <main className="page"><h1>{tr('This session is closed', 'session นี้ปิดไปแล้ว')}</h1><p><a href="#/home">{tr('Start a new session', 'เริ่ม session ใหม่')}</a></p></main>;
  const side = sides.shown && !!items;
  // Not every app can be asked for one session. Then the person is told which to look for.
  const show = () => api<{ exact: boolean }>('POST', `sessions/${id}/show`, {}).then((r) => { if (!r.exact) toast(tr(`${s.app} is open. Look for the session "${s.name ?? s.asked ?? base(s.folder)}"`, `เปิด ${s.app} แล้ว หา session ชื่อ "${s.name ?? s.asked ?? base(s.folder)}"`)); }, fail);
  // A request can only be answered where it stands, and so can any question of Claude Code's. What Codex asked at the end of a turn is answered by the next message.
  const there = s.state === 'waiting' || (s.agent === 'claude' && standing(s) === 'waiting');
  const [text, setText] = useDraft(id), files = useAttached(id);
  const later = useLater(id);
  /** `other` is the way that is not chosen for this session. */
  const send = (other = false) => { const t = text.trim(); if (files.busy) { toast(tr('Wait for the attachments first', 'รอไฟล์แนบเสร็จก่อน')); return; } if (!t && !files.any) return; const with_ = files.paths(), back = files.take(); setText(''); api('POST', `sessions/${id}/send`, { text: outgoing(t), files: with_, after: later !== other }).catch((e) => { setText(t); back(); fail(e); }); };
  const unread = state.said.filter((m) => m.to === id), left = unread.length;
  // Once it is read it stands in the record.
  useEffect(() => setTick((x) => x + 1), [left]);
  const fork = (words?: string) => api<{ id: string }>('POST', 'talks/fork', { native: id }).then((r) => { if (words) keepDraft(r.id, words); location.hash = `#/s/${r.id}`; }, fail);
  return (
    <main className={`session${side ? ' with-side' : ''}`}>
      <Head id={id} agent={s.agent} account={s.account} title={s.name ?? s.asked ?? tr('New session', 'session ใหม่')} folder={s.folder} state={n ? standing(s) : 'idle'} jobs={n ? running(s.jobs) : 0}><SideButton side={sides} />{n && <Share id={id} out />}</Head>
      <Conversation native={id} agent={s.agent} account={s.account} folder={s.folder} items={items} words="" error={n ? error : ''} busy={working} waits={s.state === 'waiting'} unread={unread.map((m) => <Unread key={m.id} m={m} s={s} open={!!n} again={() => fork(m.text + (m.media.length ? `\n\n${m.media.join('\n')}` : ''))} />)} trouble={null} mark={undefined} dock={<>
        <Incoming ids={[id]} /><Outgoing ids={[id]} />
        {n && s.state === 'idle' && s.needs && <Left why={s.needs} done={() => api('POST', `sessions/${id}/seen`, {}).catch(fail)} />}
        {!n ? <div className="outside"><Eye aria-hidden="true" /><p>{tr('This session is closed', 'session นี้ปิดไปแล้ว')}</p></div> : <form className="composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <Tray a={files} />
          <Words files={files} bare agent={s.agent} account={s.account} folder={s.folder} value={text} onChange={setText} onSend={() => send()} onLater={() => send(working)} label={tr('Message to the session', 'ข้อความถึง session')} placeholder={working ? whileBusy(later) : tr('Reply', 'สั่งต่อ')} />
          <div className="row">
            <div className="row tools">
              <AttachButton a={files} />
              <Arrives id={id} agent={s.agent} account={s.account} app={n.app} />
              {n.app === 'Interline' ? <small className="where">{s.state === 'waiting' ? tr(`If it asks for permission, answer in ${appOf(s.agent)} that is connected to the remote`, `ถ้าขออนุญาตอยู่ ให้ตอบใน${appOf(s.agent)} ที่ต่อรีโมต`) : tr('Open through a remote', 'เปิดผ่านรีโมต')}</small> : n.app ? <Action className={there ? 'ask' : 'quiet'} run={show}><AppWindow aria-hidden="true" />{there ? tr('Answer in', 'ไปตอบใน') : tr('Open in', 'เปิดอยู่ใน')} {n.app}</Action> : <small className="where">{tr('Open in a terminal or another app', 'เปิดอยู่ใน terminal หรือแอพอื่น')}</small>}
              <Action className="quiet" run={() => fork()}>{tr('Go on here in a copy', 'แยกมาทำต่อที่นี่')}</Action>
            </div>
            <button className="primary send" disabled={(!text.trim() && !files.any) || files.busy} aria-label={tr('Send', 'ส่ง')}><ArrowUp aria-hidden="true" /></button>
          </div>
          {s.agent === 'claude' && text.trim() && <small className="aside">{tr('To Claude Code this comes from another program, so it cannot approve anything for you. If it asks for permission, answer in its app', 'Claude Code นับเป็นข้อความจากโปรแกรมอื่น จึงใช้อนุมัติแทนคุณไม่ได้ ถ้ามันขออนุญาตอยู่ ให้ไปตอบในแอพ')}</small>}
        </form>}
      </>} />
      {side && <Side side={sides} folder={s.folder} agent={s.agent} />}
    </main>
  );
}

const SHORT: Record<Agent, string> = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', assistant: 'API' };
type Block = { kind: 'one'; item: Item } | { kind: 'steps'; items: Item[] } | { kind: 'ask'; item: Item; ask: Ask | undefined };
/** Whether the person spoke last, so that what follows begins the agent's side. */
const said = (b: Block | undefined) => !b || (b.kind === 'one' && b.item.kind === 'user');
/** The files that the person sent along. */
function Sent({ files }: { files: string[] }) {
  const kind = (p: string): Found['kind'] => (/\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i.test(p) ? 'image' : /\.(mp4|m4v|webm|mov|ogv)$/i.test(p) ? 'video' : 'other');
  const all = files.map((path): Found => ({ path, kind: kind(path), size: 0, title: realName(path) }));
  return <div className="sent"><Shots files={all.filter((f) => f.kind !== 'other')} />{all.filter((f) => f.kind === 'other').map((f) => <span key={f.path} className="sheet"><FileText aria-hidden="true" /><Place name={f.path}>{f.title}</Place></span>)}</div>;
}
/** A message that the session has not read yet, and why, as far as that can be told. */
function Unread({ m, s, open, again }: { m: Said; s: Native; open: boolean; again: () => Promise<unknown> }) {
  const { fail } = useApp(), [, beat] = useState(0);
  useEffect(() => { const t = setInterval(() => beat((x) => x + 1), 5000); return () => clearInterval(t); }, []);
  const held = !!m.doing && m.got === 'no', age = Date.now() - m.at, lost = !!m.lost || !open, long = age > 30_000 && !held;
  // A session that is free reads at once. One that does not has most likely stopped answering.
  const hangs = !lost && long && (m.got === 'unsure' || s.state === 'idle');
  const say = lost ? tr('Not delivered. The session closed before it read this', 'ไม่ถึง session ปิดไปก่อนอ่าน') : m.got === 'no' ? m.doing || tr('Sending', 'กำลังส่ง') : s.state === 'waiting' ? tr(`Not read yet. It needs your answer to a permission request first${s.app === 'Interline' ? `, in ${appOf(s.agent)} that is connected to the remote` : s.app ? `, in ${s.app}` : ''}`, `ยังไม่อ่าน ต้องตอบเรื่องที่ขออนุญาตก่อน${s.app === 'Interline' ? ` ใน${appOf(s.agent)} ที่ต่อรีโมต` : s.app ? ` ใน ${s.app}` : ''}`) : hangs ? tr('Not read yet. This session may hang', 'ยังไม่อ่าน session นี้อาจค้าง') : m.got === 'unsure' ? tr('Not sure that it arrived. Watching whether it gets read', 'ไม่แน่ใจว่าถึงไหม กำลังรอดูว่าอ่านหรือยัง') : s.state === 'working' ? tr(`Not read yet. It reads this after ${s.agent === 'claude' ? 'this step' : 'this turn'}`, `ยังไม่อ่าน จะอ่านเมื่อทำ${s.agent === 'claude' ? 'ขั้น' : 'งาน'}นี้เสร็จ`) : tr('Sent, not read yet', 'ส่งแล้ว รออ่าน');
  return <li className="mine"><i className="node" /><p className="said unread" hidden={!m.text}><span className="sr">{tr('You: ', 'คุณ: ')}</span><Linked text={points(m.text)} /></p><Sent files={m.media} />
    <p className="fate" role="status"><small className={lost ? 'bad' : ''}>{say}{long && !lost && tr(`, sent ${took(m.at, Date.now())} ago`, `, ส่งมาแล้ว ${took(m.at, Date.now())}`)}</small>{held && !lost && <Action className="quiet" run={() => api('DELETE', `said/${m.id}`, {}).catch(fail)}>{tr('Take back', 'เอาออก')}</Action>}{(lost || long) && <><Action className="quiet" run={again}>{tr('Go on here in a copy, with this message', 'แยกไปทำต่อที่นี่พร้อมข้อความนี้')}</Action><Action className="quiet" run={() => api('DELETE', `said/${m.id}`, {}).catch(fail)}>{tr('Hide', 'ซ่อน')}</Action></>}</p></li>;
}
export function Conversation({ quiet: still, held, unread, agent, account, folder, items, words, error, busy, waits, trouble, mark, dock, live, native }: { /** What keeps it, when something does, and the way out. */ held?: { snag: string | null; quiet: number | null; again: () => Promise<unknown> } | undefined; unread?: ReactNode[]; live?: boolean; /** The id its CLI knows it by. */ native?: string | null; agent: Agent; account: string; folder: string; items: Item[] | null; words: string; error: string; busy: boolean; waits: boolean; trouble: string | null; mark: string | undefined; dock: ReactNode; /** Said in place of a conversation. */ quiet?: string | undefined }) {
  const { state } = useApp();
  const view = useRef<HTMLDivElement>(null), talk = useRef<HTMLOListElement>(null), stuck = useRef(true), was = useRef(0);
  const [away, setAway] = useState(false);
  const down = () => { const v = view.current; if (v) v.scrollTop = v.scrollHeight; };
  useLayoutEffect(() => { if (stuck.current) down(); }, [items, words, mark, trouble, unread?.length]);
  // The space changes too, when a request appears over the message box or the window is resized. And so does the conversation, when a diagram, a picture or a file takes its room.
  useEffect(() => { const o = new ResizeObserver(() => { if (stuck.current) down(); }); for (const e of [view.current, talk.current]) if (e) o.observe(e); return () => o.disconnect(); }, []);
  // What was finished while the window was out of sight is what the person comes back for.
  const ended = useRef(false), worked = useRef(busy);
  useEffect(() => { if (worked.current && !busy && document.hidden) ended.current = true; worked.current = busy; }, [busy]);
  useEffect(() => { const f = () => { if (!document.hidden && ended.current) { ended.current = false; stuck.current = true; setAway(false); down(); } }; document.addEventListener('visibilitychange', f); return () => document.removeEventListener('visibilitychange', f); }, []);

  // The same words may go out more than once, and from another session too. One that has only just been asked for has no job before it.
  const mine = (a: Ask, item: Item) => { const from = state.runs.find((r) => r.id === a.run)?.native; return !(from && native && from !== native) && (item.state !== 'running' || a.startedAt > item.at - 5000); };
  const blocks: Block[] = [], taken = new Set<string>();
  for (const item of items ?? []) {
    const last = blocks.at(-1);
    if (item.kind === 'step' && item.tool === 'ask') {
      const ask = state.asks.filter((a) => !taken.has(a.id) && a.from === account && mine(a, item) && a.task.trim() === item.text.trim()).sort((a, b) => Math.abs(a.startedAt - item.at) - Math.abs(b.startedAt - item.at))[0];
      if (ask) taken.add(ask.id);
      blocks.push({ kind: 'ask', item, ask });
    } else if (item.kind === 'step') { if (last?.kind === 'steps') last.items.push(item); else blocks.push({ kind: 'steps', items: [item] }); }
    else blocks.push({ kind: 'one', item });
  }
  const step = items?.findLast((i) => i.kind === 'step' && i.state === 'running') ?? null;
  // A helper at work moves on its own line, so the talk has nothing of its own to show then.
  const now = !busy || step?.tool === 'ask' ? null : held?.snag ? tr(`Cannot reach${{ claude: ' Anthropic', codex: ' OpenAI', agy: ' Google', assistant: '' }[agent]}. Trying again`, `ต่อ${{ claude: ' Anthropic', codex: ' OpenAI', agy: ' Google', assistant: '' }[agent]} ไม่ติด กำลังลองใหม่`) : words ? tr('Writing its answer', 'กำลังเขียนคำตอบ') : step ? NOW[step.tool] ?? NOW.tool! : tr('Thinking', 'กำลังคิด');
  const by = <><i className="node" /><p className="by">{SHORT[agent]}</p></>, fresh = said(blocks.at(-1)) || blocks.at(-1)?.kind === 'ask';
  // Only the person moves up. More to read below them is no reason to stay behind.
  const moved = (v: HTMLElement) => { if (v.scrollHeight - v.scrollTop - v.clientHeight < 80) stuck.current = true; else if (v.scrollTop < was.current) stuck.current = false; was.current = v.scrollTop; setAway(!stuck.current); };
  return <Folder.Provider value={folder}>
    <div className="view" ref={view} tabIndex={0} role="log" aria-label={tr('Conversation', 'บทสนทนา')} onScroll={(e) => moved(e.currentTarget)}>
      {error && <p className="alert" role="alert">{error}</p>}
      {!items && !error && !still && <p className="empty">{tr('Opening the conversation', 'กำลังเปิดบทสนทนา')}</p>}
      {still && <p className="empty">{still}</p>}
      {items && !items.length && !busy && !trouble && !still && !unread?.length && <p className="empty">{tr('No conversation to read yet', 'ยังไม่มีบทสนทนาที่อ่านได้')}</p>}
      <ol ref={talk} className={`talk c-${agent}${busy ? ' on' : ''}`}>
        {blocks.map((b, n) => { const mine = b.kind === 'one' && b.item.kind === 'user', opens = !mine && b.kind !== 'ask' && (said(blocks[n - 1]) || blocks[n - 1]?.kind === 'ask'); return b.kind === 'steps' ? <li key={b.items[0]!.id} className={opens ? 'opens' : ''}>{opens && by}<Steps items={b.items} folder={folder} waits={waits} /></li>
          : b.kind === 'ask' ? <Branch key={b.item.id} item={b.item} ask={b.ask} me={agent} />
          : <li key={b.item.id} className={mine ? 'mine' : opens ? 'opens' : ''}>{mine ? <i className="node" /> : opens && by}{b.item.kind === 'user' ? <>{b.item.detail && <p className="sent-by">{tr('From ', 'จาก ')}{b.item.detail.replace(' in ', tr(' in ', ' ใน '))}{tr(', not you', ' ไม่ใช่คุณ')}</p>}<p className={b.item.detail ? 'said theirs' : 'said'} hidden={!b.item.text}>{!b.item.detail && <span className="sr">{tr('You: ', 'คุณ: ')}</span>}{b.item.text ? <Linked text={points(b.item.text)} /> : <span className="sr">{tr('Attachments', 'ไฟล์แนบ')}</span>}</p>{b.item.media && <Sent files={b.item.media} />}</> : b.item.kind === 'note' ? <p className="note"><Linked text={b.item.text} /></p> : <Markdown text={b.item.text} files />}</li>; })}
        {words && <li className={fresh ? 'opens' : ''}>{fresh && by}<Markdown text={words} /></li>}
        {now && <Now say={now} first={!words && said(blocks.at(-1))} since={live ? items?.findLast((i) => i.kind === 'user')?.at : undefined} mark={`${items?.length}${words.length}`} />}
        {busy && (held?.quiet || held?.snag) && <Stuck {...held} agent={agent} />}
        {waits && <li className="live"><i className="node you" /><p className="you">{tr('Waiting for you', 'รอคุณ')}</p></li>}
        {trouble && <li><p className="alert" role="alert"><Linked text={trouble} /></p></li>}
        {unread}
      </ol>
    </div>
    <div className="dock">{away && <button className="down" onClick={() => { stuck.current = true; down(); }}><ArrowDown aria-hidden="true" />{tr('To the latest', 'ลงไปล่าสุด')}</button>}{dock}</div>
  </Folder.Provider>;
}

/** A turn that has gone silent, or cannot get through. It may still come round, so the person decides. */
function Stuck({ snag, quiet, again, agent }: { snag: string | null; quiet: number | null; again: () => Promise<unknown>; agent: Agent }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 10_000); return () => clearInterval(t); }, []);
  return <li><div className="other" role="status"><p>{quiet ? <><b>{SHORT[agent]}{tr(' has been silent for ', ' เงียบมา ')}{Math.max(1, Math.floor((Date.now() - quiet) / 60_000))}{tr(' min and may hang', ' นาที อาจค้าง')}</b>{tr('. Hard work can take this long, so you can wait. Or stop it and go on from where it was. The conversation is kept', ' รอต่อได้ถ้างานยาก หรือหยุดแล้วให้ทำต่อจากเดิม บทสนทนาไม่หาย')}</> : <small>{snag}</small>}</p>{quiet && <div className="row"><Action className="primary" run={again}>{tr('Stop and go on', 'หยุดแล้วทำต่อ')}</Action></div>}</div></li>;
}

const NOW: Record<string, string> = { command: tr('Running a command', 'กำลังรันคำสั่ง'), edit: tr('Editing files', 'กำลังแก้ไฟล์'), read: tr('Reading files', 'กำลังอ่านไฟล์'), search: tr('Searching', 'กำลังค้น'), plan: tr('Writing a plan', 'กำลังเขียนแผน'), image: tr('Drawing', 'กำลังวาดภาพ'), tool: tr('Using a tool', 'กำลังใช้เครื่องมือ') };
/** Where the work is right now. A light runs down the line to it, over as much of this answer as there is. */
function Now({ say, first, since, mark }: { say: string; first: boolean; since: number | undefined; mark: string }) {
  const me = useRef<HTMLLIElement>(null), [way, setWay] = useState(0), [, tick] = useState(0);
  useLayoutEffect(() => {
    const li = me.current;
    let from = li?.previousElementSibling as HTMLElement | null;
    // Not past a helper: the line is dotted there, and a light would fill the gaps.
    const away = (e?: Element | null) => !!e?.classList.contains('branch-out');
    while (from && !from.classList.contains('opens') && !from.previousElementSibling?.classList.contains('mine') && !away(from) && !away(from.previousElementSibling) && from.previousElementSibling) from = from.previousElementSibling as HTMLElement;
    // In steps, so that it does not start over with every word.
    setWay(first || !li || !from || away(from) ? 0 : Math.min(320, Math.floor(Math.max(0, li.offsetTop - from.offsetTop - 14) / 40) * 40));
  }, [first, mark]);
  useEffect(() => { if (!since) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [since]);
  const gone = since ? Date.now() - since : 0;
  return <li ref={me} className={`live${first ? ' opens' : ''}`}>
    {way > 0 && <span className="run" aria-hidden="true" style={{ height: way, '--way': `${way}px`, '--time': `${Math.max(1.2, way / 160)}s` } as CSSProperties}><i /></span>}
    <i className="node live" /><p className="note"><span role="status">{say}</span>{gone >= 2000 && <span className="gone" aria-hidden="true"> {took(0, gone)}</span>}</p>
  </li>;
}

const DOES: Record<string, [LucideIcon, string]> = { command: [Terminal, tr('Run', 'รัน')], edit: [FilePen, tr('Edit', 'แก้')], read: [FileText, tr('Read', 'อ่าน')], search: [Search, tr('Search', 'ค้น')], plan: [ListChecks, tr('Plan', 'เสนอ')], question: [CircleHelp, tr('Ask', 'ถามคุณ')], image: [Image, tr('Draw', 'วาด')], tool: [Wrench, tr('Use', 'ใช้')] };
/** The pictures that a step brought back. */
const shotsOf = (i: Item): Found[] => (i.media ?? []).map((p) => picture(p, i.tool === 'read' ? base(i.text) : i.tool === 'image' ? tr('Drawing', 'ภาพที่วาด') : tr(`Picture from ${i.text.split('\n')[0]!.slice(0, 60)}`, `ภาพจาก ${i.text.split('\n')[0]!.slice(0, 60)}`)));
const KEEP = 4;
/** What it did between two things it said. A long run of steps shows its end, and the rest on request. */
function Steps({ items, folder, waits }: { items: Item[]; folder: string; waits: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all || items.length <= KEEP + 1 ? items : items.slice(-KEEP);
  return <div className="does">{shown.length < items.length && <button className="quiet older" onClick={() => setAll(true)}>{tr('Show ', 'ดูอีก ')}{items.length - shown.length}{tr(' earlier steps', ' ขั้นก่อนหน้า')}</button>}{shown.length < items.length && <Folded files={items.slice(0, -KEEP).flatMap(shotsOf)} />}{shown.map((i) => <Step key={i.id} i={i} folder={folder} waits={waits} />)}</div>;
}
function Step({ i, folder, waits }: { i: Item; folder: string; waits: boolean }) {
  const [Icon, verb] = DOES[i.tool] ?? DOES.tool!;
  const add = i.tool === 'edit' ? i.detail.split('\n').filter((l) => l.startsWith('+')).length : 0, del = i.tool === 'edit' ? i.detail.split('\n').filter((l) => l.startsWith('-')).length : 0;
  const long = i.tool === 'command' && (i.text.includes('\n') || i.text.length > 80);
  const row = <><Icon aria-hidden="true" /><span>{verb}</span>{i.tool === 'question' || i.tool === 'plan' ? <span className="words">{i.text}</span> : <code>{(i.tool === 'read' || i.tool === 'edit') && i.state !== 'running' && !i.text.includes('\n') ? i.text.split(', ').map((f, n) => <Fragment key={n}>{n > 0 && ', '}<Place name={f}>{under(f, folder)}</Place></Fragment>) : inside(i.text, folder).split('\n')[0]}</code>}<span className="end">{i.state === 'running' ? (waits ? tr('Waiting for you', 'รอคุณ') : tr('Working', 'กำลังทำ')) : i.state === 'failed' ? <span className="bad">{tr('Failed', 'ไม่สำเร็จ')}</span> : add + del > 0 ? `+${add} −${del}` : ''}</span></>;
  const shots = i.media?.length ? <Shots files={shotsOf(i)} /> : null;
  if (!i.detail && !i.output && !long) return <div><div className="flat">{row}</div>{shots}</div>;
  const more = <details><summary>{row}</summary><div className="shown">{long && <pre className="box">{i.text}</pre>}{i.tool === 'edit' ? <Diff text={i.detail} /> : i.tool === 'plan' ? <div className="box"><Markdown text={i.detail} files /></div> : i.detail && <pre className="box"><Linked text={i.detail} /></pre>}{i.output && i.tool !== 'plan' && (i.tool !== 'edit' || i.state === 'failed') && <pre className="box"><Linked text={i.output} /></pre>}</div></details>;
  return shots ? <div>{more}{shots}</div> : more;
}

/** Whether a message has arrived, as far as is known. */
export function Got({ ask }: { ask: Ask }) {
  const p = ask.post, over = ask.endedAt !== null;
  if (!p || ask.status === 'done') return null;
  const [tone, say] = p.got === 'yes' ? (over ? ['stopped', tr('Arrived, but got no answer', 'ถึงแล้ว แต่ไม่ได้คำตอบ')] : ['running', tr('Arrived', 'ถึงแล้ว')]) : p.got === 'handed' ? ['queued', tr('In the receiver\'s queue, not read yet', 'อยู่ในคิวของผู้รับ ยังไม่อ่าน')] : p.got === 'unsure' ? ['queued', tr('Not sure that it arrived', 'ไม่แน่ใจว่าถึงหรือยัง')] : over ? ['failed', tr('Not sent', 'ไม่ได้ส่ง')] : ['queued', tr('Not there yet. Waiting for the receiver to be free', 'ยังไม่ถึง รอผู้รับว่าง')];
  return <span className={`status s-${tone}`}>{say}</span>;
}
/** The person can take back what has not left, and end a wait. */
export const canEnd = (a: Ask) => !a.post || a.post.waits || (a.post.got === 'no' && a.endedAt === null);
/** The session that a message went to, on this page or elsewhere. */
export function To({ id, title }: { id: string; title?: string | undefined }) {
  const { state } = useApp(), t = state.talks.find((x) => x.id === id), n = state.sessions.find((x) => x.id === id);
  if (id.includes('.')) { const f = state.people.people.find((x) => id.startsWith(`${x.id}.`)); return <><a href={`#/p/${id}`}>{title ?? tr('a session', 'session')}</a>{f && tr(` of ${f.name}`, ` ของ ${f.name}`)}</>; }
  return t ? <a href={`#/s/${id}`}>{t.title}</a> : n ? <a href={`#/n/${id}`}>{n.name ?? n.asked ?? tr('another session', 'session อื่น')}</a> : <>{title ?? tr('a session that is closed', 'session ที่ปิดไปแล้ว')}</>;
}
/** A job on the helper's line, drawn from where it left to where it came back. */
function Branch({ item, ask, me }: { item: Item; ask: Ask | undefined; me: Agent }) {
  const { state, fail } = useApp();
  const live = item.state === 'running', agent = ask?.agent ?? (isAgent(item.detail) ? item.detail : other(me)), hue = useId().replace(/[^\w-]/g, '');
  const [, tick] = useState(0);
  useEffect(() => { if (!live) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [live]);
  const report = ask?.output || item.output, { said, pass } = gist(report), role = ask?.role && (state.roles.find((r) => r.id === ask.role)?.name ?? ask.role);
  const now = ask && state.memory.items.find((m) => m.key === ask.id), files = ask?.changed.split('\n').filter((l) => l.trim()).length ?? 0;
  const over = !live && (item.state === 'failed' || ask?.status === 'failed' || ask?.status === 'stopped');
  return (
    <li className={`branch-out${live ? ' away' : ''}`}>
      <span className={`way c-${agent}${live ? ' live' : ''}`} aria-hidden="true"><svg viewBox="0 0 28 36" preserveAspectRatio="none"><defs><linearGradient id={`${hue}a`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="36"><stop className="home-end" stopOpacity="0" /><stop offset=".12" className="home-end" /><stop offset="1" className="away-end" /></linearGradient></defs><path d="M0 0C0 20 28 16 28 36" stroke={`url(#${hue}a)`} />{live && <><defs><linearGradient id={`${hue}f`} gradientUnits="userSpaceOnUse" x1="0" y1="2" x2="0" y2="18"><stop stopColor="#fff" stopOpacity="0" /><stop offset="1" stopColor="#fff" /></linearGradient><mask id={`${hue}m`} maskUnits="userSpaceOnUse" x="-4" y="0" width="36" height="36"><path d="M0 0C0 20 28 16 28 36" stroke={`url(#${hue}f)`} /></mask><linearGradient id={`${hue}g`} x1="0" y1="0" x2="0" y2="1"><stop className="glow-0" /><stop offset=".62" className="glow-1" /><stop offset="1" className="glow-0" /></linearGradient></defs><g mask={`url(#${hue}m)`}><rect className="flow" x="-4" y="-40" width="36" height="40" fill={`url(#${hue}g)`} /></g></>}</svg><i />{!live && <svg viewBox="0 0 28 36" preserveAspectRatio="none"><defs><linearGradient id={`${hue}b`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="36"><stop className="away-end" /><stop offset=".88" className="home-end" /><stop offset="1" className="home-end" stopOpacity="0" /></linearGradient></defs><path d="M28 0C28 20 0 16 0 36" stroke={`url(#${hue}b)`} /></svg>}</span>
      <i className={`node c-${agent}${live ? ' live' : ' full'}`} />
      <div>
        <p>{ask?.to ? <>{tr('Message to ', 'ส่งข้อความถึง ')}<To id={ask.to} title={ask.post?.title} /></> : <><b>{cliName(agent)}</b>{tr(' helps', ' มาช่วย')}</>}{role && <>{tr(' as ', ' ในบทบาท ')}{role}</>}{pass !== null && !live && <> <span className={`status s-${pass ? 'done' : 'failed'}`}>{pass ? tr('Pass', 'ผ่าน') : tr('Fail', 'ไม่ผ่าน')}</span></>}</p>
        <p className="clamp">{item.text}</p>
        {live ? <><small role="status">{ask ? `${ask.activity || tr('Starting', 'กำลังเริ่ม')}` : tr('Waiting to start', 'รอให้เริ่ม')}</small>{ask && <div className="row"><Got ask={ask} /><small>{[took(ask.startedAt, Date.now()), now && ram(now.currentMb)].filter(Boolean).join(', ')}</small>{canEnd(ask) && <Action className="quiet" run={() => api('POST', `asks/${ask.id}/stop`, {}).catch(fail)}>{ask.to ? tr('Stop waiting', 'เลิกรอ') : tr('Stop helper', 'หยุดผู้ช่วย')}</Action>}</div>}</>
          : <>
            {ask?.post && <Got ask={ask} />}{over && !ask?.post && <p className="bad">{ask?.status === 'stopped' ? tr('Stopped midway', 'ถูกหยุดกลางทาง') : tr('Failed', 'ทำไม่สำเร็จ')}</p>}
            {report && <details className="more"><summary>{said || tr('Read the report', 'อ่านรายงาน')}</summary><div className="paper"><Markdown text={report} files />{files > 0 && <pre>{ask!.changed.trim()}</pre>}</div></details>}
            {ask?.endedAt && <small>{[took(ask.startedAt, ask.endedAt), files > 0 && tr(`${qty(files, 'file')} changed`, `แก้ ${files} ไฟล์`), ask.branch && tr(`on the branch ${ask.branch}`, `อยู่ที่ branch ${ask.branch}`)].filter(Boolean).join(', ')}</small>}
          </>}
      </div>
    </li>
  );
}

function Dock({ talk }: { talk: Talk }) {
  const { state, fail, toast } = useApp(), goesOn = talk.goOn ?? state.settings.goOn;
  const goOn = (on: boolean) => api('PUT', `talks/${talk.id}/go-on`, { on }).catch(fail);
  const [text, setText] = useDraft(talk.id), files = useAttached(talk.id), later = (useLater(talk.id) || !!talk.cloud) && talk.agent !== 'agy';
  const p = talk.pending[0], busy = talk.state !== 'idle';
  const answer = (more: object) => api('POST', `talks/${talk.id}/answer`, { id: p!.id, ...more }).catch(fail);
  const think = (effort: string | null) => api('PUT', `talks/${talk.id}/effort`, { effort });
  const stop = () => api('POST', `talks/${talk.id}/stop`, {}).catch(fail);
  useEffect(() => { if (!busy) return; const f = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) void stop(); }; addEventListener('keydown', f); return () => removeEventListener('keydown', f); }, [busy, talk.id]);
  /** It goes in at once, also in the middle of a turn, or is kept until that is over, as chosen for this session. `other` does the one that is not chosen. */
  const send = (other = false) => {
    const t = text.trim(), after = later !== other;
    if (files.busy) { toast(tr('Wait for the attachments first', 'รอไฟล์แนบเสร็จก่อน')); return; }
    if (!t && !files.any) return;
    const with_ = files.paths(), back = files.take();
    setText('');
    // Words typed over a request are the answer to it: no, and this instead.
    (after && busy && !(p && !other) ? api('POST', `talks/${talk.id}/queue`, { text: outgoing(t), files: with_ }) : p ? api('POST', `talks/${talk.id}/answer`, { id: p.id, yes: false, note: outgoing(t), files: with_ }) : api('POST', `talks/${talk.id}/send`, { text: outgoing(t), files: with_ })).catch((e) => { setText(t); back(); fail(e); });
  };
  return <>
    {talk.full && !busy ? <Quota at={talk.full} on={goesOn} set={goOn} done={() => api('POST', `talks/${talk.id}/seen`, { all: true }).catch(fail)} />
      : <LimitWarning id={talk.account} model={talk.model ?? talk.using}>{busy && <> <Action className="quiet inline" run={() => goOn(!goesOn)}>{goesOn ? tr('Goes on by itself after the reset. Press to cancel', 'จะทำต่อเองเมื่อรีเซ็ต กดเพื่อยกเลิก') : tr('Go on by itself after the reset', 'ถ้าหมด ให้ทำต่อเองเมื่อรีเซ็ต')}</Action></>}</LimitWarning>}
    {!busy && !talk.full && talk.needs && talk.needs !== 'look' && <Left why={talk.needs} done={() => api('POST', `talks/${talk.id}/seen`, { all: true }).catch(fail)} />}
    <Incoming ids={[talk.id, talk.native]} /><Outgoing ids={[talk.id, talk.native]} />
    {p && <Decide key={p.id} p={p} talk={talk} more={talk.pending.length - 1} answer={answer} />}
    <Queue talk={talk} busy={busy} back={(t) => { if (!text.trim()) setText(t); }} />
    {talk.cloud && <CloudBar talk={talk} />}
    {!(talk.cloud && talk.agent === 'claude' && !talk.native) && <form className="composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <Tray a={files} />
      <Words onLater={() => send(true)} files={files} up agent={talk.agent} account={talk.account} folder={talk.folder} guess={!busy && !p ? talk.suggestion : null} value={text} onChange={setText} onSend={() => send()} label={tr('Message to the session', 'ข้อความถึง session')} placeholder={p ? (p.kind === 'plan' ? tr('Say what to change in the plan', 'บอกว่าอยากให้ปรับแผนตรงไหน') : p.kind === 'question' ? tr('Or do not answer, and say something else', 'หรือไม่ตอบ แล้วบอกอย่างอื่นแทน') : tr('Say no, and what to do instead', 'ไม่อนุญาต และบอกว่าให้ทำอะไรแทน')) : busy ? whileBusy(later) : talk.forkFrom ? tr('Say how to go on from this conversation', 'บอกว่าจะให้ทำอะไรต่อจากบทสนทนานี้') : tr('Reply', 'สั่งต่อ')} />
      <div className="row">
        <div className="row tools">
        {!talk.cloud && <AttachButton a={files} />}
        {!talk.cloud && <ModePick value={talk.mode} onPick={(mode) => { void api('PUT', `talks/${talk.id}/mode`, { mode }).catch(fail); }} />}
        {!(talk.cloud && talk.agent === 'claude') && <ModelPick up account={talk.account} value={talk.model} using={talk.using} effort={talk.effort} usingEffort={talk.usingEffort} onPick={(m, e) => { if (m) void api('PUT', `talks/${talk.id}/model`, { model: m }).then(() => (e === talk.effort ? undefined : think(e))).catch(fail); }} onEffort={(e) => void think(e).catch(fail)} />}
        {talk.agent !== 'agy' && !talk.cloud && <Arrives id={talk.id} agent={talk.agent} account={talk.account} />}
        <AccountPick up about={{ id: talk.id, text: talk.about, recent: talk.recent, write: (text) => { void api('PUT', `talks/${talk.id}/about`, { text }).catch(fail); } }} agent={talk.agent} own={talk.account} helpers={talk.helpers} onHelpers={(helpers) => { void api('PUT', `talks/${talk.id}/helpers`, { helpers }).catch(fail); }} />
        </div>
        {busy && <Action run={stop}><Square aria-hidden="true" />{tr('Stop ', 'หยุด ')}<kbd>Esc</kbd></Action>}
        {busy && (!!text.trim() || files.any) && <button type="button" className="quiet send" disabled={files.busy} aria-label={later ? tr('Steer', 'แทรกเลย') : tr('Queue', 'ต่อคิว')} title={later ? tr(`Put it into the work at once (${LATER})`, `แทรกเข้างานที่ทำอยู่ทันที (${LATER})`) : tr(`Queue it for after this turn (${LATER})`, `ต่อคิวไว้หลังรอบนี้ (${LATER})`)} onClick={() => send(true)}>{later ? <CornerDownRight aria-hidden="true" /> : <ListPlus aria-hidden="true" />}</button>}
        <button className="primary send" disabled={(!text.trim() && !files.any) || files.busy} aria-label={tr('Send', 'ส่ง')} title={!busy ? undefined : later ? tr('Waits for the end of this turn (Enter)', 'ต่อคิวไว้หลังรอบนี้ (Enter)') : tr('Goes into the work at once (Enter)', 'แทรกเข้างานที่ทำอยู่ทันที (Enter)')}><ArrowUp aria-hidden="true" /></button>
      </div>
    </form>}
  </>;
}
/** What the person wrote for after this turn, the next one first. It goes by itself, unless the work was stopped or broke. */
function Queue({ talk, busy, back }: { talk: Talk; busy: boolean; back: (text: string) => void }) {
  const { fail } = useApp();
  if (!talk.queue.length) return null;
  const words = (t: string) => t.replace(/\n*^\[Attached files\]\n(- .*\n?)+/m, '').trim();
  return <section className="waits" aria-label={tr('Queue', 'คิว')}>
    <h2>{busy ? tr('Goes after this turn', 'ส่งต่อเมื่อจบรอบนี้') : tr('Stopped here. The queue goes on when you send something', 'หยุดไว้ คิวจะไปต่อเมื่อคุณส่งข้อความ')}</h2>
    <ol>{talk.queue.map((q) => <li key={q.id}><p className="clamp">{words(q.text) || tr('Attachments', 'ไฟล์แนบ')}</p>
      <Action className="quiet" title={busy ? tr('Put it into the work now', 'แทรกเข้างานที่ทำอยู่เลย') : undefined} run={() => api('POST', `talks/${talk.id}/queue/${q.id}`, {}).catch(fail)}>{busy ? tr('Send now', 'แทรกเลย') : tr('Send', 'ส่ง')}</Action>
      <Action className="quiet" title={tr('Take it out of the queue', 'เอาออกจากคิว')} run={() => api('DELETE', `talks/${talk.id}/queue/${q.id}`).then(() => back(q.text), fail)}><X aria-hidden="true" /><span className="sr">{tr('Take out', 'เอาออก')}</span></Action></li>)}</ol>
  </section>;
}
/** The quota is used up. The session can go on by itself once it is back, on the same account. */
function Quota({ at, on, set, done }: { at: number; on: boolean; set: (on: boolean) => Promise<unknown>; done: () => Promise<unknown> }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);
  const back = `${clock(at)}${at > Date.now() ? ` (${until(at)})` : ''}`;
  return <div className="left wraps"><span role="status">{on ? <><b>{tr('Goes on by itself', 'จะทำต่อเอง')}</b>{tr(' after the quota resets ', ' หลังโควตารีเซ็ต ')}{back}</> : <><b className="you">{tr('Quota used up', 'โควตาหมด')}</b>{tr(', resets ', ' รีเซ็ต ')}{back}</>}</span>
    <span className="row">{on ? <Action className="quiet" run={() => set(false)}>{tr('Cancel', 'ยกเลิก')}</Action> : <><Action className="quiet" run={done}>{tr('No need to go on', 'ไม่ต้องทำต่อแล้ว')}</Action><Action run={() => set(true)}>{tr('Go on after the reset', 'ทำต่อเองเมื่อรีเซ็ต')}</Action></>}</span></div>;
}
/** Says that the next move is the person's, and lets them say that there is none. */
function Left({ why, done }: { why: Needs; done: () => Promise<unknown> }) {
  return <div className="left"><b className="you">{NEEDS[why]}</b><Action className="quiet" run={done}>{tr('No need to go on', 'ไม่ต้องทำต่อแล้ว')}</Action></div>;
}
const LATER = /Mac/.test(navigator.platform) ? '⌘Enter' : 'Ctrl+Enter';
const whileBusy = (later: boolean) => (later ? tr(`Queue the next request, or press ${LATER} to put it into the work`, `ต่อคิวไว้หลังรอบนี้ หรือกด ${LATER} เพื่อแทรกเลย`) : tr(`Add something while it works, or press ${LATER} to queue it`, `บอกเพิ่มระหว่างที่ทำอยู่ หรือกด ${LATER} เพื่อต่อคิว`));
/** Enter sends, Shift+Enter starts a new line, and with Command or Control it goes the other way: into the queue, or into the work where the queue is the usual way. A line that begins with a dash is a point in a list. */
/** Some are described at length, for the model. The first sentence says what one is. */
const first = (s: string) => /^[\s\S]*?[.!?。](?=\s|$)/.exec(s)?.[0].replace(/\.$/, '') ?? s;
const KINDS: Record<Call['kind'], string> = { skill: tr('Your skills and commands', 'Skill และคำสั่งของคุณ'), agent: 'Agent', command: tr('The CLI\'s commands', 'คำสั่งของ CLI') };
export function Words({ files, value, onChange, onSend, onLater, label, placeholder, rows = 1, guess, agent, account, folder, up, bare: words }: { /** Where a pasted file goes. */ files?: Attached; /** Only words go through, no calls. */ bare?: boolean; /** Whose commands, skills and agents can be called, and from which folder. */ agent: Agent; account: string | undefined; folder: string; up?: boolean; /** What the person may want to say. Tab takes it over. */ guess?: string | null | undefined; value: string; onChange: (s: string) => void; onSend: () => void; /** For after the work that goes on. */ onLater?: () => void; label: string; placeholder: string; rows?: number }) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [not, setNot] = useState<string | null>(null), offer = !value && guess && guess !== not ? guess : null;
  const [caret, setCaret] = useState(value.length), [shut, setShut] = useState(''), [at, setAt] = useState(0);
  const word = words ? null : token(value, caret, agent), { list, error } = useCalls(account, folder, !!word);
  const found = word && list ? matches(list, word) : [], pick = found[Math.min(at, found.length - 1)];
  // Escape closes the menu for this word. It opens again with another.
  const calling = !!word && shut !== `${word.from}` && (list ? found.length > 0 : true), menu = useId(), rolls = useRef<HTMLDivElement>(null);
  useEffect(() => setAt(0), [word?.q, word?.from]);
  useEffect(() => { if (!word) setShut(''); }, [!word]);
  useEffect(() => rolls.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }), [at]);
  const call = (c: Call) => { if (!word) return; const text = `${c.write} `; apply({ from: word.from, to: word.to + (value[word.to] === ' ' ? 1 : 0), text, at: [word.from + text.length, word.from + text.length] }); setCaret(word.from + text.length); };
  // Browsers without `field-sizing`, which older Macs have, are told the height.
  useLayoutEffect(() => { const t = box.current; if (!t || CSS.supports('field-sizing', 'content')) return; t.style.height = 'auto'; t.style.height = `${t.scrollHeight}px`; }, [value]);
  // A draft is gone on with where it ended.
  useEffect(() => { const t = box.current; t?.setSelectionRange(t.value.length, t.value.length); }, []);
  const apply = (e: Edit | null) => {
    const t = box.current;
    if (!t || !e) return false;
    t.focus(); t.setSelectionRange(e.from, e.to);
    // Typed in the browser's own way, so that undo takes it back.
    if (e.from !== e.to || e.text) { if (!document.execCommand(e.text ? 'insertText' : 'delete', false, e.text)) { t.setRangeText(e.text); onChange(t.value); } }
    t.setSelectionRange(...e.at);
    return true;
  };
  const take = () => { if (offer) apply({ from: 0, to: 0, text: offer, at: [offer.length, offer.length] }); };
  const press = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const t = e.currentTarget, [v, a, b] = [t.value, t.selectionStart, t.selectionEnd], bare = !e.metaKey && !e.ctrlKey && !e.altKey;
    if (calling && bare && !e.shiftKey) {
      if (e.key === 'Escape') { e.preventDefault(); setShut(`${word.from}`); return; }
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && found.length) { e.preventDefault(); setAt((Math.min(at, found.length - 1) + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length); return; }
      // One that is written out already is sent, like any other words, unless something may come after it.
      if (pick && (e.key === 'Tab' || (e.key === 'Enter' && (value.slice(word.from, word.to) !== pick.write || !!pick.hint)))) { e.preventDefault(); call(pick); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (onLater && (e.metaKey || e.ctrlKey)) onLater(); else onSend(); return; }
    if (offer && bare && !e.shiftKey && (e.key === 'Tab' || e.key === 'ArrowRight')) { e.preventDefault(); take(); return; }
    if (offer && e.key === 'Escape') { e.preventDefault(); setNot(offer); return; }
    const done = e.key === 'Enter' ? apply(newLine(v, a, b)) : e.key === ' ' && bare ? apply(space(v, a, b)) : e.key === 'Backspace' && bare ? apply(back(v, a, b)) : e.key === 'Tab' && bare ? apply(level(v, a, b, e.shiftKey))
      : e.code === 'Digit8' && e.shiftKey && (e.metaKey || e.ctrlKey) && apply(toggle(v, a, b));
    if (done) e.preventDefault();
  };
  return <div className={`words-box${offer ? ' offers' : ''}`}>
    <textarea ref={box} autoFocus rows={rows} value={value} aria-label={label} placeholder={offer ?? placeholder} onChange={(e) => { setCaret(e.target.selectionStart); onChange(e.target.value); }} onSelect={(e) => setCaret(e.currentTarget.selectionStart)} onKeyDown={press} onPaste={(e) => { const f = files ? pasted(e.clipboardData) : []; if (f.length) { e.preventDefault(); files!.add(f); } }}
      role="combobox" aria-expanded={calling} aria-controls={menu} aria-autocomplete="list" aria-activedescendant={calling && pick ? `${menu}-${found.indexOf(pick)}` : undefined} />
    {calling && <div className={`pop calls${up ? ' up' : ''}`} id={menu} role="listbox" aria-label={tr('Call', 'เรียกใช้')} ref={rolls}>
      {!list && <p className={error ? 'bad' : 'muted'} role="status">{error || tr(`Asking ${cliName(agent)} what can be called`, `กำลังถาม ${cliName(agent)} ว่ามีอะไรให้เรียกบ้าง`)}</p>}
      {(Object.keys(KINDS) as Call['kind'][]).map((k) => { const mine = found.filter((c) => c.kind === k); return mine.length > 0 && <section key={k} role="group" aria-label={KINDS[k]}><h3>{KINDS[k]}</h3>{mine.map((c) => { const n = found.indexOf(c); return (
        <div key={c.write} id={`${menu}-${n}`} role="option" aria-selected={c === pick} title={c.about} onMouseDown={(e) => e.preventDefault()} onMouseMove={() => { if (at !== n) setAt(n); }} onClick={() => call(c)}><b>{c.name}</b>{c.hint && <span className="hint">{c.hint}</span>}<small>{first(c.about)}</small></div>); })}</section>; })}
    </div>}
    {offer && <button type="button" className="quiet take" aria-label={tr(`Use the suggested message: ${offer}`, `ใช้ข้อความที่แนะนำ: ${offer}`)} title={tr('Use the suggested message. Esc puts it away', 'ใช้ข้อความที่แนะนำ กด Esc ถ้าไม่ใช้')} onMouseDown={(e) => e.preventDefault()} onClick={take}><kbd>Tab</kbd><span className="narrow">{tr('Use', 'ใช้')}</span></button>}
    {!words && <button type="button" className="quiet call" aria-label={tr('Call a skill, agent or command', 'เรียก skill, agent หรือคำสั่ง')} title={tr('Call a skill, agent or command (or type /)', 'เรียก skill, agent หรือคำสั่ง (พิมพ์ / ได้เลย)')} onMouseDown={(e) => e.preventDefault()} onClick={() => { if (!value.startsWith('/')) { apply({ from: 0, to: 0, text: '/', at: [1, 1] }); } else box.current?.setSelectionRange(1, 1); setCaret(1); setShut(''); }}><Slash aria-hidden="true" /></button>}
    <button type="button" className="quiet" aria-label={tr('Make a list', 'ทำเป็นรายการ')} title={tr(`Make a list (${/Mac/.test(navigator.platform) ? '⌘⇧8' : 'Ctrl+Shift+8'})`, `ทำเป็นรายการ (${/Mac/.test(navigator.platform) ? '⌘⇧8' : 'Ctrl+Shift+8'})`)} onMouseDown={(e) => e.preventDefault()} onClick={() => { const t = box.current; if (t) apply(toggle(t.value, t.selectionStart, t.selectionEnd)); }}><List aria-hidden="true" /></button>
  </div>;
}

/** A session of someone else, by the short id that an agent is given for it. */
const theirs = (p: People, at: string) => { const [who = '', id] = at.split('.'), f = id && who.length >= 10 ? p.people.find((x) => x.id.startsWith(who)) : undefined, s = f?.sessions.find((x) => x.id === id); return f && s && { title: tr(`${s.title}, ${f.name}`, `${s.title} ของ ${f.name}`) }; };
/** The one thing that needs the person, with everything needed to decide on it. */
function Decide({ p, talk, more, answer }: { p: Pending; talk: Talk; more: number; answer: (a: object) => Promise<unknown> }) {
  // A call with a session of this page is a message to it, not a job for a helper.
  const { state } = useApp(), at = p.kind === 'helper' ? p.why.split('/').at(-1)! : '', room = at ? state.talks.find((t) => [t.id, t.native].includes(at)) ?? theirs(state.people, at) : undefined;
  const who = cliName(talk.agent), rest = more > 0 && <em>{tr(', ', ' และอีก ')}{more}{tr(' more waiting', ' อย่างรออยู่')}</em>;
  const short = (s: string) => inside(s, talk.folder);
  if (p.kind === 'question') return <Questions p={p} who={who} answer={answer} />;
  if (p.kind === 'plan') return (
    <section className="decide" aria-label={tr('Plan waiting for you', 'แผนรอคุณ')}>
      <h2>{who}{tr(' has a plan', ' เสนอแผน')}{rest}</h2>
      <div className="box"><Markdown text={p.detail} files /></div>
      <div className="row"><Action className="primary" run={() => answer({ yes: true, mode: 'edit' })}>{tr('Start, edit freely', 'เริ่มทำ แก้ไฟล์ได้เลย')}</Action><Action run={() => answer({ yes: true, mode: 'auto' })}>{tr('Start in Auto', 'เริ่มทำแบบ Auto')}</Action><Action run={() => answer({ yes: true, mode: 'ask' })}>{tr('Start, but ask first', 'เริ่มทำ แต่ถามก่อน')}</Action></div>
    </section>
  );
  const what = { command: tr('wants to run a command', 'ขอรันคำสั่ง'), edit: tr(`wants to edit ${short(p.title)}`, `ขอแก้ ${short(p.title)}`), helper: p.why === 'new' ? tr('wants to open a sub-session', 'ขอเปิด session ย่อย') : room ? tr(`wants to message the session "${room.title}"`, `ขอส่งข้อความถึง session "${room.title}"`) : tr(`wants to give a job to ${cliName(isAgent(p.title) ? p.title : other(talk.agent))}`, `ขอส่งงานให้ ${cliName(isAgent(p.title) ? p.title : other(talk.agent))}`), tool: tr(`wants to use ${p.title}`, `ขอใช้ ${p.title}`) }[p.kind];
  return (
    <section className="decide" aria-label={tr('Request waiting for you', 'คำขอรอคุณ')}>
      <div><h2>{who} {what}{rest}</h2>{p.why && !room && p.why !== 'new' && !p.title.endsWith(p.why) && <small>{p.why}</small>}</div>
      {p.kind === 'command' ? <pre className="box">{short(p.title)}</pre> : p.kind === 'edit' ? p.detail && <Diff text={p.detail} /> : p.detail && <pre className="box">{p.detail}</pre>}
      <div className="row">
        <Action className="primary" run={() => answer({ yes: true })}>{tr('Allow', 'อนุญาต')}</Action>
        {p.kind === 'edit' && talk.mode === 'ask' ? <Action run={() => answer({ yes: true, always: true, mode: 'edit' })}>{tr('Allow, and stop asking about edits', 'อนุญาต และไม่ต้องถามเรื่องแก้ไฟล์อีก')}</Action> : p.always && <Action run={() => answer({ yes: true, always: true })}>{tr('Allow for this session', 'อนุญาตตลอด session นี้')}</Action>}
        {p.rule && !homeless(talk.folder) && <Action title={tr(`Sessions in ${base(talk.folder)} no longer ask about this: ${ruleName(p.rule)}`, `session ใน ${base(talk.folder)} จะไม่ถามเรื่องนี้อีก: ${ruleName(p.rule)}`)} run={() => answer({ yes: true, here: true })}>{tr('Always in this folder', 'อนุญาตตลอดใน folder นี้')}</Action>}
        <Action run={() => answer({ yes: false })}>{tr('Deny', 'ไม่อนุญาต')}</Action>
        {p.always && p.kind !== 'edit' && <small>{tr('For this session covers ', 'ตลอด session นี้ครอบคลุม ')}{p.always}</small>}
      </div>
    </section>
  );
}
