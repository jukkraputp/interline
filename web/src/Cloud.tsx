import { ChevronDown, Cloud, ExternalLink, Laptop } from 'lucide-react';
import { useState } from 'react';
import type { Agent, Talk } from './types.ts';
import { api, useApp } from './api.ts';
import { Action, Field, Popover } from './bits.tsx';
import { ErrandBox } from './Errand.tsx';
import { tr } from './tr.ts';

/** Where a new session runs. `env` is the saved environment of Codex, and `link` a session that is there already. */
export interface There { on: boolean; env: string; link: string }
export const HERE: There = { on: false, env: '', link: '' };
const makerOf = (a: Agent) => (a === 'codex' ? 'OpenAI' : 'Anthropic');

export function WherePick({ value, onPick, agent, up }: { value: There; onPick: (w: There) => void; agent: Agent; up: boolean }) {
  return <Popover up={up} label={tr('Where it runs', 'รันที่ไหน')} title={tr('Where it runs', 'รันที่ไหน')} button={<>{value.on ? <Cloud aria-hidden="true" /> : <Laptop aria-hidden="true" />}<span>{value.on ? 'Cloud' : tr('This computer', 'เครื่องนี้')}</span><ChevronDown aria-hidden="true" className="chev" /></>}>{() => <>
    <section className="accts" role="radiogroup" aria-label={tr('Where it runs', 'รันที่ไหน')}>
      <label className="acct pick to"><input type="radio" name="where" checked={!value.on} onChange={() => onPick({ ...value, on: false })} /><span>{tr('This computer', 'เครื่องนี้')}<small>{tr('Works on the files in the folder', 'ทำกับไฟล์ใน folder ตรงๆ')}</small></span></label>
      <label className="acct pick to"><input type="radio" name="where" checked={value.on} onChange={() => onPick({ ...value, on: true })} /><span>Cloud<small>{tr('Works on a copy of the repo at Anthropic or OpenAI, also while this computer is off', 'ทำกับสำเนาของ repo ที่ Anthropic หรือ OpenAI ปิดเครื่องนี้ก็ยังทำต่อ')}</small></span></label>
    </section>
    {value.on && <section>
      {agent === 'codex' && <Field label={tr('Environment ID (can be empty)', 'Environment ID (เว้นว่างได้)')}><input value={value.env} onChange={(e) => onPick({ ...value, env: e.target.value })} spellCheck={false} autoComplete="off" /></Field>}
      {agent === 'codex' && <small>{tr('Empty uses the one that Codex last used in this folder. You make them in Codex on the web', 'ถ้าเว้นว่างจะใช้ตัวที่ Codex เคยใช้กับ folder นี้ สร้างได้ที่ Codex บนเว็บ')}</small>}
      <Field label={tr('Link of a session that is there already (can be empty)', 'ลิงก์ของ cloud session ที่มีอยู่แล้ว (เว้นว่างได้)')}><input value={value.link} onChange={(e) => onPick({ ...value, link: e.target.value })} spellCheck={false} autoComplete="off" placeholder={agent === 'claude' ? 'https://claude.ai/code/session_…' : ''} /></Field>
    </section>}
  </>}</Popover>;
}
/** What is different there, before it starts. */
export function CloudHint({ agent }: { agent: Agent }) {
  return <p className="hint">{agent === 'codex' ? tr('It works on the repo of its environment, so changes here that are not pushed are not there. Its answers show on this page', 'มันทำกับ repo ใน environment สิ่งที่แก้ในเครื่องแต่ยังไม่ได้ push จะไม่อยู่ที่นั่น คำตอบแสดงในหน้านี้')
    : tr('It works on the GitHub repo of this folder, at the branch you are on, so push first. Its answers show on claude.ai/code, and also here once this computer is connected to it', 'มันทำกับ repo บน GitHub ของ folder นี้ ใน branch ที่อยู่ตอนนี้ จึงควร push ก่อน คำตอบอยู่ที่ claude.ai/code และจะมาที่นี่ด้วยเมื่อเชื่อมเครื่องนี้กับมันแล้ว')}</p>;
}

/** Over the message box of a session that runs there: where to see it, and what is left to do before it can be written to. */
export function CloudBar({ talk }: { talk: Talk }) {
  const { state, fail } = useApp(), [link, setLink] = useState('');
  const c = talk.cloud!, claude = talk.agent === 'claude', begins = claude && !talk.native, asks = state.errands.some((e) => e.what === 'cloud' && e.talk === talk.id);
  const web = claude ? `https://claude.ai/code/${talk.native}` : 'https://chatgpt.com/codex';
  if (begins) return <>
    <ErrandBox what={{ what: 'cloud', talk: talk.id }} claude onDone={() => {}} terminal={async () => ({ opened: false, command: `claude --cloud` })} />
    <form className="queued calm" onSubmit={(e) => { e.preventDefault(); if (link.trim()) void api('PUT', `talks/${talk.id}/cloud`, { text: link }).then(() => setLink(''), fail); }}>
      <Field label={asks ? tr('If it has begun but this page does not go on, paste its link', 'ถ้ามันเริ่มแล้วแต่หน้านี้ไม่ไปต่อ วางลิงก์ของมันที่นี่') : tr('Paste the link of the session from claude.ai/code', 'วางลิงก์ของ session จาก claude.ai/code')}><input value={link} onChange={(e) => setLink(e.target.value)} spellCheck={false} autoComplete="off" placeholder="https://claude.ai/code/session_…" /></Field>
      <div className="row"><button disabled={!link.trim()}>{tr('Connect', 'เชื่อมต่อ')}</button>{!asks && <Action className="primary" run={() => api('POST', 'errands', { what: 'cloud', talk: talk.id }).catch(fail)}>{tr('Start it again', 'เริ่มใหม่')}</Action>}</div>
    </form>
  </>;
  return <div className="outside cloud"><Cloud aria-hidden="true" /><p>{tr(`Runs at ${makerOf(talk.agent)}`, `รันอยู่ที่ ${makerOf(talk.agent)}`)}{claude && !c.linked && <small>{tr('Answers are on the web. To have them here too, turn on "Let cloud sessions use this computer" in Claude Desktop, under Settings, Claude Code, and ask this session to use a folder on your computer', 'คำตอบอยู่บนเว็บ ถ้าอยากให้มาที่นี่ด้วย เปิด "Let cloud sessions use this computer" ใน Claude Desktop ที่ Settings > Claude Code แล้วบอก session นี้ให้ใช้ folder ในเครื่องคุณ')}</small>}</p><a className="button" href={web} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" />{tr('Open on the web', 'เปิดบนเว็บ')}</a></div>;
}
