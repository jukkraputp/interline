/**
 * One conversation, with its line beside it. The line belongs to the session's own CLI. When a job goes
 * to a helper it leaves the line in the helper's colour and comes back, where it happened in the talk.
 */
import { ArrowDown, ArrowUp, CircleHelp, Eye, FilePen, FileText, List, ListChecks, Pin, PinOff, Search, Square, SquareTerminal, Terminal, Wrench, X, type LucideIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Agent, Ask, Item, Mode, Native, Needs, Pending, Talk } from './types.ts';
import { AccountPick } from './AccountPick.tsx';
import { Jobs, running, useHelpers } from './Jobs.tsx';
import { ModelPick } from './Models.tsx';
import { api, useApp, useTalk, usePlace } from './api.ts';
import { NEEDS, standing } from './turn.ts';
import { keepDraft, useDraft } from './draft.ts';
import { back, level, newLine, outgoing, shown as points, space, toggle, type Edit } from './list.ts';
import { Action, Diff, Linked, Markdown, cliName, gist, ram, took } from './bits.tsx';

export const MODES: [Mode, string][] = [['ask', 'ถามก่อนทุกครั้ง'], ['edit', 'แก้ไฟล์ได้เลย'], ['auto', 'Auto'], ['plan', 'วางแผนก่อน']];
const other = (a: Agent): Agent => (a === 'claude' ? 'codex' : 'claude');

function Head({ id, agent, account, title, folder, state, jobs, children }: { id: string; agent: Agent; account: string; title: string; folder: string; state: Talk['state']; jobs: number; children?: ReactNode }) {
  const place = usePlace(), { state: app, fail } = useApp(), pinned = app.pins.includes(id);
  const [tone, say] = state === 'waiting' ? ['waiting', 'รอคุณ'] : state === 'working' ? ['running', 'กำลังทำ'] : jobs ? ['running', `เบื้องหลัง ${jobs} งาน`] : ['stopped', 'ว่าง'];
  return (
    <header className="head">
      <div className="what"><h1>{title}</h1><small title={folder}>{place(agent, account, folder)}</small></div>
      <span className={`status s-${tone}`} role="status">{say}</span>
      <Action className="quiet" run={() => api('PUT', `pins/${id}`, { on: !pinned }).catch(fail)}>{pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}<span className="button-text">{pinned ? 'เลิกปักหมุด' : 'ปักหมุด'}</span></Action>
      {children}
    </header>
  );
}

export function TalkPage({ id }: { id: string }) {
  const { state, online, fail, toast } = useApp();
  const talk = state.talks.find((t) => t.id === id);
  const { items, words, error } = useTalk(`talks/${id}`, id, online);
  const [sure, setSure] = useState(false);
  const [line, setLine] = useState('');
  const busy = !!talk && (talk.state !== 'idle' || running(talk.jobs) > 0), helpers = useHelpers(talk?.native ?? null);
  useEffect(() => setSure(false), [busy]);
  // Seen once it is on a screen that somebody looks at.
  const fresh = talk?.needs === 'look';
  useEffect(() => {
    if (!fresh) return;
    const see = () => { if (!document.hidden && document.hasFocus()) void api('POST', `talks/${id}/seen`, {}).catch(() => {}); };
    see(); addEventListener('focus', see); return () => removeEventListener('focus', see);
  }, [fresh, id]);
  if (line) return <main className="page"><h1>ย้ายไป terminal แล้ว</h1><p>ถ้าไม่มีหน้าต่างขึ้นมา รันคำสั่งนี้เอง</p><pre className="box">{line}</pre><p><a href="#/home">เริ่ม session ใหม่</a></p></main>;
  if (!talk) return <main className="page"><h1>session นี้ไม่ได้อยู่ใน Interline แล้ว</h1><p>บทสนทนายังอยู่ใน CLI เปิดต่อได้ด้วยคำสั่ง resume ของ CLI นั้น</p><p><a href="#/home">เริ่ม session ใหม่</a></p></main>;
  const close = () => api('DELETE', `talks/${id}`).then(() => { keepDraft(id, ''); location.hash = '#/home'; toast(`ปิดแล้ว บทสนทนายังอยู่ใน ${cliName(talk.agent)}`); }, fail);
  return (
    <main className="session">
      <Head id={id} agent={talk.agent} account={talk.account} title={talk.title} folder={talk.folder} state={standing(talk)} jobs={running(talk.jobs)}>
        <Action className="quiet" disabled={busy || !talk.native || !!talk.forkFrom} run={() => api<{ opened: boolean; command: string }>('POST', `talks/${id}/terminal`, {}).then((r) => setLine(r.command), fail)}><SquareTerminal aria-hidden="true" /><span className="button-text">เปิดใน terminal</span></Action>
        {sure ? <Action className="danger" run={close}><X aria-hidden="true" /><span className="button-text">หยุดงานแล้วปิด</span></Action> : <button className="quiet" onClick={() => (busy ? setSure(true) : void close())}><X aria-hidden="true" /><span className="button-text">ปิด</span></button>}
      </Head>
      <Conversation agent={talk.agent} account={talk.account} folder={talk.folder} items={items} words={words} error={error} busy={talk.state === 'working'} waits={talk.state === 'waiting'} trouble={talk.error} mark={talk.pending[0]?.id} dock={<><Jobs jobs={talk.jobs} helpers={helpers} talk={id} agent={talk.agent} /><Dock key={id} talk={talk} /></>} />
    </main>
  );
}

