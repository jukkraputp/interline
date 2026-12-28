/** A session of someone else, as far as they show it. It runs on their computer, and they decide what gets to it. */
import { ArrowUp, Eye } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Friend, Item, Note, Shown } from './types.ts';
import { api, useApp } from './api.ts';
import { cliName, Linked } from './bits.tsx';
import { useDraft } from './draft.ts';
import { Foreign } from './Files.tsx';
import { outgoing, shown as points } from './list.ts';
import { Conversation, Words } from './Session.tsx';
import { tr } from './tr.ts';

/** Asks again as soon as there is an answer. The other side holds one back until something is new. */
function useTheirs(peer: string, id: string, on: boolean): { items: Item[] | null; words: string; error: string } {
  const [got, setGot] = useState<{ items: Item[] | null; words: string; error: string }>({ items: null, words: '', error: '' });
  useEffect(() => {
    if (!on) return;
    let live = true, seen = '';
    void (async () => {
      while (live) {
        try {
          const r = await api<{ seen: string; items?: Item[]; words?: string }>('GET', `peers/${peer}/${id}?seen=${seen}`);
          if (!live) return;
          seen = r.seen;
          if (r.items) setGot({ items: r.items, words: r.words ?? '', error: '' });
        } catch (e) { if (!live) return; setGot((g) => ({ ...g, error: (e as Error).message })); await new Promise((r) => setTimeout(r, 4000)); }
      }
    })();
    return () => { live = false; };
  }, [peer, id, on]);
  return got;
}

export function PeerPage({ at }: { at: string }) {
  const { state } = useApp(), [peer = '', ...rest] = at.split('.'), id = rest.join('.');
  const f = state.people.people.find((x) => x.id === peer), s = f?.sessions.find((x) => x.id === id);
  if (!f || !s) return <main className="page"><h1>{tr('This session is not shared with you', 'session นี้ไม่ได้แชร์กับคุณ')}</h1><p>{f && !f.online ? tr(`${f.name} is offline`, `${f.name} ออฟไลน์อยู่`) : tr('Its owner may have closed it, or stopped sharing it', 'เจ้าของอาจปิดไปแล้วหรือเลิกแชร์')}</p></main>;
  return <Theirs f={f} s={s} at={at} />;
}
function Theirs({ f, s, at }: { f: Friend; s: Shown; at: string }) {
  const { fail } = useApp(), reads = s.see === 'talk' || s.see === 'all', { items, words, error } = useTheirs(f.id, s.id, reads && f.online), [text, setText] = useDraft(at), [going, setGoing] = useState(false);
  const mine = f.mine.filter((n) => n.session === s.id), me = mine[0]?.name;
  // The owner's side says who a message is from. Here that is the reader.
  const all = reads ? items?.map((i) => (i.kind === 'user' && !i.detail ? { ...i, detail: f.name } : i.kind === 'user' && i.detail === me ? { ...i, detail: '' } : i)) ?? null : [];
  const left = mine.filter((n) => (n.stage === 'in' ? !reads || n.doing !== 'read' : n.stage === 'done' ? !reads : n.stage === 'waits' || Date.now() - n.at < 86_400_000));
  const busy = f.online && s.state === 'working', [tone, say] = !f.online ? ['stopped', tr('Offline', 'ออฟไลน์')] : busy ? ['running', tr('Working', 'กำลังทำ')] : s.state === 'waiting' ? ['queued', tr(`Waiting for ${f.name}`, `รอ ${f.name}`)] : ['stopped', tr('Idle', 'ว่าง')];
  const send = () => { const t = text.trim(); if (!t || going) return; setGoing(true); void api('POST', `peers/${f.id}/${s.id}`, { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`, text: outgoing(t) }).then(() => setText(''), fail).finally(() => setGoing(false)); };
  return <main className="session">
    <header className="head"><div className="what"><h1>{s.title || tr('Session', 'session')}</h1><small>{tr(`${cliName(s.agent)}, belongs to ${f.name}`, `${cliName(s.agent)} ของ ${f.name}`)}</small></div><span className={`status long s-${tone}`} role="status">{say}</span></header>
    <Foreign.Provider value={true}><Conversation agent={s.agent} account="" folder="" items={all} words={words} error={f.online ? error : ''} busy={busy} waits={false} trouble={null} mark={undefined} unread={left.map((n) => <Sent key={n.id} n={n} who={f.name} />)}
      quiet={!reads ? tr(`${f.name} shows only the name and state of this session`, `${f.name} ให้เห็นแค่ชื่อและสถานะของ session นี้`) : !f.online && !items ? tr(`${f.name} is offline`, `${f.name} ออฟไลน์อยู่`) : undefined}
      dock={!s.write ? <div className="outside"><Eye aria-hidden="true" /><p>{tr('You can read this session, and not write to it', 'คุณอ่าน session นี้ได้ แต่ส่งข้อความไม่ได้')}</p></div>
        : <form className="composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <Words bare agent={s.agent} account="" folder="" value={text} onChange={setText} onSend={send} label={tr('Message to the session', 'ข้อความถึง session')} placeholder={f.online ? tr(`Write to ${f.name}'s session`, `ส่งข้อความถึง session ของ ${f.name}`) : tr(`${f.name} is offline`, `${f.name} ออฟไลน์อยู่`)} />
          <div className="row"><small className="tools">{s.auto ? tr('Goes to the session by itself', 'เข้า session ทันที') : tr(`${f.name} lets each message in`, `${f.name} ต้องกดรับก่อนทุกข้อความ`)}</small><button className="primary send" disabled={!text.trim() || !f.online || going} aria-label={tr('Send', 'ส่ง')}><ArrowUp aria-hidden="true" /></button></div>
        </form>} /></Foreign.Provider>
  </main>;
}
/** What became of a message that is not in the conversation. */
function Sent({ n, who }: { n: Note; who: string }) {
  const say = n.stage === 'waits' ? tr(`Waiting for ${who} to let it in`, `รอ ${who} กดรับ`) : n.stage === 'no' ? tr(`${who} did not let it in`, `${who} ไม่รับ`) : n.stage === 'in' ? tr('Let in. The session reads it when it is free', 'รับแล้ว session จะอ่านเมื่อว่าง') : n.stage === 'done' ? tr('Done', 'เสร็จแล้ว') : tr('Did not work out', 'ไม่สำเร็จ');
  return <li className="mine"><i className="node" /><p className="said unread"><span className="sr">{tr('You: ', 'คุณ: ')}</span><Linked text={points(n.text)} /></p><p className="fate" role="status"><small className={n.stage === 'no' || n.stage === 'lost' ? 'bad' : ''}>{say}{(n.stage === 'no' || n.stage === 'lost') && n.answer && `: ${n.answer}`}</small></p></li>;
}
