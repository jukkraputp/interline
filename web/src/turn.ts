import type { Needs, Talk } from './types.ts';
import { LOCALE, tr } from './tr.ts';

/** Why a session that is not working waits for the person. */
export const NEEDS: Record<Needs, string> = { answer: tr('Asked you a question', 'ถามคุณไว้'), plan: tr('Has a plan to show', 'เสนอแผนให้ดู'), quota: tr('Quota used up', 'โควตาหมด'), error: tr('Stopped on a problem', 'หยุดเพราะมีปัญหา'), cut: tr('Stopped when the app closed', 'หยุดกลางทางตอนปิดแอพ'), look: tr('Done, not seen yet', 'เสร็จแล้ว ยังไม่ได้ดู') };
/** A quiet session is the person's to go on with when there is something left for them to do. */
export const standing = (s: { state: Talk['state']; needs: Needs | null }): Talk['state'] => (s.state === 'idle' && s.needs ? 'waiting' : s.state);

/** The time of day, with the date when that is not today. */
export const clock = (t: number) => { const d = new Date(t), time = d.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' }); return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' })} ${time}`; };