/** A session that is open somewhere else. It can be read here, and carried on as a copy. */
export function NativePage({ id }: { id: string }) {
  const { state, fail } = useApp();
  const n = state.sessions.find((s) => s.id === id);
  const [tick, setTick] = useState(0);
  const working = n?.state === 'working';
  useEffect(() => { if (!working) return; const t = setInterval(() => setTick((x) => x + 1), 4000); return () => clearInterval(t); }, [working]);
  const { items, error } = useTalk(`sessions/${id}`, null, `${tick}${n?.state}${n?.doing}${n?.asked}`);
  const last = useRef<Native | undefined>(n);
  if (n) last.current = n;
  const helpers = useHelpers(id);
  const s = n ?? last.current;
  if (!s) return <main className="page"><h1>session นี้ปิดไปแล้ว</h1><p><a href="#/home">เริ่ม session ใหม่</a></p></main>;
  const fork = () => api<{ id: string }>('POST', 'talks/fork', { native: id }).then((r) => { location.hash = `#/s/${r.id}`; }, fail);
  return (
    <main className="session">
      <Head id={id} agent={s.agent} account={s.account} title={s.name ?? s.asked ?? 'session ใหม่'} folder={s.folder} state={n ? standing(s) : 'idle'} jobs={n ? running(s.jobs) : 0} />
      <Conversation agent={s.agent} account={s.account} folder={s.folder} items={items} words="" error={n ? error : ''} busy={working} waits={s.state === 'waiting'} trouble={null} mark={undefined} dock={<>
        {n && <Jobs jobs={s.jobs} helpers={helpers} agent={s.agent} />}
        {n && s.state === 'idle' && s.needs && <Left why={s.needs} done={() => api('POST', `sessions/${id}/seen`, {}).catch(fail)} />}
        <div className="outside"><Eye aria-hidden="true" /><p>{n ? <>เปิดอยู่ใน terminal หรือแอพอื่น ที่นี่อ่านได้อย่างเดียว{standing(s) === 'waiting' && <b className="you"> ไปตอบที่หน้าต่างนั้น</b>}</> : 'session นี้ปิดไปแล้ว'}</p>{n && <Action className="primary" run={fork}>แยกมาทำต่อที่นี่</Action>}</div>
      </>} />
    </main>
  );
}

