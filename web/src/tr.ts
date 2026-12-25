/**
 * The page's language. Every text stands in both where it is used, English first. The engine writes the
 * chosen one into the page, so it is known before anything is drawn, and changing it opens the page anew.
 */
export const thai = typeof document !== 'undefined' && document.documentElement.lang === 'th';
export const tr = <T>(en: T, th: T): T => (thai ? th : en);
/** For dates and times. */
export const LOCALE = thai ? 'th-TH' : 'en-GB';
/** One file, two files. Only English needs to tell. */
export const noun = (n: number, one: string, more = `${one}s`): string => (n === 1 ? one : more);
export const qty = (n: number, one: string, more?: string): string => `${n} ${noun(n, one, more)}`;
