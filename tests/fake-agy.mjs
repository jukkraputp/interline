#!/usr/bin/env node
/** Stands in for Antigravity's CLI, which cannot be had without a Google account. It speaks what `agy acp` is
 *  documented to speak (Agent Client Protocol 1) and does what the words in the request tell it to.
 *  $FAKE_AGY is a folder: `usage` there is what `agy usage` says is left, `out` means signed out, `old` a version without ACP, `older` one that cannot sign in from a command until `update`, `log` gets every line it is sent. */
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

const at = process.env.FAKE_AGY, args = process.argv.slice(2);
const log = (o) => appendFileSync(join(at, 'log'), JSON.stringify(o) + '\n');
if (args[0] === 'update') { log({ args }); if (existsSync(join(at, 'stuck'))) { console.error('no network'); process.exit(1); } rmSync(join(at, 'older'), { force: true }); process.exit(0); }
if (args[0] === 'login' && existsSync(join(at, 'older'))) { console.error('Error: unexpected argument "login".\nPrompts are read only from -p/--print, -i/--prompt-interactive, or stdin, so this argument would have been ignored.'); process.exit(2); }
if (args[0] === 'login') process.exit(existsSync(join(at, 'out')) ? 1 : 0);
if (args[0] === 'usage' && !existsSync(join(at, 'old'))) {
  const rows = existsSync(join(at, 'usage')) ? readFileSync(join(at, 'usage'), 'utf8') : 'Gemini Models\tWeekly Limit Remaining\t44%\t2036-12-08T07:58:22Z\nGemini Models\tFive Hour Limit Remaining\t93%\t2036-12-03T01:37:47Z\nClaude and GPT models\tWeekly Limit Remaining\t0%\t2036-12-06T17:04:14Z\nClaude and GPT models\tFive Hour Limit Remaining\tdisabled\t\n';
  log({ args }); console.log(JSON.stringify({ response: rows, command: { name: 'usage' } }, null, 2)); process.exit(0);
}
if (args[0] !== 'acp' || existsSync(join(at, 'old'))) { console.error(`Error: unknown command "${args[0]}" for "agy"`); process.exit(1); }
log({ args, helper: process.env.INTERLINE_HELPER, cwd: process.cwd() });