type Block = { kind: 'one'; item: Item } | { kind: 'steps'; items: Item[] } | { kind: 'ask'; item: Item; ask: Ask | undefined };
function Conversation({ agent, account, folder, items, words, error, busy, waits, trouble, mark, dock }: { agent: Agent; account: string; folder: string; items: Item[] | null; words: string; error: string; busy: boolean; waits: boolean; trouble: string | null; mark: string | undefined; dock: ReactNode }) {
  const { state } = useApp();
  const view = useRef<HTMLDivElement>(null), stuck = useRef(true);
  const [away, setAway] = useState(false);
  const down = () => { const v = view.current; if (v) v.scrollTop = v.scrollHeight; };
  useLayoutEffect(() => { if (stuck.current) down(); }, [items, words, mark, trouble]);
  // The space changes too, when a request appears over the message box or the window is resized.
  useEffect(() => { const v = view.current; if (!v) return; const o = new ResizeObserver(() => { if (stuck.current) down(); }); o.observe(v); return () => o.disconnect(); }, []);

  const blocks: Block[] = [], taken = new Set<string>();
  for (const item of items ?? []) {
    const last = blocks.at(-1);
    if (item.kind === 'step' && item.tool === 'ask') {
      const ask = state.asks.filter((a) => !taken.has(a.id) && a.from === account && a.task.trim() === item.text.trim()).sort((a, b) => Math.abs(a.startedAt - item.at) - Math.abs(b.startedAt - item.at))[0];
      if (ask) taken.add(ask.id);
      blocks.push({ kind: 'ask', item, ask });
    } else if (item.kind === 'step') { if (last?.kind === 'steps') last.items.push(item); else blocks.push({ kind: 'steps', items: [item] }); }
    else blocks.push({ kind: 'one', item });
  }
  const at = items?.at(-1), thinking = busy && !words && !(at?.kind === 'step' && at.state === 'running');
  return <>
    <div className="view" ref={view} tabIndex={0} role="log" aria-label="บทสนทนา" onScroll={(e) => { const v = e.currentTarget; stuck.current = v.scrollHeight - v.scrollTop - v.clientHeight < 80; setAway(!stuck.current); }}>
      {error && <p className="alert" role="alert">{error}</p>}
      {!items && !error && <p className="empty">กำลังเปิดบทสนทนา</p>}
      {items && !items.length && !busy && !trouble && <p className="empty">ยังไม่มีบทสนทนาที่อ่านได้</p>}
      <ol className={`talk c-${agent}`}>
        {blocks.map((b) => b.kind === 'steps' ? <li key={b.items[0]!.id}><Steps items={b.items} folder={folder} waits={waits} /></li>
          : b.kind === 'ask' ? <Branch key={b.item.id} item={b.item} ask={b.ask} me={agent} />
          : <li key={b.item.id}>{b.item.kind === 'user' ? <><i className="node" /><p className="said"><span className="sr">คุณ: </span><Linked text={points(b.item.text)} /></p></> : b.item.kind === 'note' ? <p className="note"><Linked text={b.item.text} /></p> : <Markdown text={b.item.text} />}</li>)}
        {words && <li><Markdown text={words} /></li>}
        {thinking && <li className="live"><i className="node live" /><p className="note" role="status">กำลังคิด</p></li>}
        {trouble && <li><p className="alert" role="alert"><Linked text={trouble} /></p></li>}
      </ol>
    </div>
    <div className="dock">{away && <button className="down" onClick={down}><ArrowDown aria-hidden="true" />ลงไปล่าสุด</button>}{dock}</div>
  </>;
}

