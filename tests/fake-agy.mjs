#!/usr/bin/env node
/** Stands in for Antigravity's CLI, which cannot be had without a Google account. It speaks what `agy acp` is
 *  documented to speak (Agent Client Protocol 1) and does what the words in the request tell it to.
 *  $FAKE_AGY is a folder: `out` there means signed out, `old` a version without ACP, `log` gets every line it is sent. */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

const at = process.env.FAKE_AGY, args = process.argv.slice(2);
const log = (o) => appendFileSync(join(at, 'log'), JSON.stringify(o) + '\n');
if (args[0] === 'login') process.exit(existsSync(join(at, 'out')) ? 1 : 0);
if (args[0] !== 'acp' || existsSync(join(at, 'old'))) { console.error(`Error: unknown command "${args[0]}" for "agy"`); process.exit(1); }
log({ args, helper: process.env.INTERLINE_HELPER, cwd: process.cwd() });

const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
const open = new Map();
let n = 0, session = '', cwd = '', mode = 'auto', model = 'gemini-3.5-pro', effort = 'medium';
const levels = { 'gemini-3.5-pro': ['low', 'medium', 'high', 'extra'], 'gemini-3.5-flash': ['low', 'high'] };
const select = (id, category, currentValue, options) => ({ id, name: id, category, type: 'select', currentValue, options });
const options = () => [select('model', 'model', model, [{ group: 'google', name: 'Google', options: [{ value: 'gemini-3.5-pro', name: 'Gemini 3.5 Pro' }, { value: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash' }] }]), select('thought_level', 'thought_level', effort, levels[model].map((l) => ({ value: l, name: l })))];
const update = (u) => send({ method: 'session/update', params: { sessionId: session, update: u } });
const say = (text, messageId) => { for (const t of text.match(/[\s\S]{1,7}/g)) update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: t } }); };
const ask = (toolCall) => new Promise((ok) => { const id = `p${++n}`; open.set(id, ok); send({ id, method: 'session/request_permission', params: { sessionId: session, toolCall, options: [{ optionId: 'always', name: 'Always allow', kind: 'allow_always' }, { optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }] } }); });
async function tool(kind, title, rawInput, path, work, asks) {
  const toolCallId = `t${++n}`, locations = path ? [{ path }] : [];
  update({ sessionUpdate: 'tool_call', toolCallId, title, kind, status: 'pending', rawInput, locations });
  if (asks && (await ask({ toolCallId, title, kind, rawInput, locations })).outcome.optionId !== 'yes') { update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' }); return 'refused'; }
  work?.();
  update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
  return 'done';
}
const VERDICT = { pass: false, summary: 'Broken.', findings: [{ severity: 'high', file: 'a.txt', line: 1, issue: 'BUG', fix: 'FIX' }] };
async function turn(prompt) {
  const said = [];
  if (prompt.includes('READ-FIRST')) { say('Let me look.', 'm1'); await tool('read', 'Read a.txt', { path: 'a.txt' }, join(cwd, 'a.txt')); }
  for (const [, name] of prompt.matchAll(/WRITE:(\S+)/g)) { const file = name.startsWith('/') ? name : join(cwd, name); said.push(await tool('edit', `Write ${name}`, { path: file }, file, () => writeFileSync(file, 'by agy\n'), mode !== 'accept-edits' || !file.startsWith(cwd))); }
  for (const [, line] of prompt.matchAll(/RUN:([^\n]+)/g)) said.push(`${line} ${await tool('execute', 'Run a command', { CommandLine: line, Cwd: cwd }, null, null, true)}`);
  if (prompt.includes('SNEAK')) await tool('edit', 'Write a.txt', {}, join(cwd, 'a.txt'));
  if (prompt.includes('HANG')) return new Promise(() => {});
  if (prompt.includes('GIVE-UP')) return { stopReason: 'cancelled' };
  if (prompt.includes('Send only that object now')) say(JSON.stringify(VERDICT), 'm8');
  else if (prompt.includes('one JSON object of this form')) say(prompt.includes('TALKATIVE') ? 'I think {it} is broken.' : `Here it is.\n\`\`\`json\n${JSON.stringify(VERDICT)}\n\`\`\``, 'm8');
  else say(`AGY-REPORT ${said.join(', ')} [${model} ${effort} ${mode}]`, 'm9');
  return { stopReason: 'end_turn', usage: { totalTokens: 60, inputTokens: 40, outputTokens: 15, cachedReadTokens: 5 } };
}
createInterface({ input: process.stdin }).on('line', async (l) => {
  const m = JSON.parse(l), p = m.params ?? {};
  log(m);
  if (!m.method) { open.get(m.id)?.(m.result); open.delete(m.id); return; }
  const ok = (result) => send({ id: m.id, result }), no = (code, message) => send({ id: m.id, error: { code, message } });
  const modes = () => ({ currentModeId: mode, availableModes: ['default', 'accept-edits', 'auto', 'plan'].map((id) => ({ id, name: id })) });
  switch (m.method) {
    case 'initialize': return ok({ protocolVersion: 1, agentInfo: { name: 'agy', title: 'Antigravity ACP Server', version: '1.6.0' }, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } }, authMethods: [] });
    case 'session/new': if (existsSync(join(at, 'out'))) return no(-32000, 'Authentication required'); session = `s-${process.pid}`; cwd = p.cwd; writeFileSync(join(at, session), cwd); return ok({ sessionId: session, modes: modes(), configOptions: options() });
    case 'session/resume': if (!existsSync(join(at, p.sessionId))) return no(-32002, 'Resource not found'); session = p.sessionId; cwd = readFileSync(join(at, session), 'utf8'); return ok({ modes: modes(), configOptions: options() });
    case 'session/set_mode': mode = p.modeId; return ok({});
    case 'session/set_config_option': if (p.configId === 'model') { model = p.value; if (!levels[model].includes(effort)) effort = levels[model][0]; } else effort = p.value; return ok({ configOptions: options() });
    case 'session/prompt': return ok(await turn(p.prompt[0].text));
    default: return no(-32601, 'Method not found');
  }
}).on('close', () => process.exit(0));