const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
const open = new Map();
let again = false, hung = [], servers = [], n = 0, session = '', cwd = '', mode = 'auto', model = 'gemini-3.5-pro', effort = 'medium';
const levels = { 'gemini-3.5-pro': ['low', 'medium', 'high', 'extra'], 'gemini-3.5-flash': ['low', 'high'] };
const select = (id, category, currentValue, options) => ({ id, name: id, category, type: 'select', currentValue, options });
const options = () => [select('model', 'model', model, [{ group: 'google', name: 'Google', options: [{ value: 'gemini-3.5-pro', name: 'Gemini 3.5 Pro' }, { value: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash' }] }]), select('thought_level', 'thought_level', effort, levels[model].map((l) => ({ value: l, name: l })))];
const update = (u) => { if (!['available_commands_update', 'user_message_chunk'].includes(u.sessionUpdate) && !again) appendFileSync(join(at, session), JSON.stringify(u) + '\n'); send({ method: 'session/update', params: { sessionId: session, update: u } }); };
const say = (text) => { const messageId = `m${++n}`; for (const t of text.match(/[\s\S]{1,7}/g)) update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: t } }); };
const ask = (toolCall) => new Promise((ok) => { const id = `p${++n}`; open.set(id, ok); send({ id, method: 'session/request_permission', params: { sessionId: session, toolCall, options: [{ optionId: 'always', name: 'Always allow', kind: 'allow_always' }, { optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }] } }); });
async function tool(kind, title, rawInput, path, work, asks, content) {
  const toolCallId = `t${++n}`, locations = path ? [{ path }] : [];
  update({ sessionUpdate: 'tool_call', toolCallId, title, kind, status: 'pending', rawInput, locations, content });
  if (asks && (await ask({ toolCallId, title, kind, rawInput, locations, content })).outcome.optionId !== 'yes') { update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' }); return 'refused'; }
  const said = await work?.();
  update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', ...(typeof said === 'string' ? { content: [{ type: 'content', content: { type: 'text', text: said } }] } : {}) });
  return typeof said === 'string' ? said : 'done';
}
/** Calls a tool of the MCP server it was given with the session, the way an agent does. */
function mcp(name, args) {
  const s = servers[0], c = spawn(s.command, s.args, { cwd, env: { ...process.env, ...Object.fromEntries(s.env.map((e) => [e.name, e.value])) }, stdio: ['pipe', 'pipe', 'inherit'] });
  const put = (o) => c.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
  put({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }); put({ method: 'notifications/initialized' }); put({ id: 2, method: 'tools/call', params: { name, arguments: args } });
  return new Promise((ok) => createInterface({ input: c.stdout }).on('line', (l) => { const m = JSON.parse(l); if (m.id === 2) { ok(m.result.content[0].text); c.kill(); } }));
}
const VERDICT = { pass: false, summary: 'Broken.', findings: [{ severity: 'high', file: 'a.txt', line: 1, issue: 'BUG', fix: 'FIX' }] };
async function turn(prompt) {
  const said = [];
  if (prompt.includes('READ-FIRST')) { say('Let me look.'); await tool('read', 'Read a.txt', { path: 'a.txt' }, join(cwd, 'a.txt')); }
  for (const [, name] of prompt.matchAll(/WRITE:(\S+)/g)) { const file = name.startsWith('/') ? name : join(cwd, name); said.push(await tool('edit', `Write ${name}`, { path: file }, file, () => writeFileSync(file, 'by agy\n'), !['accept-edits', 'auto'].includes(mode) || !file.startsWith(cwd), [{ type: 'diff', path: file, oldText: null, newText: 'by agy\n' }])); }
  for (const [, line] of prompt.matchAll(/RUN:([^\n]+)/g)) said.push(`${line} ${await tool('execute', 'Run a command', { CommandLine: line, Cwd: cwd, toolSummary: 'Run it' }, null, () => { log({ ran: line }); return `out of ${line}`; }, mode !== 'auto')}`);
  for (const [, task] of prompt.matchAll(/CALL-CODEX:([^\n]+)/g)) { const a = { task, folder: cwd, agent: 'codex' }; said.push(await tool('execute', 'MCP Tool ask (interline)', { ServerName: 'interline', ToolName: 'ask', Arguments: a }, null, () => mcp('ask', a), true)); }
  if (prompt.includes('SNEAK')) await tool('edit', 'Write a.txt', {}, join(cwd, 'a.txt'));
  if (prompt.includes('HANG')) return new Promise((ok) => hung.push(ok));
  if (hung.length) { say(`HEARD ${prompt}`); hung.splice(0).forEach((ok) => ok({ stopReason: 'end_turn' })); return { stopReason: 'end_turn' }; }
  if (prompt.includes('QUOTA')) throw new Error('You have exhausted your quota on this model');
  if (prompt.includes('GIVE-UP')) return { stopReason: 'cancelled' };
  if (prompt.includes('Send only that object now')) say(JSON.stringify(VERDICT));
  else if (prompt.includes('one JSON object of this form')) say(prompt.includes('TALKATIVE') ? 'I think {it} is broken.' : `Here it is.\n\`\`\`json\n${JSON.stringify(VERDICT)}\n\`\`\``);
  else say(`AGY-REPORT ${said.join(', ')} [${model} ${effort} ${mode}]`);
  return { stopReason: 'end_turn', usage: { totalTokens: 60, inputTokens: 40, outputTokens: 15, cachedReadTokens: 5 } };
}
createInterface({ input: process.stdin }).on('line', async (l) => {
  const m = JSON.parse(l), p = m.params ?? {};
  log(m);
  if (!m.method) { open.get(m.id)?.(m.result); open.delete(m.id); return; }
  const ok = (result) => send({ id: m.id, result }), no = (code, message) => send({ id: m.id, error: { code, message } });
  const modes = () => ({ currentModeId: mode, availableModes: ['default', 'accept-edits', 'auto', 'plan'].map((id) => ({ id, name: id })) });
  const file = () => join(at, session), told = () => readFileSync(file(), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const menu = () => update({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'usage', description: 'Show usage' }, { name: 'ship', description: 'Ship it', input: { hint: 'where to' } }] });
  switch (m.method) {
    case 'initialize': return ok({ protocolVersion: 1, agentInfo: { name: 'agy', title: 'Antigravity ACP Server', version: '1.6.0' }, agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { resume: {}, close: {} } }, authMethods: [] });
    case 'session/new': if (existsSync(join(at, 'out'))) return no(-32000, 'Authentication required'); session = `s-${process.pid}`; cwd = p.cwd; servers = p.mcpServers; writeFileSync(file(), JSON.stringify(cwd) + '\n'); ok({ sessionId: session, modes: modes(), configOptions: options() }); return menu();
    case 'session/close': return ok({});
    case 'session/load': session = p.sessionId; again = true; for (const x of told().slice(1)) update(x); return ok({ modes: modes(), configOptions: options() });
    case 'session/resume': if (!existsSync(join(at, p.sessionId))) return no(-32002, 'Resource not found'); session = p.sessionId; [cwd] = told(); servers = p.mcpServers; return ok({ modes: modes(), configOptions: options() });
    case 'session/set_mode': mode = p.modeId; return ok({});
    case 'session/set_config_option': if (p.configId === 'model') { model = p.value; if (!levels[model].includes(effort)) effort = levels[model][0]; } else effort = p.value; return ok({ configOptions: options() });
    case 'session/cancel': return hung.splice(0).forEach((ok) => ok({ stopReason: 'cancelled' }));
    case 'session/prompt': {
      const text = p.prompt[0].text; appendFileSync(file(), JSON.stringify({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } }) + '\n');
      try { return ok(await turn(text)); } catch (e) { return no(-32603, e.message); }
    }
    default: return no(-32601, 'Method not found');
  }
}).on('close', () => process.exit(0));