const DOES: Record<string, [LucideIcon, string]> = { command: [Terminal, 'รัน'], edit: [FilePen, 'แก้'], read: [FileText, 'อ่าน'], search: [Search, 'ค้น'], plan: [ListChecks, 'เสนอ'], question: [CircleHelp, 'ถามคุณ'], tool: [Wrench, 'ใช้'] };
const KEEP = 4;
/** What it did between two things it said. A long run of steps shows its end, and the rest on request. */
function Steps({ items, folder, waits }: { items: Item[]; folder: string; waits: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all || items.length <= KEEP + 1 ? items : items.slice(-KEEP);
  return <div className="does">{shown.length < items.length && <button className="quiet older" onClick={() => setAll(true)}>ดูอีก {items.length - shown.length} ขั้นก่อนหน้า</button>}{shown.map((i) => <Step key={i.id} i={i} folder={folder} waits={waits} />)}</div>;
}
function Step({ i, folder, waits }: { i: Item; folder: string; waits: boolean }) {
  const [Icon, verb] = DOES[i.tool] ?? DOES.tool!;
  const add = i.tool === 'edit' ? i.detail.split('\n').filter((l) => l.startsWith('+')).length : 0, del = i.tool === 'edit' ? i.detail.split('\n').filter((l) => l.startsWith('-')).length : 0;
  const long = i.tool === 'command' && (i.text.includes('\n') || i.text.length > 80);
  const row = <><Icon aria-hidden="true" /><span>{verb}</span>{i.tool === 'question' || i.tool === 'plan' ? <span className="words">{i.text}</span> : <code>{i.text.split(`${folder}/`).join('').split('\n')[0]}</code>}<span className="end">{i.state === 'running' ? (waits ? 'รอคุณ' : 'กำลังทำ') : i.state === 'failed' ? <span className="bad">ไม่สำเร็จ</span> : add + del > 0 ? `+${add} −${del}` : ''}</span></>;
  if (!i.detail && !i.output && !long) return <div className="flat">{row}</div>;
  return <details><summary>{row}</summary><div className="shown">{long && <pre className="box">{i.text}</pre>}{i.tool === 'edit' ? <Diff text={i.detail} /> : i.tool === 'plan' ? <div className="box"><Markdown text={i.detail} /></div> : i.detail && <pre className="box"><Linked text={i.detail} /></pre>}{i.output && i.tool !== 'plan' && (i.tool !== 'edit' || i.state === 'failed') && <pre className="box"><Linked text={i.output} /></pre>}</div></details>;
}

/** A job on the helper's line, drawn from where it left to where it came back. */
function Branch({ item, ask, me }: { item: Item; ask: Ask | undefined; me: Agent }) {
  const { state, fail } = useApp();
  const live = item.state === 'running', agent = ask?.agent ?? other(me);
  const [, tick] = useState(0);
  useEffect(() => { if (!live) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [live]);
  const report = ask?.output || item.output, { said, pass } = gist(report), role = ask?.role && (state.roles.find((r) => r.id === ask.role)?.name ?? ask.role);
  const now = ask && state.memory.items.find((m) => m.key === ask.id), files = ask?.changed.split('\n').filter((l) => l.trim()).length ?? 0;
  const over = !live && (item.state === 'failed' || ask?.status === 'failed' || ask?.status === 'stopped');
  return (
    <li className="branch-out">
      <span className={`way c-${agent}${live ? ' live' : ''}`} aria-hidden="true"><svg><path className="go" d="M1.5 0C1.5 16 25.5 8 25.5 24" /></svg><i /><svg><path d="M25.5 0C25.5 16 1.5 8 1.5 24" /></svg></span>
      <i className={`node c-${agent}${live ? ' live' : ' full'}`} />
      <div>
        <p><b>{cliName(agent)}</b> มาช่วย{role && <> ในบทบาท {role}</>}{pass !== null && !live && <> <span className={`status s-${pass ? 'done' : 'failed'}`}>{pass ? 'ผ่าน' : 'ไม่ผ่าน'}</span></>}</p>
        <p className="clamp">{item.text}</p>
        {live ? <><small role="status">{ask ? `${ask.activity || 'กำลังเริ่ม'}` : 'รอให้เริ่ม'}</small>{ask && <div className="row"><small>{[took(ask.startedAt, Date.now()), now && ram(now.currentMb)].filter(Boolean).join(', ')}</small><Action className="quiet" run={() => api('POST', `asks/${ask.id}/stop`, {}).catch(fail)}>หยุดผู้ช่วย</Action></div>}</>
          : <>
            {over && <p className="bad">{ask?.status === 'stopped' ? 'ถูกหยุดกลางทาง' : 'ทำไม่สำเร็จ'}</p>}
            {report && <details className="more"><summary>{said || 'อ่านรายงาน'}</summary><div className="paper"><Markdown text={report} />{files > 0 && <pre>{ask!.changed.trim()}</pre>}</div></details>}
            {ask?.endedAt && <small>{[took(ask.startedAt, ask.endedAt), files > 0 && `แก้ ${files} ไฟล์`, ask.branch && `อยู่ที่ branch ${ask.branch}`].filter(Boolean).join(', ')}</small>}
          </>}
      </div>
    </li>
  );
}

function Dock({ talk }: { talk: Talk }) {
  const { fail } = useApp();
  const [text, setText] = useDraft(talk.id);
  const p = talk.pending[0], busy = talk.state !== 'idle';
  const answer = (more: object) => api('POST', `talks/${talk.id}/answer`, { id: p!.id, ...more }).catch(fail);
  const think = (effort: string | null) => api('PUT', `talks/${talk.id}/effort`, { effort });
  const stop = () => api('POST', `talks/${talk.id}/stop`, {}).catch(fail);
  useEffect(() => { if (!busy) return; const f = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) void stop(); }; addEventListener('keydown', f); return () => removeEventListener('keydown', f); }, [busy, talk.id]);
  const send = () => {
    const t = text.trim();
    if (!t) return;
    setText('');
    // Words typed over a request are the answer to it: no, and this instead.
    (p ? api('POST', `talks/${talk.id}/answer`, { id: p.id, yes: false, note: outgoing(t) }) : api('POST', `talks/${talk.id}/send`, { text: outgoing(t) })).catch((e) => { setText(t); fail(e); });
  };
  return <>
    {!busy && talk.needs && talk.needs !== 'look' && <Left why={talk.needs} done={() => api('POST', `talks/${talk.id}/seen`, { all: true }).catch(fail)} />}
    {p && <Decide key={p.id} p={p} talk={talk} more={talk.pending.length - 1} answer={answer} />}
    <form className="composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <Words value={text} onChange={setText} onSend={send} label="ข้อความถึง session" placeholder={p ? (p.kind === 'plan' ? 'บอกว่าอยากให้ปรับแผนตรงไหน' : p.kind === 'question' ? 'หรือไม่ตอบ แล้วบอกอย่างอื่นแทน' : 'ไม่อนุญาต และบอกว่าให้ทำอะไรแทน') : busy ? 'บอกเพิ่มระหว่างที่ทำอยู่' : talk.forkFrom ? 'บอกว่าจะให้ทำอะไรต่อจากบทสนทนานี้' : 'สั่งต่อ'} />
      <div className="row">
        <select aria-label="ทำได้แค่ไหนโดยไม่ต้องถาม" value={talk.mode} onChange={(e) => { void api('PUT', `talks/${talk.id}/mode`, { mode: e.target.value }).catch(fail); }}>{MODES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
        <ModelPick up account={talk.account} value={talk.model} using={talk.using} effort={talk.effort} usingEffort={talk.usingEffort} onPick={(m, e) => { if (m) void api('PUT', `talks/${talk.id}/model`, { model: m }).then(() => (e === talk.effort ? undefined : think(e))).catch(fail); }} onEffort={(e) => void think(e).catch(fail)} />
        <AccountPick up agent={talk.agent} own={talk.account} helpers={talk.helpers} onHelpers={(helpers) => { void api('PUT', `talks/${talk.id}/helpers`, { helpers }).catch(fail); }} />
        <span className="push" />
        {busy && <Action run={stop}><Square aria-hidden="true" />หยุด <kbd>Esc</kbd></Action>}
        <button className="primary send" disabled={!text.trim()} aria-label="ส่ง"><ArrowUp aria-hidden="true" /></button>
      </div>
    </form>
  </>;
}
/** Says that the next move is the person's, and lets them say that there is none. */
function Left({ why, done }: { why: Needs; done: () => Promise<unknown> }) {
  return <div className="left"><b className="you">{NEEDS[why]}</b><Action className="quiet" run={done}>ไม่ต้องทำต่อแล้ว</Action></div>;
}
/** Enter sends, Shift+Enter starts a new line. A line that begins with a dash is a point in a list. */
export function Words({ value, onChange, onSend, label, placeholder, rows = 1 }: { value: string; onChange: (s: string) => void; onSend: () => void; label: string; placeholder: string; rows?: number }) {
  const box = useRef<HTMLTextAreaElement>(null);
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
  const press = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const t = e.currentTarget, [v, a, b] = [t.value, t.selectionStart, t.selectionEnd], bare = !e.metaKey && !e.ctrlKey && !e.altKey;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onSend(); return; }
    const done = e.key === 'Enter' ? apply(newLine(v, a, b)) : e.key === ' ' && bare ? apply(space(v, a, b)) : e.key === 'Backspace' && bare ? apply(back(v, a, b)) : e.key === 'Tab' && bare ? apply(level(v, a, b, e.shiftKey))
      : e.code === 'Digit8' && e.shiftKey && (e.metaKey || e.ctrlKey) && apply(toggle(v, a, b));
    if (done) e.preventDefault();
  };
  return <div className="words-box">
    <textarea ref={box} autoFocus rows={rows} value={value} aria-label={label} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} onKeyDown={press} />
    <button type="button" className="quiet" aria-label="ทำเป็นรายการ" title={`ทำเป็นรายการ (${/Mac/.test(navigator.platform) ? '⌘⇧8' : 'Ctrl+Shift+8'})`} onMouseDown={(e) => e.preventDefault()} onClick={() => { const t = box.current; if (t) apply(toggle(t.value, t.selectionStart, t.selectionEnd)); }}><List aria-hidden="true" /></button>
  </div>;
}

