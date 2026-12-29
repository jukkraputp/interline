/** Other people: who they are, what each may see of a session here, and what they wrote. */
import { Check, ChevronDown, Copy, Plus, Share2, UserPlus, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import type { Friend, Grant, Note, Out, People, Rights, Team } from './types.ts';
import { api, useApp } from './api.ts';
import { Action, Field, Linked, Popover, ago } from './bits.tsx';
import { clock } from './turn.ts';
import { qty, tr } from './tr.ts';

export const USUAL: Rights = { see: 'talk', write: true, receive: 'ask', guard: 'ask', perHour: 20, until: null };
const SEES: [Rights['see'], string][] = [['status', tr('Its name and state', 'ชื่อและสถานะ')], ['talk', tr('The conversation', 'บทสนทนา')], ['all', tr('Also what the steps did', 'รวมผลของแต่ละขั้น')]];
const GUARDS: [Rights['guard'], string][] = [['ask', tr('Ask first', 'ถามก่อนทุกครั้ง')], ['plan', tr('Plan only', 'วางแผนอย่างเดียว')], ['own', tr('The session\'s own mode', 'ตามโหมดของ session')]];
const HOUR = 3_600_000;
const ENDS: [string, number | null][] = [[tr('No end', 'ไม่มีกำหนด'), null], [tr('For an hour', '1 ชั่วโมง'), HOUR], [tr('For a day', '1 วัน'), 24 * HOUR], [tr('For a week', '7 วัน'), 168 * HOUR]];
/** The first groups of an id, to compare with what the other person sees on theirs. */
const mark = (id: string) => id.slice(0, 16).replace(/(.{4})(?=.)/g, '$1 ');
const inShort = (r: Rights): string => [r.see === 'no' ? tr('Sees nothing', 'ไม่เห็น') : tr(`Sees ${r.see === 'status' ? 'name and state' : r.see === 'talk' ? 'the conversation' : 'everything'}`, `เห็น${r.see === 'status' ? 'ชื่อและสถานะ' : r.see === 'talk' ? 'บทสนทนา' : 'ทั้งหมด'}`),
  r.see === 'no' ? '' : !r.write ? tr('cannot write', 'ส่งข้อความไม่ได้') : r.receive === 'auto' ? tr('messages go in by themselves', 'ข้อความเข้าเอง') : tr('you let messages in', 'คุณกดรับข้อความ'), r.until ? tr(`until ${clock(r.until)}`, `ถึง ${clock(r.until)}`) : ''].filter(Boolean).join(', ');

/** What someone may do. `out` says that the session does not run in Interline, which then cannot hold it back. */
function RightsEdit({ value: r, onChange, out, lasts }: { value: Rights; onChange: (r: Rights) => void; out?: boolean; /** A limit in time makes sense only for one session. */ lasts?: boolean }) {
  const set = (x: Partial<Rights>) => onChange({ ...r, ...x }), auto = r.receive === 'auto';
  return <div className="rights">
    <Field label={tr('Sees', 'เห็นอะไร')}><select value={r.see} onChange={(e) => set({ see: e.target.value as Rights['see'] })}>{SEES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}{lasts && <option value="no">{tr('Nothing', 'ไม่ให้เห็น')}</option>}</select></Field>
    {r.see !== 'no' && <>
      <label className="check"><input type="checkbox" checked={r.write} onChange={(e) => set({ write: e.target.checked })} /><span>{tr('Can send messages', 'ส่งข้อความได้')}</span></label>
      {r.write && <Field label={tr('A message', 'ข้อความที่ส่งมา')} hint={auto ? tr('Nobody reads it first, and it uses your quota. Letting others use your account may be against the terms of the AI company', 'ไม่มีใครอ่านก่อน และใช้โควตาของคุณ การให้คนอื่นใช้บัญชีของคุณอาจผิดเงื่อนไขของบริษัท AI') : undefined}><select value={r.receive} onChange={(e) => set({ receive: e.target.value as Rights['receive'] })}><option value="ask">{tr('Waits until I let it in', 'รอฉันกดรับ')}</option><option value="auto">{tr('Goes in by itself', 'เข้าเองทันที')}</option></select></Field>}
      {r.write && auto && <Field label={tr('Then the session may', 'แล้ว session ทำได้แค่ไหน')} hint={out && r.guard !== 'own' ? tr('This session does not run in Interline, which cannot hold it back. So its messages still wait for you', 'session นี้ไม่ได้รันใน Interline จึงจำกัดไม่ได้ ข้อความจะยังรอคุณกดรับ') : undefined}><select value={r.guard} onChange={(e) => set({ guard: e.target.value as Rights['guard'] })}>{GUARDS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>}
      {r.write && <Field label={tr('Messages an hour', 'ข้อความต่อชั่วโมง')}><select value={r.perHour} onChange={(e) => set({ perHour: Number(e.target.value) })}>{[...new Set([5, 20, 60, 0, r.perHour])].map((n) => <option key={n} value={n}>{n || tr('No limit', 'ไม่จำกัด')}</option>)}</select></Field>}
      {lasts && <Field label={tr('Lasts', 'ระยะเวลา')}><select value={r.until === null ? '' : 'at'} onChange={(e) => { const [, ms] = ENDS[Number(e.target.value)] ?? ENDS[0]!; set({ until: ms === null ? null : Date.now() + ms }); }}>{r.until !== null && <option value="at">{tr(`Until ${clock(r.until)}`, `ถึง ${clock(r.until)}`)}</option>}{ENDS.map(([t, ms], i) => <option key={t} value={ms === null ? '' : i}>{t}</option>)}</select></Field>}
    </>}
  </div>;
}

/** Who else sees this session. */
export function Share({ id, native, out }: { id: string; /** Its id in its own CLI. */ native?: string | null; out?: boolean }) {
  const { state: { people: p, discord: d }, fail } = useApp(), [open, setOpen] = useState(''), there = d.threads[id], place = d.places.find((x) => x.id === d.channel);
  const key = p.shares[id] || !native || !p.shares[native] ? id : native, with_ = p.shares[key] ?? [];
  const put = (all: Grant[]) => api('PUT', `shares/${key}`, { with: all }).catch(fail);
  const team = (to: string) => p.teams.find((t) => `t:${t.id}` === to), name = (to: string) => team(to)?.name ?? p.people.find((f) => `p:${f.id}` === to)?.name ?? tr('Someone', 'ใครบางคน');
  const rest = everyone(p).filter(([to]) => !with_.some((g) => g.to === to));
  const many = with_.length + (there ? 1 : 0);
  if (!p.on && !d.channel) return null;
  return <Popover label={tr('Share', 'แชร์')} title={tr('Share with people', 'แชร์ให้คนอื่น')} end button={<><Share2 aria-hidden="true" /><span className={many ? 'count' : 'button-text'}>{many ? <><span className="button-text">{tr('Shared ', 'แชร์ ')}</span>{many}</> : tr('Share', 'แชร์')}</span></>}>{() => <>
    {d.channel && <section>
      <h3>Discord</h3>
      {there ? <><small>{tr(`In a thread of #${place?.name ?? 'Discord'}. Everyone in the channel can read it`, `อยู่ใน thread ของ #${place?.name ?? 'Discord'} ทุกคนใน channel อ่านได้`)}</small><div className="row"><a className="button" href={there} target="_blank" rel="noreferrer">{tr('Open in Discord', 'เปิดใน Discord')}</a><Action className="quiet" run={() => api('DELETE', `discord/threads/${id}`, {}).catch(fail)}>{tr('Take out', 'เลิกแสดง')}</Action></div></>
        : <><small>{tr('Everyone in the channel will read the conversation from its last answer on', 'ทุกคนใน channel จะอ่านบทสนทนาได้ เริ่มจากคำตอบล่าสุด')}</small><Action run={() => api('PUT', `discord/threads/${id}`, {}).catch(fail)}>{tr(`Show in #${place?.name ?? 'Discord'}`, `ส่งเข้า #${place?.name ?? 'Discord'}`)}</Action></>}
    </section>}
    {p.on && <><section className="seen-by">
      <h3>{tr('Who sees this session', 'ใครเห็น session นี้')}</h3>
      {!with_.length && <small>{tr('Only you', 'เฉพาะคุณ')}</small>}
      <ul>{with_.map((g) => <li key={g.to}>
        <div className="row grow"><button type="button" className="quiet item" aria-expanded={open === g.to} onClick={() => setOpen(open === g.to ? '' : g.to)}><span><b>{name(g.to)}</b>{team(g.to) && <> <small>{tr('team', 'ทีม')}</small></>}<small>{inShort(g.rights)}</small></span></button><button type="button" className="quiet" aria-label={tr(`Stop sharing with ${name(g.to)}`, `เลิกแชร์กับ ${name(g.to)}`)} title={tr('Stop sharing', 'เลิกแชร์')} onClick={() => void put(with_.filter((x) => x.to !== g.to))}><X aria-hidden="true" /></button></div>
        {open === g.to && <RightsEdit lasts out={!!out} value={g.rights} onChange={(rights) => void put(with_.map((x) => (x.to === g.to ? { ...x, rights } : x)))} />}
      </li>)}</ul>
    </section>
    <section>
      {rest.length ? <><h3>{tr('Share with', 'แชร์เพิ่ม')}</h3>{rest.map(([to, t, rights]) => <button key={to} type="button" className="quiet item" onClick={() => { setOpen(to); void put([...with_, { to, rights, known: [] }]); }}><Plus aria-hidden="true" /><span>{t}{to.startsWith('t:') && <> <small>{tr('team', 'ทีม')}</small></>}</span></button>)}</> : !with_.length && <small>{tr('Nobody to share with yet. ', 'ยังไม่มีใครให้แชร์ ')}<a href="#/people">{tr('Add people', 'เพิ่มคน')}</a></small>}
    </section></>}
  </>}</Popover>;
}

/** What others wrote to this session, for its owner to let in or not. */
export function Incoming({ ids }: { ids: (string | null)[] }) {
  const { state, fail } = useApp(), all = state.people.inbox.filter((n) => ids.includes(n.session)), n = all[0];
  if (!n) return null;
  const say = (body: object) => api('POST', `inbox/${n.id}`, body).catch(fail);
  return <Knocking key={n.id} n={n} more={all.length - 1} say={say} />;
}
function Knocking({ n, more, say }: { n: Note; more: number; say: (body: object) => Promise<unknown> }) {
  const [no, setNo] = useState<string | null>(null);
  return <section className="decide" aria-label={tr(`Message from ${n.name}`, `ข้อความจาก ${n.name}`)}>
    <h2>{n.agent ? tr(`${n.name}'s ${n.agent} wrote to this session`, `${n.agent} ของ ${n.name} ส่งข้อความถึง session นี้`) : tr(`${n.name} wrote to this session`, `${n.name} ส่งข้อความถึง session นี้`)}{more > 0 && <em>{tr(`, ${more} more waiting`, ` และอีก ${more} ข้อความรออยู่`)}</em>}</h2>
    <div className="box pre"><Linked text={n.text} /></div>
    <small>{ago(n.at)}{tr('. The session gets it as a request from another person, and the answer goes back to them', ' session จะเห็นว่าเป็นคำขอจากคนอื่น แล้วส่งคำตอบกลับไปให้เขา')}</small>
    {no !== null ? <form className="row grow" onSubmit={(e) => { e.preventDefault(); void say({ yes: false, note: no }); }}><input autoFocus aria-label={tr('Why not', 'เหตุผล')} placeholder={tr('Why not, if you want to say', 'เหตุผล ถ้าอยากบอก')} value={no} maxLength={500} onChange={(e) => setNo(e.target.value)} /><button className="danger">{tr('Do not let in', 'ไม่รับ')}</button><button type="button" className="quiet" onClick={() => setNo(null)}>{tr('Back', 'กลับ')}</button></form>
      : <div className="row"><Action className="primary" run={() => say({ yes: true })}>{tr('Let in', 'รับ')}</Action><Action run={() => say({ yes: true, always: true })}>{tr(`Always from ${n.name}`, `รับจาก ${n.name} ทุกครั้ง`)}</Action><button type="button" onClick={() => setNo('')}>{tr('Do not let in', 'ไม่รับ')}</button></div>}
  </section>;
}

/** What an agent here wants to say to a session of someone else. Nothing leaves before the person has seen it, unless they said so. */
export function Outgoing({ ids }: { ids: (string | null)[] | null }) {
  const { state } = useApp(), known = [...state.talks.flatMap((t) => [t.id, t.native]), ...state.sessions.map((s) => s.id)];
  const all = state.people.outbox.filter((o) => (ids ? ids.includes(o.by) : !known.includes(o.by)));
  return all[0] ? <Leaving key={all[0].id} o={all[0]} more={all.length - 1} /> : null;
}
function Leaving({ o, more }: { o: Out; more: number }) {
  const { fail } = useApp(), say = (body: object) => api('POST', `outbox/${o.id}`, body).catch(fail);
  return <section className="decide" aria-label={tr(`Message to ${o.name}`, `ข้อความถึง ${o.name}`)}>
    <h2>{tr(`${o.agent} wants to write to ${o.name}`, `${o.agent} ขอส่งข้อความถึง ${o.name}`)}{more > 0 && <em>{tr(`, ${more} more waiting`, ` และอีก ${more} ข้อความรออยู่`)}</em>}</h2>
    <div className="box pre"><Linked text={o.text} /></div>
    <small>{tr(`Goes to the session "${o.title}" at their computer`, `ส่งถึง session "${o.title}" ที่เครื่องของเขา`)}{o.shown && tr('. This session is in a Discord channel, so the answer can be read there', ' session นี้อยู่ใน Discord คำตอบจะอ่านได้ใน channel นั้น')}</small>
    <div className="row"><Action className="primary" run={() => say({ yes: true })}>{tr('Send', 'ส่ง')}</Action><Action run={() => say({ yes: true, always: true })}>{tr(`Always to ${o.name}`, `ส่งถึง ${o.name} ได้ทุกครั้ง`)}</Action><Action run={() => say({ yes: false })}>{tr('Do not send', 'ไม่ส่ง')}</Action></div>
  </section>;
}

/** Everyone that a session can be shared with, and what each may do to begin with. */
const everyone = (p: People): [string, string, Rights][] => [
  // What another person put in their team is a start, but never lets anyone in unseen.
  ...p.teams.map((t): [string, string, Rights] => [`t:${t.id}`, t.name, { ...t.rights, until: null, receive: t.mine ? t.rights.receive : 'ask' }]),
  ...p.people.filter((f) => f.joining === null).map((f): [string, string, Rights] => [`p:${f.id}`, f.name, USUAL]),
];
export const grantsTo = (p: People, to: string[]): Grant[] => everyone(p).filter(([k]) => to.includes(k)).map(([k, , rights]) => ({ to: k, rights, known: [] }));
/** Stands for the channel of Discord among those a session is shown to. */
export const CHANNEL = 'discord';
/** Who sees a session from its first word on. */
export function ShareFirst({ to, onPick, up }: { to: string[]; onPick: (to: string[]) => void; up: boolean }) {
  const { people: p, discord: d } = useApp().state, all = p.on ? everyone(p) : [], on = all.filter(([k]) => to.includes(k)), place = d.places.find((x) => x.id === d.channel)?.name ?? 'Discord', there = !!d.channel && to.includes(CHANNEL);
  if (!d.channel && !all.length) return null;
  const part = (teams: boolean) => { const list = all.filter(([k]) => k.startsWith('t:') === teams); return !!list.length && <section className="accts"><h3>{teams ? tr('Teams', 'ทีม') : tr('People', 'คน')}</h3>{list.map(([k, name, r]) => <label key={k} className="acct pick to"><input type="checkbox" checked={to.includes(k)} onChange={() => onPick(to.includes(k) ? to.filter((x) => x !== k) : [...to, k])} /><span>{name}<small>{inShort(r)}</small></span></label>)}</section>; };
  return <Popover label={tr('Share with', 'แชร์ให้')} title={tr('Who sees this session', 'ใครเห็น session นี้')} up={up} button={<><Share2 aria-hidden="true" /><span className="sr">{tr('Share with: ', 'แชร์ให้: ')}</span><span>{on.length || there ? [...on.map(([, name]) => name), ...(there ? [`#${place}`] : [])].join(', ') : tr('Only you', 'เฉพาะคุณ')}</span><ChevronDown aria-hidden="true" className="chev" /></>}>{() => <>
    {part(true)}{part(false)}
    {d.channel && <section className="accts"><h3>Discord</h3><label className="acct pick to"><input type="checkbox" checked={there} onChange={() => onPick(there ? to.filter((x) => x !== CHANNEL) : [...to, CHANNEL])} /><span>#{place}<small>{tr('Everyone in the channel reads it, and you let in what they write', 'ทุกคนใน channel อ่านได้ คุณกดรับข้อความ')}</small></span></label></section>}
    <section><small>{tr('None picked means only you. Once it has started, Share at the top changes what each may do', 'ถ้าไม่เลือกจะเห็นเฉพาะคุณ เริ่มแล้วปรับสิทธิ์ละเอียดได้ที่ปุ่มแชร์ด้านบน')}</small></section>
  </>}</Popover>;
}

function CopyCode({ code }: { code: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 2000); return () => clearTimeout(t); }, [done]);
  return <div className="code-box"><code className="pick-all">{code}</code><button type="button" onClick={() => void navigator.clipboard.writeText(code).then(() => setDone(true), () => {})}>{done ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{done ? tr('Copied', 'คัดลอกแล้ว') : tr('Copy', 'คัดลอก')}</button></div>;
}
/** Makes an invitation, for one person and one use. */
function Invite({ team, children }: { team?: string; children: ReactNode }) {
  const { fail } = useApp(), [code, setCode] = useState('');
  return <>{!code ? <Action run={() => api<{ code: string }>('POST', 'people/invite', { team: team ?? null }).then((r) => setCode(r.code), fail)}><UserPlus aria-hidden="true" />{children}</Action>
    : <div className="other"><p>{tr('Send this to one person in a private message. It works once, for 3 days, and you still confirm who used it', 'ส่งรหัสนี้ให้คนเดียวทางข้อความส่วนตัว ใช้ได้ครั้งเดียวภายใน 3 วัน แล้วคุณยังต้องยืนยันคนที่ใช้')}</p><CopyCode code={code} /><button type="button" className="quiet" onClick={() => setCode('')}>{tr('Done', 'เรียบร้อย')}</button></div>}</>;
}
function Join() {
  const { fail, toast } = useApp(), [code, setCode] = useState('');
  return <form className="row bottom" onSubmit={(e) => { e.preventDefault(); void api<{ name: string }>('POST', 'people/join', { code }).then((r) => { setCode(''); toast(tr(`Asked ${r.name}. They have to let you in`, `ขอไปที่ ${r.name} แล้ว รอเขากดยืนยัน`)); }, fail); }}>
    <Field label={tr('Invitation from someone', 'รหัสเชิญจากคนอื่น')}><input className="mono" value={code} spellCheck={false} autoComplete="off" placeholder="interline-" onChange={(e) => setCode(e.target.value)} /></Field><button disabled={!code.trim()}>{tr('Join', 'เข้าร่วม')}</button></form>;
}
/** Something that cannot be taken back is pressed twice. */
function Sure({ say, sure, run }: { say: string; sure: string; run: () => Promise<unknown> }) {
  const [on, setOn] = useState(false);
  return on ? <span className="row"><Action className="danger" run={run}>{sure}</Action><button type="button" className="quiet" onClick={() => setOn(false)}>{tr('Cancel', 'ยกเลิก')}</button></span> : <button type="button" className="quiet" onClick={() => setOn(true)}>{say}</button>;
}

export function PeoplePage() {
  const { state: { people: p }, fail } = useApp(), [name, setName] = useState(p.name), friends = p.people.filter((f) => f.friend || f.joining !== null);
  useEffect(() => setName(p.name), [p.name]);
  const me = (on: boolean) => api('PUT', 'people/me', { on, name }).catch(fail);
  return <main className="page">
    <h1>{tr('People and teams', 'ผู้คนและทีม')}</h1>
    <section className="entry">
      <div><h2>{tr('Work with others', 'ทำงานร่วมกับคนอื่น')}</h2><p className="muted">{tr('People you add see only the sessions you share, and can write to them. The two computers talk directly and encrypted, so both have to be on with Interline open. People you add can see your IP address', 'คนที่คุณเพิ่มจะเห็นเฉพาะ session ที่คุณแชร์ และส่งข้อความถึง session นั้นได้ สองเครื่องคุยกันโดยตรงแบบเข้ารหัส จึงต้องเปิดเครื่องและเปิด Interline อยู่ทั้งคู่ คนที่คุณเพิ่มจะเห็น IP ของคุณ')}</p></div>
      <form className="row bottom" onSubmit={(e) => { e.preventDefault(); void me(true); }}><Field label={tr('Your name, as others see it', 'ชื่อที่คนอื่นเห็น')}><input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} /></Field>{!p.on ? <button className="primary" disabled={!name.trim()}>{tr('Turn on', 'เปิดใช้')}</button> : name.trim() !== p.name && name.trim() ? <button>{tr('Save', 'บันทึก')}</button> : null}</form>
      {p.on && <div className="row grow"><p role="status">{p.error ? <span className="bad">{p.error}</span> : p.ready ? <><span className="status s-done">{tr('On', 'เปิดอยู่')}</span> <small>{tr('Your code ', 'รหัสเครื่องคุณ ')}<code>{mark(p.id ?? '')}</code></small></> : tr('Turning on', 'กำลังเปิด')}</p><Action className="quiet" run={() => me(false)}>{tr('Turn off', 'ปิดใช้')}</Action></div>}
    </section>
    {p.on && <>
      <Outgoing ids={null} />
      {p.knocks.length > 0 && <section className="entry"><h2 className="you">{tr('Wants to join', 'ขอเข้าร่วม')}</h2><ul className="folk">{p.knocks.map((k) => <li key={k.id} className="row grow"><div className="what"><b>{k.name}</b><small>{k.team ? tr(`For the team ${p.teams.find((t) => t.id === k.team)?.name ?? ''}. `, `เข้าทีม ${p.teams.find((t) => t.id === k.team)?.name ?? ''} `) : ''}{tr('Their code is ', 'รหัสเครื่อง ')}<code>{mark(k.id)}</code>{tr('. Ask them whether theirs is the same', ' ถามเขาว่าตรงกันไหม')}</small></div><Action className="primary" run={() => api('POST', `people/knocks/${k.id}`, { yes: true }).catch(fail)}>{tr('Let in', 'รับเข้า')}</Action><Action run={() => api('POST', `people/knocks/${k.id}`, { yes: false }).catch(fail)}>{tr('No', 'ไม่รับ')}</Action></li>)}</ul></section>}
      {p.people.some((f) => f.offers.length > 0) && <section className="entry"><h2 className="you">{tr('Asks you into a team', 'ชวนคุณเข้าทีม')}</h2><ul className="folk">{p.people.flatMap((f) => f.offers.map((o) => <li key={`${f.id}.${o.id}`} className="row grow"><div className="what"><b>{o.name}</b><small>{tr(`From ${f.name}, ${qtyOf(o.people)} in it now. All of them will see your name and IP address. You still choose which sessions they see`, `จาก ${f.name} ตอนนี้มี ${qtyOf(o.people)} ทุกคนในทีมจะเห็นชื่อและ IP ของคุณ ส่วน session คุณยังเลือกเองว่าจะแชร์อันไหน`)}</small></div><Action className="primary" run={() => api('POST', `people/${f.id}/offers/${o.id}`, { yes: true }).catch(fail)}>{tr('Join', 'เข้าทีม')}</Action><Action run={() => api('POST', `people/${f.id}/offers/${o.id}`, { yes: false }).catch(fail)}>{tr('No', 'ไม่เข้า')}</Action></li>))}</ul></section>}
      <section className="entry">
        <div><h2>{tr('People', 'คน')}</h2><p className="muted">{tr('To show someone a session, open it and press Share', 'ถ้าจะให้ใครเห็น session ให้เปิด session นั้นแล้วกดแชร์')}</p></div>
        {friends.length > 0 && <ul className="folk">{friends.map((f) => <Person key={f.id} f={f} />)}</ul>}
        <div className="row"><Invite>{tr('Invite someone', 'เชิญคน')}</Invite></div>
        <Join />
      </section>
      <section className="entry">
        <div><h2>{tr('Teams', 'ทีม')}</h2><p className="muted">{tr('A team has rights of its own, which sharing with it starts from. The owner of each session can still change them, and only the owner\'s count', 'ทีมมีสิทธิ์ตั้งต้นของตัวเอง ใช้ทุกครั้งที่แชร์ให้ทีม เจ้าของ session แต่ละคนยังปรับได้ และใช้ค่าของเจ้าของเสมอ')}</p></div>
        {p.teams.map((t) => <TeamCard key={t.id} t={t} p={p} />)}
        <NewTeam />
      </section>
    </>}
  </main>;
}
function Person({ f }: { f: Friend }) {
  const { state: { people: { agents } }, fail } = useApp(), [name, setName] = useState<string | null>(null);
  return <li className="row grow">
    {name !== null ? <form className="row grow" onSubmit={(e) => { e.preventDefault(); void api('PUT', `people/${f.id}`, { name }).then(() => setName(null), fail); }}><input autoFocus aria-label={tr('Name', 'ชื่อ')} value={name} maxLength={40} onChange={(e) => setName(e.target.value)} /><button>{tr('Save', 'บันทึก')}</button></form>
      : <div className="what"><b>{f.name}</b><small>{f.online ? <span className="status s-done">{tr('Online', 'ออนไลน์')}</span> : f.why || tr('Offline', 'ออฟไลน์')}{f.online && f.sessions.length > 0 && tr(`, shows you ${qty(f.sessions.length, 'session')}`, ` แชร์ให้คุณ ${f.sessions.length} session`)}</small></div>}
    {name === null && <>{f.joining === null && agents.some((a) => a === f.id || a === `d:${f.id}`) && <Action className="quiet" title={tr('Agents write to them without asking you', 'agent ส่งข้อความถึงเขาได้โดยไม่ถามคุณ')} run={() => api('PUT', `people/${f.id}/agents`, { on: false }).catch(fail)}>{tr('Ask me before agents write', 'ให้ agent ถามก่อนส่ง')}</Action>}{!f.online && <Action className="quiet" run={() => api('POST', 'people/retry', {}).catch(fail)}>{tr('Try again', 'ลองใหม่')}</Action>}<button type="button" className="quiet" onClick={() => setName(f.name)}>{tr('Rename', 'เปลี่ยนชื่อ')}</button><Sure say={tr('Remove', 'เอาออก')} sure={tr(`Remove ${f.name}`, `เอา ${f.name} ออก`)} run={() => api('DELETE', `people/${f.id}`).catch(fail)} /></>}
  </li>;
}
function TeamCard({ t, p }: { t: Team; p: People }) {
  const { fail } = useApp(), [name, setName] = useState(t.name), head = p.people.find((f) => f.id === t.admin)?.name;
  const put = (rights: Rights, called = t.name) => api('PUT', `teams/${t.id}`, { name: called, rights }).catch(fail);
  const others = p.people.filter((f) => f.joining === null && !t.members.some((m) => m.id === f.id) && !t.asked.includes(f.id)), asked = t.asked.map((id) => p.people.find((f) => f.id === id)).filter((f) => !!f);
  return <details className="team"><summary><b>{t.name}</b> <small>{qtyOf(t.members.length)}{!t.mine && head && tr(`, run by ${head}`, ` ดูแลโดย ${head}`)}</small></summary><div className="shown">
    <ul className="folk">{t.members.map((m) => { const f = p.people.find((x) => x.id === m.id); return <li key={m.id} className="row grow"><div className="what"><b>{m.id === p.id ? tr(`${p.name} (you)`, `${p.name} (คุณ)`) : m.name}</b>{f && <small>{f.online ? <span className="status s-done">{tr('Online', 'ออนไลน์')}</span> : tr('Offline', 'ออฟไลน์')}</small>}</div>{t.mine && m.id !== p.id && <Sure say={tr('Remove', 'เอาออก')} sure={tr(`Remove ${m.name}`, `เอา ${m.name} ออก`)} run={() => api('DELETE', `teams/${t.id}/members/${m.id}`).catch(fail)} />}</li>; })}
      {asked.map((f) => <li key={f.id} className="row grow"><div className="what"><b>{f.name}</b><small>{f.online ? tr('Asked to join, no answer yet', 'ชวนแล้ว รอเขาตอบ') : tr('Asked to join. They see it once they are online', 'ชวนแล้ว เขาจะเห็นเมื่อออนไลน์')}</small></div><Action run={() => api('DELETE', `teams/${t.id}/members/${f.id}`).catch(fail)}>{tr('Take back', 'ยกเลิกคำชวน')}</Action></li>)}</ul>
    {t.mine ? <>
      {others.length > 0 && <><h3>{tr('People you know', 'คนที่คุณรู้จักแล้ว')}</h3><ul className="folk">{others.map((f) => <li key={f.id} className="row grow"><div className="what"><b>{f.name}</b><small>{f.online ? <span className="status s-done">{tr('Online', 'ออนไลน์')}</span> : tr('Offline', 'ออฟไลน์')}</small></div><Action run={() => api('POST', `teams/${t.id}/members/${f.id}`, {}).catch(fail)}><UserPlus aria-hidden="true" />{tr('Ask to join', 'ชวนเข้าทีม')}</Action></li>)}</ul></>}
      <div className="row"><Invite team={t.id}>{tr('Invite someone new', 'เชิญคนใหม่')}</Invite></div>
      <h3>{tr('Rights to start from', 'สิทธิ์ตั้งต้นของทีม')}</h3>
      <RightsEdit value={t.rights} onChange={(r) => void put(r)} />
      <small>{tr('Sessions that are shared already stay as they are', 'session ที่แชร์ไปแล้วไม่เปลี่ยนตาม')}</small>
      <form className="row bottom" onSubmit={(e) => { e.preventDefault(); void put(t.rights, name); }}><Field label={tr('Name of the team', 'ชื่อทีม')}><input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} /></Field><button disabled={!name.trim() || name.trim() === t.name}>{tr('Save', 'บันทึก')}</button></form>
    </> : <p className="muted">{tr('Rights to start from: ', 'สิทธิ์ตั้งต้น: ')}{inShort(t.rights)}</p>}
    <Sure say={t.mine ? tr('End this team', 'ยุบทีม') : tr('Leave this team', 'ออกจากทีม')} sure={t.mine ? tr('End it for everyone', 'ยุบทีมสำหรับทุกคน') : tr('Leave', 'ออก')} run={() => api('DELETE', `teams/${t.id}`).catch(fail)} />
  </div></details>;
}
const qtyOf = (n: number) => tr(qty(n, 'person', 'people'), `${n} คน`);
function NewTeam() {
  const { fail } = useApp(), [name, setName] = useState('');
  return <form className="row bottom" onSubmit={(e) => { e.preventDefault(); void api('POST', 'teams', { name, rights: USUAL }).then(() => setName(''), fail); }}><Field label={tr('New team', 'ทีมใหม่')}><input value={name} maxLength={40} placeholder={tr('Name', 'ชื่อ')} onChange={(e) => setName(e.target.value)} /></Field><button disabled={!name.trim()}><Plus aria-hidden="true" />{tr('Make team', 'สร้างทีม')}</button></form>;
}

