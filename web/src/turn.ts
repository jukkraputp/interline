import type { Needs, Talk } from './types.ts';

/** Why a session that is not working waits for the person. */
export const NEEDS: Record<Needs, string> = { answer: 'ถามคุณไว้', plan: 'เสนอแผนให้ดู', error: 'หยุดเพราะมีปัญหา', cut: 'หยุดกลางทางตอนปิดแอพ', look: 'เสร็จแล้ว ยังไม่ได้ดู' };
/** A quiet session is the person's to go on with when there is something left for them to do. */
export const standing = (s: { state: Talk['state']; needs: Needs | null }): Talk['state'] => (s.state === 'idle' && s.needs ? 'waiting' : s.state);
