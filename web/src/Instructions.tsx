import { useEffect, useState } from 'react';
import type { Place } from './types.ts';
import { api, useApp } from './api.ts';
import { Action } from './bits.tsx';
import { tr } from './tr.ts';

const SAY: Record<Place['state'], [string, string]> = { same: ['done', tr('Same as this text', 'ตรงกับข้อความนี้')], old: ['waiting', tr('Has an older text', 'ยังเป็นข้อความเก่า')], none: ['stopped', tr('Not there yet', 'ยังไม่ได้ใส่')], broken: ['failed', tr('The marks in the file do not pair up', 'เครื่องหมายในไฟล์ไม่ครบคู่')] };

/** What every session is told about Interline, in each account's own CLAUDE.md or AGENTS.md. */
export function Instructions() {
  const { state, fail, toast } = useApp();
  const [saved, setSaved] = useState<string | null>(null);
  const [source, setSource] = useState('');
  const [places, setPlaces] = useState<Place[]>([]);
  useEffect(() => { api<{ source: string; places: Place[] }>('GET', 'instructions').then((r) => { setSaved(r.source); setSource(r.source); setPlaces(r.places); }, fail); }, [fail]);
  const short = (p: string) => (p.startsWith(`${state.userHome}/`) ? `~${p.slice(state.userHome.length)}` : p);
  const apply = (accounts: string[], on: boolean) => api<{ places: Place[] }>('POST', 'instructions/apply', { accounts, on }).then((r) => { setPlaces(r.places); toast(on ? tr('Shared instructions updated. Sessions opened from now on see them', 'อัปเดตคำสั่งกลางแล้ว session ที่เปิดใหม่จะเห็น') : tr('Removed', 'เอาออกแล้ว')); });
  const all = async () => {
    try {
      if (source !== saved) { await api('PUT', 'instructions', { source }); setSaved(source); }
      await apply(places.map((p) => p.account), true);
    } catch (e) { fail(e); }
  };
  if (saved === null) return <main className="page"><p className="empty">{tr('Opening', 'กำลังเปิด')}</p></main>;
  const fresh = source === saved && places.every((p) => p.state === 'same');
  return (
    <main className="page">
      <header className="runhead"><h1>{tr('Shared instructions', 'คำสั่งกลาง')}</h1><Action className="primary" disabled={fresh || !source.trim()} run={all}>{fresh ? tr('Every account is up to date', 'ทุกบัญชีตรงกันแล้ว') : source !== saved ? tr('Save and update every account', 'บันทึกและอัปเดตทุกบัญชี') : tr('Update every account', 'อัปเดตทุกบัญชี')}</Action></header>
      <p className="muted">{tr('Tells every session when to call Interline. It is written into the CLAUDE.md or AGENTS.md of each account, only between Interline\'s own marks. The rest of the file is not touched, and a copy is kept in ', 'บอกทุก session ว่าควรเรียก Interline เมื่อไหร่ เขียนลง CLAUDE.md และ AGENTS.md ของแต่ละบัญชี เฉพาะส่วนที่มีเครื่องหมายของ Interline ข้อความอื่นของคุณในไฟล์ไม่ถูกแตะ และเก็บไฟล์เดิมไว้ที่ ')}<code>{short(state.home)}/backups</code>{tr(' before each write', ' ก่อนเขียนทุกครั้ง')}</p>
      <ul className="now">{places.map((p) => {
        const a = state.accounts.find((x) => x.id === p.account), [tone, say] = SAY[p.state];
        return <li key={p.account} className="place"><i className={`bead c-${a?.agent}`} /><span className="what"><b>{a?.label ?? p.account}</b><small>{short(p.file)}</small></span><span className={`status s-${tone}`}>{say}</span>{(p.state === 'same' || p.state === 'old') && <Action className="quiet" run={() => apply([p.account], false).catch(fail)}>{tr('Remove', 'เอาออก')}</Action>}</li>;
      })}</ul>
      <textarea className="mono source" aria-label={tr('Text', 'ข้อความ')} spellCheck={false} value={source} onChange={(e) => setSource(e.target.value)} />
    </main>
  );
}