/** The sessions that others show here, by who they belong to. */
export function Theirs({ current }: { current: string }) {
  const { people } = useApp().state;
  return <>{people.people.filter((f) => f.sessions.length > 0).map((f) => <section key={f.id} aria-label={f.name}><h2>{f.name}{!f.online && tr(', offline', ' ออฟไลน์')}</h2><ul>{f.sessions.map((s) => { const at = `${f.id}.${s.id}`, live = s.state === 'working'; return <li key={s.id}><a href={`#/p/${at}`} aria-current={current === at ? 'page' : undefined} title={s.title}><i className={`bead c-${s.agent}${live && f.online ? ' live' : ''}`} /><span><b>{s.title || tr('Session', 'session')}</b>{f.online && s.state !== 'idle' && <small>{live ? tr('Working', 'กำลังทำ') : tr(`Waiting for ${f.name}`, `รอ ${f.name}`)}</small>}</span></a></li>; })}</ul></section>)}</>;
}
/** Someone stands at the door. */
export function AtDoor() {
  const { state } = useApp(), { knocks, outbox } = state.people, known = [...state.talks.flatMap((t) => [t.id, t.native]), ...state.sessions.map((s) => s.id)], lost = outbox.find((o) => !known.includes(o.by));
  if (lost) return <a className="newer you" href="#/people"><Share2 aria-hidden="true" />{tr(`${lost.agent} wants to write to ${lost.name}`, `${lost.agent} ขอส่งข้อความถึง ${lost.name}`)}</a>;
  const offers = state.people.people.flatMap((f) => f.offers.map((o) => ({ from: f.name, to: o.name })));
  if (!knocks.length && offers.length) return <a className="newer you" href="#/people"><UserPlus aria-hidden="true" />{tr(`${offers[0]!.from} asks you into ${offers[0]!.to}`, `${offers[0]!.from} ชวนคุณเข้า ${offers[0]!.to}`)}</a>;
  return knocks.length ? <a className="newer you" href="#/people"><UserPlus aria-hidden="true" />{knocks.length > 1 ? tr(`${knocks.length} people want to join`, `มี ${knocks.length} คนขอเข้าร่วม`) : tr(`${knocks[0]!.name} wants to join`, `${knocks[0]!.name} ขอเข้าร่วม`)}</a> : null;
}
