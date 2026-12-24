import { useEffect, useState } from 'react';
import type { Place } from './types.ts';
import { api, useApp } from './api.ts';
import { Action } from './bits.tsx';

const SAY: Record<Place['state'], [string, string]> = { same: ['done', 'ตรงกับข้อความนี้'], old: ['waiting', 'ยังเป็นข้อความเก่า'], none: ['stopped', 'ยังไม่ได้ใส่'], broken: ['failed', 'เครื่องหมายในไฟล์ไม่ครบคู่'] };

/** What every session is told about Interline, in each account's own CLAUDE.md or AGENTS.md. */
export function Instructions() {
  const { state, fail, toast } = useApp();
  const [saved, setSaved] = useState<string | null>(null);
  const [source, setSource] = useState('');
  const [places, setPlaces] = useState<Place[]>([]);
  useEffect(() => { api<{ source: string; places: Place[] }>('GET', 'instructions').then((r) => { setSaved(r.source); setSource(r.source); setPlaces(r.places); }, fail); }, [fail]);
  const short = (p: string) => (p.startsWith(`${state.userHome}/`) ? `~${p.slice(state.userHome.length)}` : p);
  const apply = (accounts: string[], on: boolean) => api<{ places: Place[] }>('POST', 'instructions/apply', { accounts, on }).then((r) => { setPlaces(r.places); toast(on ? 'อัปเดตคำสั่งกลางแล้ว session ที่เปิดใหม่จะเห็น' : 'เอาออกแล้ว'); });
  const all = async () => {
    try {
      if (source !== saved) { await api('PUT', 'instructions', { source }); setSaved(source); }
      await apply(places.map((p) => p.account), true);
    } catch (e) { fail(e); }
  };
  if (saved === null) return <main className="page"><p className="empty">กำลังเปิด</p></main>;
  const fresh = source === saved && places.every((p) => p.state === 'same');
  return (
    <main className="page">
      <header className="runhead"><h1>คำสั่งกลาง</h1><Action className="primary" disabled={fresh || !source.trim()} run={all}>{fresh ? 'ทุกบัญชีตรงกันแล้ว' : source !== saved ? 'บันทึกและอัปเดตทุกบัญชี' : 'อัปเดตทุกบัญชี'}</Action></header>
      <p className="muted">บอกทุก session ว่าควรเรียก Interline เมื่อไหร่ เขียนลง CLAUDE.md และ AGENTS.md ของแต่ละบัญชี เฉพาะส่วนที่มีเครื่องหมายของ Interline ข้อความอื่นของคุณในไฟล์ไม่ถูกแตะ และเก็บไฟล์เดิมไว้ที่ <code>{short(state.home)}/backups</code> ก่อนเขียนทุกครั้ง</p>
      <ul className="now">{places.map((p) => {
        const a = state.accounts.find((x) => x.id === p.account), [tone, say] = SAY[p.state];
        return <li key={p.account} className="place"><i className={`bead c-${a?.agent}`} /><span className="what"><b>{a?.label ?? p.account}</b><small>{short(p.file)}</small></span><span className={`status s-${tone}`}>{say}</span>{(p.state === 'same' || p.state === 'old') && <Action className="quiet" run={() => apply([p.account], false).catch(fail)}>เอาออก</Action>}</li>;
      })}</ul>
      <textarea className="mono source" aria-label="ข้อความ" spellCheck={false} value={source} onChange={(e) => setSource(e.target.value)} />
    </main>
  );
}