/** The one thing that needs the person, with everything needed to decide on it. */
function Decide({ p, talk, more, answer }: { p: Pending; talk: Talk; more: number; answer: (a: object) => Promise<unknown> }) {
  const who = cliName(talk.agent), rest = more > 0 && <em> และอีก {more} อย่างรออยู่</em>;
  const short = (s: string) => s.split(`${talk.folder}/`).join('');
  if (p.kind === 'question') return <Questions p={p} who={who} answer={answer} />;
  if (p.kind === 'plan') return (
    <section className="decide" aria-label="แผนรอคุณ">
      <h2>{who} เสนอแผน{rest}</h2>
      <div className="box"><Markdown text={p.detail} /></div>
      <div className="row"><Action className="primary" run={() => answer({ yes: true, mode: 'edit' })}>เริ่มทำ แก้ไฟล์ได้เลย</Action><Action run={() => answer({ yes: true, mode: 'auto' })}>เริ่มทำแบบ Auto</Action><Action run={() => answer({ yes: true, mode: 'ask' })}>เริ่มทำ แต่ถามก่อน</Action></div>
    </section>
  );
  const what = { command: 'ขอรันคำสั่ง', edit: `ขอแก้ ${short(p.title)}`, helper: `ขอส่งงานให้ ${cliName(p.title === 'claude' || p.title === 'codex' ? p.title : other(talk.agent))}`, tool: `ขอใช้ ${p.title}` }[p.kind];
  return (
    <section className="decide" aria-label="คำขอรอคุณ">
      <div><h2>{who} {what}{rest}</h2>{p.why && !p.title.endsWith(p.why) && <small>{p.why}</small>}</div>
      {p.kind === 'command' ? <pre className="box">{short(p.title)}</pre> : p.kind === 'edit' ? p.detail && <Diff text={p.detail} /> : p.detail && <pre className="box">{p.detail}</pre>}
      <div className="row">
        <Action className="primary" run={() => answer({ yes: true })}>อนุญาต</Action>
        {p.kind === 'edit' && talk.mode === 'ask' ? <Action run={() => answer({ yes: true, always: true, mode: 'edit' })}>อนุญาต และไม่ต้องถามเรื่องแก้ไฟล์อีก</Action> : p.always && <Action run={() => answer({ yes: true, always: true })}>อนุญาตตลอด session นี้</Action>}
        <Action run={() => answer({ yes: false })}>ไม่อนุญาต</Action>
        {p.always && p.kind !== 'edit' && <small>ตลอด session นี้ครอบคลุม {p.always}</small>}
      </div>
    </section>
  );
}
function Questions({ p, who, answer }: { p: Pending; who: string; answer: (a: object) => Promise<unknown> }) {
  const [picked, setPicked] = useState<Record<string, string[]>>({}), [typed, setTyped] = useState<Record<string, string>>({});
  const of = (id: string) => [...(picked[id] ?? []), ...(typed[id]?.trim() ? [typed[id]!.trim()] : [])];
  return (
    <section className="decide" aria-label="คำถามรอคุณ">
      <h2>{who} มีคำถาม</h2>
      {p.questions.map((q) => (
        <fieldset key={q.id} className="picks">
          <legend>{q.text}</legend>
          {q.options.map((o) => <label key={o.label}><input type={q.many ? 'checkbox' : 'radio'} name={q.id} checked={picked[q.id]?.includes(o.label) ?? false} onChange={(e) => { setPicked({ ...picked, [q.id]: q.many ? (e.target.checked ? [...(picked[q.id] ?? []), o.label] : (picked[q.id] ?? []).filter((x) => x !== o.label)) : [o.label] }); if (!q.many) setTyped({ ...typed, [q.id]: '' }); }} /><span>{o.label}{o.about && <small>{o.about}</small>}</span></label>)}
          <input type={q.secret ? 'password' : 'text'} autoComplete="off" aria-label={`คำตอบอื่นของ ${q.text}`} placeholder={q.options.length ? 'หรือพิมพ์คำตอบเอง' : 'พิมพ์คำตอบ'} value={typed[q.id] ?? ''} onChange={(e) => { setTyped({ ...typed, [q.id]: e.target.value }); if (!q.many) setPicked({ ...picked, [q.id]: [] }); }} />
        </fieldset>
      ))}
      <div className="row"><Action className="primary" disabled={p.questions.some((q) => !of(q.id).length)} run={() => answer({ yes: true, answers: Object.fromEntries(p.questions.map((q) => [q.id, of(q.id)])) })}>ส่งคำตอบ</Action></div>
    </section>
  );
}
