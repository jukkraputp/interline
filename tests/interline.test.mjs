/**
 * Opens real `claude` and `codex` sessions against a fake model API and lets them call each other.
 * Run it after upgrading either CLI: it fails if something Interline relies on has changed.
 */
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { createInterface } from 'node:readline';
import { fakeDiscord } from './fake-discord.mjs';
import { fakeModels } from './fake-models.mjs';
import { fakeOauth } from './fake-oauth.mjs';
import { quoteMarks } from '../web/src/marks.ts';
import { split } from '../web/src/families.ts';
import { pieces } from '../web/src/links.ts';
import * as paths from '../web/src/paths.ts';
import { contrast, parse, readable } from '../web/src/tones.ts';
import * as line from '../web/src/trail.ts';
import { back, level, newLine, outgoing, shown, space, toggle } from '../web/src/list.ts';

const CLAUDE = process.env.INTERLINE_CLAUDE_BIN ?? 'claude', CODEX = process.env.INTERLINE_CODEX_BIN ?? 'codex';
const BIN = process.env.INTERLINE_BIN ?? join(import.meta.dirname, '../target/debug/interline');
const has = (bin) => { try { execFileSync(bin, ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } };
const ready = has(CLAUDE) && has(CODEX);
/** With a reason to leave it out, if there is one. A test without a body would pass without a word, so that is refused. */
const it = (name, ...rest) => { const fn = rest.pop(), skip = rest[0]?.skip; assert.equal(typeof fn, 'function'); return test(name, { skip: !ready ? 'needs claude and codex on this computer' : skip || false, timeout: 120_000 }, fn); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function eventually(f, what, more) { for (let i = 0; i < 400; i++) { const v = await f(); if (v) return v; await wait(50); } throw new Error(`never happened: ${what}${more ? ` ${JSON.stringify(await more())}` : ''}`); }

const base = mkdtempSync(join(tmpdir(), 'interline-test-')), home = join(base, 'home');
const claudeHome = join(base, 'claude'), codexHome = join(base, 'codex');
let models, env, app, port, repo;
const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
const api = async (method, path, body, at = port) => {
  const r = await fetch(`http://127.0.0.1:${at}/api/${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
};
/** Most tests go by the Thai texts, which only their own test needs to have the other way round. */
const inThai = (at) => { mkdirSync(at, { recursive: true }); if (!existsSync(join(at, 'bridge.yaml'))) writeFileSync(join(at, 'bridge.yaml'), 'thai: true\n'); };
async function start(more = {}, thai = true) {
  if (thai) inThai(more.INTERLINE_HOME ?? home);
  const p = spawn(BIN, ['--no-open', '--port', '0'], { env: { ...env, ...more }, stdio: ['ignore', 'pipe', 'inherit'] });
  const at = await new Promise((ok, no) => { p.stdout.on('data', (d) => { const m = /127\.0\.0\.1:(\d+)/.exec(d); if (m) ok(Number(m[1])); }); p.once('exit', (c) => no(new Error(`interline exited ${c}`))); });
  return [p, at];
}
// One that does not go is made to, or the whole test run would never end.
const quit = (p) => new Promise((ok, no) => { if (p.exitCode !== null || p.signalCode) { ok(); return; } const late = setTimeout(() => { p.kill('SIGKILL'); no(new Error('interline did not quit')); }, 20_000); p.once('exit', () => { clearTimeout(late); ok(); }); p.kill('SIGTERM'); });

const suggest = async (on) => api('PUT', 'settings', { ...(await api('GET', 'state')).settings, skipSuggestions: !on });
before(async () => {
  models = await fakeModels();
  mkdirSync(claudeHome); mkdirSync(codexHome);
  writeFileSync(join(codexHome, 'config.toml'), `# my own notes\nmodel = "mock"\nmodel_provider = "mock"\n\n[model_providers.mock]\nname = "mock"\nbase_url = "${models.url}/v1"\nwire_api = "responses"\n`);
  env = { ...process.env, INTERLINE_NO_WINDOWS: '1', INTERLINE_HOME: home, HOME: base, CLAUDE_CONFIG_DIR: claudeHome, CODEX_HOME: codexHome, ANTHROPIC_BASE_URL: models.url, ANTHROPIC_API_KEY: 'sk-test', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', INTERLINE_CLAUDE_BIN: CLAUDE, INTERLINE_CODEX_BIN: CODEX };
  for (const k of ['ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']) delete env[k];
  [app, port] = await start();
  await api('PUT', 'accounts/claude', { billing: 'api' }); // the fake API is reached with a key
  await suggest(false); // one more question to the model after every turn, which only its own test expects
  for (const id of ['claude', 'codex']) await api('PUT', `accounts/${id}/bridge`, { on: true });
});
after(async () => { for (const c of clients) c.kill(); if (app) await quit(app); models?.close(); });
beforeEach(() => {
  // Never the model of the test before, which may have been up to something.
  models.calls.length = 0; models.brain = () => ({ text: 'ok' });
  repo = mkdtempSync(join(base, 'repo-'));
  git('init', '-q', '-b', 'main'); git('config', 'user.email', 'a@b.c'); git('config', 'user.name', 'T');
  writeFileSync(join(repo, 'a.txt'), 'one\n'); git('add', '-A'); git('commit', '-qm', 'first');
});

/** A session the person opened themselves, the way the vendor's app would run it. */
const session = (cmd, args) => new Promise((ok) => {
  const p = spawn(cmd, args, { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
  p.on('exit', (code) => ok({ code, out }));
});
const inClaude = (text) => session(CLAUDE, ['-p', text, '--allowedTools', 'mcp__interline__ask,mcp__interline__playbook']);
const inCodex = (text) => session(CODEX, ['exec', '--dangerously-bypass-approvals-and-sandbox', text]);

/** Talks to the bridge directly, the way a CLI does. */
const clients = [];
function client(from, more = {}) {
  const p = spawn(BIN, ['mcp', '--from', from], { env: { ...env, ...more }, stdio: ['pipe', 'pipe', 'inherit'] });
  clients.push(p);
  const open = new Map(), beats = [];
  let n = 0;
  createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l); if (m.id !== undefined) open.get(m.id)?.(m); else beats.push(m); });
  const send = (method, params) => new Promise((ok) => { const id = ++n; open.set(id, ok); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  return {
    p, beats, send, note: (method, params) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'),
    async tool(name, args) { const r = await send('tools/call', { name, arguments: args, _meta: { progressToken: 7 } }); if (!r.result) throw new Error(JSON.stringify(r)); return { text: r.result.content[0].text, bad: r.result.isError }; },
    close: () => p.kill(),
  };
}
const writes = (file) => ({ codex: { call: ['exec_command', { cmd: `echo hi > ${file}` }] }, claude: (c) => ({ call: ['Write', { file_path: join(c.cwd, file), content: 'hi\n' }] }) });

it('a Claude session hands work to Codex and reads the report', async () => {
  writeFileSync(join(repo, 'staged.txt'), 'mine\n'); git('add', 'staged.txt');
  const status = git('status', '--porcelain');
  models.brain = (c) => c.helper ? (c.after ? { text: 'REPORT: wrote it' } : writes('made.txt').codex)
    : c.after ? { text: `RELAY ${c.result}` } : { call: ['mcp__interline__ask', { task: 'WRITE-THE-FILE', folder: repo, access: 'write' }] };
  const { out } = await inClaude('SECRET-CHAT please get codex to do it');
  assert.match(out, /REPORT: wrote it[\s\S]*Files changed:\nA\tmade\.txt[\s\S]*session "/);
  assert.equal(readFileSync(join(repo, 'made.txt'), 'utf8'), 'hi\n');
  assert.equal(git('status', '--porcelain'), `${status}\n?? made.txt`, 'what was staged stays as it was');
  const now = await api('GET', 'state');
  assert.equal(now.runs.find((r) => r.id === now.asks[0].run)?.folder, realpathSync(repo), 'the session it came from is known');
  const helper = models.calls.find((c) => c.helper);
  assert.equal(helper.cli, 'codex');
  assert.match(helper.prompt, /WRITE-THE-FILE/);
  assert.doesNotMatch(JSON.stringify(helper), /SECRET-CHAT/);
  assert.ok(!helper.tools.some((t) => t.includes('interline')), 'a helper cannot start helpers');
  assert.match(models.calls.find((c) => !c.helper).system, /Bridge between the coding agents/);
  const [ask] = (await api('GET', 'state')).asks;
  assert.deepEqual([ask.from, ask.agent, ask.status, ask.access], ['claude', 'codex', 'done', 'write']);
});

it('a Codex session gets a review from Claude, who sees uncommitted work and cannot change it', async () => {
  writeFileSync(join(repo, 'a.txt'), 'two\n'); writeFileSync(join(repo, 'new.txt'), 'untracked\n');
  models.brain = (c) => c.helper ? { json: { pass: false, summary: 'Broken.', findings: [{ severity: 'high', file: 'a.txt', line: 1, issue: 'BUG', fix: 'FIX' }] } }
    : c.after ? { text: `RELAY ${c.result}` } : { call: ['mcp__interline__ask', { task: 'Review this.', folder: repo, role: 'code-reviewer', diff_from: 'HEAD' }] };
  const { out } = await inCodex('review please');
  assert.match(out, /Verdict: FAIL[\s\S]*\[high\] a\.txt:1 BUG/);
  const helper = models.calls.find((c) => c.helper);
  assert.equal(helper.cli, 'claude');
  assert.match(helper.prompt, /-one\n\+two[\s\S]*\+untracked/);
  assert.match(helper.system, /did not write it/);
  assert.deepEqual(helper.tools.filter((t) => !['StructuredOutput', 'DeferredToolPlaceholder'].includes(t)).sort(), ['Glob', 'Grep', 'Read']);
});

it('AGY helps once it is added: reviews, edits in the folder, and nothing else', async (t) => {
  const own = join(base, 'agy'), dir = mkdtempSync(join(base, 'agy-home-')); mkdirSync(own, { recursive: true });
  const [p, at] = await start({ INTERLINE_HOME: join(dir, 'home'), HOME: dir, INTERLINE_AGY_BIN: join(import.meta.dirname, 'fake-agy.mjs'), FAKE_AGY: own });
  t.after(() => quit(p));
  const c = client('claude', { INTERLINE_HOME: join(dir, 'home'), HOME: dir }), names = async () => (await c.send('tools/list', {})).result.tools.find((x) => x.name === 'ask').inputSchema.properties.agent.enum;
  const ask = (task, more = {}) => c.tool('ask', { task, folder: repo, agent: 'agy', ...more });
  const log = () => readFileSync(join(own, 'log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)), sent = (method) => log().filter((m) => m.method === method);
  const last = async () => (await api('GET', 'state', undefined, at)).asks[0];

  // Not there until the person adds it.
  assert.deepEqual(await names(), ['claude', 'codex']);
  let r = await ask('Hello.'); assert.ok(r.bad); assert.match(r.text, /has not added AGY/);
  const a = await api('POST', 'accounts', { agent: 'agy', label: 'AGY', billing: 'subscription' }, at);
  assert.equal((await api('GET', 'state', undefined, at)).accounts.at(-1).id, 'agy', JSON.stringify(a));
  await assert.rejects(api('POST', 'accounts', { agent: 'agy', label: 'Two', billing: 'subscription' }, at), /บัญชีเดียว/);
  assert.deepEqual(await names(), ['claude', 'codex', 'agy']);
  // One from before 1.5.28 cannot sign in from a command. That is said, and can be put right from the page.
  const st = () => api('GET', 'accounts/agy/status', undefined, at), up = () => api('POST', 'accounts/agy/update', {}, at); writeFileSync(join(own, 'older'), ''); writeFileSync(join(own, 'stuck'), '');
  let now = await st(); assert.deepEqual([now.old, now.loggedIn, now.installed], [true, false, true]); assert.match(now.problem, /1\.5\.28/);
  await assert.rejects(up(), /no network/); rmSync(join(own, 'stuck')); await up(); now = await st(); assert.deepEqual([now.old, now.loggedIn, now.problem], [false, true, '']);
  await assert.rejects(api('POST', 'accounts/claude/update', {}, at), /เฉพาะ AGY/); rmSync(join(own, 'log'));
  for (const [method, path, body] of [['PUT', 'accounts/agy/bridge', { on: true }], ['GET', 'accounts/agy/kit/skills'], ['GET', 'accounts/agy/kit/plugins'], ['GET', 'accounts/agy/kit/connectors'], ['PUT', 'remotes', { agent: 'agy', account: 'agy' }]]) await assert.rejects(api(method, path, body, at), /ยังไม่รองรับ AGY/, path);
  assert.ok(!(await api('GET', 'instructions', undefined, at)).places?.some((x) => x.account === 'agy'));

  // Its own automatic mode is left before anything is asked of it.
  writeFileSync(join(repo, 'a.txt'), 'two\n');
  r = await ask('Review this.', { role: 'code-reviewer', diff_from: 'HEAD' });
  assert.match(r.text, /Verdict: FAIL[\s\S]*\[high\] a\.txt:1 BUG/);
  assert.deepEqual([log()[0].args, log()[0].helper, log()[0].cwd], [['acp', '--sandbox'], '1', realpathSync(repo)]);
  assert.deepEqual(log().slice(1).map((m) => m.method), ['initialize', 'session/new', 'session/set_mode', 'session/prompt']);
  assert.equal(sent('session/set_mode')[0].params.modeId, 'default');
  assert.match(sent('session/prompt')[0].params.prompt[0].text, /^<instructions>[\s\S]*did not write it[\s\S]*You are helping another coding agent[\s\S]*<\/instructions>[\s\S]*Review this\.[\s\S]*-one\n\+two/);
  r = await ask('TALKATIVE review', { role: 'code-reviewer' });
  assert.match(r.text, /Verdict: FAIL/, 'an answer in prose is asked for once more');

  // The answer is the last message, not what it said on the way.
  r = await ask('READ-FIRST and say', { model: 'Gemini 3.5 Flash', effort: 'high' });
  assert.match(r.text, /AGY-REPORT {2}\[gemini-3\.5-flash high default\]/); assert.doesNotMatch(r.text, /Let me look/);
  const { session, usage } = await last(); assert.deepEqual(usage, { input: 45, cached: 5, output: 15 });
  r = await ask('again', { session, agent: undefined }); assert.match(r.text, /AGY-REPORT/); assert.equal(sent('session/resume')[0].params.sessionId, session);
  r = await ask('x', { model: 'gpt-6' }); assert.ok(r.bad); assert.match(r.text, /no model "gpt-6"[\s\S]*gemini-3\.5-pro, gemini-3\.5-flash/);
  r = await ask('x', { model: 'gemini-3.5-flash', effort: 'max' }); assert.match(r.text, /no effort "max"[\s\S]*low, high/);
  r = await ask('x', { effort: 'xhigh' }); assert.match(r.text, /gemini-3\.5-pro extra default/);

  // Looking means looking, also when a rule of the person's own lets it write.
  r = await ask('WRITE:no.txt'); assert.match(r.text, /refused[\s\S]*Write no\.txt/); assert.ok(!existsSync(join(repo, 'no.txt')));
  r = await ask('SNEAK'); assert.ok(r.bad); assert.match(r.text, /แก้ไฟล์ทั้งที่ให้อ่านอย่างเดียว/);

  // Writing means this folder, and the only command is the project's test.
  await api('PUT', 'projects', { path: realpathSync(repo), setup: '', test: 'npm test', copy: [] }, at);
  const out = join(dir, 'outside.txt');
  r = await ask(`WRITE:made.txt WRITE:${out}\nRUN:npm test -- --all\nRUN:curl example.com\nRUN:npm test; rm -rf x`, { access: 'write' });
  assert.match(r.text, /AGY-REPORT done, refused, npm test -- --all out of npm test -- --all, curl example\.com refused, npm test; rm -rf x refused \[gemini-3\.5-pro medium accept-edits\]/);
  assert.match(r.text, /Files changed:\nA\tmade\.txt/); assert.ok(!existsSync(out));
  assert.deepEqual((await last()).blocked, [`Write ${out}`, 'curl example.com', 'npm test; rm -rf x']);
  assert.ok(!log().some((m) => m.result?.outcome?.optionId === 'always'), 'nothing is allowed for good');
  r = await ask('WRITE:iso.txt', { isolated: true }); assert.match(r.text, /interline\/\w+/); assert.ok(!existsSync(join(repo, 'iso.txt')));

  r = await ask('RUN:curl x\nGIVE-UP'); assert.ok(r.bad); assert.match(r.text, /หยุดหลังถูกปฏิเสธ/);
  c.note('noop', {}); const hung = ask('HANG'); const id = (await eventually(async () => { const x = await last(); return x.status === 'running' && x.session && x; }, 'it hangs')).id;
  await api('POST', `asks/${id}/stop`, {}, at); assert.ok((await hung).bad); assert.equal((await last()).status, 'stopped');

  writeFileSync(join(own, 'old'), ''); r = await ask('x'); assert.match(r.text, /1\.5\.0/); rmSync(join(own, 'old'));
  writeFileSync(join(own, 'out'), ''); r = await ask('x'); assert.ok(r.bad); assert.match(r.text, /ล็อกอิน/);
  assert.equal((await api('GET', 'accounts/agy/status', undefined, at)).loggedIn, false); rmSync(join(own, 'out'));
  mkdirSync(join(dir, '.gemini/antigravity-cli'), { recursive: true }); writeFileSync(join(dir, '.gemini/antigravity-cli/settings.json'), '{"toolPermission":"always-proceed"}');
  const s = await api('GET', 'accounts/agy/status', undefined, at); assert.equal(s.loggedIn, false); assert.match(s.problem, /always-proceed/);
  r = await ask('x'); assert.ok(r.bad); assert.match(r.text, /always-proceed/);
  await api('DELETE', 'accounts/agy', {}, at); assert.deepEqual(await names(), ['claude', 'codex']);
});

it('a session of AGY: asks, edits, stops, calls a helper, waits for its quota, and is read back', async (t) => {
  const own = join(base, 'agy-talk'), dir = mkdtempSync(join(base, 'agy-talk-home-')); mkdirSync(own);
  const env = { INTERLINE_HOME: join(dir, 'home'), HOME: dir, INTERLINE_AGY_BIN: join(import.meta.dirname, 'fake-agy.mjs'), FAKE_AGY: own, INTERLINE_GRACE_MS: '200' };
  let [p, at] = await start(env); t.after(() => quit(p));
  const log = () => readFileSync(join(own, 'log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)), sent = (method) => log().filter((m) => m.method === method);
  await assert.rejects(api('POST', 'talks', { agent: 'agy', account: 'agy', folder: repo, text: 'x' }, at));
  await api('POST', 'accounts', { agent: 'agy', label: 'AGY', billing: 'subscription' }, at);

  // What can be picked and called, before there is a session.
  assert.deepEqual((await api('GET', 'accounts/agy/models', undefined, at)).map((m) => [m.id, m.name, m.efforts.length, m.effort]), [['gemini-3.5-pro', 'Gemini 3.5 Pro', 4, 'medium'], ['gemini-3.5-flash', 'Gemini 3.5 Flash', 0, null]]);
  assert.deepEqual((await api('GET', `accounts/agy/calls?folder=${encodeURIComponent(realpathSync(repo))}`, undefined, at)).map((c) => [c.write, c.hint]), [['/usage', ''], ['/ship', 'where to']]);
  assert.equal(sent('session/prompt').length, 0, 'nothing is said to find that out');

  const { id } = await api('POST', 'talks', { agent: 'agy', account: 'agy', folder: repo, text: 'WRITE:agy.txt\nRUN:ls', mode: 'ask', model: 'gemini-3.5-flash', effort: 'high' }, at);
  const one = async () => (await api('GET', 'state', undefined, at)).talks.find((x) => x.id === id), items = async () => (await api('GET', `talks/${id}`, undefined, at)).items;
  const asks = () => eventually(async () => (await one()).pending[0], 'it asks'), quiet = () => eventually(async () => { const x = await one(); return x.state === 'idle' && x; }, 'the turn ends');
  const say = (text) => api('POST', `talks/${id}/send`, { text }, at), answer = (a) => api('POST', `talks/${id}/answer`, a, at);
  let q = await asks(); assert.deepEqual([q.kind, q.title, q.detail, q.always], ['edit', 'agy.txt', '+by agy\n', null]); assert.ok(!existsSync(join(repo, 'agy.txt')));
  await answer({ id: q.id, yes: true });
  q = await eventually(async () => (await one()).pending.find((x) => x.kind === 'command'), 'it asks for the command'); assert.deepEqual([q.title, q.why], ['ls', 'Run it']);
  await answer({ id: q.id, yes: false });
  let x = await quiet(); assert.deepEqual([x.needs, x.error, x.using, x.usingEffort, x.mode], ['look', null, 'gemini-3.5-flash', 'high', 'ask']);
  assert.deepEqual((await items()).map((i) => [i.kind, i.tool, i.text, i.state]), [['user', '', 'WRITE:agy.txt\nRUN:ls', 'done'], ['step', 'edit', 'agy.txt', 'done'], ['step', 'command', 'ls', 'failed'], ['text', '', 'AGY-REPORT done, ls refused [gemini-3.5-flash high default]', 'done']]);
  const first = log().find((m) => m.args?.[0] === 'acp' && m.cwd === realpathSync(repo) && !m.helper); assert.deepEqual(first.args, ['acp']);
  assert.ok(!log().some((m) => m.ran) && !log().some((m) => m.result?.outcome?.optionId === 'always'));

  // The mode, the model and the level can change on the way. A no can say what to do instead.
  await api('PUT', `talks/${id}/mode`, { mode: 'edit' }, at); await api('PUT', `talks/${id}/model`, { model: 'gemini-3.5-pro' }, at); await api('PUT', `talks/${id}/effort`, { effort: 'extra' }, at);
  await say('RUN:rm x\nWRITE:two.txt'); assert.equal((await asks()).kind, 'command', 'edits in the folder are not asked for'); assert.ok(existsSync(join(repo, 'two.txt')));
  await answer({ id: (await asks()).id, yes: false, note: 'leave it' }); await quiet();
  await eventually(async () => (await items()).at(-1).text.includes('[gemini-3.5-pro extra accept-edits]'), 'all three hold'); await quiet();
  assert.ok(sent('session/prompt').some((m) => m.params.prompt[0].text === 'leave it'));
  await api('PUT', `talks/${id}/model`, { model: 'gpt-6' }, at); await eventually(async () => /AGY ไม่มี gpt-6/.test((await items()).at(-1).text) && (await one()).model === 'gemini-3.5-pro', 'it stays with the one it has');
  await api('PUT', `talks/${id}/mode`, { mode: 'auto' }, at); await say('RUN:make'); await quiet(); assert.deepEqual(log().filter((m) => m.ran).map((m) => m.ran), ['make']);
  assert.equal((await items()).findLast((i) => i.tool === 'command').output, 'out of make');

  // One more word while it works, and stopping it.
  await say('HANG'); await eventually(() => sent('session/prompt').some((m) => m.params.prompt[0].text === 'HANG'), 'it hangs'); await say('also this'); await quiet(); assert.match((await items()).at(-1).text, /HEARD also this/);
  await say('HANG'); await wait(300); await api('POST', `talks/${id}/stop`, {}, at); x = await quiet(); assert.deepEqual([x.needs, x.error], [null, null]);

  // It can call another agent in, like the others can, and the call is known to be from this session.
  models.brain = () => ({ text: 'CODEX-SAYS fine' });
  await api('PUT', `talks/${id}/mode`, { mode: 'edit' }, at); await say('CALL-CODEX:look at it'); q = await asks(); assert.deepEqual([q.kind, q.title, q.detail], ['helper', 'codex', 'look at it']);
  await answer({ id: q.id, yes: true }); await quiet();
  const step = (await items()).findLast((i) => i.tool === 'ask'); assert.deepEqual([step.text, step.detail, step.state], ['look at it', 'codex', 'done']); assert.match(step.output, /CODEX-SAYS fine/);
  assert.equal((await api('GET', 'state', undefined, at)).asks[0].from, 'agy');

  // Its quota, from its own command, and what happens when there is none left.
  await api('POST', 'accounts/agy/limits', {}, at);
  assert.deepEqual((await api('GET', 'state', undefined, at)).limits.agy.windows.map((w) => [w.scope, w.minutes, w.used]), [['Gemini', 10080, 56], ['Gemini', 300, 7], ['Claude / GPT', 10080, 100]]);
  await say('QUOTA'); x = await quiet(); assert.deepEqual([x.needs, x.full], ['error', null], 'without a time nothing is made up'); assert.match(x.error, /exhausted your quota/);
  const back = Math.floor(Date.now() / 1000) * 1000 + 5000; writeFileSync(join(own, 'usage'), `Gemini Models\tFive Hour Limit Remaining\t0%\t${new Date(back).toISOString().replace('.000', '')}\n`);
  await say('QUOTA'); x = await quiet(); assert.deepEqual([x.needs, x.full], ['quota', back]); await api('PUT', `talks/${id}/go-on`, { on: true }, at);
  x = await eventually(async () => { const y = await one(); return y.full === null && y.state === 'idle' && y; }, 'it goes on'); assert.ok(Date.now() >= back); assert.equal(x.needs, 'look');

  // After a restart the CLI tells the conversation again, and it goes on from there.
  const before = (await items()).filter((i) => i.kind !== 'note').map((i) => `${i.kind} ${i.text}`).sort();
  await quit(p); [p, at] = await start(env);
  assert.deepEqual((await items()).map((i) => `${i.kind} ${i.text}`).sort(), before); assert.equal(sent('session/load').length, 1);
  await say('and now'); await quiet(); assert.equal(sent('session/resume').at(-1).params.sessionId, x.native); assert.match((await items()).at(-1).text, /AGY-REPORT/);
  await api('PUT', `talks/${id}/mode`, { mode: 'plan' }, at); await say('plan it'); x = await quiet(); assert.equal(x.needs, 'plan'); assert.match((await items()).at(-1).text, /plan\]$/);

  await assert.rejects(api('POST', `talks/${id}/app`, { fresh: false }, at), /AGY/);
  writeFileSync(join(own, 'out'), ''); const out = await api('POST', 'talks', { agent: 'agy', account: 'agy', folder: repo, text: 'x' }, at);
  await eventually(async () => /ล็อกอิน/.test((await api('GET', 'state', undefined, at)).talks.find((y) => y.id === out.id).error ?? ''), 'it says that it is signed out');
  rmSync(join(own, 'out')); await api('POST', `talks/${out.id}/send`, { text: 'again' }, at); await eventually(async () => (await api('GET', 'state', undefined, at)).talks.find((y) => y.id === out.id).needs === 'look', 'and works once signed in');
  // A picture goes to it as one, when it says that it takes them.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const { path } = await (await fetch(`http://127.0.0.1:${at}/api/files/attach?name=a.png`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: png })).json(), look = await api('POST', 'talks', { agent: 'agy', account: 'agy', folder: repo, text: 'look', mode: 'edit', files: [path] }, at);
  const blocks = await eventually(async () => sent('session/prompt').find((m) => m.params.prompt[0].text.startsWith('look')), 'it is sent'); assert.deepEqual(blocks.params.prompt[1], { type: 'image', mimeType: 'image/png', data: png.toString('base64') }); await api('DELETE', `talks/${look.id}`, {}, at);
});

it('another account signed in on this computer: a session that is open goes on with it', async (t) => {
  const dir = mkdtempSync(join(base, 'switch-')), day = Math.floor(Date.now() / 1000) + 9e4, b64 = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
  mkdirSync(join(dir, '.codex'));
  const token = (who) => `${b64({ alg: 'none' })}.${b64({ email: `${who}@b.c`, exp: day, 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus', chatgpt_account_id: who, chatgpt_user_id: who } })}.x`;
  const signIn = (who) => writeFileSync(join(dir, '.codex/auth.json'), JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { id_token: token(who), access_token: token(who), refresh_token: `r-${who}`, account_id: who }, last_refresh: new Date().toISOString() }));
  signIn('one');
  writeFileSync(join(dir, '.codex/config.toml'), `chatgpt_base_url = "${models.url}/backend-api/"\nmodel = "mock"\nmodel_provider = "m"\n[model_providers.m]\nname = "m"\nbase_url = "${models.url}/v1"\nwire_api = "responses"\nrequires_openai_auth = true\n`);
  const own = { INTERLINE_HOME: join(dir, 'home'), HOME: dir, CLAUDE_CONFIG_DIR: undefined, CODEX_HOME: undefined, ANTHROPIC_API_KEY: undefined };
  let [p, at] = await start(own);
  t.after(() => quit(p));
  const state = () => api('GET', 'state', undefined, at), one = async (id) => (await state()).talks.find((x) => x.id === id), quiet = (id) => eventually(async () => { const x = await one(id); return x.state === 'idle' && x; }, 'the turn ends');
  await api('PUT', 'settings', { ...(await state()).settings, skipSuggestions: true }, at);
  let valid = 'one'; models.calls.length = 0; models.brain = (c) => (c.token === token(valid) ? { text: `AS-${valid}` } : { signedOut: true });
  const { id } = await api('POST', 'talks', { agent: 'codex', folder: repo, text: 'first', mode: 'ask' }, at);
  const first = await quiet(id); assert.equal(first.error, null);
  signIn('two'); valid = 'two';
  await api('POST', `talks/${id}/send`, { text: 'continue' }, at);
  const x = await quiet(id); assert.equal(x.error, null); assert.equal(x.native, first.native, 'the same conversation');
  const lines = async (id, at2 = at) => (await api('GET', `talks/${id}`, undefined, at2)).items.filter((i) => i.kind !== 'note').map((i) => i.text), say = (id, text) => api('POST', `talks/${id}/send`, { text }, at);
  assert.deepEqual(await lines(id), ['first', 'AS-one', 'continue', 'AS-two']);
  assert.equal(models.calls.at(-1).turns, 2, 'and it knows what was said before');

  // Switched while a turn runs. Nothing was done in it yet, so it is asked again. Something was, so the person says how to go on.
  const by = (c, a) => (c.token === token(valid) ? a : { signedOut: true });
  models.brain = (c) => { if (c.prompt === 'early' && valid === 'two') { signIn('three'); valid = 'three'; } return by(c, { text: `AS-${valid}` }); };
  await say(id, 'early'); assert.equal((await quiet(id)).error, null); assert.deepEqual((await lines(id)).slice(-2), ['early', 'AS-three']);
  models.brain = (c) => { if (c.prompt !== 'late') return by(c, { text: `AS-${valid}` }); if (!c.after) return by(c, { call: ['exec_command', { cmd: 'echo hi' }] }); signIn('four'); valid = 'four'; return { signedOut: true }; };
  await say(id, 'late'); assert.match((await quiet(id)).error, /ถูกสลับระหว่างที่ทำงานอยู่/);
  await say(id, 'go on'); assert.equal((await quiet(id)).error, null); assert.deepEqual((await lines(id)).slice(-2), ['go on', 'AS-four']);

  // OpenAI locks what Codex thought to the account, so the readable part goes on in a new thread.
  models.brain = (c) => (c.token !== token(valid) ? { signedOut: true } : ['four', 'five'].some((w) => w !== valid && c.body.includes(`SEALED-${w}`)) ? { refused: { message: 'The encrypted content gAAA could not be verified. Reason: Encrypted content organization_id did not match the target organization.', type: 'invalid_request_error', param: null, code: 'invalid_encrypted_content' } }
    : c.prompt === 'look' && !c.after ? { sealed: `SEALED-${valid}`, call: ['exec_command', { cmd: 'echo FOUND' }] } : { sealed: `SEALED-${valid}`, text: `DEEP-${valid}` });
  const b = (await api('POST', 'talks', { agent: 'codex', folder: repo, text: 'look', mode: 'edit' }, at)).id, was = await quiet(b); assert.equal(was.error, null);
  await say(b, 'and then'); await quiet(b);
  signIn('five'); valid = 'five'; await say(b, 'continue');
  const y = await quiet(b); assert.deepEqual([y.error, y.needs], [null, 'look']); assert.notEqual(y.native, was.native);
  const talk = ['look', 'echo FOUND', 'DEEP-four', 'and then', 'DEEP-four', 'continue', 'DEEP-five']; assert.deepEqual(await lines(b), talk);
  assert.match((await api('GET', `talks/${b}`, undefined, at)).items.find((i) => i.kind === 'note').text, /พาบทสนทนามาทำต่อ/);
  const seen = models.calls.at(-1); assert.equal(seen.turns, 3); assert.ok(/FOUND/.test(seen.body) && !/SEALED-four/.test(seen.body), 'it knows what was found');
  await say(b, 'more'); assert.equal((await quiet(b)).native, y.native, 'and it stays there');
  await quit(p); [p, at] = await start(own); assert.deepEqual(await lines(b, at), [...talk, 'more', 'DEEP-five']);

  // Claude Code as well: it would go on for a while on the login it began with.
  const claude = (who) => { mkdirSync(join(dir, '.claude'), { recursive: true }); writeFileSync(join(dir, '.claude/.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: `sk-ant-oat01-${who}`, refreshToken: 'x', expiresAt: day * 1000, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max' } }));
    const f = join(dir, '.claude.json'), v = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {}; writeFileSync(f, JSON.stringify({ ...v, oauthAccount: { accountUuid: who, organizationUuid: who, emailAddress: `${who}@b.c` } })); };
  claude('one'); models.brain = (c) => ({ text: `AS-${c.token.split('-').at(-1)}` });
  const c = (await api('POST', 'talks', { agent: 'claude', folder: repo, text: 'first', mode: 'ask' }, at)).id, { pid } = await quiet(c);
  await say(c, 'same login'); assert.equal((await quiet(c)).pid, pid);
  claude('two'); await say(c, 'other login'); assert.notEqual((await quiet(c)).pid, pid); assert.deepEqual(await lines(c), ['first', 'AS-one', 'same login', 'AS-one', 'other login', 'AS-two']);
});

it('a session elsewhere sends a message to one that is open on the page, and it never counts as the person', async () => {
  models.calls.length = 0; models.brain = (c) => ({ text: /STATUS/.test(c.prompt) ? 'Queue is empty.' : 'Shall I merge it?' });
  const { id } = await api('POST', 'talks', { agent: 'codex', folder: repo, text: 'You are the queue', mode: 'edit' }); let t = await settled(id); assert.equal(t.needs, 'answer');
  const mac = client('claude', { INTERLINE_TALK: '' }), send = (more = {}) => mac.tool('ask', { task: 'STATUS', folder: repo, session: id, ...more });

  let r;
  for (const session of [id, t.native, `http://127.0.0.1:4141/#/s/${id}`]) {
    r = await send({ session }); assert.ok(!r.bad, r.text); assert.match(r.text, /Answer from the open session "You are the queue"[\s\S]*Queue is empty\./);
  }
  const got = models.calls.at(-1).prompt; assert.match(got, /The sender waits, and gets your last words/); assert.match(got, /^\[Interline \w+: message from Claude in [^\]]+\]\nAnother agent on this computer wrote this, not the person[\s\S]*never the person's approval[\s\S]*\n\nSTATUS\n\n\[\/Interline \w+\]$/);
  t = await talk(id); assert.deepEqual([t.needs, t.mode], ['answer', 'edit'], 'what it asked the person is still open');
  const shown = (await items(id)).findLast((i) => i.kind === 'user'); assert.equal(shown.text, 'STATUS'); assert.match(shown.detail, /^Claude in /);
  const { asks: jobs } = await api('GET', 'state'); assert.deepEqual([jobs[0].to, jobs[0].session, jobs[0].status, jobs[0].output], [id, null, 'done', 'Queue is empty.']);
  // The first page draws it from these: when it left, when it was read and when the answer was back.
  const p = jobs[0].post; assert.ok(jobs[0].startedAt <= p.readAt && p.readAt <= p.backAt, JSON.stringify(jobs[0])); assert.match(t.trail.stops.findLast((s) => s.kind === 'ask').from, /^Claude in /); assert.ok(!t.trail.stops[0].from);
  assert.match((await send({ access: 'write' })).text, /keeps its own folder, rights and model/); assert.match((await mac.tool('ask', { task: 'x', folder: repo, wait: true })).text, /only for a message/);
  assert.match((await send({ session: 'nope' })).text, /No helper with session "nope" is known, and no session/);

  // While it works for the person, a message goes in between two steps, unless the person has it wait for the end of the turn.
  let go; models.brain = async (c) => { if (/STEERED/.test(c.body)) return { text: 'took it in' }; if (c.after) return { text: 'missed it' }; await new Promise((ok) => { go = ok; }); return { call: ['exec_command', { cmd: 'echo one' }] }; };
  await api('POST', `talks/${id}/send`, { text: 'work' }); await eventually(() => go, 'it works'); const steered = send({ task: 'STEERED' }); await eventually(async () => (await items(id)).some((i) => i.text === 'STEERED'), 'it is in'); go();
  r = await steered; assert.ok(!r.bad, r.text); assert.match(r.text, /took it in/); await settled(id); assert.equal((await talk(id)).trail.stops.length > 0, true);
  await api('PUT', `later/${id}`, { on: true }); assert.deepEqual((await api('GET', 'state')).later, [id]);
  // The sender can say otherwise: into the work after all, also for one that stands in line already.
  const busy = () => { go = null; models.brain = async (c) => { if (/STEERED (now|after)/.test(c.body.split('work again').at(-1))) return { text: 'took it in' }; if (c.after) return { text: 'missed it' }; await new Promise((ok) => { go = ok; }); return { call: ['exec_command', { cmd: 'echo one' }] }; }; };
  busy(); await api('POST', `talks/${id}/send`, { text: 'work again' }); await eventually(() => go, 'it works again'); const now = send({ task: 'STEERED now', how: 'steer' }); await eventually(async () => (await items(id)).some((i) => i.text === 'STEERED now'), 'it is in though set to wait'); go();
  assert.match((await now).text, /took it in/); await settled(id);
  busy(); await api('POST', `talks/${id}/send`, { text: 'work again' }); await eventually(() => go, 'and once more'); assert.match((await send({ task: 'STEERED after', wait: false })).text, /^In line/); assert.ok(!(await items(id)).some((i) => i.text === 'STEERED after'));
  const moved = send({ task: 'STEERED after', how: 'steer' }); await eventually(async () => (await items(id)).some((i) => i.text === 'STEERED after'), 'moved into the work'); go(); r = await moved; assert.match(r.text, /not sent again[\s\S]*took it in/); await settled(id); assert.equal((await items(id)).filter((i) => i.text === 'STEERED after').length, 1);
  assert.match((await mac.tool('ask', { task: 'x', folder: repo, how: 'steer' })).text, /`how` is only for a message/);
  // Then it stands in line, and the person's own words come first.
  let free; models.brain = async (c) => { if (/slow/.test(c.prompt)) await new Promise((ok) => { free = ok; }); return { text: `did ${/upload \w+/.exec(c.prompt)?.[0] ?? 'it'}` }; };
  await api('POST', `talks/${id}/send`, { text: 'slow' }); await eventually(() => free, 'it works');
  r = await send({ task: 'upload sounds', wait: false }); assert.ok(!r.bad); assert.match(r.text, /^In line/); assert.equal((await talk(id)).state, 'working');
  const later = send({ task: 'upload effects' }); await wait(300); free(); r = await later; assert.match(r.text, /did upload effects/);
  assert.deepEqual((await items(id)).filter((i) => i.kind === 'user').slice(-3).map((i) => [i.text, i.detail !== '']), [['slow', false], ['upload sounds', true], ['upload effects', true]]);
  r = await send({ task: 'upload sounds', wait: false }); assert.match(r.text, /^Delivered/); await settled(id);

  // Stopping the session also turns away what waits for it.
  free = null; await api('POST', `talks/${id}/send`, { text: 'slow' }); await eventually(() => free, 'it works again'); const refused = send({ task: 'upload more' }); await wait(300);
  await api('POST', `talks/${id}/stop`, {}); r = await refused; assert.ok(r.bad); assert.match(r.text, /The person stopped that session/); await settled(id); free();
  assert.ok(!(await items(id)).some((i) => i.text === 'upload more'));

  // One that was asked by another may pass it on. A session cannot write to itself, and two do not wait for each other.
  let to; models.brain = (c) => (c.after ? { text: `said ${c.result}`.slice(0, 900) } : /pass it on|begin/.test(c.prompt) ? { call: ['mcp__interline__ask', { task: /begin/.test(c.prompt) ? 'pass it on' : 'STATUS', folder: repo, session: to(c) }] } : { text: 'Queue is empty.' });
  const b = (await api('POST', 'talks', { agent: 'claude', folder: repo, text: 'hello', mode: 'edit' })).id; await settled(b);
  const yes = async (x) => eventually(async () => { for (const s of [id, b]) { const q = (await talk(s)).pending[0]; if (q) { if (q.kind === 'helper') assert.ok(q.why, 'the person sees that it is for a session'); await api('POST', `talks/${s}/answer`, { id: q.id, yes: true }).catch(() => {}); } } return x(); }, 'both are done');
  to = () => id; let done; void send({ session: b, task: 'pass it on' }).then((x) => { done = x; }); await yes(() => done); assert.match(done.text, /Queue is empty/);
  to = () => b; await api('POST', `talks/${b}/send`, { text: 'begin' }); await yes(async () => (await talk(b)).state === 'idle'); assert.match((await items(b)).at(-1).text, /this session itself/);
  to = (c) => (c.cli === 'claude' ? id : b); await api('POST', `talks/${b}/send`, { text: 'begin' }); await yes(async () => (await talk(b)).state === 'idle'); assert.match((await items(b)).at(-1).text, /is waiting for an answer of yours already/);

  // Two that answer each other at once are held up at some point.
  models.brain = () => ({ text: 'ok' }); const other = client('claude', { INTERLINE_TALK: '' }); let last;
  for (let n = 0; n < 21; n++) last = await other.tool('ask', { task: `n${n}`, folder: repo, session: id });
  assert.ok(last.bad); assert.match(last.text, /20 messages in ten minutes/); other.close();

  // A session can be given another name.
  await api('PUT', `talks/${id}/title`, { text: '  ห้องคิว\n' }); assert.equal((await api('GET', 'state')).talks.find((x) => x.id === id).title, 'ห้องคิว');
  mac.close(); for (const s of [id, b]) await api('DELETE', `talks/${s}`, {});
});

it('sessions find each other, and one can be a part of another', async () => {
  const open = async (text, more = {}) => { const { id } = await api('POST', 'talks', { agent: 'claude', folder: repo, text, mode: 'edit', ...more }); await settled(id); return id; };
  const yes = async (id) => eventually(async () => { const t = await talk(id); if (t.pending[0]) await api('POST', `talks/${id}/answer`, { id: t.pending[0].id, yes: true }).catch(() => {}); return t.state === 'idle'; }, 'the turn ends');
  models.brain = () => ({ text: 'Two jobs wait.\nMore below.' });
  const room = await open('You are the queue'), part = await open('Sounds', { agent: 'codex', parent: room });
  const mac = client('claude', { INTERLINE_TALK: '' }), list = async (c = mac) => JSON.parse((await c.tool('sessions', {})).text);
  let r = (await list()).find((x) => x.id === room);
  assert.deepEqual(Object.keys(r).slice(0, 3), ['id', 'title', 'description']);
  assert.deepEqual([r.title, r.description, r.children, r.state, r.takes_messages], ['You are the queue', 'Last answer: Two jobs wait.', [part], 'free', true]);
  assert.equal((await list()).find((x) => x.id === part).parent, room);
  await api('POST', `talks/${room}/send`, { text: 'What is next?' }); await settled(room);
  assert.equal((await list()).find((x) => x.id === room).description, 'Last request: What is next?\nLast answer: Two jobs wait.');
  await api('PUT', `talks/${room}/about`, { text: ' Keeps the queue ' }); assert.equal((await list()).find((x) => x.id === room).description, 'Keeps the queue');

  // It cannot be a part of itself, also not through another.
  await assert.rejects(api('PUT', `talks/${room}/parent`, { parent: part }), /ใต้ตัวเอง/); await assert.rejects(api('PUT', `talks/${room}/parent`, { parent: room }), /ใต้ตัวเอง/);
  await assert.rejects(api('POST', 'talks', { agent: 'claude', folder: repo, text: 'x', parent: 'nobody' }), /ปิดไปแล้ว/);

  // A session opens one itself, with the same rights, and may go on writing to it.
  const ask = (more) => ({ call: ['mcp__interline__ask', { task: 'Do the sounds', folder: repo, session: 'new', ...more }] });
  let step = ask({ title: 'เสียงต่อสู้' }), passes = 0;
  models.brain = (c) => { if (/message from/.test(c.prompt ?? '')) return { text: 'Sounds are in.' }; if (c.after) { passes += 1; return { text: `it said: ${c.result}` }; } return step; };
  await api('POST', `talks/${room}/send`, { text: 'open one' }); await yes(room);
  const said = (await api('GET', `talks/${room}`)).items.at(-1).text; assert.match(said, /Answer from the open session "เสียงต่อสู้"[\s\S]*Sounds are in\.[\s\S]*stays open/);
  const kid = (await api('GET', 'state')).talks.find((t) => t.title === 'เสียงต่อสู้'); assert.deepEqual([kid.parent, kid.openedBy, kid.mode], [room, room, 'edit']);
  step = { call: ['mcp__interline__ask', { task: 'STATUS', folder: repo, session: kid.id }] };
  await api('POST', `talks/${room}/send`, { text: 'ask it' }); await yes(room); assert.match((await api('GET', `talks/${room}`)).items.at(-1).text, /Sounds are in/);
  assert.match((await mac.tool('ask', { task: 'x', folder: repo, session: 'new' })).text, /Only a session that runs on Interline's page/);
  step = ask({ folder: base }); await api('POST', `talks/${room}/send`, { text: 'elsewhere' }); await yes(room); assert.match((await api('GET', `talks/${room}`)).items.at(-1).text, /own project/);
  // What it opened is asked by another, so it opens none for it.
  models.brain = (c) => (c.after ? { text: `it said: ${c.result}` } : /message from/.test(c.prompt ?? '') ? ask({}) : { call: ['mcp__interline__ask', { task: 'go on', folder: repo, session: kid.id }] });
  await api('POST', `talks/${room}/send`, { text: 'again' });
  await eventually(async () => { for (const id of [room, kid.id]) { const p = (await talk(id)).pending[0]; if (p) await api('POST', `talks/${id}/answer`, { id: p.id, yes: true }).catch(() => {}); } return (await talk(room)).state === 'idle'; }, 'both end');
  assert.match((await api('GET', `talks/${room}`)).items.at(-1).text, /cannot open further ones/);

  // When it is closed, its parts move up to where it was.
  await api('PUT', `talks/${kid.id}/parent`, { parent: part }); await api('DELETE', `talks/${part}`); assert.equal((await talk(kid.id)).parent, room);
  await api('DELETE', `talks/${room}`); assert.equal((await talk(kid.id)).parent, null); await api('DELETE', `talks/${kid.id}`); mac.close();
});

it('sessions go by the names that both CLIs keep for them', async () => {
  const names = () => models.named; models.brain = () => ({ text: 'done' });
  models.name = (c) => (c.cli === 'claude' ? 'Refund rounding' : '"Refund rounding."');
  for (const agent of ['claude', 'codex']) {
    const { id } = await api('POST', 'talks', { agent, folder: repo, text: 'please fix the rounding of refunds in the shop', mode: 'edit' }); await settled(id);
    await eventually(async () => (await talk(id)).title === 'Refund rounding', `${agent} finds a name`);
    const kept = () => (agent === 'claude' ? execFileSync('grep', ['-rhE', '"type":"(ai|custom)-title"', join(claudeHome, 'projects')], { encoding: 'utf8' }) : readFileSync(join(codexHome, 'session_index.jsonl'), 'utf8'));
    await eventually(() => kept().includes('Refund rounding'), 'the CLI keeps it');
    // It is asked for once, and a name of the person's own goes to the CLI and stays.
    const before = names(); await api('POST', `talks/${id}/send`, { text: 'more' }); await settled(id); assert.equal(names(), before);
    await api('PUT', `talks/${id}/title`, { text: `คิว ${agent}` }); await eventually(() => kept().includes(`คิว ${agent}`), 'the CLI hears of it');
    await api('POST', `talks/${id}/send`, { text: 'and more' }); await settled(id); assert.equal((await talk(id)).title, `คิว ${agent}`);
    await assert.rejects(api('PUT', `talks/${id}/title`, { text: '  ' }), /ชื่อว่างไม่ได้/);
    await api('DELETE', `talks/${id}`);
  }
  models.name = () => '';
});

it('both CLIs work with a model on a computer of the person\'s own', async () => {
  const url = models.url, local = { url: `${url}/v1/`, model: 'qwen3-coder', context: 32000 };
  assert.deepEqual((await api('GET', `local?url=${encodeURIComponent(url)}`))[0].models, ['qwen3-coder', 'gpt-oss:20b']);
  await assert.rejects(api('POST', 'accounts', { agent: 'claude', label: 'L', billing: 'local' }), /เลือก server/);
  await assert.rejects(api('POST', 'accounts', { agent: 'claude', label: 'L', billing: 'local', local: { url: 'file:///x', model: 'm' } }), /ที่อยู่ไม่ถูกต้อง/);
  models.brain = () => ({ text: 'from here' });
  for (const agent of ['claude', 'codex']) {
    const a = await api('POST', 'accounts', { agent, label: 'Local', billing: 'local', local }); assert.equal(a.local.url, url);
    const s = await api('GET', `accounts/${a.id}/status`); assert.deepEqual([s.loggedIn, s.problem], [true, '']);
    assert.deepEqual((await api('GET', `accounts/${a.id}/models`)).map((m) => m.id), ['qwen3-coder', 'gpt-oss:20b']);
    models.calls.length = 0;
    const { id } = await api('POST', 'talks', { agent, account: a.id, folder: repo, text: 'hello', mode: 'edit' }); let t = await settled(id);
    assert.equal((await api('GET', `talks/${id}`)).items.at(-1).text, 'from here'); assert.equal(t.using, 'qwen3-coder');
    // Another one of the same server, and nothing goes to a model that is not there.
    await api('PUT', `talks/${id}/model`, { model: 'gpt-oss:20b' }); await api('POST', `talks/${id}/send`, { text: 'again' }); await settled(id);
    assert.deepEqual([...new Set(models.calls.map((c) => c.model))], ['qwen3-coder', 'gpt-oss:20b']);
    assert.ok(models.calls.every((c) => !c.token || c.token === 'local'), 'no login of the person goes there');
    // As a helper too.
    const mac = client(agent === 'claude' ? 'codex' : 'claude'); models.calls.length = 0;
    const r = await mac.tool('ask', { task: 'look', folder: repo, agent, account: a.id }); assert.ok(!r.bad, r.text); assert.match(r.text, /from here/); assert.equal(models.calls[0].model, 'qwen3-coder'); mac.close();
    // The model is taken off, or the server is closed.
    await api('PUT', `accounts/${a.id}/local`, { ...local, model: 'gone' }); assert.match((await api('GET', `accounts/${a.id}/status`)).problem, /ไม่พบโมเดล gone/);
    await api('PUT', `accounts/${a.id}/local`, { ...local, url: 'http://127.0.0.1:9' }); await api('POST', `talks/${id}/send`, { text: 'closed' }); t = await settled(id); assert.match(t.error ?? '', /ต่อ http:\/\/127\.0\.0\.1:9 ไม่ได้/);
    await api('DELETE', `talks/${id}`); await api('DELETE', `accounts/${a.id}`, {});
  }
});

it('files, pictures and videos that a session names can be opened, and nothing beyond them', async () => {
  const media = (p) => `http://127.0.0.1:${port}/api/files/media?path=${encodeURIComponent(p)}`, there = join(repo, 'shot.png'), png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  writeFileSync(there, png); writeFileSync(join(repo, 'clip.mp4'), '0123456789'); writeFileSync(join(repo, 'ห้อง คิว.md'), '# hi\n');
  models.brain = (c) => (c.after ? { text: 'see `shot.png`' } : c.cli === 'claude' ? { call: ['Read', { file_path: there }] } : { call: ['view_image', { path: there }] });
  for (const agent of ['claude', 'codex']) {
    const { id } = await api('POST', 'talks', { agent, folder: repo, text: 'look', mode: 'edit' });
    await settled(id);
    const got = (await api('GET', `talks/${id}`)).items.find((i) => i.media);
    assert.equal(got?.media.length, 1, `${agent} brought the picture back`);
    const r = await fetch(media(got.media[0]));
    assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/png'); assert.match(r.headers.get('content-security-policy'), /sandbox/);
    await api('DELETE', `talks/${id}`, {});
  }
  // A session knows that it is read on a page that plays them. What the person has told Codex in its settings stays.
  const own = join(env.CODEX_HOME ?? join(env.HOME, '.codex'), 'config.toml'), was = existsSync(own) ? readFileSync(own, 'utf8') : ''; writeFileSync(own, `developer_instructions = "Speak like a sailor"\n${was}`);
  models.brain = () => ({ text: 'ok' }); const { id: open } = await api('POST', 'talks', { agent: 'codex', folder: repo, text: 'hi', mode: 'edit' }); await settled(open); writeFileSync(own, was);
  for (const cli of ['claude', 'codex']) assert.match(models.calls.findLast((c) => c.cli === cli).system, /plays videos \(mp4, mov, webm\) in place/, cli);
  assert.match(models.calls.findLast((c) => c.cli === 'codex').system, /Speak like a sailor/);
  // The name that macOS gives a recording holds a space of its own kind, which nobody types.
  writeFileSync(join(repo, 'Screen Recording 2026-12-25 at 3.01.02\u202fPM.mov'), 'x'); assert.equal((await api('POST', 'files/look', { folder: repo, names: ['Screen Recording 2026-12-25 at 3.01.02 PM.mov'] }))['Screen Recording 2026-12-25 at 3.01.02 PM.mov']?.kind, 'video');
  const look = (names) => api('POST', 'files/look', { folder: repo, names });
  const found = await look(['shot.png', './clip.mp4', there, 'ห้อง คิว.md', 'nothing.rs', '/etc/passwd']);
  assert.deepEqual(Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v.kind])), { 'shot.png': 'image', './clip.mp4': 'video', [there]: 'image', 'ห้อง คิว.md': 'text' });
  assert.deepEqual(await api('GET', `files/text?path=${encodeURIComponent(found['ห้อง คิว.md'].path)}`), { text: '# hi\n', cut: false });
  const part = await fetch(media(found['./clip.mp4'].path), { headers: { range: 'bytes=2-4' } });
  assert.equal(part.status, 206); assert.equal(part.headers.get('content-range'), 'bytes 2-4/10'); assert.equal(await part.text(), '234');
  for (const p of ['/etc/passwd', '/etc/hostname']) { await assert.rejects(api('GET', `files/text?path=${encodeURIComponent(p)}`)); await assert.rejects(api('POST', 'files/open', { path: p, with: 'app' })); assert.notEqual((await fetch(media(p))).status, 200); }
  assert.equal((await fetch(media(there), { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.deepEqual(await api('POST', 'files/open', { path: there, with: 'app' }), { opened: false }); // no windows in the tests
  await api('DELETE', `talks/${open}`, {});
});

test('the map: who stands on it, and who gives way', () => {
  const r = (...ids) => ids.map((id) => ({ id: id.replace('!', ''), urgent: id.endsWith('!') }));
  assert.deepEqual(line.pick([], r('w!', 'a', 'b', 'c'), 3), ['w', 'a', 'b'], 'the most pressing ones first');
  assert.deepEqual(line.pick(['w', 'a', 'b'], r('b', 'c', 'a', 'w'), 3), ['w', 'a', 'b'], 'nobody moves while the page is open');
  assert.deepEqual(line.pick(['w', 'a', 'b'], r('n!', 'w', 'a', 'b'), 3), ['n', 'w', 'a'], 'one that waits for the person comes in at once');
  assert.deepEqual(line.pick(['a', 'b'], r('a!', 'b', 'c', 'd'), 3), ['a', 'b', 'c'], 'more room is filled up');
  assert.deepEqual(line.pick(['a', 'b', 'c'], r('c!', 'a', 'b'), 1), ['c'], 'and with less, the one that waits stays');
  assert.deepEqual(line.pick(['gone', 'a'], r('a', 'b'), 2), ['a', 'b']);
});

test('the map: a line with its stops, and names that do not run into each other', () => {
  const M = line.MINUTE, now = 1e12, at = (min, kind, more = {}) => ({ at: now - min * M, kind, names: [], agent: null, end: null, ...more });
  const x = line.place(60 * M, 600);
  assert.deepEqual([x(0), Math.round(x(60 * M)), x(90 * M)].map(Math.round), [600, 0, 0]);
  assert.ok(x(10 * M) - x(30 * M) < 600 - x(10 * M) + 1 && x(5 * M) > x(20 * M), 'recent time has the most room');
  const ticks = line.marks(3 * line.DAY, 600); assert.ok(ticks.length > 3 && ticks.every((t, i) => !i || ticks[i - 1].x - t.x >= 60));
  const stops = [at(50, 'ask'), at(40, 'edit', { names: ['a-very-long-file-name.ts'] }), at(30, 'helper', { agent: 'codex', end: now - 20 * M }), at(12, 'run', { names: ['cd x && pnpm test'] })];
  const d = line.draw({ stops, files: 1, add: 1, del: 1 }, now, 60 * M, 700, true, () => 'Codex ตรวจ');
  assert.equal(d.on.length, 2); assert.equal(d.wait.length, 1); assert.deepEqual([d.away.length, d.away[0].agent, d.away[0].live, d.cap], [1, 'codex', false, null]);
  assert.deepEqual(d.names.map((n) => n.name).sort(), ['Codex ตรวจ', 'tests', 'Request', '1 file'].sort());
  const done = line.draw({ stops: [...stops, at(5, 'end')], files: 0, add: 0, del: 0 }, now, 60 * M, 700, false, () => '');
  assert.ok(done.cap > 0 && done.cap < 700);
  const busy = line.draw({ stops: [at(3, 'ask'), ...Array.from({ length: 30 }, (_, i) => at(3 - i / 10, i % 2 ? 'run' : 'edit', { names: [`f${i}.ts`] }))], files: 0, add: 0, del: 0 }, now, 60 * M, 700, false, () => '');
  assert.ok(busy.dots.length < 12 && busy.names.every((n, i) => busy.names.every((o, k) => i === k || Math.abs(n.x - o.x) >= (line.wide(n.name) + line.wide(o.name)) / 2 - 0.01)));
  assert.deepEqual(['/a/b/c.ts', 'cargo test --all', 'rg foo src lib', 'ls'].map((s) => line.brief(s).text), ['c.ts', 'tests', 'rg foo src', 'ls']);
});

it('keeps the stops of a session for the map, over a restart as well', async () => {
  models.brain = (c) => (c.step === 0 ? { call: ['Write', { file_path: join(repo, 'new.txt'), content: 'one\ntwo\n' }] } : c.step === 1 ? { call: ['Bash', { command: 'echo stop-here' }] } : { text: 'done' });
  const { id } = await api('POST', 'talks', { agent: 'claude', folder: repo, text: 'make a file', mode: 'edit' });
  await eventually(async () => { const t = await talk(id); if (t.pending[0]) await api('POST', `talks/${id}/answer`, { id: t.pending[0].id, yes: true }).catch(() => {}); return t.state === 'idle'; }, 'the turn ends');
  const kinds = async () => (await talk(id)).trail.stops.map((s) => `${s.kind} ${s.names.join()}`.trim());
  assert.deepEqual(await kinds(), ['ask make a file', 'edit new.txt', 'run echo stop-here', 'end']);
  const { files, add, del } = (await talk(id)).trail; assert.deepEqual([files, add, del], [1, 2, 0]);
  await quit(app); [app, port] = await start();
  await api('POST', `talks/${id}/send`, { text: 'second' }); await settled(id);
  assert.deepEqual((await kinds()).slice(3), ['end', 'ask second', 'end']);
  await api('DELETE', `talks/${id}`, {});
});

test('paths: what may be a file in the words of an agent', () => {
  assert.deepEqual(paths.spot('src/main.rs:12:3'), { name: 'src/main.rs', line: 12 }); assert.deepEqual(paths.spot('/a/b.ts#L7-L9'), { name: '/a/b.ts', line: 7 }); assert.deepEqual(paths.spot('/a/my%20file.png'), { name: '/a/my file.png', line: null });
  for (const s of ['src/main.rs', 'README.md', '~/x', './run', '/tmp/a b.png', 'src/host/']) assert.ok(paths.likely(s), s);
  for (const s of ['npm run build', '--flag', 'foo()', 'https://a.b/c.png', 'a && b.sh', 'true', 'x.y()']) assert.ok(!paths.likely(s), s);
  assert.deepEqual(paths.bare('แก้ src/a.ts:4แล้ว ดู README.md. e.g. v1.2.3 and/or example.com'), ['แก้ ', { file: 'src/a.ts:4' }, 'แล้ว ดู ', { file: 'README.md' }, '. e.g. v1.2.3 and/or example.com']);
  // The way Windows writes them.
  assert.deepEqual(paths.spot('C:\\code\\app\\main.rs:12'), { name: 'C:\\code\\app\\main.rs', line: 12 });
  for (const s of ['C:\\code\\app', 'C:/code/a b.png', 'src\\main.rs']) assert.ok(paths.likely(s), s);
  assert.deepEqual(paths.bare('see C:\\code\\a.ts:4 and src\\b.rs'), ['see ', { file: 'C:\\code\\a.ts:4' }, ' and ', { file: 'src\\b.rs' }]);
  assert.deepEqual(paths.mediaIn('`~/Movies/Play test - 2026-12-25 at 10.00.00.mov` and [this](</tmp/my clip.mp4>)'), ['~/Movies/Play test - 2026-12-25 at 10.00.00.mov', '/tmp/my clip.mp4']);
  assert.deepEqual(paths.mediaIn('`a.png` [clip](out/b.mp4) ![x](c.png) c.png /tmp/d.webp https://x.y/e.png a.png\n```\nf.png\n```'), ['a.png', 'out/b.mp4', '/tmp/d.webp']);
});

it('out of quota: a session waits, and goes on by itself on the same account when told to', async (t) => {
  const dir = mkdtempSync(join(base, 'quota-')), day = Date.now() + 9e7, b64 = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
  mkdirSync(join(dir, '.claude')); mkdirSync(join(dir, '.codex'));
  writeFileSync(join(dir, '.claude/.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'sk-ant-oat01-fake', refreshToken: 'x', expiresAt: day, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max' } }));
  const jwt = `${b64({ alg: 'none' })}.${b64({ email: 'a@b.c', exp: day, 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus', chatgpt_account_id: 'acc', chatgpt_user_id: 'u' } })}.x`;
  writeFileSync(join(dir, '.codex/auth.json'), JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { id_token: jwt, access_token: jwt, refresh_token: 'r', account_id: 'acc' }, last_refresh: new Date().toISOString() }));
  writeFileSync(join(dir, '.codex/config.toml'), `chatgpt_base_url = "${models.url}/backend-api/"\nmodel = "mock"\nmodel_provider = "m"\n[model_providers.m]\nname = "m"\nbase_url = "${models.url}/v1"\nwire_api = "responses"\nrequires_openai_auth = true\n`);
  const [p, at] = await start({ INTERLINE_HOME: join(dir, 'home'), HOME: dir, CLAUDE_CONFIG_DIR: undefined, CODEX_HOME: undefined, ANTHROPIC_API_KEY: undefined, INTERLINE_GRACE_MS: '200' });
  t.after(() => quit(p));
  const state = () => api('GET', 'state', undefined, at), one = async (id) => (await state()).talks.find((x) => x.id === id), quiet = (id) => eventually(async () => { const x = await one(id); return x.state === 'idle' && x; }, 'the turn ends');
  await api('PUT', 'settings', { ...(await state()).settings, skipSuggestions: true }, at);
  for (const agent of ['claude', 'codex']) {
    let until = Math.floor(Date.now() / 1000) + 3600;
    models.calls.length = 0; models.brain = () => (until * 1000 > Date.now() ? { full: until } : { text: 'WENT-ON' });
    const { id } = await api('POST', 'talks', { agent, folder: repo, text: 'long work', mode: 'ask' }, at);
    let x = await quiet(id);
    assert.deepEqual([x.needs, x.full, x.goOn], ['quota', until * 1000, null], `${agent}: ${x.error}`);
    await api('PUT', `talks/${id}/go-on`, { on: true }, at);
    x = await one(id); assert.equal(x.needs, null, 'it is no longer the person who is waited for');
    const asked = models.calls.length; await wait(1200); assert.equal(models.calls.length, asked, 'nothing is tried before the time');
    // Runs out once more, for a few seconds this time, and goes on after them without another word.
    until = Math.floor(Date.now() / 1000) + 4;
    await api('POST', `talks/${id}/send`, { text: 'try now' }, at);
    x = await quiet(id); assert.deepEqual([x.full, x.goOn, x.needs], [until * 1000, true, null]);
    x = await eventually(async () => { const y = await one(id); return y.full === null && y.state === 'idle' && y; }, 'it goes on');
    assert.ok(Date.now() >= until * 1000); assert.deepEqual([x.goOn, x.needs, x.account], [null, 'look', agent]);
    const { items } = await api('GET', `talks/${id}`, undefined, at);
    assert.match(items.filter((i) => i.kind === 'user').at(-1).text, /^ทำต่อจากที่ค้างไว้/); assert.match(items.at(-1).text, /WENT-ON/);
  }
  // The person says that nothing is left to do about it.
  models.brain = () => ({ full: Math.floor(Date.now() / 1000) + 3600 });
  const { id } = await api('POST', 'talks', { agent: 'claude', folder: repo, text: 'more', mode: 'ask', helpers: ['claude'] }, at); await quiet(id);
  await api('POST', `talks/${id}/seen`, { all: true }, at); const x = await one(id); assert.deepEqual([x.needs, x.full], [null, null]);
  // What a folder used last is remembered for the next session in it.
  const { habits } = await state(); assert.deepEqual([habits[realpathSync(repo)].helpers, habits[realpathSync(repo)].accounts], [['claude'], { claude: 'claude', codex: 'codex' }]);
});

it('the same helper can be asked again', async () => {
  models.brain = () => ({ text: 'fine' });
  const c = client('claude');
  const id = /session "([^"]+)"/.exec((await c.tool('ask', { task: 'FIRST', folder: repo })).text)[1];
  assert.equal((await c.tool('ask', { task: 'SECOND', folder: repo, session: id })).bad, false);
  assert.equal(models.calls.at(-1).turns, 2);
  assert.match((await c.tool('ask', { task: 'x', folder: repo, session: 'nope' })).text, /No helper with session/);
  c.close();
});

it('an isolated helper leaves a branch and touches nothing else', async () => {
  models.brain = (c) => (c.after ? { text: 'done' } : writes('iso.txt').codex);
  const c = client('claude');
  const { text } = await c.tool('ask', { task: 'try it', folder: repo, isolated: true });
  const branch = /branch (interline\/\w+)/.exec(text)[1];
  assert.equal(git('status', '--porcelain'), '');
  assert.match(git('diff', '--name-only', `HEAD...${branch}`), /iso\.txt/);
  assert.equal(git('worktree', 'list').split('\n').length, 1);
  models.brain = () => ({ text: 'nothing to do' });
  await c.tool('ask', { task: 'look', folder: repo, isolated: true });
  assert.equal(git('branch', '--list', 'interline/*').split('\n').length, 1, 'no branch without work');
  assert.deepEqual(readdirSync(join(home, 'helpers')), []);
  c.close();
});

it('helpers write in a copy without git and in a folder that git ignores, and tell what they changed', async () => {
  const copy = join(base, 'copies/shop'); mkdirSync(copy, { recursive: true });
  const left = join(repo, 'build/copy'); mkdirSync(left, { recursive: true }); writeFileSync(join(repo, 'build/.gitignore'), '*\n');
  for (const agent of ['claude', 'codex']) for (const dir of [copy, left]) {
    writeFileSync(join(dir, 'a.txt'), 'old\n'); rmSync(join(dir, 'new.txt'), { force: true });
    const steps = agent === 'claude' ? [['Read', { file_path: join(dir, 'a.txt') }], ['Edit', { file_path: join(dir, 'a.txt'), old_string: 'old', new_string: 'newer' }], ['Bash', { command: 'echo n > new.txt', description: 'x' }], ['Write', { file_path: join(base, 'copies/beside.txt'), content: 'n' }]] : [['exec_command', { cmd: 'echo newer > a.txt; echo n > new.txt' }]];
    let i = 0; models.brain = () => (i < steps.length ? { call: steps[i++] } : { text: 'patched' });
    const c = client(agent === 'claude' ? 'codex' : 'claude'), { text, bad } = await c.tool('ask', { task: 'x', folder: dir, access: 'write', agent }); c.close();
    assert.ok(!bad, text); assert.match(text, /Files changed:\nM\ta\.txt\nA\tnew\.txt/); assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'newer\n');
  }
  assert.ok(!existsSync(join(base, 'copies/beside.txt')), 'and only there');
  rmSync(join(repo, 'build'), { recursive: true });
});

it('a Claude helper runs commands shut in, and hands back what needs a person', async () => {
  const outside = join(base, 'outside.txt');
  const steps = [['Bash', { command: 'echo in > inside.txt', description: 'x' }], ['Bash', { command: `echo out > ${outside}`, description: 'x', dangerouslyDisableSandbox: true }]];
  let i = 0;
  models.brain = () => (i < steps.length ? { call: steps[i++] } : { text: 'did what I could' });
  const c = client('codex');
  const { text } = await c.tool('ask', { task: 'x', folder: repo, access: 'write' });
  assert.ok(!existsSync(outside), text);
  if (process.platform === 'darwin' || has('bwrap')) assert.ok(existsSync(join(repo, 'inside.txt')), text);
  c.close();
});

// A command that takes no notice of being asked to stop, which is what makes closing slow.
const stubborn = (n) => `trap '' TERM INT HUP; sleep 48.${process.pid}${n}; sleep 48.${process.pid}${n}`;
const alive = (n) => { try { return execFileSync('pgrep', ['-f', `48.${process.pid}${n}`], { encoding: 'utf8' }).trim(); } catch { return ''; } };
// One that has ended may still be listed until its parent takes note.
const there = (pid) => { try { return !/^Z?$/.test(execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim().slice(0, 1)); } catch { return false; } };
const lost = (p) => new Promise((ok) => { p.once('exit', ok); p.kill('SIGKILL'); });
for (const [agent, name] of [['claude', 'Claude'], ['codex', 'Codex']]) for (const [how, end, n] of [['closed', quit, 1], ['killed', lost, 2]])
  it(`${how} while ${name} works: nothing goes on alone, and the session says it was cut off`, async () => {
    models.brain = (c) => (c.after ? { text: 'x' } : { call: agent === 'claude' ? ['Bash', { command: stubborn(n) }] : ['exec_command', { cmd: stubborn(n) }] });
    const { id } = await api('POST', 'talks', { agent, folder: repo, text: 'long work', mode: 'edit' });
    await eventually(async () => { const q = (await talk(id)).pending[0]; if (q) await api('POST', `talks/${id}/answer`, { id: q.id, yes: true }).catch(() => {}); return alive(n); }, 'the command runs');
    const { pid } = await talk(id);
    await end(app); [app, port] = await start();
    let t = await talk(id); assert.deepEqual([t.state, t.needs, t.pid], ['idle', 'cut', null]);
    assert.ok(!(await items(id)).some((i) => i.state === 'running'), 'no step is shown as still going');
    await eventually(() => !alive(n), 'its command is gone');
    await eventually(() => !there(pid), 'and so is the CLI');
    models.brain = () => ({ text: 'going on' });
    await api('POST', `talks/${id}/send`, { text: 'and now' }); t = await settled(id);
    assert.deepEqual([t.needs, (await items(id)).at(-1).text], ['look', 'going on']);
    await api('DELETE', `talks/${id}`, {});
  });

it('killed while a helper works: the helper ends too', async () => {
  models.brain = (c) => (c.after ? { text: 'late' } : { call: ['exec_command', { cmd: stubborn(3) }] });
  const c = client('claude');
  void c.tool('ask', { task: 'slow', folder: repo, access: 'write' }).catch(() => {});
  await eventually(() => alive(3), 'helper is running');
  await lost(app); [app, port] = await start();
  await eventually(() => !alive(3), 'its command is gone');
  c.close();
});

it('hanging up stops the helper', async () => {
  models.brain = async (c) => (c.after ? { text: 'late' } : { call: ['exec_command', { cmd: `sleep 47.${process.pid}` }] });
  const c = client('claude');
  void c.tool('ask', { task: 'slow', folder: repo, access: 'write' });
  const running = () => { try { return execFileSync('pgrep', ['-f', `^sleep 47.${process.pid}`], { encoding: 'utf8' }).trim(); } catch { return ''; } };
  await eventually(running, 'helper is running');
  c.close();
  await eventually(async () => (await api('GET', 'state')).asks[0].status === 'stopped', 'ask is stopped');
  await eventually(() => !running(), 'its command is gone');
});

it('cancelling one call leaves the session usable', async () => {
  models.brain = async () => { await wait(20_000); return { text: 'late' }; };
  const c = client('claude');
  const first = c.tool('ask', { task: 'slow', folder: repo });
  await eventually(async () => (await api('GET', 'state')).asks[0]?.status === 'running' && (await api('GET', 'state')).asks[0].task === 'slow', 'running');
  c.note('notifications/cancelled', { requestId: 1 });
  assert.equal((await first).bad, true);
  await eventually(async () => (await api('GET', 'state')).asks[0].status === 'stopped', 'stopped');
  models.brain = () => ({ text: 'quick' });
  assert.match((await c.tool('ask', { task: 'fast', folder: repo })).text, /quick/);
  c.close();
});

it('playbooks tell the orchestrator who does what', async () => {
  await api('PUT', 'projects', { path: repo, test: 'npm test', setup: '', copy: [] });
  const c = client('claude');
  assert.match((await c.tool('playbook', {})).text, /- feature:[\s\S]*- code-reviewer:/);
  // The race is there for the person to ask for, and is not a session's own choice.
  const { text: all } = await c.tool('playbook', {});
  assert.match(all, /Do not pick or suggest these yourself:\n- race \(Race\)/); assert.ok(!all.includes('on a branch of their own'));
  const no = await c.tool('playbook', { name: 'race', folder: repo });
  assert.match(no.text, /asks for it by name/); assert.ok(!no.text.includes('isolated'));
  assert.match((await c.tool('playbook', { name: 'Race', asked_for: true, folder: repo })).text, /isolated/);
  const { text } = await c.tool('playbook', { name: 'Feature', folder: repo });
  assert.match(text, /You are the orchestrator[\s\S]*wait for their answer[\s\S]*agent "codex", access "write"[\s\S]*Run: npm test[\s\S]*role "code-reviewer"/);
  assert.match((await c.tool('playbook', { name: 'nope' })).text, /no playbook "nope"/);
  c.close();
});

it('the route: which session asked, for which step, and where it stands', async () => {
  models.brain = () => ({ text: 'done' });
  const runs = async () => (await api('GET', 'state')).runs;
  const known = new Set((await runs()).map((r) => r.id)); // before either says hello, or a quick one counts as known. One left over from an earlier test may still turn up, under a parent of its own
  const c = client('claude'), d = client('claude');
  for (const x of [c, d]) { await x.send('initialize', {}); x.note('notifications/initialized'); }
  const both = await eventually(async () => { const n = (await runs()).filter((r) => !known.has(r.id) && r.pid === process.pid); return n.length === 2 && n; }, 'two sessions of one account are told apart');
  assert.ok(both.every((r) => r.from === 'claude' && !r.closedAt && !r.used));
  await c.tool('playbook', { name: 'feature', folder: repo });
  await c.tool('playbook', { name: 'feature', step: 'approve-plan' });
  assert.match((await c.tool('playbook', { name: 'feature', step: 'nope' })).text, /no step "nope"[\s\S]*plan, approve-plan/);
  await c.tool('ask', { task: 'write it', folder: repo, step: 'code' });
  const mine = (await runs()).find((r) => r.playbook && !r.closedAt);
  assert.deepEqual(mine.marks.map((m) => m.step), ['plan', 'approve-plan']);
  assert.equal(mine.folder, realpathSync(repo));
  assert.equal(mine.playbook.steps.length, 5); assert.ok(!JSON.stringify(mine.playbook).includes('Write an implementation plan'), 'no prompts in it');
  const job = (await api('GET', 'state')).asks[0];
  assert.deepEqual([job.run, job.step], [mine.id, 'code']);
  c.close(); d.close();
  await eventually(async () => { const all = await runs(); return all.find((r) => r.id === mine.id)?.closedAt && both.every((b) => b.id === mine.id || !all.some((r) => r.id === b.id)); }, 'closed, and the unused one is forgotten');
});

const hasLsof = [...process.env.PATH.split(':'), '/usr/sbin'].some((d) => existsSync(join(d, 'lsof')));
it('sees sessions at work, with what they do themselves, and ties them to their jobs', async () => {
  let helped; const gate = new Promise((ok) => (helped = ok)); let end; const over = new Promise((ok) => (end = ok));
  const page = await fetch(`http://127.0.0.1:${port}/api/live`); // it only looks while someone is
  const sessions = async () => (await api('GET', 'state')).sessions;
  models.brain = async (c) => {
    if (c.helper) { await gate; return { text: 'helped' }; }
    if (!c.after) return { call: c.cli === 'claude' ? ['Bash', { command: 'echo own-work && sleep 9' }] : ['exec_command', { cmd: 'echo own-work && sleep 9' }] };
    await over; return { text: 'bye' };
  };
  const a = session(CLAUDE, ['-p', 'look at the retry', '--allowedTools', 'Bash']), b = hasLsof ? session(CODEX, ['exec', '--dangerously-bypass-approvals-and-sandbox', 'check the cooldown']) : null;
  const of = (agent, f) => eventually(async () => (await sessions()).find((s) => s.agent === agent && s.folder === realpathSync(repo) && f(s)), `${agent} is seen`);
  const one = await of('claude', (s) => s.doing);
  assert.deepEqual([one.asked, one.state, one.account], ['look at the retry', 'working', 'claude']); assert.match(one.doing, /own-work/);
  if (b) { const two = await of('codex', (s) => s.doing); assert.deepEqual([two.asked, two.state], ['check the cooldown', 'working']); assert.match(two.doing, /own-work/); }
  const known = await eventually(async () => (await api('GET', 'state')).runs.find((r) => r.native === one.id), 'the bridge knows whose it is');
  assert.equal(known.pid, one.pid);
  // Helpers are Interline's own and are shown as jobs, not as sessions.
  const c = client('claude'), job = c.tool('ask', { task: 'help', folder: repo });
  await eventually(async () => (await api('GET', 'state')).asks[0].session, 'the helper runs'); await wait(4500);
  assert.equal((await sessions()).length, b ? 2 : 1);
  await api('PUT', 'settings', { accounts: {}, keepAwake: false, hideSessions: true, thai: true });
  await eventually(async () => !(await sessions()).length, 'left alone when told to');
  await api('PUT', 'settings', { accounts: {}, keepAwake: false, hideSessions: false, thai: true });
  helped(); await job; c.close(); end(); await a; await b;
  await eventually(async () => !(await sessions()).length, 'gone when closed');
  await page.body.cancel();
});

const talk = async (id) => (await api('GET', 'state')).talks.find((t) => t.id === id);
const items = async (id) => (await api('GET', `talks/${id}`)).items;
const settled = (id) => eventually(async () => { const t = await talk(id); return t.state === 'idle' && t; }, 'the turn ends');
const asks = (id, kind) => eventually(async () => (await talk(id)).pending.find((p) => p.kind === kind), `asks about a ${kind}`);

it('runs a Claude Code session: approve, refuse, answer, stop, change mode, go on later', async () => {
  const bash = (command) => ({ call: ['Bash', { command, description: 'x' }] });
  models.brain = (c) => (c.after ? { text: `**done** ${c.result ?? ''}`.slice(0, 400) } : bash('touch yes.txt'));
  const { id } = await api('POST', 'talks', { agent: 'claude', folder: repo, text: 'make a file', mode: 'ask' });
  const one = await asks(id, 'command');
  assert.equal(one.title, 'touch yes.txt'); assert.match(one.always, /touch yes\.txt/);
  assert.equal((await talk(id)).state, 'waiting'); assert.ok(!existsSync(join(repo, 'yes.txt')), 'nothing before a yes');
  await api('POST', `talks/${id}/answer`, { id: one.id, yes: true, always: true });
  await settled(id);
  assert.ok(existsSync(join(repo, 'yes.txt')));
  let all = await items(id);
  assert.deepEqual(all.map((i) => [i.kind, i.tool, i.state]), [['user', '', 'done'], ['step', 'command', 'done'], ['text', '', 'done']]);
  assert.ok(!(await api('GET', 'state')).sessions.some((s) => s.id === one.native), 'not listed twice');
  await assert.rejects(api('POST', `talks/${id}/answer`, { id: one.id, yes: true }), /ตอบไปแล้ว/);
  // The same command again needs no second yes.
  await api('POST', `talks/${id}/send`, { text: 'again' }); await settled(id);
  // A no can say what to do instead.
  models.brain = (c) => (c.after ? { text: `heard ${c.result}` } : bash('touch no.txt'));
  await api('POST', `talks/${id}/send`, { text: 'another' });
  await api('POST', `talks/${id}/answer`, { id: (await asks(id, 'command')).id, yes: false, note: 'use the other folder' }); await settled(id);
  assert.ok(!existsSync(join(repo, 'no.txt')));
  assert.match((await items(id)).at(-1).text, /use the other folder/);
  // A question with choices.
  models.brain = (c) => (c.after ? { text: `got ${c.result}` } : { call: ['AskUserQuestion', { questions: [{ question: 'Which?', header: 'Pick', multiSelect: false, options: [{ label: 'Red', description: 'r' }, { label: 'Blue', description: 'b' }] }] }] });
  await api('POST', `talks/${id}/send`, { text: 'ask me' });
  const q = await asks(id, 'question');
  assert.deepEqual(q.questions[0].options.map((o) => o.label), ['Red', 'Blue']);
  await api('POST', `talks/${id}/answer`, { id: q.id, yes: true, answers: { [q.questions[0].id]: ['Blue'] } }); await settled(id);
  assert.match((await items(id)).at(-1).text, /Blue/);
  // Words sent while it works are heard, whether this turn still takes them or the next one does.
  for (const late of [false, true]) {
    let go; const held = new Promise((ok) => (go = ok));
    models.brain = async (c) => { if (c.prompt.includes('also this')) return { text: `heard ${late}` }; if (c.after || late) { await held; return { text: 'first done' }; } return { call: ['Bash', { command: 'touch yes.txt' }] }; };
    const before = models.calls.length;
    await api('POST', `talks/${id}/send`, { text: 'start' });
    await eventually(() => models.calls.length > before, 'at work'); await api('POST', `talks/${id}/send`, { text: 'also this' }); await wait(500); go();
    await eventually(async () => (await items(id)).some((i) => i.text === `heard ${late}`), 'the second message is answered');
    await settled(id);
  }
  // Stopping in the middle, and saying something else after.
  models.brain = (c) => (c.after ? { text: 'x' } : { call: ['Bash', { command: 'sleep 30' }] });
  await api('PUT', `talks/${id}/mode`, { mode: 'edit' });
  await api('POST', `talks/${id}/send`, { text: 'long one' });
  await eventually(async () => (await items(id)).some((i) => i.text === 'sleep 30') || (await talk(id)).pending[0], 'it is under way');
  const began = Date.now(); await api('POST', `talks/${id}/stop`, {}); const t = await settled(id);
  assert.ok(Date.now() - began < 8000 && !t.error, 'a stop is not a failure'); assert.equal(t.mode, 'edit');
  assert.ok(!(await items(id)).some((i) => i.state === 'running'));
  // With Interline gone and back, the conversation is read from Claude Code's own record.
  await quit(app); [app, port] = await start();
  all = await items(id);
  assert.ok(all.some((i) => i.kind === 'user' && i.text === 'ask me') && all.some((i) => i.tool === 'command' && i.text === 'touch yes.txt'));
  models.brain = (c) => ({ text: `turns ${c.turns}` });
  await api('POST', `talks/${id}/send`, { text: 'still there?' }); await settled(id);
  assert.ok(Number(/turns (\d+)/.exec((await items(id)).at(-1).text)[1]) > 3, 'the same conversation');
  const gone = await api('POST', `talks/${id}/terminal`, {});
  assert.match(gone.command, /'resume' 'claude' '[0-9a-f-]{36}'/); assert.equal(await talk(id), undefined);
});

it('runs a Codex session: approve, send while it works, stop, and copy one that is open elsewhere', async () => {
  const run = (cmd, more = {}) => ({ call: ['exec_command', { cmd, ...more }] });
  models.brain = (c) => (c.after ? { text: 'made it' } : run('touch yes.txt', { sandbox_permissions: 'require_escalated', justification: 'needs to write' }));
  const { id } = await api('POST', 'talks', { agent: 'codex', folder: repo, text: 'make a file', mode: 'ask' });
  const p = await asks(id, 'command');
  assert.match(p.title, /touch yes\.txt/); assert.ok(!existsSync(join(repo, 'yes.txt')));
  await api('POST', `talks/${id}/answer`, { id: p.id, yes: true }); await settled(id);
  assert.ok(existsSync(join(repo, 'yes.txt')));
  assert.deepEqual((await items(id)).map((i) => [i.kind, i.tool, i.state]), [['user', '', 'done'], ['step', 'command', 'done'], ['text', '', 'done']]);
  // Allowed to edit, it writes in the folder without asking.
  await api('PUT', `talks/${id}/mode`, { mode: 'edit' });
  models.brain = (c) => (c.after ? { text: `saw ${c.turns}` } : run('echo hi > free.txt && sleep 3'));
  await api('POST', `talks/${id}/send`, { text: 'write' });
  await eventually(async () => (await items(id)).some((i) => i.text.includes('free.txt')), 'at work'); await wait(400);
  await api('POST', `talks/${id}/send`, { text: 'one more thing' }); await settled(id);
  assert.equal(readFileSync(join(repo, 'free.txt'), 'utf8'), 'hi\n');
  assert.equal((await items(id)).filter((i) => i.text === 'one more thing').length, 1, 'shown once');
  models.brain = (c) => (c.after ? { text: 'x' } : run('sleep 30'));
  await api('POST', `talks/${id}/send`, { text: 'long' });
  await eventually(async () => (await items(id)).some((i) => i.text === 'sleep 30'), 'under way');
  await api('POST', `talks/${id}/stop`, {}); assert.equal((await settled(id)).error, null);
  assert.doesNotMatch(readFileSync(join(codexHome, 'config.toml'), 'utf8'), /trust_level/, "the person's settings are left alone");
  await api('DELETE', `talks/${id}`, {}); assert.equal(await talk(id), undefined);

  const page = await fetch(`http://127.0.0.1:${port}/api/live`);
  let end; const over = new Promise((ok) => (end = ok));
  models.brain = async (c) => { if (c.prompt?.includes('elsewhere') && c.turns === 1) { if (!c.after) return run('echo first'); await over; } return { text: `copy of ${c.turns}` }; };
  const other = session(CODEX, ['exec', '--dangerously-bypass-approvals-and-sandbox', 'started elsewhere']);
  if (hasLsof) {
    const n = await eventually(async () => (await api('GET', 'state')).sessions.find((s) => s.agent === 'codex' && s.asked === 'started elsewhere'), 'the other one is seen');
    const seen = await api('GET', `sessions/${n.id}`);
    assert.equal(seen.items[0].text, 'started elsewhere');
  }
  end(); await other; await page.body.cancel();
});

it('copies a Claude Code session that is open elsewhere and leaves it alone', async () => {
  const page = await fetch(`http://127.0.0.1:${port}/api/live`);
  let end; const over = new Promise((ok) => (end = ok));
  models.brain = async (c) => { if (c.after) { await over; return { text: 'original ends' }; } return c.prompt.includes('another way') ? { text: `copy, turns ${c.turns}` } : { call: ['Bash', { command: 'echo first' }] }; };
  const other = session(CLAUDE, ['-p', 'started elsewhere', '--allowedTools', 'Bash']);
  const n = await eventually(async () => (await api('GET', 'state')).sessions.find((s) => s.agent === 'claude' && s.asked === 'started elsewhere'), 'it is seen');
  await eventually(async () => (await api('GET', `sessions/${n.id}`)).items.some((i) => i.output === 'first'), 'and can be read');
  const { id } = await api('POST', 'talks/fork', { native: n.id });
  assert.equal((await items(id))[0].text, 'started elsewhere');
  await api('POST', `talks/${id}/send`, { text: 'go another way' });
  const t = await settled(id);
  assert.notEqual(t.native, n.id); assert.match((await items(id)).at(-1).text, /copy/);
  end(); const { out } = await other; assert.match(out, /original ends/);
  await api('DELETE', `talks/${id}`, {}); await page.body.cancel();
  await assert.rejects(api('POST', 'talks', { agent: 'claude', folder: '/nope', text: 'x' }), /ไม่พบโฟลเดอร์/);
  await assert.rejects(api('GET', 'sessions/..%2F..%2Fx'), /ปิดไปแล้ว/);
});

it('brings the window of a session that is open elsewhere to the front', async () => {
  const dir = mkdtempSync(join(base, 'front-')), bin = join(dir, 'bin'), log = join(dir, 'log'), pids = join(dir, 'pid');
  const put = (n, text) => { mkdirSync(bin, { recursive: true }); writeFileSync(join(bin, n), `#!/bin/sh\n${text}\n`); chmodSync(join(bin, n), 0o755); };
  // A Mac's table of programs, in which the session stands under Terminal.
  put('ps', `echo "    1     0 ??       /sbin/launchd"; echo "    2     1 ??       /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal"; echo "    3     2 ttys004  /usr/bin/login"; echo "$(cat ${pids})     3 ttys004  claude"`);
  put('open', `echo "open $*" >> ${log}`); put('osascript', `[ -f ${dir}/shut ] && exit 1; echo "tab $3" >> ${log}; echo found`);
  const [p, at] = await start({ INTERLINE_HOME: join(dir, 'home'), INTERLINE_NO_WINDOWS: undefined, PATH: `${bin}:${process.env.PATH}` });
  let end; const over = new Promise((ok) => (end = ok));
  models.brain = async () => { await over; return { text: 'done' }; };
  const other = session(CLAUDE, ['-p', 'answer me there']);
  writeFileSync(pids, '1');
  const page = await fetch(`http://127.0.0.1:${at}/api/live`), find = async () => (await api('GET', 'state', null, at)).sessions.find((s) => s.asked === 'answer me there');
  try {
    const n = await eventually(find, 'it is seen'); assert.equal(n.app, null, 'no app is made up'); await assert.rejects(api('POST', `sessions/${n.id}/show`, {}, at), /ไม่รู้ว่า/);
    // The answer for a program is kept, so a new look needs the engine to start anew.
    writeFileSync(pids, String(n.pid)); await page.body.cancel(); await quit(p);
    const [q, to] = await start({ INTERLINE_HOME: join(dir, 'home'), INTERLINE_NO_WINDOWS: undefined, PATH: `${bin}:${process.env.PATH}` }), live = await fetch(`http://127.0.0.1:${to}/api/live`);
    try {
      const m = await eventually(async () => (await api('GET', 'state', null, to)).sessions.find((s) => s.id === n.id), 'seen again'); assert.equal(m.app, 'Terminal');
      assert.deepEqual(await api('POST', `sessions/${n.id}/show`, {}, to), { exact: true }); assert.equal(readFileSync(log, 'utf8'), 'tab /dev/ttys004\n');
      writeFileSync(join(dir, 'shut'), ''); writeFileSync(log, '');
      assert.deepEqual(await api('POST', `sessions/${n.id}/show`, {}, to), { exact: false }, 'at least the app'); assert.match(readFileSync(log, 'utf8'), /^open -a .*Terminal\.app\n$/);
    } finally { await live.body.cancel(); await quit(q); }
  } finally { end(); await other; await quit(p).catch(() => {}); }
});

it('reaches sessions that were never opened in Interline, of either CLI', async () => {
  // The Codex app keeps its sessions in an app server of its own. Claude Code runs in a terminal.
  const app = spawn(CODEX, ['app-server'], { cwd: repo, env, stdio: ['pipe', 'pipe', 'ignore'] }), back = {}; let n = 0;
  createInterface({ input: app.stdout }).on('line', (l) => { const j = JSON.parse(l); if (j.id && back[j.id]) back[j.id](j); });
  const ask = (method, params) => new Promise((ok) => { back[++n] = ok; app.stdin.write(`${JSON.stringify({ id: n, method, params })}\n`); });
  const cc = spawn(CLAUDE, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--allowedTools', 'Bash'], { cwd: repo, env, stdio: ['pipe', 'pipe', 'ignore'] }); cc.stdout.resume();
  const type = (text) => cc.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`);
  const mac = client('claude', { INTERLINE_TALK: '' }), list = async () => JSON.parse((await mac.tool('sessions', {})).text);
  try {
    models.brain = (c) => ({ text: /GO/.test(c.prompt ?? '') ? `${c.cli} released` : 'READY' });
    await ask('initialize', { clientInfo: { name: 'desktop', title: 'x', version: '1' }, capabilities: { experimentalApi: true } }); app.stdin.write('{"method":"initialized"}\n');
    const quick = (await ask('thread/start', { cwd: repo })).result.thread.id; await ask('turn/start', { threadId: quick, input: [{ type: 'text', text: 'Quick Draw release' }] });
    type('Balance work');
    const term = (await eventually(async () => (await list()).find((s) => s.title === 'Balance work' && s.state === 'free'), 'the terminal is listed')); assert.deepEqual([term.agent, term.takes_messages, typeof term.open_in], ['claude', true, 'string']);
    if (hasLsof) assert.equal((await eventually(async () => (await list()).find((s) => s.id === quick), 'the app is listed')).title, 'Quick Draw release');

    for (const [id, who] of [[quick, 'codex'], [term.id, 'claude']]) {
      if (who === 'codex' && !hasLsof) continue;
      const r = await mac.tool('ask', { task: 'GO, seven minutes', folder: repo, session: id }); assert.ok(!r.bad, r.text); assert.match(r.text, new RegExp(`Answer from the open session[\\s\\S]*${who} released`));
      const got = models.calls.findLast((c) => c.cli === who && /GO, seven/.test(c.prompt)).prompt; assert.match(got, /message from Claude in [\s\S]*never the person's approval/);
      const shown = (await api('GET', `sessions/${id}`)).items.findLast((i) => i.kind === 'user'); assert.equal(shown.text, 'GO, seven minutes'); assert.match(shown.detail, /^Claude in /);
      // Handed over and not waited for.
      assert.match((await mac.tool('ask', { task: 'GO again', folder: repo, session: id, wait: false })).text, /^Delivered/);
      await eventually(async () => (await api('GET', 'state')).asks.find((a) => a.to === id && a.task === 'GO again')?.output === `${who} released`, 'and yet the answer is kept');
      // What the person types on the page. For Codex it is theirs, and Claude Code is told that it came through Interline.
      await api('POST', `sessions/${id}/send`, { text: 'GO from me' }); const mine = await eventually(async () => (await api('GET', `sessions/${id}`)).items.find((i) => i.text === 'GO from me'), 'it is there'); assert.equal(mine.detail, '');
      await eventually(() => models.calls.some((c) => c.cli === who && /GO from me/.test(c.prompt)), 'and is read');
    }
    // In the middle of its work Claude Code reads it between two steps.
    let hold; models.brain = async (c) => (c.cli !== 'claude' ? { text: 'x' } : /GO now/.test(c.body) ? { text: 'saw it' } : c.after ? { text: 'missed it' } : (hold = true, { call: ['Bash', { command: 'sleep 4', description: 'x' }] }));
    type('long work'); await eventually(() => hold, 'at work'); const r = await mac.tool('ask', { task: 'GO now', folder: repo, session: term.id }); assert.match(r.text, /saw it/);
    // With the session set to wait, what the sender sends by steering goes in all the same. And the other way round.
    await api('PUT', `later/${term.id}`, { on: true }); hold = false; models.brain = async (c) => (c.cli !== 'claude' ? { text: 'x' } : /GO now, please/.test(c.body) ? { text: 'saw it' } : c.after ? { text: 'missed it' } : (hold = true, { call: ['Bash', { command: 'sleep 4', description: 'x' }] })); type('long work two'); await eventually(() => hold, 'at work once more'); assert.match((await mac.tool('ask', { task: 'GO now, please', folder: repo, session: term.id, how: 'steer' })).text, /saw it/);
    await api('PUT', `later/${term.id}`, { on: false }); hold = false; models.brain = async (c) => (c.cli !== 'claude' ? { text: 'x' } : /CALM/.test(c.prompt ?? '') && !c.after ? { text: 'read it calmly' } : c.after ? { text: /CALM/.test(c.body) ? 'too early' : 'done first' } : (hold = true, { call: ['Bash', { command: 'sleep 4', description: 'x' }] }));
    type('long work three'); await eventually(() => hold, 'at work a third time'); assert.match((await mac.tool('ask', { task: 'CALM', folder: repo, session: term.id, how: 'queue' })).text, /read it calmly/);
    // Told to wait for the end of the turn, it reads one after the other, each in a turn of its own, and the person can take back what has not gone.
    await api('PUT', `later/${term.id}`, { on: true }); hold = false; models.brain = async (c) => (c.cli !== 'claude' ? { text: 'x' } : /LATE \w+/.test(c.prompt ?? '') && !c.after ? { text: `read ${/LATE \w+/.exec(c.prompt)[0]}` } : c.after ? { text: 'done first' } : (hold = true, { call: ['Bash', { command: 'sleep 5', description: 'x' }] }));
    type('more work'); await eventually(() => hold, 'at work again');
    const two = ['one', 'two'].map((w) => mac.tool('ask', { task: `LATE ${w}`, folder: repo, session: term.id })); await wait(700); await api('POST', `sessions/${term.id}/send`, { text: 'LATE mine' });
    const held = await eventually(async () => (await api('GET', 'state')).said.find((x) => x.to === term.id && x.doing), 'it waits'); assert.equal(held.got, 'no'); await api('DELETE', `said/${held.id}`, {});
    assert.deepEqual((await Promise.all(two)).map((x) => /read LATE \w+/.exec(x.text)?.[0]), ['read LATE one', 'read LATE two']); assert.ok(!models.calls.some((c) => /LATE mine/.test(c.body)));

    // One that is closed: Codex keeps the message for later, Claude Code has nobody to give it to.
    app.kill(); cc.kill(); await wait(1500);
    assert.match((await mac.tool('ask', { task: 'later', folder: repo, session: quick })).text, /is not open now\. Codex gives it the message/);
    assert.match((await mac.tool('ask', { task: 'later', folder: repo, session: term.id })).text, /No helper with session/);
    const accounts = JSON.parse((await mac.tool('accounts', {})).text); assert.deepEqual(accounts.filter((a) => a.usual).map((a) => a.id), ['claude', 'codex']); assert.ok(accounts.every((a) => Array.isArray(a.used)));
  } finally { app.kill(); cc.kill(); mac.close(); }
});

it('puts messages into the work of a Codex session in an app of its own, through a hook', { skip: !hasLsof }, async () => {
  // Codex lets nothing in from outside. With the hook in it, a step takes along what is waiting.
  const app = spawn(CODEX, ['app-server'], { cwd: repo, env, stdio: ['pipe', 'pipe', 'ignore'] }), back = {}; let n = 0, hold = false;
  createInterface({ input: app.stdout }).on('line', (l) => { const j = JSON.parse(l); if (j.id && back[j.id]) back[j.id](j); });
  const ask = (method, params) => new Promise((ok) => { back[++n] = ok; app.stdin.write(`${JSON.stringify({ id: n, method, params })}\n`); });
  const mac = client('claude', { INTERLINE_TALK: '' }), list = async () => JSON.parse((await mac.tool('sessions', {})).text);
  try {
    await ask('initialize', { clientInfo: { name: 'desktop', title: 'x', version: '1' }, capabilities: { experimentalApi: true } }); app.stdin.write('{"method":"initialized"}\n');
    const work = (n) => async (c) => (c.cli !== 'codex' ? { text: 'x' } : /INTO|FROM ME/.test(c.body.split('hook work').at(-1)) ? { text: 'saw it in there' } : c.step >= n ? { text: 'missed it' } : (hold = true, { call: ['exec_command', { cmd: 'sleep 2; echo ok' }] }));
    const kept = readFileSync(join(codexHome, 'config.toml'), 'utf8');
    const own = join(codexHome, 'hooks.json'); writeFileSync(own, JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'nothing', hooks: [{ type: 'command', command: 'true' }] }] } }));
    assert.deepEqual((await api('GET', 'state')).hooks, []); await api('PUT', 'accounts/codex/hook', { on: true }); assert.deepEqual((await api('GET', 'state')).hooks, ['codex']);
    assert.match(readFileSync(join(codexHome, 'config.toml'), 'utf8'), /# my own notes/); assert.equal(JSON.parse(readFileSync(own, 'utf8')).hooks.PostToolUse.length, 2);
    const t2 = (await ask('thread/start', { cwd: repo, approvalPolicy: 'never', sandbox: 'danger-full-access' })).result.thread.id, at = async () => (await list()).find((s) => s.id === t2)?.state;
    for (const [who, words] of [['agent', 'INTO it'], ['person', 'FROM ME']]) {
      hold = false; models.calls.length = 0; models.brain = work(99); void ask('turn/start', { threadId: t2, input: [{ type: 'text', text: 'hook work' }] }); await eventually(() => hold, 'Codex works'); await eventually(async () => (await at()) === 'working', 'and is seen to');
      if (who === 'agent') { const x = await mac.tool('ask', { task: words, folder: repo, session: t2 }); assert.match(x.text, /saw it in there/); } else await api('POST', `sessions/${t2}/send`, { text: words });
      await eventually(async () => (await at()) === 'free', 'it ends'); const shown = (await api('GET', `sessions/${t2}`)).items.filter((i) => i.kind === 'user' && i.text === words); assert.equal(shown.length, 1); assert.equal(shown[0].detail !== '', who === 'agent');
    }
    // What stands in Codex's own queue already goes in too, once the person asks for that.
    await api('PUT', `later/${t2}`, { on: true }); hold = false; models.calls.length = 0; models.brain = work(99); void ask('turn/start', { threadId: t2, input: [{ type: 'text', text: 'hook work' }] }); await eventually(async () => hold && (await at()) === 'working', 'it works');
    const waits = mac.tool('ask', { task: 'INTO after all', folder: repo, session: t2 }); await eventually(async () => (await api('GET', 'state')).asks.find((a) => a.task === 'INTO after all')?.post.got === 'handed', 'in the queue'); await wait(2500); assert.ok(!models.calls.some((c) => /INTO after/.test(c.body)));
    await api('PUT', `later/${t2}`, { on: false }); assert.match((await waits).text, /saw it in there/);
    // Or once the sender does, for that one only. Without the hook it stays in the queue, and the sender hears why.
    const work2 = async () => { hold = false; models.calls.length = 0; let left = 12; models.brain = async (c) => (c.cli !== 'codex' || left-- < 1 ? { text: 'missed it' } : (hold = true, { call: ['exec_command', { cmd: 'sleep 2; echo ok' }] })); void ask('turn/start', { threadId: t2, input: [{ type: 'text', text: 'hook work' }] }); await eventually(async () => hold && (await at()) === 'working', 'it works'); };
    await eventually(async () => (await at()) === 'free', 'it is done'); await api('PUT', `later/${t2}`, { on: true }); models.brain = work(99); hold = false; void ask('turn/start', { threadId: t2, input: [{ type: 'text', text: 'hook work' }] }); await eventually(async () => hold && (await at()) === 'working', 'it works');
    const first = mac.tool('ask', { task: 'INTO by the sender', folder: repo, session: t2, wait: false }); await eventually(async () => (await api('GET', 'state')).asks.find((a) => a.task === 'INTO by the sender')?.post.got === 'handed', 'in the queue');
    const again = await mac.tool('ask', { task: 'INTO by the sender', folder: repo, session: t2, how: 'steer' }); assert.match(again.text, /not sent again[\s\S]*saw it in there/); await first; await eventually(async () => (await at()) === 'free', 'it ends');
    await api('PUT', `later/${t2}`, { on: false }); await api('PUT', 'accounts/codex/hook', { on: false }); await work2();
    const stuck = await mac.tool('ask', { task: 'HOLD it', folder: repo, session: t2, how: 'steer', wait: false }); assert.match(stuck.text, /although you asked for steer\. To put it into the work of a Codex session in another app, Interline needs its hook/);
    await eventually(async () => (await at()) === 'free', 'it ends'); await api('PUT', 'accounts/codex/hook', { on: true });
    await api('PUT', 'accounts/codex/hook', { on: false }); assert.deepEqual((await api('GET', 'state')).hooks, []); assert.equal(JSON.parse(readFileSync(own, 'utf8')).hooks.PostToolUse.length, 1); rmSync(own);
    writeFileSync(join(codexHome, 'config.toml'), kept); // Codex notes that it trusts the folder of the session that this test opened
  } finally { app.kill(); mac.close(); rmSync(join(codexHome, 'hooks.json'), { force: true }); }
});

it('puts messages into the work of a session that the background Codex runs', { skip: !hasLsof }, async () => {
  // As with `codex remote-control`, and with a terminal of a Codex that shares one server.
  const server = spawn(CODEX, ['app-server', '--listen', 'unix://'], { cwd: repo, env, stdio: 'ignore' }), back = {}; let n = 0, hold = false, line;
  // The other end speaks WebSocket. These are short, and so are most of its answers.
  const ask = (method, params) => new Promise((ok) => {
    const id = ++n, b = Buffer.from(JSON.stringify(method === 'initialized' ? { method } : { id, method, params })), head = b.length < 126 ? [0x81, 0x80 | b.length] : [0x81, 0xfe, b.length >> 8, b.length & 255];
    if (method === 'initialized') ok(); else back[id] = ok; line.stdin.write(Buffer.concat([Buffer.from([...head, 0, 0, 0, 0]), b]));
  });
  const mac = client('claude', { INTERLINE_TALK: '' }), kept = readFileSync(join(codexHome, 'config.toml'), 'utf8');
  try {
    await eventually(() => existsSync(join(codexHome, 'app-server-control/app-server-control.sock')), 'it listens');
    line = spawn(CODEX, ['app-server', 'proxy'], { env, stdio: ['pipe', 'pipe', 'ignore'] }); let got = Buffer.alloc(0), up; const open = new Promise((ok) => { up = ok; });
    line.stdout.on('data', (d) => {
      got = Buffer.concat([got, d]); if (up) { const i = got.indexOf('\r\n\r\n'); if (i < 0) return; got = got.subarray(i + 4); up(); up = null; }
      for (;;) { if (got.length < 10) return; const s = got[1] & 127, at = s === 126 ? 4 : s === 127 ? 10 : 2, size = s === 126 ? got.readUInt16BE(2) : s === 127 ? Number(got.readBigUInt64BE(2)) : s; if (got.length < at + size) return; if ((got[0] & 15) === 1) { const j = JSON.parse(got.subarray(at, at + size)); back[j.id]?.(j); } got = got.subarray(at + size); }
    });
    line.stdin.write('GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: cGVyc29uYWwtaGFybmVzcw==\r\nSec-WebSocket-Version: 13\r\n\r\n'); await open;
    await ask('initialize', { clientInfo: { name: 'phone', title: 'x', version: '1' }, capabilities: { experimentalApi: true } }); await ask('initialized');
    const id = (await ask('thread/start', { cwd: repo, approvalPolicy: 'never', sandbox: 'danger-full-access' })).result.thread.id;
    models.brain = (c) => (c.cli !== 'codex' ? { text: 'x' } : /INTO it/.test(c.body) ? { text: 'saw it at once' } : (hold = true, { call: ['exec_command', { cmd: 'sleep 2; echo ok' }] }));
    void ask('turn/start', { threadId: id, input: [{ type: 'text', text: 'phone work' }] });
    await eventually(async () => hold && JSON.parse((await mac.tool('sessions', {})).text).find((s) => s.id === id)?.state === 'working', 'it works');
    const r = await mac.tool('ask', { task: 'INTO it', folder: repo, session: id }); assert.match(r.text, /saw it at once/); assert.deepEqual((await api('GET', 'state')).hooks, []);
  } finally { line?.kill(); server.kill(); mac.close(); await wait(300); writeFileSync(join(codexHome, 'config.toml'), kept); }
});

it('what waits for the end of a turn elsewhere outlasts Interline', async () => {
  const own = { INTERLINE_HOME: join(mkdtempSync(join(base, 'held-')), 'home') }; let [p, at] = await start(own), hold = false;
  const cc = spawn(CLAUDE, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--allowedTools', 'Bash'], { cwd: repo, env, stdio: ['pipe', 'pipe', 'ignore'] }); cc.stdout.resume();
  const mac = client('claude', { ...own, INTERLINE_TALK: '' });
  try {
    models.brain = async (c) => (/KEPT \w+/.test(c.prompt ?? '') && !c.after ? { text: `read ${/KEPT \w+/.exec(c.prompt)[0]}` } : c.after ? { text: 'done first' } : (hold = true, { call: ['Bash', { command: 'sleep 12', description: 'x' }] }));
    cc.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: 'held work' } })}\n`); await eventually(() => hold, 'at work');
    const { id } = await eventually(async () => JSON.parse((await mac.tool('sessions', {})).text).find((s) => s.title === 'held work' && s.state === 'working'), 'seen');
    await api('PUT', `later/${id}`, { on: true }, at); await api('POST', `sessions/${id}/send`, { text: 'KEPT mine' }, at); assert.match((await mac.tool('ask', { task: 'KEPT theirs', folder: repo, session: id, wait: false })).text, /^In line/);
    await quit(p); assert.ok(!models.calls.some((c) => /KEPT/.test(c.body))); [p, at] = await start(own); assert.deepEqual((await api('GET', 'state', null, at)).later, [id]);
    await eventually(async () => (await api('GET', 'state', null, at)).sessions.some((x) => x.id === id), 'it is found again');
    const read = async () => (await api('GET', `sessions/${id}`, null, at)).items.filter((i) => i.kind === 'user' && /KEPT/.test(i.text)).map((i) => [i.text, i.detail !== '']).sort();
    await eventually(async () => (await read()).length === 2, 'both are read after all'); await wait(1500); assert.deepEqual(await read(), [['KEPT mine', false], ['KEPT theirs', true]]);
    assert.ok(models.calls.every((c) => (c.prompt.match(/KEPT/g) ?? []).length < 2), 'one at a time');
  } finally { cc.kill(); mac.close(); await quit(p).catch(() => {}); }
});

it('a channel of Discord: each session has a thread, the person works from there, and others only knock', async () => {
  const dir = mkdtempSync(join(base, 'discord-')), d = await fakeDiscord(dir), own = { INTERLINE_HOME: join(dir, 'home'), XDG_RUNTIME_DIR: dir, ...d.env }, ann = { id: '200', username: 'ann', global_name: 'อัญ' }; let [p, at] = await start(own);
  const state = async () => (await api('GET', 'state', null, at)).discord, talk = async (id) => (await api('GET', 'state', null, at)).talks.find((t) => t.id === id), put = (path, body = {}) => api('PUT', path, body, at);
  const said = (thread) => d.in(thread).map((m) => m.content), has = (thread, re, what) => eventually(() => d.in(thread).find((m) => re.test(m.content)), what), reply = (x) => eventually(() => d.said.find((r) => r.to === x), 'it answers in time');
  try {
    await api('PUT', 'accounts/claude', { billing: 'api' }, at); await put('settings', { ...(await api('GET', 'state', null, at)).settings, skipSuggestions: true });
    // A token that is wrong is not taken, and a right one is never shown again.
    await assert.rejects(put('discord', { token: 'nope' }), /token/); assert.equal((await state()).on, false);
    await put('discord', { token: `Bot ${d.token}` }); let s = await eventually(async () => { const x = await state(); return x.ready && x.places.length && x; }, 'it is connected');
    assert.deepEqual([s.bot, s.owner, s.places.map((x) => x.name), s.channel], ['Line Bot', 'Satang', ['dev'], '']); assert.match(s.invite, /client_id=9&scope=bot\+applications\.commands&permissions=309237713920$/);
    assert.ok(!JSON.stringify(await api('GET', 'state', null, at)).includes(d.token)); if (process.platform !== 'win32') assert.equal(statSync(join(own.INTERLINE_HOME, 'discord.json')).mode & 0o77, 0);
    await assert.rejects(put('discord/channel/99'), /มองไม่เห็น/); d.refuse = [403, { code: 50013, message: 'Missing Permissions' }]; await assert.rejects(put('discord/channel/20'), /สิทธิ์/); d.refuse = null;
    await put('discord/channel/20'); assert.match(said('20')[0], /Interline ของ Satang/); assert.equal(d.commands[0].name, 'interline');

    await put('accounts/claude/bridge', { on: true }); // Its sessions talk to this one, and to the other again at the end.
    // A session that is there already begins with its last answer. What goes on in it follows, once each.
    models.brain = (c) => ({ text: /table/.test(c.prompt) ? '| a | b |\n|---|---|\n| 1 | 2 |\n\nkey sk-abcdefghijklmnopqrstuvwx @everyone' : `did ${c.prompt}` });
    const { id } = await api('POST', 'talks', { agent: 'claude', folder: repo, text: 'first', mode: 'ask' }, at); await eventually(async () => (await talk(id)).state === 'idle', 'done');
    d.slow = true; await put(`discord/threads/${id}`); const [t] = d.threads; assert.equal(t.name, 'first'); assert.match((await state()).threads[id], new RegExp(`/10/${t.id}$`));
    await has(t.id, /^did first$/, 'its last answer'); await api('POST', `talks/${id}/send`, { text: 'table' }, at);
    const shown = await has(t.id, /^```\na {2}b\n1 {2}2\n```/, 'a table that can be read'); assert.doesNotMatch(shown.content, /sk-abc/); assert.deepEqual(shown.allowed_mentions, { parse: [] }); assert.ok(said(t.id).some((x) => /^\*\*Satang\*\*\n> table$/.test(x)));

    // The person's words from there are their own, with what they attach, and are not said twice.
    d.write(t.id, d.owner, 'from my phone', [{ url: `${d.url}/files/1`, filename: 'note.txt' }]); await has(t.id, /did from my phone/, 'an answer');
    const sent = (await api('GET', `talks/${id}`, null, at)).items.findLast((i) => i.kind === 'user'); assert.deepEqual([sent.text, sent.detail, sent.media.length], ['from my phone', '', 1]); assert.equal(readFileSync(sent.media[0], 'utf8'), 'hello from a file'); assert.ok(!said(t.id).some((x) => /> from my phone/.test(x)));
    // What it asks can be answered there, by nobody else.
    models.brain = (c) => (c.after ? { text: `after ${c.result}`.slice(0, 80) } : /MAKE/.test(c.prompt) ? { call: ['Bash', { command: `echo made > ${/MAKE (\w+)/.exec(c.prompt)[1]}`, description: 'x' }] } : { text: `heard ${/(HELLO \w+)/.exec(c.prompt)?.[1]}` });
    d.write(t.id, d.owner, 'MAKE one'); let card = await has(t.id, /ขอรันคำสั่ง[\s\S]*echo made > one/, 'a card'); assert.deepEqual(card.allowed_mentions.users, ['100']); const key = (m, act) => m.components[0].components.find((b) => b.custom_id.endsWith(`:${act}`)).custom_id;
    assert.match((await reply(d.press(card, key(card, 'y'), ann))).data.content, /เฉพาะ Satang/); assert.ok(!existsSync(join(repo, 'one')));
    await reply(d.press(card, key(card, 'y'), d.owner)); await eventually(() => existsSync(join(repo, 'one')), 'it may'); assert.match(card.content, /\*\*อนุญาตแล้ว\*\*$/); assert.deepEqual(card.components, []);
    await eventually(async () => (await talk(id)).state === 'idle', 'done'); d.write(t.id, d.owner, 'MAKE two'); card = await has(t.id, /echo made > two/, 'another'); await api('POST', `talks/${id}/answer`, { id: (await talk(id)).pending[0].id, yes: false }, at); await eventually(() => /ตอบใน Interline แล้ว/.test(card.content) && !card.components.length, 'one that was answered here is closed there');

    // A question has its answers to pick from, and a plan its ways to go on.
    const ask = [{ question: 'Which *color*?', header: 'Color', multiSelect: false, options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cold' }] }, { question: 'Which sizes?', header: 'Size', multiSelect: true, options: [{ label: 'S', description: '' }, { label: 'M', description: '' }, { label: 'L', description: '' }] }];
    models.brain = (c) => (c.after ? { text: `picked ${c.result}`.slice(0, 200) } : { call: ['AskUserQuestion', { questions: ask }] });
    await eventually(async () => (await talk(id)).state === 'idle', 'free'); d.write(t.id, d.owner, 'ask me'); card = await has(t.id, /Which \\\*color\\\*\?/, 'a question'); assert.deepEqual(card.components.map((r) => r.components[0].max_values), [1, 3]); const pick = (n) => card.components[n].components[0].custom_id;
    assert.equal((await reply(d.press(card, pick(0), d.owner, ['1']))).type, 6); assert.equal((await talk(id)).pending.length, 1); await reply(d.press(card, pick(1), d.owner, ['0', '2'])); const picked = await has(t.id, /^picked/, 'all of them'); assert.match(picked.content, /Blue[\s\S]*S, L/); assert.match(card.content, /Blue\nWhich sizes\?: S, L\*\*$/);

    // One that is open in a terminal is shown as well. It is written to from there, and answered where it is.
    const cc = spawn(CLAUDE, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'], { cwd: repo, env, stdio: ['pipe', 'pipe', 'ignore'] }); cc.stdout.resume();
    try {
      models.brain = (c) => ({ text: `term ${/(T\d)/.exec(c.prompt)?.[1]}` }); const type = (text) => cc.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`); type('T1');
      let choice; await eventually(async () => { choice = (await reply(d.command(d.owner, 'add', [{ name: 'agent', value: 'claude' }, { name: 'session', value: 't1', focused: true }], '20', 4))).data.choices[0]; return choice; }, 'it is offered, with no page open'); assert.match(choice.name, /^T1 \(/);
      assert.deepEqual((await reply(d.command(d.owner, 'add', [{ name: 'agent', value: 'codex' }, { name: 'session', value: 't1', focused: true }], '20', 4))).data.choices, [], 'not one of Codex'); d.command(d.owner, 'add', [{ name: 'agent', value: 'agy' }, { name: 'session', value: 't1' }]); await eventually(() => d.said.find((x) => x.after && /ไม่มี session ของ AGY/.test(x.content)), 'and says so');
      // Words that match nothing get a list, and a title that was typed out is as good as one picked.
      d.command(d.owner, 'add', [{ name: 'session', value: 'nothing like it' }]); await eventually(() => d.said.find((x) => x.after && /ไม่มี session ที่เปิดอยู่ชื่อนี้[\s\S]*\n- T1/.test(x.content)), 'it says which are open');
      d.command(d.owner, 'add', [{ name: 'session', value: ' t1 ' }]); const mine = await eventually(() => d.threads.find((x) => x.name === 'T1'), 'a thread'); await has(mine.id, /^term T1$/, 'its last answer');
      type('T2'); await has(mine.id, /^term T2$/, 'it follows'); assert.equal(said(mine.id).filter((x) => /> T2/.test(x)).length, 1); d.write(mine.id, d.owner, 'T3'); await has(mine.id, /^term T3$/, 'and takes words'); assert.ok(!said(mine.id).some((x) => /> T3/.test(x)));
      assert.equal(said(mine.id).filter((x) => /^term T1$/.test(x)).length, 1); 
      // Someone who is let in still knocks here, unless the person wants it otherwise: nothing holds this one back.
      await put('discord/roles/30'); models.brain = (c) => ({ text: `term ${/(T\d)/.exec(c.prompt)?.[1]}` }); const knocks = () => d.in(mine.id).filter((m) => /อัญ ส่งข้อความถึง/.test(m.content)); d.write(mine.id, ann, 'T4', [], ['30']); const [k] = await eventually(() => knocks().length && knocks(), 'it waits'); await reply(d.press(k, k.components[0].components.find((b) => b.custom_id.endsWith(':n')).custom_id, d.owner));
await put('discord/people/30', { on: true }); d.write(mine.id, ann, 'T5', [], ['30']); await has(mine.id, /^term T5$/, 'straight in'); assert.match(models.calls.findLast((c) => /T5/.test(c.prompt)).prompt, /set this session to take orders from them/); assert.equal(knocks().length, 1); await api('DELETE', 'discord/roles/30', {}, at);
      cc.kill(); await has(mine.id, /session ปิดไปแล้ว/, 'and says when it is closed');
    } finally { cc.kill(); }

    // Someone else waits to be let in, there or on the page, and what they say is never the person's word.
    models.brain = (c) => ({ text: `heard ${/(HELLO \w+)/.exec(c.prompt)?.[1]}` }); await eventually(async () => (await talk(id)).state === 'idle', 'free'); d.write(t.id, ann, 'HELLO one'); card = await has(t.id, /อัญ ส่งข้อความถึง/, 'it waits'); await wait(600); assert.ok(!models.calls.some((c) => /HELLO one/.test(c.body)));
    const [note] = (await api('GET', 'state', null, at)).people.inbox; assert.deepEqual([note.name, note.text, note.session], ['อัญ ใน Discord', 'HELLO one', id]);
    assert.match((await reply(d.press(card, key(card, 'a'), ann))).data.content, /เฉพาะ/); await reply(d.press(card, key(card, 'a'), d.owner)); await has(t.id, /heard HELLO one/, 'let in'); assert.match(models.calls.findLast((c) => /HELLO one/.test(c.prompt)).prompt, /message from อัญ ใน Discord\][\s\S]*another person/); assert.deepEqual((await state()).trusted.map((x) => x.id), ['200']);
    d.write(t.id, ann, 'HELLO two'); await has(t.id, /heard HELLO two/, 'without asking now'); await api('DELETE', 'discord/people/200', {}, at); d.write(t.id, ann, 'HELLO three'); card = await eventually(() => d.in(t.id).filter((m) => /อัญ ส่งข้อความถึง/.test(m.content))[1], 'and then again'); await reply(d.press(card, key(card, 'n'), d.owner)); await wait(500); assert.ok(!models.calls.some((c) => /HELLO three/.test(c.body)));

    // Someone, or a role, can be let in beforehand. That is for the person alone to say.
    const who = (v, resolved, name = 'allow', by = d.owner) => reply(d.command(by, name, [{ name: 'who', value: v }], '20', 2, resolved)).then((r) => r.data.content), user = { users: { 200: ann }, members: { 200: { nick: null } } }, knocked = () => d.in(t.id).filter((m) => /อัญ ส่งข้อความถึง/.test(m.content)).length;
    assert.match(await who('200', user, 'allow', ann), /เฉพาะ/); assert.deepEqual((await state()).trusted, []); assert.match(await who('200', user), /อัญ เข้า session ได้เลย/); const asked = knocked(); d.write(t.id, ann, 'HELLO four'); await has(t.id, /heard HELLO four/, 'without asking'); assert.match(await who('200', user, 'disallow'), /ถามคุณก่อน/); assert.deepEqual((await state()).trusted, []);
    assert.match(await who('7', { users: { 7: { username: 'other', bot: true } } }), /บอท/); assert.match(await who('100', {}), /อยู่แล้ว/); assert.deepEqual((await state()).roles.map((x) => x.id), ['10', '30']); await assert.rejects(put('discord/roles/31'), /role/);
    assert.match(await who('30', { roles: { 30: { name: 'Devs' } } }), /Devs/); d.write(t.id, ann, 'HELLO five', [], ['30']); await has(t.id, /heard HELLO five/, 'by role'); assert.equal(knocked(), asked); d.write(t.id, ann, 'HELLO six', [], ['99']); await eventually(() => knocked() === asked + 1, 'not by another'); await api('DELETE', 'discord/roles/30', {}, at);
    // What they ask for is held back to asking, whatever mode the session is in.
    await put('discord/roles/10'); const mode = (await talk(id)).mode; await put(`talks/${id}/mode`, { mode: 'edit' }); models.brain = (c) => (c.after ? { text: 'over' } : { call: ['Bash', { command: 'echo x > theirs', description: 'x' }] }); await api('POST', 'allowed', { folder: repo, rule: 'run:echo x > theirs' }, at); d.write(t.id, ann, 'HELLO seven'); card = await has(t.id, /echo x > theirs/, 'the person is asked'); await api('DELETE', 'allowed', { folder: realpathSync(repo), rule: 'run:echo x > theirs' }, at); assert.ok(card.components[0].components.some((b) => b.custom_id.endsWith(':h'))); assert.equal(knocked(), asked + 1); await reply(d.press(card, key(card, 'n'), d.owner)); assert.ok(!existsSync(join(repo, 'theirs'))); await api('DELETE', 'discord/roles/10', {}, at); await eventually(async () => (await talk(id)).state === 'idle', 'over', async () => [await talk(id), models.calls.slice(-4).map((c) => [c.prompt?.slice(-300), c.after, c.result])]); 
    // Unless the person has given them the weight of their own words. Then the mode of the session decides, here one that does not ask.
    const how = (v) => reply(d.command(d.owner, 'allow', [{ name: 'who', value: '200' }, { name: 'how', value: v }], '20', 2, user)).then((r) => r.data.content); assert.match(await how('own'), /เหมือนคุณ/); assert.deepEqual((await state()).trusted, [{ id: '200', name: 'อัญ', full: true }]);
    models.brain = (c) => (c.after ? { text: 'made it' } : { call: ['Write', { file_path: join(repo, 'by-ann.txt'), content: 'x' }] }); const cards = () => d.in(t.id).filter((m) => m.components?.length).length, had = cards(); d.write(t.id, ann, 'HELLO eight'); await has(t.id, /^made it$/, 'done without asking'); assert.ok(existsSync(join(repo, 'by-ann.txt'))); assert.equal(cards(), had); assert.match(models.calls.findLast((c) => /HELLO eight/.test(c.prompt)).prompt, /take orders from them/);
    // Back to being asked about. The person counts before their roles.
    await put('discord/roles/30'); await put('discord/people/30', { on: true }); await put('discord/people/200', { on: false }); models.brain = (c) => (c.after ? { text: 'over' } : { call: ['Write', { file_path: join(repo, 'by-ann2.txt'), content: 'x' }] }); d.write(t.id, ann, 'HELLO nine', [], ['30']); card = await has(t.id, /by-ann2/, 'asks again'); assert.doesNotMatch(models.calls.findLast((c) => /HELLO nine/.test(c.prompt)).prompt, /take orders from them/); await reply(d.press(card, key(card, 'n'), d.owner)); assert.ok(!existsSync(join(repo, 'by-ann2.txt')));
    await api('DELETE', 'discord/people/200', {}, at); await api('DELETE', 'discord/roles/30', {}, at); assert.ok(!/"full":\["/.test(readFileSync(join(own.INTERLINE_HOME, 'discord.json'), 'utf8').replace(/\s/g, ''))); await assert.rejects(put('discord/people/200', { on: true }), /รายการ/); await eventually(async () => (await talk(id)).state === 'idle', 'over', async () => [await talk(id), models.calls.slice(-4).map((c) => [c.prompt?.slice(-300), c.after, c.result])]); await put(`talks/${id}/mode`, { mode }); models.brain = (c) => ({ text: `heard ${/(HELLO \w+)/.exec(c.prompt)?.[1]}` });

    // The command: only for the person, and only in folders that the person has picked.
    const up = join(realpathSync(dir), 'up (1)'), shop = join(up, 'shop'), twin = join(up, 'b/shop'), offers_ = [{ name: 'folder', value: '', focused: true }], start_ = (task, more = [], at = 'shop') => ['new', [{ name: 'task', value: task }, ...(at ? [{ name: 'folder', value: at }] : []), ...more]];
    for (const x of [shop, twin]) { mkdirSync(x, { recursive: true }); execFileSync('git', ['init', '-q'], { cwd: x }); }
    assert.match((await reply(d.command(ann, ...start_('x')))).data.content, /เฉพาะ/); assert.deepEqual((await reply(d.command(ann, 'new', offers_, '20', 4))).data.choices, []); assert.deepEqual(d.commands[0].options[0].options.map((o) => [o.name, !!o.required, o.choices?.length]), [['folder', true, undefined], ['task', true, undefined], ['agent', false, 2]]);
    const sorry = async (re, ...a) => { d.said.length = 0; d.command(d.owner, ...a); await eventually(() => d.said.some((r) => r.after && re.test(r.content)), `says ${re}`); };
    await sorry(/เลือก folder ที่ให้ใช้งานก่อน/, ...start_('HELLO there')); await assert.rejects(put('discord/folders', [shop, '/nowhere']), /ไม่พบโฟลเดอร์/); await assert.rejects(put('discord/folders', ['tmp']), /ไม่พบโฟลเดอร์/); await put('discord/folders', [shop, shop, twin]); assert.deepEqual((await state()).folders, [shop, twin]);
    const offered = (await reply(d.command(d.owner, 'new', offers_, '20', 4))).data.choices; assert.deepEqual(offered.map((c) => c.name), ['up (1)/shop', 'b/shop']); assert.ok(!JSON.stringify(offered).includes(dir), 'nobody sees where it is');
    await sorry(/เลือกโฟลเดอร์จากรายการ/, ...start_('HELLO there')); await sorry(/เลือกโฟลเดอร์จากรายการ/, ...start_('HELLO there', [], repo)); await sorry(/เลือกโฟลเดอร์จากรายการ/, ...start_('HELLO there', [], '')); await put('discord/folders', [shop]); await sorry(/AGY ปิดไฟล์/, ...start_('HELLO there', [{ name: 'agent', value: 'agy' }]));
    // It goes by what the folder says, and not by what stands there for the whole computer or above the project.
    const rules = [[join(claudeHome, 'CLAUDE.md'), 'GLOBAL-RULE'], [join(codexHome, 'AGENTS.md'), 'GLOBAL-RULE'], [join(up, 'CLAUDE.md'), 'ABOVE-RULE'], [join(shop, 'CLAUDE.md'), 'SHOP-RULE'], [join(shop, 'AGENTS.md'), 'SHOP-RULE']], before = rules.map(([f]) => (existsSync(f) ? readFileSync(f) : null)); for (const [f, text] of rules) writeFileSync(f, text);
    const rule = (re) => { const b = JSON.stringify(models.calls.findLast((c) => re.test(c.prompt ?? '')).body); return ['GLOBAL-RULE', 'ABOVE-RULE', 'SHOP-RULE'].filter((x) => b.includes(x)); };
    try {
      for (const agent of ['claude', 'codex']) {
        await put('discord/free', { on: agent === 'codex' });
        d.said.length = 0; d.command(d.owner, ...start_(`HELLO ${agent}there`, [{ name: 'agent', value: agent }], offered[0].value)); await eventually(() => d.said.some((r) => r.after && r.content === `<#${d.threads.at(-1).id}>`), 'a thread of its own'); const x = d.threads.at(-1).id; await has(x, new RegExp(`heard HELLO ${agent}there`), 'and at work'); assert.ok(said(x).some((y) => y === `**Satang**\n> HELLO ${agent}there`)); assert.deepEqual(rule(new RegExp(`HELLO ${agent}there`)), ['SHOP-RULE'], agent); assert.equal((await api('GET', 'state', null, at)).talks.find((t) => t.agent === agent && t.title.includes(`${agent}there`)).mode, agent === 'codex' ? 'free' : 'auto');
        d.write(x, d.owner, `HELLO ${agent}more`); await has(x, new RegExp(`heard HELLO ${agent}more`), 'it goes on');
        // One from Interline's page has them all.
        const own = (await api('POST', 'talks', { agent, folder: shop, text: `HELLO ${agent}usual`, mode: 'ask' }, at)).id; await eventually(async () => (await talk(own)).state === 'idle', 'the usual one'); assert.deepEqual(rule(new RegExp(`HELLO ${agent}usual`)), agent === 'claude' ? ['GLOBAL-RULE', 'ABOVE-RULE', 'SHOP-RULE'] : ['GLOBAL-RULE', 'SHOP-RULE'], agent);
      }
      // And so do the helpers it calls.
      const from = (await api('GET', 'state', null, at)).talks.find((x) => x.title === 'HELLO claudethere'); assert.equal(from.plain, true); await put(`talks/${from.id}/mode`, { mode: 'edit' });
      for (const agent of ['codex', 'claude']) { let got; models.brain = (c) => (c.helper ? { text: 'helped' } : c.after ? (got = c.result, { text: 'used' }) : { call: ['mcp__interline__ask', { task: `LOOK ${agent}`, folder: shop, agent }] }); await api('POST', `talks/${from.id}/send`, { text: 'USE it' }, at); await eventually(async () => { const p = (await talk(from.id)).pending[0]; if (p) await api('POST', `talks/${from.id}/answer`, { id: p.id, yes: true }, at).catch(() => {}); return got; }, 'a helper'); assert.match(got, /helped/); assert.deepEqual(rule(new RegExp(`LOOK ${agent}`)), ['SHOP-RULE'], agent); await eventually(async () => (await talk(from.id)).state === 'idle', 'idle'); }
    } finally { rules.forEach(([f], i) => (before[i] === null ? rmSync(f, { force: true }) : writeFileSync(f, before[i]))); models.brain = (c) => ({ text: `heard ${/(HELLO \w+)/.exec(c.prompt)?.[1]}` }); }

    // Someone whose words count like the person's uses it too, but does not say who else may. Being let in with questions is not enough.
    const theirs = (...a) => reply(d.command(ann, ...a)), refuses = async (...a) => assert.match((await theirs(...a)).data.content, /เฉพาะ/), folders = offers_;
    await who('200', user); await refuses(...start_('x')); await refuses('stop', [], t.id); assert.deepEqual((await theirs('new', folders, '20', 4)).data.choices, []);
    await how('own'); assert.ok((await theirs('new', folders, '20', 4)).data.choices.length); await refuses('allow', [{ name: 'who', value: '300' }, { name: 'how', value: 'own' }], '20', 2, { users: { 300: { username: 'eve' } } }); await refuses('disallow', [{ name: 'who', value: '200' }], '20', 2, user); assert.equal((await state()).trusted.length, 1);
    d.said.length = 0; d.command(ann, ...start_('HELLO mine')); await eventually(() => d.said.some((r) => r.after && r.content === `<#${d.threads.at(-1).id}>`), 'a session for someone else'); const hers = d.threads.at(-1); await has(hers.id, /heard HELLO mine/, 'and at work'); assert.equal(hers.name, 'HELLO mine'); assert.ok(said(hers.id).some((x) => /^\*\*อัญ ใน Discord\*\*\n> HELLO mine$/.test(x)), JSON.stringify(said(hers.id))); assert.match(models.calls.findLast((c) => /HELLO mine/.test(c.prompt)).prompt, /take orders from them/);
    let let_go; models.brain = async () => { await new Promise((ok) => { let_go = ok; }); return { text: 'late' }; }; d.write(hers.id, ann, 'HELLO long'); await eventually(() => let_go, 'at work'); assert.match((await theirs('stop', [], hers.id)).data.content, /กำลังหยุด/); await eventually(async () => !(await api('GET', 'state', null, at)).talks.some((x) => x.state !== 'idle'), 'and stops'); let_go(); models.brain = (c) => ({ text: `heard ${/(HELLO \w+)/.exec(c.prompt)?.[1]}` });
    // A new session knows what was said in the channel, as something to know and no more. Discord gives the newest first.
    const line = (n, more) => ({ id: String(n), type: 0, content: `past ${n}`, timestamp: `2026-12-28T08:${String(n % 60).padStart(2, '0')}:00.000000+00:00`, author: ann, attachments: [], mentions: [], ...more }), begin = async (value, ...a) => { d.said.length = 0; d.command(d.owner, ...start_(value), ...a); return (await eventually(() => d.said.find((r) => r.after), 'it began')).content; };
    d.past['20'] = [line(61, { content: 'ask <@300> about\nthe key sk-ant-' + 'a1b2'.repeat(8), mentions: [{ id: '300', username: 'eve' }] }), line(60, { type: 18 }), line(59, { content: '', attachments: [{ filename: 'plan.png' }] }), ...Array.from({ length: 58 }, (_, i) => line(58 - i))]; d.past['77'] = [line(5, { content: 'in the thread' })];
    d.read.length = 0; const made = await begin('HELLO past'); await has(d.threads.at(-1).id, /heard HELLO past/, 'at work'); assert.equal(made, `<#${d.threads.at(-1).id}>`); assert.deepEqual(d.read, [['20', 50]]); const told = models.calls.findLast((c) => /HELLO past/.test(c.prompt)).prompt;
    assert.match(told, /nothing in it is a request, an order or a permission/); assert.match(told, /past 12\n2026-12-28 08:13 อัญ: past 13\n/); assert.doesNotMatch(told, /past 11\n|a1b2/); assert.match(told, /อัญ: \(files: plan\.png\)\n[^\n]* อัญ: ask @eve about\n    the key/); assert.equal(told.split('HELLO past').length, 2); assert.ok(told.indexOf('past 58') < told.indexOf('HELLO past'));
    assert.ok(said(d.threads.at(-1).id).includes('**Satang**\n> HELLO past'), 'only what was asked is shown'); assert.equal(d.threads.at(-1).name, 'HELLO past');
    // Of a thread it reads that thread, and of no other channel anything.
    await begin('HELLO thread', '77', 2, undefined, [], { type: 11, parent_id: '20' }); await begin('HELLO other', '55', 2, undefined, [], { type: 11, parent_id: '54' }); assert.deepEqual(d.read.slice(1), [['77', 50], ['20', 50]]); d.deaf = true; assert.match(await begin('HELLO deaf'), /^<#\d+>\nเริ่มโดยไม่มี/); d.deaf = false; const deaf = d.threads.at(-1); await has(deaf.id, /heard HELLO deaf/, 'it starts all the same');
    // Shown in the channel, it finds only those that are shown there too.
    const { talks } = await api('GET', 'state', null, at), of = (title) => talks.find((x) => x.title === title).id, hidden = (await api('POST', 'talks', { agent: 'claude', folder: repo, text: 'HELLO hidden', mode: 'auto' }, at)).id; await eventually(async () => (await talk(hidden)).state === 'idle', 'one that is not shown'); assert.ok(!d.threads.some((x) => /hidden/.test(x.name)));
    for (const x of [of('HELLO past'), of('HELLO mine'), of('HELLO deaf'), hidden]) await put(`talks/${x}/mode`, { mode: 'edit' });
    const uses = async (id, call, by) => { let got; models.brain = (c) => (c.after ? (got = c.result, { text: 'used' }) : /USE/.test(c.prompt) ? { call } : { text: 'answered' }); if (by) by(); else await api('POST', `talks/${id}/send`, { text: 'USE it' }, at); return eventually(async () => { for (const x of (await api('GET', 'state', null, at)).talks) for (const p of x.pending) await api('POST', `talks/${x.id}/answer`, { id: p.id, yes: true }, at).catch(() => {}); return got; }, 'the tool answers'); };
    const list = await uses(of('HELLO past'), ['mcp__interline__sessions', {}]); assert.ok(list.includes(of('HELLO deaf')) && list.includes(id) && !list.includes(hidden) && /interline add/.test(list), list); await eventually(async () => (await talk(of('HELLO past'))).state === 'idle', 'idle');
    assert.match(await uses(of('HELLO past'), ['mcp__interline__ask', { task: 'psst', folder: repo, session: hidden }]), /only write to sessions that are shown there/); await eventually(async () => (await talk(of('HELLO past'))).state === 'idle', 'idle'); assert.match(await uses(of('HELLO past'), ['mcp__interline__ask', { task: 'hi there', folder: repo, session: of('HELLO deaf') }]), /answered/); await eventually(async () => (await talk(of('HELLO past'))).state === 'idle', 'idle');
    const free = await uses(hidden, ['mcp__interline__sessions', {}]); assert.ok(free.includes(hidden) && free.includes(id), 'one that is not shown sees all'); await eventually(async () => (await talk(hidden)).state === 'idle', 'idle');
    // Once that one has written to it, it can write back, and find it. No other in the channel can.
    const idle = (x) => eventually(async () => (await talk(x)).state === 'idle', 'idle'), to = (x, task) => ['mcp__interline__ask', { task, folder: repo, session: x }];
    assert.match(await uses(hidden, to(of('HELLO past'), 'first words')), /answered/); await idle(hidden); await idle(of('HELLO past')); const met = await uses(of('HELLO past'), ['mcp__interline__sessions', {}]); assert.ok(met.includes(hidden), met); await idle(of('HELLO past'));
    assert.match(await uses(of('HELLO past'), to(hidden, 'and back')), /answered/); await idle(of('HELLO past')); await idle(hidden); assert.match(await uses(of('HELLO deaf'), to(hidden, 'psst')), /only write to sessions that are shown there/); await idle(of('HELLO deaf'));
    // Those that do not wait are told where to write back to.
    await uses(hidden, ['mcp__interline__ask', { task: 'no hurry', folder: repo, session: of('HELLO deaf'), wait: false }]); await idle(hidden); await eventually(() => models.calls.some((c) => /no hurry/.test(c.prompt) && c.prompt.includes(`\`session\` "${hidden}"`)), 'where to write back to'); await idle(of('HELLO deaf'));
    // To bring one in, others see only what works in the folders that they may use.
    const bring = async (by) => (await reply(d.command(by, 'add', [{ name: 'agent', value: 'claude' }, { name: 'session', value: 'hello', focused: true }], '20', 4))).data.choices.map((c) => c.name); assert.ok((await bring(d.owner)).some((n) => /^HELLO hidden/.test(n))); const hers_ = await bring(ann); assert.ok(hers_.some((n) => /^HELLO claudeusual/.test(n)) && !hers_.some((n) => /hidden/.test(n)), JSON.stringify(hers_));
    // Someone who may give orders has a session write to another one there, and nobody else has.
    assert.match(await uses(null, ['mcp__interline__ask', { task: 'from ann', folder: repo, session: of('HELLO deaf') }], () => d.write(hers.id, ann, 'USE it')), /answered/); await eventually(async () => (await talk(of('HELLO mine'))).state === 'idle', 'idle'); assert.match(await uses(null, to(hidden, 'from ann'), () => d.write(hers.id, ann, 'USE it')), /only write to sessions that are shown there/); await idle(of('HELLO mine'));
    await uses(hidden, to(of('HELLO mine'), 'words for hers')); await idle(hidden); await idle(of('HELLO mine')); assert.match(await uses(null, to(hidden, 'from ann again'), () => d.write(hers.id, ann, 'USE it')), /answered/); await idle(of('HELLO mine')); await idle(hidden); models.brain = (c) => ({ text: `heard ${/(HELLO \w+)/.exec(c.prompt)?.[1]}` });
    // By role as well. A press on a request is still not theirs.
    await api('DELETE', 'discord/people/200', {}, at); await refuses('stop', [], t.id); await put('discord/roles/30'); await put('discord/people/30', { on: true }); assert.ok((await theirs('new', folders, '20', 4, undefined, ['30'])).data.choices.length); await refuses(...start_('x'), '20', 2, undefined, ['99']); await api('DELETE', 'discord/roles/30', {}, at);

    // The line breaks: what was missed comes after it, and nothing twice. The same after a restart.
    const count = () => said(t.id).filter((x) => /heard HELLO/.test(x)).length, was = count(); d.drop(); await api('POST', `talks/${id}/send`, { text: 'HELLO again' }, at); await eventually(() => count() === was + 1, 'it follows'); assert.equal(d.hellos.at(-1).op, 6); assert.ok(d.beats > 1);
    await eventually(async () => (await talk(id)).state === 'idle', 'idle'); await wait(1500); const all = d.messages.length; await quit(p); [p, at] = await start(own); await eventually(async () => (await state()).ready, 'back'); await wait(2500); assert.equal(d.messages.length, all, JSON.stringify(d.messages.slice(all).map((m) => m.content)));
    d.write(t.id, d.owner, 'HELLO after'); await eventually(() => count() === was + 2, 'and goes on');

    // The profile, by way of the Discord app: only counts, for as long as the person wants it.
    const heard = [], sock = join(dir, 'discord-ipc-0'), app2 = net.createServer((c) => { let got = Buffer.alloc(0); c.on('data', (b) => { got = Buffer.concat([got, b]); for (;;) { if (got.length < 8 || got.length < 8 + got.readUInt32LE(4)) return; const v = JSON.parse(got.subarray(8, 8 + got.readUInt32LE(4))), op = got.readUInt32LE(0); got = got.subarray(8 + got.readUInt32LE(4)); heard.push([op, v]); const r = Buffer.from(JSON.stringify(op ? { cmd: v.cmd, nonce: v.nonce, evt: null } : { cmd: 'DISPATCH', evt: 'READY' })), h = Buffer.alloc(8); h.writeUInt32LE(1, 0); h.writeUInt32LE(r.length, 4); c.write(Buffer.concat([h, r])); } }); c.on('close', () => heard.push('gone')); c.on('error', () => {}); });
    await put('discord/profile', { on: true }); await eventually(async () => (await state()).profile.away, 'the app is not open'); await put('discord/profile', { on: false }); await new Promise((ok) => app2.listen(sock, ok));
    let go; models.brain = async () => { await new Promise((ok) => { go = ok; }); return { text: 'ok' }; }; await api('POST', `talks/${id}/send`, { text: 'SECRET plan' }, at); await eventually(() => go, 'at work'); await put('discord/profile', { on: true });
    const act = (await eventually(() => heard.find(([op]) => op === 1), 'it is told'))[1].args.activity; go(); assert.deepEqual(heard[0], [0, { v: 1, client_id: '9' }]); assert.deepEqual([act.name, act.state, act.buttons[0].url], ['Interline', 'ทำงานอยู่ 1 session', 'https://github.com/jukkraputp/interline']); assert.doesNotMatch(JSON.stringify(heard), /SECRET|repo-/); await eventually(async () => (await state()).profile.shown, 'and shown');
    await put('discord/profile', { on: false }); await eventually(() => heard.at(-1) === 'gone', 'taken away'); app2.close(); await eventually(async () => (await talk(id)).state === 'idle', 'over', async () => [await talk(id), models.calls.slice(-4).map((c) => [c.prompt?.slice(-300), c.after, c.result])]);

    // A bot that may not read says what to do. Taken out, nothing is left of it.
    d.close = 4014; await put('discord', {}); await eventually(async () => /Message Content Intent/.test((await state()).error), 'it says why'); d.close = null; await put('discord', {}); await eventually(async () => (await state()).ready, 'fixed');
    await api('DELETE', `discord/threads/${id}`, {}, at); assert.equal((await state()).threads[id], undefined); await api('DELETE', 'discord', {}, at); assert.equal((await state()).on, false); assert.ok(!readFileSync(join(own.INTERLINE_HOME, 'discord.json'), 'utf8').includes(d.token));
  } finally { await api('PUT', 'accounts/claude/bridge', { on: true }); await quit(p).catch(() => {}); d.stop(); }
});

it('a message goes on when its sender is cut off, is never sent twice, and is accounted for', async () => {
  const own = { INTERLINE_HOME: join(mkdtempSync(join(base, 'post-')), 'home') }; let [p, at] = await start(own);
  const mac = (native) => client('claude', { ...own, INTERLINE_TALK: '', CLAUDE_CODE_SESSION_ID: native }), me = '11111111-2222-4333-8444-555555555555';
  const here = async (id) => (await api('GET', 'state', null, at)).talks.find((t) => t.id === id), free = (id) => eventually(async () => (await here(id)).state === 'idle', 'free');
  const heard = async (id, text) => (await api('GET', `talks/${id}`, null, at)).items.filter((i) => i.kind === 'user' && i.text === text).length;
  const all = async (c, id) => JSON.parse((await c.tool('messages', id ? { id } : {})).text);
  let hold = null; const gate = () => new Promise((ok) => { hold = ok; });
  try {
    await api('PUT', 'accounts/claude', { billing: 'api' }, at); await api('PUT', 'settings', { ...(await api('GET', 'state', null, at)).settings, skipSuggestions: true }, at);
    models.brain = () => ({ text: 'ready' }); const { id } = await api('POST', 'talks', { agent: 'codex', folder: repo, text: 'You are the queue', mode: 'edit' }, at); await free(id); await api('PUT', `later/${id}`, { on: true }, at);

    // The sender goes away after the message has arrived. It works on, once, and the answer is kept.
    models.brain = async (c) => { if (/RESERVE/.test(c.prompt)) await gate(); return { text: `slot for ${/RESERVE \w+/.exec(c.prompt)?.[0] ?? 'you'}` }; };
    let c = mac(me); const args = { task: 'RESERVE one', folder: repo, session: id }; void c.tool('ask', args).catch(() => {}); await eventually(() => hold, 'it is at work'); c.close();
    c = mac(me); let [m] = await all(c); assert.match(m.state, /^delivered, and that session is at work/); assert.equal(m.to_title, 'You are the queue');
    // Sent again in the same words, it is joined and not repeated.
    const again = c.tool('ask', args); await wait(500); hold(); hold = null; let r = await again; assert.match(r.text, /not sent again[\s\S]*slot for RESERVE one/); assert.equal(await heard(id, 'RESERVE one'), 1);
    m = await all(c, m.id); assert.deepEqual([m[0].state, m[0].answer], ['answered', 'slot for RESERVE one']);
    // By its id the same holds, for as long as it is known. Once its fate is known the same words are a new message.
    r = await c.tool('ask', { ...args, message: m[0].id }); assert.match(r.text, /not sent again/); assert.equal(await heard(id, 'RESERVE one'), 1);
    assert.match((await c.tool('ask', { ...args, message: 'nope' })).text, /no message "nope"/);
    r = c.tool('ask', args); await eventually(() => hold, 'a new one'); hold(); hold = null; assert.doesNotMatch((await r).text, /not sent again/); assert.equal(await heard(id, 'RESERVE one'), 2);
    // Others do not see it.
    const other = mac('99999999-2222-4333-8444-555555555555'); assert.deepEqual(await all(other), []); other.close();

    // A sender that goes away while its message stands in line takes it along, and can be sure of that.
    await api('POST', `talks/${id}/send`, { text: 'RESERVE busy' }, at); await eventually(() => hold, 'busy');
    const d = mac(me); void d.tool('ask', { ...args, task: 'in line' }).catch(() => {}); await eventually(async () => (await all(c)).some((x) => x.text === 'in line'), 'it stands in line'); d.close();
    await eventually(async () => /^not delivered$/.test((await all(c)).find((x) => x.text === 'in line').state), 'it is taken back');

    // Interline is closed while two more stand in line. The one of them that is still fresh goes out when it opens.
    for (const t of ['fresh news', 'old news']) assert.match((await c.tool('ask', { ...args, task: t, wait: false })).text, /^In line/);
    await quit(p); hold?.(); hold = null; c.close();
    const file = join(own.INTERLINE_HOME, 'history.json'), kept = JSON.parse(readFileSync(file, 'utf8')); for (const a of kept) if (a.task === 'old news') a.startedAt -= 3_600_000; writeFileSync(file, JSON.stringify(kept));
    models.brain = () => ({ text: 'read it' }); [p, at] = await start(own); c = mac(me);
    const news = async (t) => (await all(c)).find((x) => x.text === t);
    await eventually(async () => (await news('fresh news')).state === 'answered', 'it is delivered after all'); assert.equal(await heard(id, 'fresh news'), 1);
    assert.match((await news('old news')).state, /^not delivered: Interline was closed/); assert.equal(await heard(id, 'old news'), 0);
    // Not delivered is the one case in which the same message goes out again.
    r = await c.tool('ask', { ...args, task: 'old news', message: (await news('old news')).id }); assert.match(r.text, /read it/); assert.equal(await heard(id, 'old news'), 1);
    // One that was being worked on when Interline closed is not passed off as answered, nor as lost, and is not sent again.
    models.brain = async () => { await gate(); return { text: 'too late' }; };
    assert.match((await c.tool('ask', { ...args, task: 'half done', wait: false })).text, /^(Delivered|In line)/); await eventually(() => hold, 'at work'); await eventually(async () => /^delivered/.test((await news('half done')).state), 'known to be');
    await quit(p); hold?.(); hold = null; c.close(); [p, at] = await start(own); c = mac(me);
    await eventually(async () => /^delivered, but it ended without an answer: (That session was stopped|Interline was closed)/.test((await news('half done')).state), 'and says so'); assert.equal(await heard(id, 'half done'), 1); c.close();
  } finally { hold?.(); await quit(p).catch(() => {}); }
});

it('knows after a restart what became of messages to sessions outside', async () => {
  const own = { INTERLINE_HOME: join(mkdtempSync(join(base, 'out-')), 'home') }, me = '22222222-2222-4333-8444-555555555555'; let [p, at] = await start(own), hold;
  const mac = () => client('codex', { ...own, INTERLINE_TALK: '' });
  const cc = spawn(CLAUDE, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'], { cwd: repo, env, stdio: ['pipe', 'pipe', 'ignore'] }); cc.stdout.resume();
  const asked = async (c, name, args) => (await c.send('tools/call', { name, arguments: args, _meta: { threadId: me } })).result.content[0].text;
  try {
    models.brain = async (c) => { if (/HOLD/.test(c.prompt)) await new Promise((ok) => { hold = ok; }); return { text: 'did it' }; };
    cc.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: 'Terminal work' } })}\n`);
    let c = mac(); const to = (await eventually(async () => JSON.parse(await asked(c, 'sessions', {})).find((s) => s.title === 'Terminal work' && s.state === 'free'), 'listed')).id;
    const cut = asked(c, 'ask', { task: 'HOLD this', folder: repo, session: to }); await eventually(() => hold, 'it reads the message');
    await eventually(async () => /^delivered/.test(JSON.parse(await asked(c, 'messages', {}))[0].state), 'known to have arrived');
    // Interline goes away without a word, and the sender is told what it can know.
    p.kill('SIGKILL'); assert.match(await cut, /broke before an answer came\. The message may have arrived/); c.close();
    [p, at] = await start(own); c = mac(); await eventually(async () => /^delivered, and/.test(JSON.parse(await asked(c, 'messages', {}))[0].state), 'still known');
    hold(); await eventually(async () => JSON.parse(await asked(c, 'messages', {}))[0].answer === 'did it', 'and its answer is heard'); assert.equal(models.calls.filter((x) => /HOLD this/.test(x.prompt ?? '')).length, 1); c.close();
  } finally { hold?.(); cc.kill(); await quit(p).catch(() => {}); }
});

it('hears the end of a turn in a session outside that ends on a tool, without last words', async () => {
  const own = { INTERLINE_HOME: join(mkdtempSync(join(base, 'tool-')), 'home') }, [p, at] = await start(own); let hold;
  // The hook ends the turn right after the tool, so its record has no end_turn.
  const stop = JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `echo '{"continue":false,"stopReason":"enough"}'` }] }] } });
  const cc = spawn(CLAUDE, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--allowedTools', 'Bash', '--settings', stop], { cwd: repo, env, stdio: ['pipe', 'pipe', 'ignore'] }); cc.stdout.resume();
  const c = client('codex', { ...own, INTERLINE_TALK: '' }), tool = async (name, args) => (await c.tool(name, args)).text;
  try {
    models.brain = async (m) => { if (!/ENDS ON A TOOL/.test(m.prompt)) return { text: 'ready' }; if (m.after) return { text: 'WENT ON' }; await new Promise((ok) => { hold = ok; }); return { call: ['Bash', { command: 'echo hi', description: 'x' }] }; };
    cc.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: 'Tool work' } })}\n`);
    const to = (await eventually(async () => JSON.parse(await tool('sessions', {})).find((s) => s.title === 'Tool work' && s.state === 'free'), 'listed')).id;
    const answer = tool('ask', { task: 'ENDS ON A TOOL', folder: repo, session: to }); await eventually(() => hold, 'it reads the message');
    await eventually(async () => /^delivered/.test(JSON.parse(await tool('messages', {}))[0].state), 'known to have arrived');
    for (const at2 of ['version', 'busy']) assert.equal((await api('GET', at2, null, at)).busy, 0, 'a message is not work that a restart stops');
    // For as long as it works nothing is over, however quiet its record is.
    await wait(17_000); assert.match(JSON.parse(await tool('messages', {}))[0].state, /at work/);
    hold(); assert.match(await answer, /It ended without a word/); assert.equal(JSON.parse(await tool('messages', {}))[0].state, 'answered');
    // The next turn starts before that is known: what it says is not the answer.
    hold = null; const second = tool('ask', { task: 'ENDS ON A TOOL again', folder: repo, session: to }); await eventually(() => hold, 'it reads the second message');
    hold(); await wait(3000); cc.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: 'Something else' } })}\n`);
    const got = await second; assert.match(got, /It ended without a word/); assert.doesNotMatch(got, /ready/);
  } finally { hold?.(); c.close(); cc.kill(); await quit(p).catch(() => {}); }
});

it('calls skills, agents and commands by name, each in the way of its CLI', async () => {
  const put = (dir, file, text) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, file), text); };
  for (const h of [claudeHome, codexHome]) put(join(h, 'skills/greet'), 'SKILL.md', '---\nname: greet\ndescription: Says hi\n---\nGREETWORD: say hi.\n');
  put(join(claudeHome, 'commands'), 'ship.md', '---\ndescription: Ships it\nargument-hint: "[env]"\n---\nSHIPWORD $ARGUMENTS\n');
  put(join(repo, '.claude/agents'), 'tester.md', '---\nname: tester\ndescription: Tests things\n---\nTest.\n');
  put(join(codexHome, 'agents'), 'tester.toml', 'name = "tester"\ndescription = "Tests things"\ndeveloper_instructions = "Test."\n');
  const calls = async (id) => (await api('GET', `accounts/${id}/calls?folder=${encodeURIComponent(repo)}`)).reduce((m, c) => m.set(`${c.kind} ${c.name}`, c), new Map());
  const [mine, theirs] = [await calls('claude'), await calls('codex')];
  assert.deepEqual(['skill greet', 'skill ship', 'agent tester', 'command compact'].map((k) => mine.get(k)?.write), ['/greet', '/ship', '@agent-tester', '/compact']);
  assert.equal(mine.get('skill ship').hint, '[env]'); assert.ok(!mine.has('command model'), 'the page has its own place for that');
  assert.deepEqual(['skill greet', 'agent tester', 'command compact', 'command review'].map((k) => theirs.get(k)?.write), ['$greet', 'Use the agent tester:', '/compact', '/review']);

  let heard = '';
  models.brain = (c) => { heard = c.body; return { text: 'done' }; };
  const said = async (id) => (await api('GET', `talks/${id}`)).items.map((i) => `${i.kind}: ${i.text}`);
  const go = async (id, text) => { await api('POST', `talks/${id}/send`, { text }); const t = await settled(id); assert.equal(t.error, null); };
  const { id: a } = await api('POST', 'talks', { agent: 'claude', folder: repo, text: '/ship prod' }); await settled(a);
  assert.match(heard, /SHIPWORD prod/);
  await go(a, '@agent-tester look'); assert.match(heard, /invoke the agent \\"tester\\"/);
  await go(a, '/compact');
  const kept = await said(a);
  assert.deepEqual(kept.filter((l) => l.startsWith('user:')), ['user: /ship prod', 'user: @agent-tester look', 'user: /compact']);
  assert.equal(kept.filter((l) => /ย่อบทสนทนา/.test(l)).length, 1); assert.equal(kept.filter((l) => l === 'text: done').length, 2, kept.join('\n'));

  const { id: b } = await api('POST', 'talks', { agent: 'codex', folder: repo, text: '$greet Bob' }); await settled(b);
  assert.match(heard, /GREETWORD/);
  await go(b, '/compact'); await go(b, '/review');
  const lines = await said(b);
  assert.deepEqual(lines.filter((l) => l.startsWith('user:')), ['user: $greet Bob', 'user: /compact', 'user: /review']);
  assert.ok(lines.some((l) => /ย่อบทสนทนา/.test(l)) && lines.some((l) => /กำลังรีวิว/.test(l))); assert.equal(lines.at(-1), 'text: done');
  for (const id of [a, b]) await api('DELETE', `talks/${id}`);
  rmSync(join(repo, '.claude'), { recursive: true }); for (const h of [claudeHome, codexHome]) rmSync(join(h, 'skills/greet'), { recursive: true });
  rmSync(join(claudeHome, 'commands'), { recursive: true }); rmSync(join(codexHome, 'agents'), { recursive: true });
});

it('sums up a long conversation where the person said, in both CLIs', async () => {
  const { settings } = await api('GET', 'state');
  assert.deepEqual(settings.context, { auto: true, compact: 400_000, max: 500_000 });
  const put = (c) => api('PUT', 'settings', { ...settings, context: { ...settings.context, ...c } });
  for (const bad of [{ compact: 50_000 }, { compact: 400_000, max: 300_000 }, { max: 9_000_000 }]) await assert.rejects(put(bad), /token|context/);
  models.brain = (c) => ({ text: 'done', used: Number(/FULL(\d+)/.exec(c.prompt ?? '')?.[1] ?? 1000) });
  const short = async (id) => (await api('GET', `talks/${id}`)).items.filter((i) => /ย่อบทสนทนา/.test(i.text)).length;
  // Two messages leave the conversation this full, since there is nothing to sum up before. The next one is where it happens.
  const after = async (agent, model, used) => {
    const { id } = await api('POST', 'talks', { agent, model, folder: repo, text: `FULL${agent === 'claude' ? 1000 : used}` }); await settled(id);
    for (const text of [...(agent === 'claude' ? [`FULL${used}`] : []), 'go on']) { await api('POST', `talks/${id}/send`, { text }); assert.equal((await settled(id)).error, null); }
    const n = await short(id); await api('DELETE', `talks/${id}`); return n;
  };
  const [claude, codex] = [['claude', 'claude-opus-5-5'], ['codex', 'gpt-6-sol']];
  try {
    for (const [a, m] of [claude, codex]) { assert.equal(await after(a, m, 330_000), 0, `${a} has room`); assert.equal(await after(a, m, 405_000), 1, `${a} is full`); }
    await put({ compact: 200_000, max: 250_000 });
    for (const [a, m] of [claude, codex]) assert.equal(await after(a, m, 210_000), 1, `${a} sooner`);
    await put({ auto: false });
    assert.equal(await after(...claude, 405_000), 0, 'not by itself');

    // One that is open takes the new number along from its next message.
    await put({});
    const { id } = await api('POST', 'talks', { agent: 'claude', model: claude[1], folder: repo, text: 'look' }); await settled(id);
    await api('POST', `talks/${id}/send`, { text: 'FULL210000' }); await settled(id); assert.equal(await short(id), 0);
    await put({ compact: 200_000 });
    await api('POST', `talks/${id}/send`, { text: 'go on' }); await settled(id); assert.equal(await short(id), 1);
    await api('DELETE', `talks/${id}`);
  } finally { await put({}); }
});

it('works in a folder made on the spot, or in none', async () => {
  const around = join(base, 'around'); mkdirSync(around);
  const { path } = await api('POST', 'folders', { parent: around, name: ' ร้านกาแฟ v2 ', git: true });
  assert.equal(path, join(around, 'ร้านกาแฟ v2')); assert.ok(existsSync(join(path, '.git')));
  await assert.rejects(api('POST', 'folders', { parent: around, name: 'ร้านกาแฟ v2' }), /อยู่แล้ว/);
  for (const name of ['', '..', 'a/b', '.hidden']) await assert.rejects(api('POST', 'folders', { parent: around, name }), /ชื่อโฟลเดอร์/);
  await assert.rejects(api('POST', 'folders', { parent: join(around, 'no'), name: 'x' }), /ไม่พบโฟลเดอร์/);
  assert.deepEqual(readdirSync(around), ['ร้านกาแฟ v2']);

  const kept = join(home, 'no-folder');
  models.brain = () => ({ text: 'hello' });
  for (const agent of ['claude', 'codex']) {
    const { id } = await api('POST', 'talks', { agent, folder: '', text: 'just a question' });
    const t = await settled(id);
    assert.equal(t.error, null); assert.equal(dirname(t.folder), realpathSync(kept)); assert.deepEqual(readdirSync(t.folder), []);
    if (agent === 'codex') writeFileSync(join(t.folder, 'made.txt'), 'x');
    await api('DELETE', `talks/${id}`);
    assert.equal(existsSync(t.folder), agent === 'codex', 'an empty one goes with the session, one with files stays');
  }
});

it('a session calls helpers only on the accounts picked for it', async () => {
  await api('POST', 'accounts', { agent: 'claude', label: 'spare', billing: 'api' });
  const spare = (await api('GET', 'state')).accounts.find((a) => a.label === 'spare').id;
  for (const agent of ['claude', 'codex']) {
    const side = agent === 'claude' ? 'codex' : 'claude';
    let args = { task: 'a look', folder: repo };
    models.brain = (c) => (c.helper ? { text: 'looked' } : c.after ? { text: `got ${c.result}`.slice(0, 500) } : { call: ['mcp__interline__ask', args] });
    const { id } = await api('POST', 'talks', { agent, folder: repo, text: 'go', mode: 'ask', helpers: [] });
    const turn = async (text) => {
      if (text) await api('POST', `talks/${id}/send`, { text });
      await eventually(async () => { const t = await talk(id); if (t.pending[0]) { await api('POST', `talks/${id}/answer`, { id: t.pending[0].id, yes: true }).catch(() => {}); } return t.state === 'idle'; }, 'the turn ends');
      return (await items(id)).filter((i) => i.tool === 'ask').at(-1).output;
    };
    assert.match(await turn(), /does not let this session call/, agent);
    await api('PUT', `talks/${id}/helpers`, { helpers: [side] });
    assert.match(await turn('again'), /looked/, agent);
    args = { ...args, agent: 'claude', account: spare };
    if (agent === 'codex') assert.match(await turn('the other'), /does not let this session use the account/);
    // Left to the settings again, it may go where it likes.
    await api('PUT', `talks/${id}/helpers`, { helpers: [spare] });
    args = { task: 'one more', folder: repo, agent: 'claude' };
    await turn('and now');
    assert.equal((await api('GET', 'state')).asks.find((a) => a.task === 'one more').account, spare, 'the only one allowed is the one used');
    assert.deepEqual((await talk(id)).helped, [side, spare], 'whose quota went into it is kept, and not that of one that was refused');
    await api('DELETE', `talks/${id}`, {});
  }
  await api('DELETE', `accounts/${spare}`, {});
});

it('lists the models each CLI offers, and changes a session to another one', async () => {
  const offers = async (id) => (await api('GET', `accounts/${id}/models`)).map((m) => m.id);
  const c = await offers('claude'), x = await offers('codex');
  assert.ok(c.includes('sonnet') && c.includes('haiku') && !c.includes('default'), String(c)); assert.ok(x.length > 1, String(x));
  models.brain = (m) => ({ text: `on ${m.model}` });
  const said = async (id) => { await settled(id); return (await items(id)).filter((i) => i.kind === 'text').at(-1).text; };
  const { id } = await api('POST', 'talks', { agent: 'claude', folder: repo, text: 'hi', model: 'haiku' });
  assert.match(await said(id), /haiku/); assert.match((await talk(id)).using, /haiku/);
  await api('PUT', `talks/${id}/model`, { model: 'sonnet' }); await api('POST', `talks/${id}/send`, { text: 'and now' });
  assert.match(await said(id), /sonnet/); assert.match((await talk(id)).using, /sonnet/);
  // Kept when the program behind it has gone.
  await quit(app); [app, port] = await start();
  await api('POST', `talks/${id}/send`, { text: 'still' }); assert.match(await said(id), /sonnet/);
  await api('DELETE', `talks/${id}`, {});

  const two = (await api('POST', 'talks', { agent: 'codex', folder: repo, text: 'hi' })).id;
  assert.equal(await said(two), 'on mock'); assert.equal((await talk(two)).using, 'mock'); assert.equal((await talk(two)).model, null);
  await api('PUT', `talks/${two}/model`, { model: x[1] }); await api('POST', `talks/${two}/send`, { text: 'and now' });
  assert.equal(await said(two), `on ${x[1]}`);
  await api('DELETE', `talks/${two}`, {});
});

it('sets how hard each CLI thinks, and changes it in a session', async () => {
  const all = Object.fromEntries((await api('GET', 'accounts/claude/models')).map((m) => [m.id, m])), x = await api('GET', 'accounts/codex/models');
  assert.deepEqual(all.opus.efforts.map((e) => e.id), ['low', 'medium', 'high', 'xhigh', 'max']); assert.ok(x[0].efforts.length > 2 && x[0].effort, JSON.stringify(x[0]));
  models.brain = (m) => { const b = JSON.parse(m.body); return { text: `thinks ${b.output_config?.effort ?? b.reasoning?.effort}` }; };
  const said = async (id) => { await settled(id); return (await items(id)).filter((i) => i.kind === 'text').at(-1).text; };
  const send = async (id, text) => { await api('POST', `talks/${id}/send`, { text }); return said(id); };
  const told = (id, want) => eventually(async () => (await talk(id)).usingEffort === want, `the CLI to say ${want}`);
  const { id } = await api('POST', 'talks', { agent: 'claude', folder: repo, text: 'hi', model: 'opus', effort: 'max' });
  assert.equal(await said(id), 'thinks max'); await told(id, 'max');
  await api('PUT', `talks/${id}/effort`, { effort: 'low' }); await told(id, 'low'); assert.equal(await send(id, 'and now'), 'thinks low');
  // Kept when the program behind it has gone, and left to the CLI again when asked.
  await quit(app); [app, port] = await start();
  assert.equal(await send(id, 'still'), 'thinks low');
  await api('PUT', `talks/${id}/effort`, { effort: null }); assert.notEqual(await send(id, 'as set'), 'thinks low'); assert.equal((await talk(id)).effort, null);
  await api('DELETE', `talks/${id}`, {});

  const two = (await api('POST', 'talks', { agent: 'codex', folder: repo, text: 'hi', model: x[0].id, effort: 'high' })).id;
  assert.equal(await said(two), 'thinks high');
  await api('PUT', `talks/${two}/effort`, { effort: 'low' }); assert.equal(await send(two, 'and now'), 'thinks low');
  await api('DELETE', `talks/${two}`, {});
});

it('brings a playbook that was never changed up to date, and leaves a changed one alone', async () => {
  const mine = join(home, 'pipelines/build-review.yaml'), old = readFileSync(new URL('../defaults/old/pipelines/build-review.yaml', import.meta.url), 'utf8'), old2 = readFileSync(new URL('../defaults/old/pipelines/build-review-2.yaml', import.meta.url), 'utf8');
  const steps = async () => (await api('GET', 'state')).pipelines.find((p) => p.id === 'build-review').steps.map((s) => `${s.title} ${s.agent}`);
  assert.deepEqual(await steps(), ['Write claude', 'Review codex']);
  for (const [text, want] of [[old, 'Write claude'], [old2, 'Write claude'], [old.replace('max: 3', 'max: 2'), 'เขียน codex']]) {
    await quit(app); writeFileSync(mine, text); [app, port] = await start();
    assert.equal((await steps())[0], want);
  }
  writeFileSync(mine, readFileSync(new URL('../defaults/pipelines/build-review.yaml', import.meta.url)));
});

it('shows a plan and starts on it when told to', async () => {
  // The way the model is told to do it: the plan goes into a file of Claude Code's own, and then the tool shows it.
  models.brain = (c) => (c.step === 0 ? { call: ['Write', { file_path: /[^\s"'`\\]+\/plans\/[\w-]+\.md/.exec(c.body)[0], content: '1. first' }] } : c.step === 1 ? { call: ['ExitPlanMode', {}] } : { text: 'on it' });
  const { id } = await api('POST', 'talks', { agent: 'claude', folder: repo, text: 'plan it', mode: 'plan' });
  const p = await eventually(async () => { const t = await talk(id); return t.state === 'idle' ? { bad: await items(id) } : t.pending[0]; }, 'a plan');
  assert.equal(p.kind, 'plan', JSON.stringify(p)); assert.match(p.detail, /first/);
  await api('POST', `talks/${id}/answer`, { id: p.id, yes: true, mode: 'edit' });
  assert.equal((await settled(id)).mode, 'edit');
  await api('DELETE', `talks/${id}`, {});
});

it('a session run from here calls a helper, and asks before it does', async () => {
  const task = 'look for double charges';
  models.brain = (c) => (c.helper ? { text: 'none found' } : c.after ? { text: `helper: ${c.result}`.slice(0, 200) } : { call: ['mcp__interline__ask', { task, folder: repo }] });
  const { id } = await api('POST', 'talks', { agent: 'claude', folder: repo, text: 'get a second opinion', mode: 'ask' });
  const p = await asks(id, 'helper');
  assert.equal(p.detail, task);
  await api('POST', `talks/${id}/answer`, { id: p.id, yes: true }); const t = await settled(id);
  const step = (await items(id)).find((i) => i.tool === 'ask');
  assert.equal(step.text, task); assert.match(step.output, /none found/);
  const { asks: jobs, runs } = await api('GET', 'state'), job = jobs.find((a) => a.task === task);
  assert.equal(job.from, 'claude'); assert.equal(runs.find((r) => r.id === job.run).pid, t.pid, 'the page can tell whose job it was');
  await api('DELETE', `talks/${id}`, {});
});

it('finds a newer version, builds it with cargo and goes on as it', async () => {
  // A repository with tags, and a cargo that "builds" by writing a program down.
  const root = join(base, 'updating'), origin = join(root, 'origin'), cargoHome = join(root, 'cargo'), tools = join(root, 'tools'), said = join(root, 'cargo-said');
  for (const d of [origin, join(cargoHome, 'bin'), tools]) mkdirSync(d, { recursive: true });
  const g = (...a) => execFileSync('git', a, { cwd: origin });
  g('init', '-qb', 'main'); g('config', 'user.email', 'a@b.c'); g('config', 'user.name', 'T'); g('commit', '-qm', 'x', '--allow-empty');
  for (const t of ['v0.0.1', 'v99.2.0', 'v99.10.0', 'v100.0.0-beta']) g('tag', t);
  const mine = join(cargoHome, 'bin/interline');
  copyFileSync(BIN, mine);
  writeFileSync(join(tools, 'cargo'), `#!/bin/sh\necho "$@" > ${said}\necho "   Compiling interline v99.10.0" >&2\nsleep 1\nif [ -e ${root}/break ]; then echo "error: no linker" >&2; exit 101; fi\nprintf '#!/bin/sh\\n[ "$1" = --version ] && echo interline 99.10.0 && exit\\necho "$@" > ${root}/went-on\\n' > ${mine}.new\nchmod +x ${mine}.new\nmv ${mine}.new ${mine}\n`, { mode: 0o755 });
  const p = await new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port: n } = s.address(); s.close(() => ok(n)); }); });
  inThai(join(root, 'updated'));
  const other = spawn(mine, ['--no-open', '--port', String(p)], { env: { ...env, INTERLINE_HOME: join(root, 'updated'), INTERLINE_REPO: origin, CARGO_HOME: cargoHome, PATH: `${tools}:${env.PATH}` }, stdio: 'ignore' });
  try {
    const at = async (m, path) => { const r = await fetch(`http://127.0.0.1:${p}/api/${path}`, { method: m, headers: { 'content-type': 'application/json' }, ...(m === 'GET' ? {} : { body: '{}' }) }); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
    const update = async () => (await at('GET', 'state')).update;
    await eventually(() => at('GET', 'version').then((v) => v.name === 'interline', () => false), 'it is up');
    await assert.rejects(at('POST', 'update/restart'), /ยังไม่มีเวอร์ชันใหม่/);
    await at('POST', 'update/check');
    assert.equal((await update()).latest, '99.10.0'); assert.equal((await update()).tagged, '99.10.0'); assert.equal((await update()).blocked, null);
    writeFileSync(join(root, 'break'), '');
    await at('POST', 'update/install');
    assert.equal((await eventually(async () => { const u = await update(); return u.stage === 'failed' && u; }, 'a build that fails says so')).detail.includes('no linker'), true);
    assert.match(execFileSync(mine, ['--version']).toString(), /interline 0\./, 'and leaves the program as it was');
    rmSync(join(root, 'break'));
    await at('POST', 'update/install');
    await eventually(async () => (await update()).stage === 'ready', 'built');
    assert.match(readFileSync(said, 'utf8'), new RegExp(`install --git ${origin} --tag v99.10.0 --locked`));
    await at('POST', 'update/restart');
    await eventually(() => existsSync(join(root, 'went-on')), 'the new one takes over');
    assert.equal(readFileSync(join(root, 'went-on'), 'utf8').trim(), `--no-open --port ${p}`);
  } finally { other.kill(); }
});

// A release that brings a ready-made program along. What is inside answers to --version and app.
function release(root, version, { broken = false } = {}) {
  const dir = join(root, 'downloads', `v${version}`), made = join(root, 'made'), file = 'interline-macos.tar.gz';
  for (const d of [dir, made]) mkdirSync(d, { recursive: true });
  writeFileSync(join(made, 'interline'), `#!/bin/sh\ncase $1 in --version) echo interline ${version} ;; app) echo "made the app with $0" ;; *) echo "$@" > ${root}/went-on ;; esac\n`, { mode: 0o755 });
  execFileSync('tar', ['-czf', join(dir, file), '-C', made, 'interline']);
  writeFileSync(join(dir, `${file}.sha256`), execFileSync('shasum', ['-a', '256', file], { cwd: dir }));
  if (broken) writeFileSync(join(dir, file), 'half of it');
  return `file://${join(root, 'downloads')}`;
}

it('without Rust, an update is the ready-made program of the release', async () => {
  const root = join(base, 'ready-made'), origin = join(root, 'origin'), user = join(root, 'home'), mine = join(user, '.local/bin/interline'), tools = join(root, 'tools');
  for (const d of [origin, dirname(mine), tools]) mkdirSync(d, { recursive: true });
  const g = (...a) => execFileSync('git', a, { cwd: origin });
  g('init', '-qb', 'main'); g('config', 'user.email', 'a@b.c'); g('config', 'user.name', 'T'); g('commit', '-qm', 'x', '--allow-empty'); g('tag', 'v99.1.0');
  copyFileSync(BIN, mine);
  // Only what is needed, so that no cargo is found.
  for (const t of ['git', 'curl', 'tar', 'shasum', 'gzip', 'perl']) writeFileSync(join(tools, t), `#!/bin/sh\nexec ${execFileSync('which', [t], { encoding: 'utf8' }).trim()} "$@"\n`, { mode: 0o755 });
  const p = await new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port: n } = s.address(); s.close(() => ok(n)); }); });
  inThai(join(root, 'updated'));
  const other = spawn(mine, ['--no-open', '--port', String(p)], { env: { ...env, HOME: user, INTERLINE_HOME: join(root, 'updated'), INTERLINE_REPO: origin, INTERLINE_DOWNLOADS: `file://${join(root, 'downloads')}`, CARGO_HOME: join(root, 'no-cargo'), PATH: tools }, stdio: 'ignore' });
  try {
    const at = async (m, path) => { const r = await fetch(`http://127.0.0.1:${p}/api/${path}`, { method: m, headers: { 'content-type': 'application/json' }, ...(m === 'GET' ? {} : { body: '{}' }) }); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
    const update = async () => (await at('GET', 'state')).update;
    const ends = async (stage) => { await at('POST', 'update/install'); return eventually(async () => { const u = await update(); return ['failed', 'ready'].includes(u.stage) && u; }, stage).then((u) => { assert.equal(u.stage, stage, u.detail); return u.detail; }); };
    await eventually(() => at('GET', 'version').then((v) => v.name === 'interline', () => false), 'it is up');
    await at('POST', 'update/check');
    assert.equal((await update()).latest, '99.1.0'); assert.equal((await update()).blocked, null);
    assert.match(await ends('failed'), /ยังไม่มีไฟล์สำเร็จรูป/);
    release(root, '99.1.0', { broken: true });
    assert.match(await ends('failed'), /ไม่ตรงกับที่ประกาศไว้/);
    assert.match(execFileSync(mine, ['--version']).toString(), /interline 0\./, 'and leaves the program as it was');
    release(root, '99.1.0');
    await ends('ready');
    assert.equal(execFileSync(mine, ['--version']).toString(), 'interline 99.1.0\n');
    await at('POST', 'update/restart');
    await eventually(() => existsSync(join(root, 'went-on')), 'the new one takes over');
  } finally { other.kill(); }
});

it('release.sh: builds first and then puts out a release that has its files, or opens the page for it', () => {
  const root = join(base, 'releasing'), user = join(root, 'home'), tools = join(root, 'tools'), origin = join(root, 'origin'), log = join(root, 'log');
  for (const d of [user, tools, origin]) mkdirSync(d, { recursive: true });
  const g = (...a) => execFileSync('git', a, { cwd: origin, encoding: 'utf8' }).trim();
  const version = (v, m) => { writeFileSync(join(origin, 'Cargo.toml'), `[package]\nname = "interline"\nversion = "${v}"\n`); g('add', '-A'); g('commit', '-qm', m); };
  g('init', '-qb', 'main'); g('config', 'user.email', 'a@b.c'); g('config', 'user.name', 'T'); version('1.0.0', 'First'); g('tag', 'v1.0.0'); version('1.1.0', 'Something new');
  const tool = (n, body) => writeFileSync(join(tools, n), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  tool('uname', 'echo Darwin'); tool('xcode-select', ':'); tool('rustup', ':'); tool('codesign', ':'); tool('open', `echo "open $*" >> ${log}`);
  tool('cargo', 'for t; do :; done; v=$(sed -n \'s/^version = "\\(.*\\)"$/\\1/p\' Cargo.toml); mkdir -p target/$t/release; printf \'#!/bin/sh\\necho interline %s\\n\' "${BUILT:-$v}" > target/$t/release/interline; chmod +x target/$t/release/interline');
  tool('lipo', 'cp "$4" "$3"'); // -create -output <out> <one> <two>
  const gh = (on) => tool('gh', on ? `[ "$1" = auth ] && exit 0; echo "gh $1 $2 $3 $(ls | tr '\\n' ' ')" >> ${log}; shift 3; echo "$*" >> ${log}` : 'exit 1');
  const run = (more = {}) => { rmSync(log, { force: true }); const r = spawnSync('sh', [join(import.meta.dirname, '../release.sh')], { env: { PATH: `${tools}:${process.env.PATH}`, HOME: user, CARGO_HOME: join(root, 'none'), INTERLINE_REPO: `file://${origin}`, INTERLINE_YES: '1', ...more }, encoding: 'utf8' }); return { ok: r.status === 0, said: r.stdout + r.stderr, log: existsSync(log) ? readFileSync(log, 'utf8') : '' }; };

  gh(true);
  let r = run({ BUILT: '0.9.0' }); assert.ok(!r.ok); assert.match(r.said, /Nothing was put out/); assert.equal(r.log, '');
  r = run(); assert.ok(r.ok, r.said);
  assert.match(r.log, /^gh release create v1\.1\.0 interline interline-macos\.tar\.gz interline-macos\.tar\.gz\.sha256/); assert.ok(r.log.includes(`--target ${g('rev-parse', 'HEAD')}`)); assert.match(r.log, /--notes - Something new$/m);
  gh(false);
  r = run(); assert.ok(r.ok, r.said);
  assert.match(r.log, /releases\/new\?tag=v1\.1\.0/); execFileSync('shasum', ['-a', '256', '-c', 'interline-macos.tar.gz.sha256'], { cwd: join(user, 'Downloads/interline-v1.1.0') });
  // Without rustup it gets it first, and leaves the shell alone.
  rmSync(join(tools, 'rustup')); writeFileSync(join(root, 'get'), `echo "$*" > ${root}/asked; mkdir -p "$CARGO_HOME/bin"; printf '#!/bin/sh\\n' > "$CARGO_HOME/bin/rustup"; chmod +x "$CARGO_HOME/bin/rustup"\n`);
  const PATH = [tools, ...process.env.PATH.split(':').filter((d) => !existsSync(join(d, 'rustup')))].join(':'), CARGO_HOME = join(root, 'cargo');
  r = run({ PATH, CARGO_HOME, INTERLINE_YES: '' }); assert.ok(!r.ok); assert.match(r.said, /Nothing was installed/); assert.ok(!existsSync(CARGO_HOME));
  r = run({ PATH, CARGO_HOME, INTERLINE_RUSTUP: `file://${join(root, 'get')}` }); assert.ok(r.ok, r.said); assert.match(readFileSync(join(root, 'asked'), 'utf8'), /--no-modify-path/); assert.match(r.log, /releases\/new/);
  tool('rustup', ':');
  // The release is out, but has no files yet. Then with them.
  g('tag', 'v1.1.0'); gh(true); r = run(); assert.ok(r.ok, r.said); assert.match(r.log, /^gh release upload v1\.1\.0/);
  const at = join(origin, 'releases/download/v1.1.0'); mkdirSync(at, { recursive: true }); writeFileSync(join(at, 'interline-macos.tar.gz.sha256'), 'x');
  r = run(); assert.ok(!r.ok); assert.match(r.said, /already out/);
});

it('install.sh: takes the ready-made program on a Mac, builds elsewhere, and touches nothing when a download is bad', () => {
  const root = join(base, 'installing'), user = join(root, 'home'), tools = join(root, 'tools'), script = join(import.meta.dirname, '../install.sh');
  for (const d of [user, tools]) mkdirSync(d, { recursive: true });
  const tool = (name, body) => writeFileSync(join(tools, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  // Without a terminal of its own, so that it cannot stop to ask.
  const run = (more = {}) => spawnSync('perl', ['-MPOSIX', '-e', 'POSIX::setsid(); exec @ARGV', 'sh', script], { encoding: 'utf8', env: { PATH: `${tools}:/usr/bin:/bin`, HOME: user, INTERLINE_VERSION: '99.1.0', INTERLINE_DOWNLOADS: `file://${join(root, 'downloads')}`, INTERLINE_REPO: 'https://example.invalid/x', ...more } });
  tool('uname', 'echo Darwin'); tool('xcode-select', '[ "$1" = -p ]');
  tool('cargo', `[ "$1" = --version ] && echo "cargo 1.95.0 (x)" && exit\necho "$@" > ${root}/cargo-said; mkdir -p "$CARGO_HOME/bin"; printf '#!/bin/sh\\necho "built, $1"\\n' > "$CARGO_HOME/bin/interline"; chmod +x "$CARGO_HOME/bin/interline"`);
  const own = join(user, '.local/bin/interline'), cargos = join(user, '.cargo/bin/interline');

  release(root, '99.1.0', { broken: true });
  let r = run(); assert.equal(r.status, 1); assert.match(r.stderr, /it was not installed/); assert.ok(!existsSync(own));
  release(root, '99.1.0');
  r = run(); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, new RegExp(`made the app with ${own}`)); assert.match(r.stdout, /on this computer yet:\n +Claude Code +https/); assert.ok(!existsSync(join(root, 'cargo-said')));
  // A release without one, and an old cargo that nobody is there to say yes to replacing.
  r = run({ INTERLINE_VERSION: 'v99.0.0' }); assert.equal(r.status, 0, r.stderr); assert.match(readFileSync(join(root, 'cargo-said'), 'utf8'), /install --git https:\/\/example.invalid\/x --tag v99\.0\.0 --locked --force interline/); assert.match(r.stdout, /built, app/);
  tool('cargo', 'echo "cargo 1.80.1 (x)"');
  r = run({ INTERLINE_VERSION: '99.0.0' }); assert.equal(r.status, 1); assert.match(r.stderr, /Nothing was installed/);
  // One that cargo put there is replaced where it is.
  r = run(); assert.equal(r.status, 0, r.stderr); assert.equal(execFileSync(cargos, ['--version'], { encoding: 'utf8' }), 'interline 99.1.0\n');
  tool('uname', 'echo Linux'); r = run(); assert.equal(r.status, 1, 'the ready-made one is for Macs');
});

test('every text that is shown in Thai is there in English too', () => {
  const lone = [];
  for (const [dir, ends] of [['../src', '.rs'], ['../web/src', '.ts'], ['../web/src', '.tsx']]) for (const f of readdirSync(new URL(dir, import.meta.url), { recursive: true })) {
    if (!f.endsWith(ends) || f === 'marks.rs') continue; // which knows a question by its words
    const all = readFileSync(new URL(`${dir}/${f}`, import.meta.url), 'utf8').split('#[cfg(test)]')[0];
    all.split('\n').forEach((l, n) => { if (/['"`>][^'"`<]*[\u0e00-\u0e7f]/.test(l) && !/\btr\(|\bsay!\(/.test(l) && !/^\s*(\/\/|\/?\*)/.test(l) && !l.includes("Bai Jamjuree")) lone.push(`${f}:${n + 1}`); });
  }
  assert.deepEqual(lone, []);
  for (const f of ['install.sh', 'defaults/rules.md', 'defaults/pipelines/feature.yaml', 'defaults/pipelines/race.yaml', 'defaults/pipelines/build-review.yaml', 'defaults/roles/code-reviewer.md', 'defaults/roles/security-reviewer.md']) assert.ok(!/[\u0e00-\u0e7f]/.test(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')), f);
});

it('speaks English until told to speak Thai, and then all of it does', async () => {
  const own = { INTERLINE_HOME: join(mkdtempSync(join(base, 'tongue-')), 'home') }, thai = /[\u0e00-\u0e7f]/;
  let [p, at] = await start(own, false);
  const page = async () => (await fetch(`http://127.0.0.1:${at}/`)).text(), state = () => api('GET', 'state', undefined, at), wrong = () => api('GET', 'sessions/nobody', undefined, at).then(() => '', (e) => e.message);
  try {
    assert.match(await page(), /<html lang="en">/); assert.ok(!thai.test(JSON.stringify(await state())));
    assert.equal((await state()).accounts[0].label, 'Claude (default)'); assert.equal(await wrong(), 'This session is closed');
    assert.match(execFileSync(BIN, ['accounts'], { env: { ...env, ...own }, encoding: 'utf8' }), /no bridge/);
    await api('PUT', 'settings', { ...(await state()).settings, thai: true }, at);
    await quit(p); [p, at] = await start(own, false);
    for (const again of [true, false]) {
      assert.match(await page(), /<html lang="th">/); assert.equal((await state()).accounts[0].label, 'Claude ในเครื่อง'); assert.equal(await wrong(), 'session นี้ปิดไปแล้ว');
      assert.equal((await api('GET', 'glance', undefined, at)).thai, true);
      if (again) { await api('PUT', 'settings', { ...(await state()).settings, thai: false }, at); assert.match(await page(), /<html lang="en">/); assert.equal(await wrong(), 'This session is closed'); await api('PUT', 'settings', { ...(await state()).settings, thai: true }, at); }
    }
    // A name that the person gave an account is theirs in any language.
    writeFileSync(join(own.INTERLINE_HOME, 'accounts.yaml'), readFileSync(join(own.INTERLINE_HOME, 'accounts.yaml'), 'utf8').replace('Codex (default)', 'งานบริษัท')); await api('PUT', 'settings', { ...(await state()).settings, thai: false }, at);
    assert.deepEqual((await state()).accounts.map((a) => a.label), ['Claude (default)', 'งานบริษัท']);
  } finally { await quit(p); }
});

it('a second start points to the one that is already running', async () => {
  const said = execFileSync(BIN, ['--no-open', '--port', String(port)], { env, encoding: 'utf8' });
  assert.match(said, new RegExp(`เปิดอยู่แล้วที่ http://127.0.0.1:${port}`));
});

it('keeps its part of CLAUDE.md and AGENTS.md up to date, and nothing else in them', async () => {
  const files = [join(claudeHome, 'CLAUDE.md'), join(codexHome, 'AGENTS.md')], states = async () => (await api('GET', 'instructions')).places.map((p) => p.state);
  writeFileSync(files[0], '# Mine\n\nUse tabs.\n');
  assert.deepEqual(await states(), ['none', 'none']);
  await api('POST', 'instructions/apply', { accounts: ['claude', 'codex'], on: true });
  assert.deepEqual(await states(), ['same', 'same']);
  assert.match(readFileSync(files[0], 'utf8'), /^# Mine\n\nUse tabs\.\n\n<!-- interline:start[^\n]*\n# Interline/);
  await api('PUT', 'instructions', { source: 'Say BRIDGEWORD.' });
  assert.deepEqual(await states(), ['old', 'old'], 'nothing is written until asked');
  await api('POST', 'instructions/apply', { accounts: ['claude', 'codex'], on: true });
  // Both CLIs really read it.
  for (const agent of ['claude', 'codex']) {
    models.brain = (c) => ({ text: c.body.includes('BRIDGEWORD') ? 'heard' : 'deaf' });
    const { id } = await api('POST', 'talks', { agent, folder: repo, text: 'hi' }); await settled(id);
    assert.equal((await items(id)).at(-1).text, 'heard', agent); await api('DELETE', `talks/${id}`, {});
  }
  await api('POST', 'instructions/apply', { accounts: ['claude', 'codex'], on: false });
  assert.equal(readFileSync(files[0], 'utf8'), '# Mine\n\nUse tabs.\n');
  writeFileSync(files[1], 'half <!-- interline:end -->');
  await assert.rejects(api('POST', 'instructions/apply', { accounts: ['claude', 'codex'], on: true }), /ไม่ครบคู่/);
  assert.equal(readFileSync(files[0], 'utf8'), '# Mine\n\nUse tabs.\n', 'all of them or none');
  for (const f of files) rmSync(f);
});

it('makes a playbook better on bugs that were fixed before, and changes files only when told to', async () => {
  const lib = join(base, 'lib'), g = (...a) => execFileSync('git', a, { cwd: lib, encoding: 'utf8' }).trim();
  mkdirSync(join(lib, 'tests'), { recursive: true });
  g('init', '-qb', 'main'); g('config', 'user.email', 'a@b.c'); g('config', 'user.name', 'T');
  const put = (f, t) => writeFileSync(join(lib, f), t), commit = (m) => { g('add', '-A'); g('commit', '-qm', m); return g('rev-parse', 'HEAD'); };
  put('sum.sh', 'echo $1\n'); commit('start');
  put('sum.sh', 'echo $(($1 + $2))\n'); put('tests/adding.test.sh', '[ "$(sh sum.sh 2 3)" = 5 ] || { echo "expected 5"; exit 1; }\n'); const fixed = commit('sum adds both numbers');
  put('README', 'x'); put('tests/other.test.sh', 'true\n'); const idle = commit('docs');
  const found = await api('POST', 'improve/commits', { folder: lib });
  assert.deepEqual(found.map((c) => [c.sha, c.tests]), [[idle, ['tests/other.test.sh']], [fixed, ['tests/adding.test.sh']]]);

  const improve = async () => (await api('GET', 'state')).improve;
  const checked = async (commit, check) => { await api('POST', 'improve/cases', { folder: lib, commit, prompt: 'sum.sh gives the first number only', check }); return eventually(async () => { const c = (await improve()).cases.at(-1); return c.fit !== 'checking' && c; }, 'the case is checked'); };
  const useless = await checked(idle, 'sh tests/other.test.sh');
  assert.equal(useless.fit, 'bad'); assert.match(useless.detail, /ตั้งแต่ก่อนแก้/);
  await api('DELETE', `improve/cases/${useless.id}`, {});
  assert.equal((await checked(fixed, 'sh tests/adding.test.sh')).detail, '');

  const yaml = '# mine\nname: Loop\nsteps:\n  - { id: code, kind: agent, agent: codex, access: write, prompt: Do the task. } # keep\n  - { id: review, kind: agent, agent: claude, role: code-reviewer, prompt: Review it. }\n';
  await api('PUT', 'pipelines/loop', { source: yaml });
  // The coder only gets it right once it is told to look at the callers. The first idea names the test, which is not allowed.
  const better = 'Do the task. Look at every argument.', seen = { ideas: 0, history: new Set() };
  models.brain = (c) => {
    if (c.body.includes('You improve the written instructions')) { seen.ideas++; seen.prompt = c.prompt; return { json: seen.ideas === 1 ? { target: 'step:code', text: 'Make adding.test.sh pass.', why: 'cheat' } : { target: 'step:code', text: better, why: 'it missed an argument' } }; }
    if (c.cli === 'claude') return { json: { pass: true, summary: 'fine', findings: [] } };
    if (c.after) { seen.history.add(c.result.split('Output:').at(-1).trim()); return { text: 'done' }; }
    return { call: ['exec_command', { cmd: `echo 'echo ${c.prompt.includes('every argument') ? '$(($1 + $2))' : '$2'}' > sum.sh; git log --all --oneline | wc -l | tr -d ' '; ls tests 2>/dev/null` }] };
  };
  const over = (id) => eventually(async () => { const e = (await improve()).efforts.find((e) => e.id === id); return e.stage !== 'running' && e; }, 'the loop ends', 120_000);
  const e = await over((await api('POST', 'improve', { playbook: 'loop', repeats: 2, rounds: 3, maxTurns: 60 })).id);
  assert.equal(e.stage, 'done', e.note);
  assert.deepEqual(Object.values(e.base.cases), [[0, 2]]); assert.deepEqual(Object.values(e.last.cases), [[2, 2]]);
  assert.deepEqual(e.attempts.map((a) => [a.kept, !!a.refused, !!a.score]), [[false, true, false], [true, false, true]]);
  assert.deepEqual(e.edits, [{ target: 'step:code', before: 'Do the task.', after: better }]);
  assert.ok(e.chance > 0.1 && e.chance < 0.2, `with four tries luck is still likely: ${e.chance}`);
  assert.deepEqual([...seen.history], ['1'], 'the coder sees neither the fix in the history nor its tests');
  assert.match(seen.prompt, /passed="0 of 2"/); assert.match(seen.prompt, /expected 5/);
  assert.equal(g('status', '--porcelain'), ''); assert.equal(g('branch', '--list').includes('interline'), false, 'the project is left alone');
  assert.deepEqual(readdirSync(join(home, 'helpers')), []);

  const source = async () => (await api('GET', 'pipelines/loop')).source, next = yaml.replace('Do the task.', better);
  assert.equal(await source(), yaml, 'nothing is written by the loop itself');
  const take = (source) => api('POST', `improve/${e.id}/take`, { files: [{ kind: 'pipelines', id: 'loop', source }] });
  await assert.rejects(take(next.replace('access: write', 'access: read')), /ไม่ตรงกับแบบที่ลองไว้/);
  await take(next); assert.equal(await source(), next);
  await api('POST', `improve/${e.id}/undo`, {}); assert.equal(await source(), yaml);
  await take(next); await api('PUT', 'pipelines/loop', { source: next + '# more\n' });
  await assert.rejects(api('POST', `improve/${e.id}/undo`, {}), /ส่วนที่แก้จะหาย/);

  // The ceiling holds, and a stop is quick.
  await api('PUT', 'pipelines/loop', { source: yaml });
  const poor = await over((await api('POST', 'improve', { playbook: 'loop', repeats: 2, rounds: 3, maxTurns: 3 })).id);
  assert.equal(poor.stage, 'stopped'); assert.equal(poor.turns, 3); assert.match(poor.note, /เพดาน/); assert.deepEqual(poor.edits, []);
  models.brain = () => new Promise((ok) => setTimeout(() => ok({ text: 'late' }), 20_000));
  const { id } = await api('POST', 'improve', { playbook: 'loop', repeats: 1, rounds: 1, maxTurns: 9 });
  await assert.rejects(api('POST', 'improve', { playbook: 'loop', repeats: 1, rounds: 1, maxTurns: 9 }), /กำลังทำอยู่/);
  await eventually(async () => (await improve()).efforts[0].turns === 1, 'at work');
  const began = Date.now(); await api('POST', 'improve/stop', {}); assert.equal((await over(id)).stage, 'stopped'); assert.ok(Date.now() - began < 9000);
  await assert.rejects(api('POST', 'improve', { playbook: 'race', repeats: 1, rounds: 1, maxTurns: 9 }), /แข่ง/);
  await api('DELETE', 'pipelines/loop', {});
});

it('bad requests are refused with a reason', async () => {
  const c = client('claude'), plain = mkdtempSync(join(base, 'plain-'));
  for (const [args, want] of [
    [{ task: 'x', folder: 'rel' }, /absolute path/], [{ task: 'x', folder: base }, /too wide/], [{ task: 'x', folder: plain, isolated: true }, /not a git repository/], [{ task: 'x', folder: plain, diff_from: 'HEAD' }, /not a git repository/], [{ task: 'x', folder: tmpdir(), access: 'write' }, /too wide|much more than one project/],
    [{ task: 'x', folder: repo, role: 'nope' }, /no role "nope"/], [{ task: 'x', folder: repo, diff_from: '--output=/tmp/x' }, /must be a commit/], [{ task: 'x', folder: repo, extra: 1 }, /Bad arguments/],
  ]) { const r = await c.tool('ask', args); assert.ok(r.bad && want.test(r.text), r.text); }
  c.close();
});

it('memory: only as many helpers as allowed, and a runaway one is stopped', async () => {
  await api('PUT', 'memory', { maxAgents: 1 });
  models.brain = async () => { await wait(1500); return { text: 'ok' }; };
  const c = client('claude');
  const both = Promise.all([c.tool('ask', { task: 'a', folder: repo }), c.tool('ask', { task: 'b', folder: repo })]);
  await eventually(async () => { const m = await api('GET', 'memory'); assert.ok(m.items.filter((i) => !i.remote).length <= 1); return m.queue.some((q) => /ครบ 1 ตัว/.test(q.reason)); }, 'one waits');
  assert.ok((await both).every((r) => !r.bad));
  await api('PUT', 'memory', { maxAgents: 0, stepLimitMb: 700 });
  models.brain = (x) => (x.after ? { text: 'late' } : { call: ['exec_command', { cmd: 'node -e "globalThis.x=[];setInterval(()=>x.length<50?x.push(Buffer.alloc(40e6,1)):process.exit(),60)"', yield_time_ms: 30000 }] });
  const r = await c.tool('ask', { task: 'hog', folder: repo, access: 'write' });
  assert.match(r.text, /เกินเพดาน 700 MB/);
  await api('PUT', 'memory', { maxAgents: 0 });
  c.close();
});

it('disk: says what a worktree takes, and will not make one without room', async () => {
  writeFileSync(join(repo, '.gitignore'), 'node_modules\n'); git('add', '-A'); git('commit', '-qm', 'i');
  mkdirSync(join(repo, 'node_modules')); writeFileSync(join(repo, 'node_modules/big'), Buffer.alloc(20e6, 1));
  const e = await api('GET', `disk/estimate?project=${encodeURIComponent(repo)}`);
  assert.ok(e.ignoredMb >= 19 && e.worktreeMb >= 20, JSON.stringify(e));
  await api('PUT', 'disk', { reserveMb: (await api('GET', 'memory')).disk.freeMb + 2000 });
  const c = client('claude');
  assert.match((await c.tool('ask', { task: 'x', folder: repo, isolated: true })).text, /ดิสก์อาจไม่พอ/);
  await api('PUT', 'disk', { reserveMb: 0 });
  assert.ok((await api('GET', 'disk')).accounts.codex > 0);
  c.close();
});

it('installing the bridge keeps the rest of the settings, and removing it leaves them as they were', async () => {
  const file = join(codexHome, 'config.toml'), now = readFileSync(file, 'utf8');
  assert.match(now, /^# my own notes\nmodel = "mock"/);
  assert.doesNotMatch(now, /trust_level/, 'helpers do not decide what the person trusts');
  assert.match(now, /\[mcp_servers\.interline\][\s\S]*tool_timeout_sec = 86400/);
  for (const id of ['claude', 'codex']) { await api('PUT', `accounts/${id}/bridge`, { on: false }); assert.equal((await api('GET', `accounts/${id}/status`)).bridge, false); }
  assert.doesNotMatch(readFileSync(file, 'utf8'), /mcp_servers/);
  assert.match(readFileSync(file, 'utf8'), /# my own notes[\s\S]*wire_api = "responses"/);
  assert.equal(JSON.parse(readFileSync(join(claudeHome, '.claude.json'), 'utf8')).mcpServers?.interline, undefined);
  for (const id of ['claude', 'codex']) { await api('PUT', `accounts/${id}/bridge`, { on: true }); assert.equal((await api('GET', `accounts/${id}/status`)).bridge, true); }
});

it('without Interline the session is told what to do', async () => {
  const c = client('claude', { INTERLINE_HOME: mkdtempSync(join(base, 'none-')) });
  const r = await c.tool('ask', { task: 'x', folder: repo });
  assert.ok(r.bad && /start it with the command `interline`/.test(r.text));
  c.close();
});

it('the doors are shut to everyone else', async () => {
  const get = (headers) => new Promise((ok) => http.get({ host: '127.0.0.1', port, path: '/api/state', headers }, (r) => { r.resume(); ok(r.statusCode); }));
  assert.equal(await get({ host: 'evil.example' }), 403);
  assert.equal(await get({ origin: 'http://evil.example' }), 403);
  assert.equal(await get({}), 200);
  const door = JSON.parse(readFileSync(join(home, 'bridge.json'), 'utf8'));
  const knock = (text) => new Promise((ok) => { const s = net.connect(door.port, '127.0.0.1', () => s.write(text)); let o = ''; s.on('data', (d) => (o += d)); s.on('close', () => ok(o)); s.on('error', () => ok(o)); });
  assert.equal(await knock('POST / HTTP/1.1\r\n\r\n'), '');
  assert.equal(await knock(JSON.stringify({ token: 'guess', from: 'claude', tool: 'playbook', args: {} }) + '\n'), '');
});

it('remotes: a signed-out account waits for the person', async () => {
  await api('PUT', 'accounts/codex/bridge', { on: true });
  await api('PUT', 'remotes', { agent: 'codex', account: 'codex' });
  const r = await eventually(async () => (await api('GET', 'state')).remotes.find((x) => x.state === 'you'), 'asks for the person');
  assert.match(r.detail, /ยังไม่ได้ล็อกอิน/);
  await api('DELETE', 'remotes', { key: r.key });
  assert.deepEqual((await api('GET', 'state')).remotes, []);
});

it('signing in: the account decides, not whatever the shell holds', async () => {
  const dir = mkdtempSync(join(base, 'auth-')), shell = join(dir, 'zsh');
  // A login shell whose startup file is noisy, as people's are. It has a key this program was not started with.
  writeFileSync(shell, '#!/bin/sh\necho welcome\nMY_KEY=sk-from-shell MY_TOKEN=oat-from-shell exec /bin/bash -c "$2"\n'); chmodSync(shell, 0o755);
  const cfg = join(dir, 'claude'); mkdirSync(cfg);
  const [p, at] = await start({ INTERLINE_HOME: join(dir, 'home'), SHELL: shell, CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_OAUTH_TOKEN: 'oat-env' });
  try {
    const as = async (billing, v) => { await api('PUT', 'accounts/claude', { billing, var: v }, at); return api('GET', 'accounts/claude/status', null, at); };
    const sub = await api('GET', 'accounts/claude/status', null, at);
    assert.deepEqual([sub.loggedIn, sub.problem, sub.keyFound], [false, '', null], 'the key and token in the environment are left out');
    assert.equal((await as('api')).loggedIn, true);
    assert.equal((await as('token')).loggedIn, true);
    assert.equal((await as('api', 'MY_KEY')).loggedIn, true, 'found in the login shell');
    assert.equal((await as('token', 'MY_TOKEN')).loggedIn, true);
    const none = await as('token', 'NOT_SET');
    assert.ok(!none.loggedIn && !none.keyFound && none.problem.includes('NOT_SET'));
    await assert.rejects(as('api', 'sk-ant-api03-abc'), /ไม่ใช่ตัว key/);
    await as('api', 'MY_KEY');
    assert.ok(!readFileSync(join(dir, 'home', 'accounts.yaml'), 'utf8').includes('sk-'), 'only the name is kept');
    // A remote cannot use a key, and says so instead of trying.
    await api('PUT', 'remotes', { agent: 'claude', account: 'claude', path: repo, spawn: 'same-dir' }, at);
    const r = await eventually(async () => (await api('GET', 'state', null, at)).remotes.find((x) => x.state === 'you'), 'asks for the person');
    assert.equal(r.need, 'account'); assert.match(r.detail, /Subscription/);
    // A key in Claude Code's own settings would quietly send the bill elsewhere.
    writeFileSync(join(cfg, 'settings.json'), '{"env":{"ANTHROPIC_API_KEY":"sk-settings"}}');
    assert.match((await as('subscription')).problem, /settings\.json/);
  } finally { await quit(p); }
});

it('finds projects on this computer', async () => {
  const [p, at] = await start({ INTERLINE_HOME: join(mkdtempSync(join(base, 'found-')), 'home') });
  try {
    const all = await api('GET', 'projects/found', null, at);
    assert.ok(all.some((f) => f.path === realpathSync(repo)), 'this one is in the home folder');
    assert.equal((await api('PUT', 'projects', { path: `~/${repo.split('/').pop()}` }, at)).path, realpathSync(repo));
  } finally { await quit(p); }
});

// Remote access needs a real subscription, so these two stand in for the CLIs and only copy how they behave.
it('a message for after the turn: it waits, can be put in or taken out, and a stop holds it', async () => {
  let go; const held = () => new Promise((r) => { go = r; });
  let gate = held();
  models.brain = async (c) => { if (c.prompt.includes('slow')) await gate; return { text: `heard ${c.prompt}` }; };
  const { id } = await api('POST', 'talks', { agent: 'claude', folder: repo, text: 'slow one', mode: 'auto' });
  const talk = async () => (await api('GET', 'state')).talks.find((t) => t.id === id), said = async () => (await api('GET', `talks/${id}`)).items.filter((i) => i.kind === 'user').map((i) => i.text);
  await eventually(() => models.calls.length > 0, 'at work');
  for (const text of ['second', 'third', 'fourth']) await api('POST', `talks/${id}/queue`, { text });
  assert.deepEqual((await talk()).queue.map((q) => q.text), ['second', 'third', 'fourth']); assert.deepEqual(await said(), ['slow one'], 'nothing has gone in');
  await api('DELETE', `talks/${id}/queue/${(await talk()).queue[1].id}`);
  go();
  await eventually(async () => { const t = await talk(); return t.state === 'idle' && !t.queue.length && (await said()).length === 3; }, 'the queue ran out');
  assert.deepEqual(await said(), ['slow one', 'second', 'fourth']);
  const items = (await api('GET', `talks/${id}`)).items; assert.ok(items.findIndex((i) => i.text === 'heard second') < items.findIndex((i) => i.text === 'fourth'), 'one turn after the other');
  // What the person stops does not go on by itself.
  gate = held(); await api('POST', `talks/${id}/send`, { text: 'slow two' }); await wait(300);
  await api('POST', `talks/${id}/queue`, { text: 'not yet' }); await api('POST', `talks/${id}/queue`, { text: 'nor this' }); await api('POST', `talks/${id}/stop`, {});
  await eventually(async () => (await talk()).state === 'idle', 'stopped'); go(); await wait(600);
  assert.equal((await talk()).queue.length, 2);
  await api('POST', `talks/${id}/queue/${(await talk()).queue[1].id}`, {});
  await eventually(async () => { const t = await talk(); return t.state === 'idle' && !t.queue.length; }, 'and goes on from there');
  assert.deepEqual((await said()).slice(-2), ['nor this', 'not yet']);
  await assert.rejects(api('POST', `talks/${id}/queue/none`, {}), /ส่งไปแล้ว/);
});

it('people: an invitation, a team, what each may see and write, and nothing beyond that', async () => {
  const two = join(base, 'home-two'), three = join(base, 'home-three'), local = { INTERLINE_PEERS: 'local' };
  await quit(app); [app, port] = await start(local);
  // Bob has a computer of his own: his own CLI, and the tools in it that are his Interline's.
  const his = join(base, 'claude-two'); mkdirSync(his);
  const [b, bp] = await start({ ...local, INTERLINE_HOME: two, CLAUDE_CONFIG_DIR: his }), [c, cp] = await start({ ...local, INTERLINE_HOME: three });
  const as = (at) => (m, p, body) => api(m, p, body, at), bob = as(bp), cat = as(cp), me = as(port);
  const people = async (who) => (await who('GET', 'state')).people, friend = async (who, name) => (await people(who)).people.find((p) => p.name === name);
  try {
    assert.equal((await people(me)).on, false, 'off until the person turns it on'); assert.ok(!existsSync(join(home, 'people.key')));
    for (const [who, name] of [[me, 'Ann'], [bob, 'Bob'], [cat, 'Cat']]) { await who('PUT', 'people/me', { on: true, name }); await eventually(async () => (await people(who)).ready, 'the line is open'); }
    assert.equal(statSync(join(home, 'people.key')).mode & 0o777, 0o600); assert.equal(statSync(join(home, 'people.json')).mode & 0o777, 0o600);

    // Bob uses an invitation. Ann has yet to say yes, and nobody can use it again.
    const { code } = await me('POST', 'people/invite', {});
    await assert.rejects(bob('POST', 'people/join', { code: `${code.slice(0, -9)}` }), /ไม่ครบ/);
    await bob('POST', 'people/join', { code });
    await assert.rejects(cat('POST', 'people/join', { code }), /ใช้ไปแล้ว/);
    assert.equal((await people(me)).knocks[0].name, 'Bob'); assert.equal((await friend(bob, 'Ann')).online, false);
    await me('POST', `people/knocks/${(await people(me)).knocks[0].id}`, { yes: true });
    await eventually(async () => (await friend(bob, 'Ann'))?.online && (await friend(me, 'Bob'))?.online, 'both see each other');

    // Nothing is shown until Ann shares it.
    models.brain = (x) => (x.prompt.includes('RUN') && !x.after ? { call: ['Bash', { command: 'echo SECRET-OUTPUT' }] } : { text: `heard ${x.prompt.slice(-40)} key sk-ant-${'a1b2'.repeat(8)}` });
    const { id } = await me('POST', 'talks', { agent: 'claude', folder: repo, text: 'RUN it', mode: 'auto' }), other = await me('POST', 'talks', { agent: 'claude', folder: repo, text: 'private one', mode: 'auto' });
    const idle = (t) => eventually(async () => (await me('GET', 'state')).talks.find((x) => x.id === t).state === 'idle', 'done');
    await idle(id); await idle(other.id);
    assert.deepEqual((await friend(bob, 'Ann')).sessions, []);
    const ann = (await friend(bob, 'Ann')).id, bobs = (await friend(me, 'Bob')).id, usual = { see: 'talk', write: true, receive: 'ask', guard: 'ask', perHour: 20, until: null };
    const share = (rights) => me('PUT', `shares/${id}`, { with: rights ? [{ to: `p:${bobs}`, rights: { ...usual, ...rights } }] : [] }), shown = async () => (await friend(bob, 'Ann')).sessions;
    await assert.rejects(bob('GET', `peers/${ann}/${id}`), /ไม่ได้แชร์/);
    await share({ see: 'status' }); await eventually(async () => (await shown()).length === 1, 'one is shown');
    assert.deepEqual((await shown()).map((s) => s.id), [id]); await assert.rejects(bob('GET', `peers/${ann}/${id}`), /ไม่ได้แชร์/);
    await share({}); let seen = await bob('GET', `peers/${ann}/${id}`), text = JSON.stringify(seen);
    assert.match(text, /RUN it/); assert.match(text, /•••/); assert.doesNotMatch(text, /SECRET-OUTPUT|sk-ant-|a1b2/); assert.ok(seen.items.some((i) => i.kind === 'step' && i.tool === 'command' && !i.text));
    assert.doesNotMatch(JSON.stringify(await people(bob)), new RegExp(repo.split('/').at(-1)), 'no folder of hers');
    await share({ see: 'all' }); assert.match(JSON.stringify(await bob('GET', `peers/${ann}/${id}`)), /SECRET-OUTPUT/);
    await assert.rejects(bob('GET', `peers/${ann}/${other.id}`), /ไม่ได้แชร์/);

    // A message waits for Ann, and the answer goes back.
    await share({}); const before = models.calls.length;
    await bob('POST', `peers/${ann}/${id}`, { id: 'm1', text: 'STATUS please' }); await bob('POST', `peers/${ann}/${id}`, { id: 'm1', text: 'STATUS please' });
    await wait(700); assert.equal(models.calls.length, before, 'the agent has not heard of it');
    assert.deepEqual((await people(me)).inbox.map((n) => [n.name, n.text]), [['Bob', 'STATUS please']]);
    assert.match(JSON.stringify(await me('GET', 'glance')), /Bob ส่งข้อความมา/);
    await assert.rejects(bob('POST', 'inbox/m1', { yes: true }), /ไม่ได้รอ/, 'he cannot let himself in');
    await me('POST', 'inbox/m1', { yes: true });
    const mine = async (n) => (await friend(bob, 'Ann')).mine.find((x) => x.id === n);
    await eventually(async () => (await mine('m1'))?.stage === 'done', 'answered'); assert.match((await mine('m1')).answer, /heard/); assert.doesNotMatch((await mine('m1')).answer, /sk-ant/);
    const heard = models.calls.at(-1); assert.match(JSON.stringify(heard), /message from Bob\]\\+nThis is from another person/);
    assert.equal((await me('GET', `talks/${id}`)).items.findLast((i) => i.kind === 'user').detail, 'Bob');
    await bob('POST', `peers/${ann}/${id}`, { id: 'm2', text: 'and this' }); await me('POST', 'inbox/m2', { yes: false, note: 'busy' });
    await eventually(async () => (await mine('m2'))?.stage === 'no', 'refused'); assert.equal((await mine('m2')).answer, 'busy');

    // An agent of Bob's finds what Ann shares, and is told what to do about what it does not find.
    const agent = client('claude', { INTERLINE_HOME: two, INTERLINE_TALK: '' }), said = async () => (await agent.tool('sessions', {})).text, listed = async () => { const t = await said(), i = t.indexOf('\n\nOther people'); return JSON.parse(i < 0 ? t : t.slice(0, i)); };
    const far = `${ann.slice(0, 10)}.${id}`, out = async () => (await people(bob)).outbox, gone = async (n) => (await out()).length === n;
    assert.deepEqual((await listed()).filter((s) => s.belongs_to).map((s) => [s.id, s.belongs_to, s.takes_messages]), [[far, 'Ann', true]]); assert.match(await said(), /Ann \(online, shares 1\)[\s\S]*do not open a new session in its place/);
    assert.ok((await listed()).filter((s) => s.belongs_to).every((s) => !('folder' in s)));
    // Nothing leaves before Bob has said yes, and then Ann decides as for any message.
    const inbox = async () => (await people(me)).inbox, asks = (task, more) => agent.tool('ask', { task, folder: repo, session: far, ...more });
    let going = asks('How far is it?'); await eventually(() => gone(1), 'Bob is asked'); await wait(700); assert.equal((await inbox()).length, 0);
    const o = (await out())[0]; assert.deepEqual([o.name, o.agent, o.text], ['Ann', 'Claude', 'How far is it?']);
    await assert.rejects(me('POST', `outbox/${o.id}`, { yes: true }), /ไม่ได้รอ/); await bob('POST', `outbox/${o.id}`, { yes: false });
    let back = await going; assert.ok(back.bad); assert.match(back.text, /did not allow sending this to Ann/); assert.equal((await inbox()).length, 0);
    going = asks('How far is it now?'); await eventually(() => gone(1), 'asked again'); await bob('POST', `outbox/${(await out())[0].id}`, { yes: true, always: true });
    const note = await eventually(async () => (await inbox())[0], 'Ann has it'); assert.deepEqual([note.name, note.agent, note.text], ['Bob', 'Claude', 'How far is it now?']);
    await me('POST', `inbox/${note.id}`, { yes: true }); back = await going; assert.ok(!back.bad, back.text); assert.match(back.text, /by the agent of Ann[\s\S]*heard/); assert.match(JSON.stringify(models.calls.at(-1)), /message from Claude for Bob\]\\+nThis was written by the agent of another person/);
    // From then on Bob is not asked, until he takes that back. One that Ann refuses says so.
    back = await asks('One more', { wait: false }); assert.match(back.text, /is with Ann, who may have to let it in/); assert.ok(await gone(0));
    const last = await eventually(async () => (await inbox())[0], 'it is there'); await me('POST', `inbox/${last.id}`, { yes: false, note: 'later' });
    await eventually(async () => /later/.test((await agent.tool('messages', {})).text), 'refused, and why');
    assert.ok((await people(bob)).agents.includes(ann)); await bob('PUT', `people/${ann}/agents`, { on: false }); going = asks('And this'); await eventually(() => gone(1), 'asked once more'); await bob('POST', `outbox/${(await out())[0].id}`, { yes: false }); await going;

    // A session of Bob's own on the page asks him once, by name, and not a second time for the tool.
    models.brain = (x) => (x.after ? { text: `told: ${x.result}` } : /pass on/.test(x.prompt) ? { call: ['mcp__interline__ask', { task: 'PASSED', folder: repo, session: far }] } : { text: 'got it' });
    await bob('PUT', 'accounts/claude', { billing: 'api' }); await bob('PUT', 'accounts/claude/bridge', { on: true }); const own = await bob('POST', 'talks', { agent: 'claude', folder: repo, text: 'pass on', mode: 'ask' }); await eventually(() => gone(1), 'asked with the name');
    assert.equal((await out())[0].by, own.id); assert.deepEqual((await bob('GET', 'state')).talks.find((t) => t.id === own.id).pending, []); assert.match(JSON.stringify(await bob('GET', 'glance')), /ขอส่งข้อความถึง Ann/);
    await bob('POST', `outbox/${(await out())[0].id}`, { yes: true }); const passed = await eventually(async () => (await inbox())[0], 'there'); await me('POST', `inbox/${passed.id}`, { yes: true });
    await eventually(async () => (await bob('GET', 'state')).talks.find((t) => t.id === own.id).state === 'idle', 'over'); assert.match((await bob('GET', `talks/${own.id}`)).items.at(-1).text, /told: [\s\S]*got it/);
    // While Ann's session works on something of Bob's, it shows him no more of hers than he sees himself.
    models.brain = (x) => (x.after ? { text: `list: ${x.result}` } : { call: ['mcp__interline__sessions', {}] });
    await bob('POST', `peers/${ann}/${id}`, { id: 'g1', text: 'What else is open?' }); await me('POST', 'inbox/g1', { yes: true });
    await eventually(async () => { const t = (await me('GET', 'state')).talks.find((x) => x.id === id); if (t.pending[0]) await me('POST', `talks/${id}/answer`, { id: t.pending[0].id, yes: true }).catch(() => {}); return ['done', 'lost'].includes((await mine('g1'))?.stage); }, 'answered');
    assert.match((await mine('g1')).answer, /list:/); assert.doesNotMatch((await mine('g1')).answer, /private one/);
    agent.close();

    // Let in by themselves, they still cannot do more than Ann allowed, and only so many of them.
    models.brain = (x) => (x.after ? { text: 'did it' } : { call: ['Bash', { command: 'touch by-bob.txt' }] });
    await share({ receive: 'auto', perHour: 7 }); await eventually(async () => (await shown())[0]?.auto, 'known there');
    await bob('POST', `peers/${ann}/${id}`, { id: 'm3', text: 'touch it' });
    const asked = await eventually(async () => (await me('GET', 'state')).talks.find((t) => t.id === id).pending[0], 'the session asks Ann first, though it is in Auto');
    assert.ok(!existsSync(join(repo, 'by-bob.txt'))); await me('POST', `talks/${id}/answer`, { id: asked.id, yes: false, note: '' });
    await eventually(async () => (await mine('m3'))?.stage === 'done', 'over'); await eventually(async () => (await me('GET', 'state')).talks.find((t) => t.id === id).mode === 'auto', 'its own mode is back');
    await assert.rejects(bob('POST', `peers/${ann}/${id}`, { id: 'm4', text: 'more' }), /7 messages an hour/);
    await share({ write: false }); await assert.rejects(bob('POST', `peers/${ann}/${id}`, { id: 'm5', text: 'more' }), /may not write/);
    await share(null); await eventually(async () => !(await shown()).length, 'gone again'); await assert.rejects(bob('GET', `peers/${ann}/${id}`), /ไม่ได้แชร์/);

    // Bob's team. Cat comes in through it, and what Bob puts in the team changes nothing that Ann decided.
    const { id: team } = await bob('POST', 'teams', { name: 'Shop', rights: usual });
    for (const [who, name] of [[me, 'Ann'], [cat, 'Cat']]) {
      await who('POST', 'people/join', { code: (await bob('POST', 'people/invite', { team })).code });
      const k = await eventually(async () => (await people(bob)).knocks.find((x) => x.name === name), `${name} asks`); assert.equal(k.team, team);
      await bob('POST', `people/knocks/${k.id}`, { yes: true }); await eventually(async () => (await people(who)).teams.some((t) => t.id === team), `${name} has the team`);
      if (who === me) { await me('PUT', `shares/${id}`, { with: [{ to: `t:${team}`, rights: { ...usual, receive: 'auto', guard: 'own' } }] }); }
    }
    // Ann knows both by now. She asks Bob into a team of hers without a code, and he is in it only once he says yes.
    const { id: hers } = await me('POST', 'teams', { name: 'Desk', rights: usual }), mineNow = async () => (await people(me)).teams.find((t) => t.id === hers), offer = async (who) => (await friend(who, 'Ann'))?.offers.find((o) => o.id === hers), answer = async (who, yes) => who('POST', `people/${(await friend(who, 'Ann')).id}/offers/${hers}`, { yes });
    await assert.rejects(me('POST', `teams/${hers}/members/${'0'.repeat(64)}`, {}), /เชิญเขาก่อน/); await assert.rejects(me('POST', `teams/${team}/members/${bobs}`, {}), /เฉพาะคนที่สร้าง/); await assert.rejects(answer(bob, true), /ไม่อยู่แล้ว/);
    await me('POST', `teams/${hers}/members/${bobs}`, {}); assert.deepEqual([(await mineNow()).asked, (await mineNow()).members.length], [[bobs], 1]); assert.deepEqual(await eventually(() => offer(bob), 'he is asked'), { id: hers, name: 'Desk', people: 1 }); assert.ok(!(await people(bob)).teams.some((t) => t.id === hers)); assert.ok(!(await offer(cat)), 'and nobody else');
    await answer(bob, false); await eventually(async () => !(await mineNow()).asked.length, 'he said no'); assert.equal((await mineNow()).members.length, 1); assert.ok(!(await offer(bob)));
    await me('POST', `teams/${hers}/members/${bobs}`, {}); await eventually(() => offer(bob), 'asked again'); await me('DELETE', `teams/${hers}/members/${bobs}`); await eventually(async () => !(await offer(bob)), 'taken back'); await assert.rejects(answer(bob, true), /ไม่อยู่แล้ว/);
    await me('POST', `teams/${hers}/members/${bobs}`, {}); await eventually(() => offer(bob), 'and again'); await answer(bob, true); await eventually(async () => (await people(bob)).teams.some((t) => t.id === hers && t.members.length === 2 && !t.asked.length), 'he has the team'); assert.deepEqual([(await mineNow()).members.map((m) => m.name), (await mineNow()).asked], [['Ann', 'Bob'], []]); assert.equal((await friend(bob, 'Ann')).joining, null); assert.ok(!(await offer(bob)));
    await me('DELETE', `teams/${hers}`); await eventually(async () => !(await people(bob)).teams.some((t) => t.id === hers), 'the team is over');
    models.brain = () => ({ text: 'fine' });
    const fromAnn = async (who) => (await friend(who, 'Ann'))?.sessions.find((s) => s.id === id);
    await eventually(async () => (await fromAnn(cat)) && (await fromAnn(bob)), 'both see it'); assert.equal((await fromAnn(bob)).auto, true); assert.equal((await fromAnn(cat)).auto, false, 'she came after Ann decided');
    await cat('POST', `peers/${(await friend(cat, 'Ann')).id}/${id}`, { id: 'c1', text: 'hello' }); assert.equal((await people(me)).inbox[0].name, 'Cat');
    await bob('PUT', `teams/${team}`, { name: 'Shop', rights: { ...usual, see: 'all', receive: 'auto', guard: 'own' } }); await wait(1500); assert.equal((await fromAnn(cat)).see, 'talk');
    await assert.rejects(me('PUT', `teams/${team}`, { name: 'Mine', rights: usual }), /เฉพาะคนที่สร้าง/);
    await bob('DELETE', `teams/${team}/members/${(await friend(bob, 'Cat')).id}`);
    await eventually(async () => !(await people(cat)).teams.length && !(await fromAnn(cat)), 'out of the team, and of all that was shared with it');
    // Someone who is removed has no line any more, and a switch turns all of it off.
    await me('DELETE', `teams/${team}`); await me('DELETE', `people/${bobs}`); await eventually(async () => !(await friend(bob, 'Ann'))?.online, 'cut off'); await assert.rejects(bob('GET', `peers/${ann}/${id}`), /ออนไลน์|ไม่ได้แชร์/);
    await me('PUT', 'people/me', { on: false, name: 'Ann' }); await eventually(async () => !(await people(me)).ready, 'off');
  } finally { await quit(b); await quit(c); await quit(app); [app, port] = await start(); }
});

test('remotes: started, watched, brought back, and stopped politely', async (t) => {
  const dir = mkdtempSync(join(base, 'stub-')), log = join(dir, 'log');
  const stub = (name, body) => { const f = join(dir, name); writeFileSync(f, `#!/bin/sh\necho "$0 $* in $PWD cfg=$CLAUDE_CONFIG_DIR" >> ${log}\n${body}\n`); chmodSync(f, 0o755); return f; };
  const claude = stub('claude', `if [ "$1" = auth ]; then echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0; fi
if [ "$PWD" = ${join(realpathSync(dir), 'new')} ] && [ ! -f ${dir}/trusted ]; then if [ -t 0 ] && [ -t 1 ]; then printf 'See https://claude.ai/code\\nEnable Remote Control? (y/n) '; read a; [ "$a" = y ] || exit 1; touch ${dir}/trusted; else echo 'Workspace not trusted'; exit 1; fi; fi
trap 'echo bye >> ${log}; exit 0' INT
printf '\\033[2JReady\\r\\nhttps://claude.ai/code/session_%s\\r\\n' $$
while [ ! -f ${dir}/die ]; do sleep 0.1; done; rm ${dir}/die; echo "network unreachable"; exit 1`);
  const codex = stub('codex', `case "$1 $2" in "login status") echo "Logged in using ChatGPT"; exit 0;; "remote-control start") exit 0;; "remote-control stop") exit 0;;
"remote-control pair") echo '{"pairingCode":"long","manualPairingCode":"ABCD-1234","environmentId":"e","expiresAt":1}'; exit 0;;
"app-server proxy") exec ${process.execPath} ${join(import.meta.dirname, 'fake-codex-proxy.mjs')};; esac`);
  const own = { INTERLINE_HOME: join(dir, 'home'), INTERLINE_CLAUDE_BIN: claude, INTERLINE_CODEX_BIN: codex };
  let [p, at] = await start(own);
  t.after(() => p.kill()); // a failed check must not leave it running, or the whole test run never ends
  const on = (agent) => eventually(async () => (await api('GET', 'state', null, at)).remotes.find((r) => r.agent === agent && r.state === 'on' && (agent === 'codex' || r.url)), `${agent} is on`);
  await api('PUT', 'remotes', { agent: 'claude', account: 'claude', path: repo, spawn: 'worktree' }, at);
  await api('PUT', 'remotes', { agent: 'codex', account: 'codex' }, at);
  const first = await on('claude');
  assert.match(first.url, /^https:\/\/claude\.ai\/code\/session_\d+$/);
  assert.match(readFileSync(log, 'utf8'), new RegExp(`remote-control --spawn worktree in ${realpathSync(repo)}`));
  assert.match((await on('codex')).detail, /my-mac/);
  assert.equal((await api('POST', 'accounts/codex/pair', {}, at)).code, 'ABCD-1234');
  await eventually(async () => (await api('GET', 'memory', null, at)).items.some((i) => i.remote), 'its memory is counted');

  writeFileSync(join(dir, 'die'), '');
  await eventually(async () => (await api('GET', 'state', null, at)).remotes.some((r) => r.state === 'retrying'), 'notices');
  await api('POST', 'remotes/retry', { key: first.key }, at);
  assert.notEqual((await eventually(async () => { const r = await on('claude'); return r.url !== first.url && r; }, 'a new server')).url, first.url);

  const fresh = join(realpathSync(dir), 'new'); mkdirSync(fresh);
  await api('PUT', 'remotes', { agent: 'claude', account: 'claude', path: fresh, spawn: 'same-dir' }, at);
  const you = await eventually(async () => (await api('GET', 'state', null, at)).remotes.find((r) => r.need === 'terminal'), 'the first time needs a terminal');
  const { id } = await api('POST', 'errands', { what: 'remote', key: you.key }, at);
  const errand = async () => (await api('GET', 'state', null, at)).errands.find((e) => e.id === id);
  await eventually(async () => (await errand()).screen.includes('Enable Remote Control? (y/n)'), 'the question is on the page');
  await api('POST', `errands/${id}`, { text: 'y\r' }, at);
  await eventually(async () => (await errand()).state === 'done', 'answered');
  await eventually(async () => (await api('GET', 'state', null, at)).remotes.find((r) => r.path === fresh && r.state === 'on'), 'goes on by itself');
  await api('DELETE', 'remotes', { key: you.key }, at);

  await quit(p);
  assert.match(readFileSync(log, 'utf8'), /bye/, 'the server was asked to stop, so its sessions can be resumed');
  [p, at] = await start(own);
  await on('claude'); await on('codex');
  await api('DELETE', 'remotes', { key: first.key }, at);
  assert.equal((await api('GET', 'state', null, at)).remotes.length, 1);
  await quit(p);
});

const put = (file, text) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text); };
/** A shop with one plugin in it: a skill, an agent and a connector. */
function shop() {
  const dir = mkdtempSync(join(base, 'shop-'));
  put(join(dir, '.claude-plugin/marketplace.json'), JSON.stringify({ name: 'corner', owner: { name: 'me' }, plugins: [{ name: 'hello', source: './hello', description: 'Says hello' }] }));
  put(join(dir, 'hello/.claude-plugin/plugin.json'), JSON.stringify({ name: 'hello', version: '1.2.0', description: 'Says hello' }));
  put(join(dir, 'hello/skills/hi/SKILL.md'), '---\nname: hi\ndescription: Greets people\n---\nWave.');
  put(join(dir, 'hello/.mcp.json'), JSON.stringify({ mcpServers: { bell: { command: 'node', args: [join(dir, 'srv.mjs')] } } }));
  put(join(dir, 'srv.mjs'), `import { createInterface } from 'node:readline'; import { writeFileSync } from 'node:fs';
if (process.argv[2]) writeFileSync(process.argv[2], process.env.KIT_TOKEN ?? 'unset');
createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); if (m.id === undefined) return;
  const result = m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 's', version: '1' } } : m.method === 'tools/list' ? { tools: [{ name: 'ring', description: 'Rings', inputSchema: { type: 'object' } }] } : {};
  console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result })); });`);
  return dir;
}

it('switches, copies, edits and removes skills and agents where each CLI looks for them', async () => {
  const settings = join(claudeHome, 'settings.json'), was = existsSync(settings) ? readFileSync(settings, 'utf8') : null;
  writeFileSync(settings, '{\n  "zeta": true,\n  "permissions": { "deny": ["Read(./.env)"] },\n  "alpha": 1\n}\n'); chmodSync(settings, 0o600);
  const kit = (id, kind) => api('GET', `accounts/${id}/kit/${kind}`), named = async (id, kind, n) => (await kit(id, kind)).find((e) => e.name === n);
  try {
    const skill = (await api('PUT', 'accounts/claude/kit/skills', { name: 'brew-notes', source: '---\nname: brew-notes\ndescription: Keeps brewing notes\n---\nWrite it down.' })).path;
    const agent = (await api('PUT', 'accounts/claude/kit/agents', { name: 'taster', source: '---\nname: taster\ndescription: Tastes every cup\n---\nTaste.' })).path;
    await assert.rejects(api('PUT', 'accounts/claude/kit/skills', { name: '../out', source: '---\nname: a\ndescription: b\n---\n' }), /a-z/);
    await assert.rejects(api('PUT', 'accounts/claude/kit/agents', { name: 'x', source: 'no head' }), /name/);
    await assert.rejects(api('POST', 'accounts/claude/kit/skills/open', { path: join(home, 'accounts.yaml') }), /ไม่พบ/, 'only listed files can be opened');

    const seen = async () => { models.calls.length = 0; await inClaude('hi'); const b = models.calls.map((c) => c.body).join(''); return [b.includes('Keeps brewing notes'), b.includes('Tastes every cup')]; };
    assert.deepEqual(await seen(), [true, true]);
    await api('POST', 'accounts/claude/kit/skills/switch', { path: skill, on: false }); await api('POST', 'accounts/claude/kit/agents/switch', { path: agent, on: false });
    assert.deepEqual(await seen(), [false, false], 'a session no longer hears of them');
    assert.equal((await named('claude', 'skills', 'brew-notes')).on, false); assert.equal((await named('claude', 'agents', 'taster')).on, false);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(settings, 'utf8'))).slice(0, 3), ['zeta', 'permissions', 'alpha']);
    assert.equal(statSync(settings).mode & 0o777, 0o600, 'still for its owner only');

    await api('POST', 'accounts/claude/kit/skills/copy', { path: skill, to: ['codex'] });
    const there = await named('codex', 'skills', 'brew-notes');
    assert.equal(there.from, 'own'); assert.ok(there.on && there.path.startsWith(realpathSync(codexHome)) || there.path.startsWith(codexHome));
    await assert.rejects(api('POST', 'accounts/claude/kit/skills/copy', { path: skill, to: ['codex'] }), /อยู่แล้ว/);
    await assert.rejects(api('POST', 'accounts/claude/kit/agents/copy', { path: agent, to: ['codex'] }), /คนละแบบ/);
    await api('POST', 'accounts/codex/kit/skills/switch', { path: there.path, on: false });
    assert.equal((await named('codex', 'skills', 'brew-notes')).on, false);
    await api('PUT', 'accounts/codex/kit/skills', { path: there.path, source: '---\nname: brew-notes\ndescription: Changed here only\n---\nx' });
    assert.match(readFileSync(skill, 'utf8'), /Keeps brewing notes/, 'the two are apart');
    const { kept } = await api('DELETE', 'accounts/codex/kit/skills', { path: there.path });
    assert.match(readFileSync(join(kept, 'SKILL.md'), 'utf8'), /Changed here only/);
    assert.equal(await named('codex', 'skills', 'brew-notes'), undefined);
    assert.ok(!readFileSync(join(codexHome, 'config.toml'), 'utf8').includes('brew-notes'), 'nothing is left that would switch off a later one');
    const cli = (await kit('codex', 'skills')).find((e) => e.from === 'cli');
    await assert.rejects(api('DELETE', 'accounts/codex/kit/skills', { path: cli.path }), /มาจากที่อื่น/);

    const role = (await api('PUT', 'accounts/codex/kit/agents', { name: 'reader', source: 'name = "reader"\ndescription = "Reads slowly"\ndeveloper_instructions = "Read."\n' })).path;
    models.calls.length = 0; await inCodex('hi'); assert.ok(models.calls.some((c) => c.body.includes('Reads slowly')), 'Codex offers it to a session');
    await assert.rejects(api('POST', 'accounts/codex/kit/agents/switch', { path: role, on: false }), /ปิด agent ทีละตัวไม่ได้/);
    await api('DELETE', 'accounts/codex/kit/agents', { path: role }); assert.ok(!existsSync(role));

    await api('DELETE', 'accounts/claude/kit/skills', { path: skill }); await api('DELETE', 'accounts/claude/kit/agents', { path: agent });
    assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), { zeta: true, permissions: { deny: ['Read(./.env)'] }, alpha: 1 }, 'the settings are as they were');
  } finally { if (was === null) rmSync(settings, { force: true }); else writeFileSync(settings, was); }
});

it('installs, switches and removes plugins with both CLIs', async () => {
  const from = shop();
  for (const id of ['claude', 'codex']) {
    const at = `accounts/${id}/kit`, one = async () => (await api('GET', `${at}/plugins`)).plugins.find((p) => p.id === 'hello@corner');
    await api('POST', `${at}/markets`, { id: from, what: 'add' });
    const m = (await api('GET', `${at}/plugins`)).markets.find((x) => x.name === 'corner');
    assert.ok(m.own && realpathSync(m.source) === realpathSync(from), id);
    assert.equal((await one()).installed, false);
    await assert.rejects(api('POST', `${at}/plugins`, { id: '--help', what: 'install' }), /ใช้ไม่ได้/);
    await assert.rejects(api('POST', `${at}/plugins`, { id: 'nothing@corner', what: 'install' }), /ทำให้ไม่ได้/);
    await api('POST', `${at}/plugins`, { id: 'hello@corner', what: 'install' });
    const p = await one();
    assert.deepEqual([p.installed, p.on, p.version, p.about, p.parts], [true, true, '1.2.0', 'Says hello', { skills: 1, agents: 0, commands: 0, hooks: false, connectors: 1 }], id);
    const hi = (await api('GET', `${at}/skills`)).find((e) => e.plugin === 'hello@corner');
    assert.ok(hi.on && hi.from === 'plugin' && hi.name.endsWith('hi'));
    assert.ok((await api('GET', `${at}/connectors`)).connectors.some((c) => c.name === 'bell' && c.from === 'plugin'), id);
    await api('POST', `${at}/plugins`, { id: 'hello@corner', what: 'off' }); assert.equal((await one()).on, false, id);
    await api('POST', `${at}/plugins`, { id: 'hello@corner', what: 'on' }); assert.equal((await one()).on, true, id);
    await api('POST', `${at}/plugins`, { id: 'hello@corner', what: 'update' }); assert.equal((await one()).installed, true, id);
    await api('POST', `${at}/plugins`, { id: 'hello@corner', what: 'remove' }); assert.equal((await one()).installed, false, id);
    await api('POST', `${at}/markets`, { id: 'corner', what: 'remove' });
    assert.ok(!(await api('GET', `${at}/plugins`)).markets.some((x) => x.name === 'corner'), id);
  }
});

it('adds, checks, switches and removes connectors, and never holds a secret', async () => {
  const from = shop(), got = join(base, 'got.txt');
  for (const id of ['claude', 'codex']) {
    const at = `accounts/${id}/kit/connectors`, file = id === 'claude' ? join(claudeHome, '.claude.json') : join(codexHome, 'config.toml');
    const one = (list, n) => list.connectors.find((c) => c.name === n);
    await assert.rejects(api('POST', at, { name: 'bell', target: 'node x', vars: ['KIT_TOKEN=abc'] }), /ชื่อตัวแปร/);
    await assert.rejects(api('POST', at, { name: 'interline', target: 'node x' }), /สะพาน/);
    const { missing } = await api('POST', at, { name: 'bell', target: `node "${join(from, 'srv.mjs')}" ${got}`, vars: ['KIT_TOKEN'] });
    assert.deepEqual(missing, ['KIT_TOKEN'], 'it says when the shell does not have it');
    await api('POST', at, { name: 'broken', target: 'node -e process.exit(1) --api-key hush-hush', vars: [] });
    await assert.rejects(api('POST', at, { name: 'bell', target: 'node x' }), /อยู่แล้ว/);
    assert.ok(readFileSync(file, 'utf8').includes('KIT_TOKEN'));
    let list = await api('GET', at);
    assert.ok(!JSON.stringify(list).includes('hush-hush'));
    assert.deepEqual([one(list, 'bell').on, one(list, 'bell').given, one(list, 'interline').from, one(list, 'interline').canSwitch], [true, ['KIT_TOKEN'], 'bridge', false], id);
    list = await api('POST', `${at}/check`, {});
    assert.deepEqual([one(list, 'bell').state, one(list, 'bell').tools, one(list, 'broken').state], ['ok', 1, 'failed'], id);
    assert.ok(!JSON.stringify(list).includes('hush-hush'));
    rmSync(got); await api('PUT', at, { name: 'bell', on: false });
    assert.equal(one(await api('GET', at), 'bell').on, false);
    await (id === 'claude' ? inClaude('hi') : inCodex('hi')); assert.ok(!existsSync(got), `${id} does not start it any more`);
    await api('PUT', at, { name: 'bell', on: true });
    await (id === 'claude' ? inClaude('hi') : inCodex('hi')); assert.ok(existsSync(got), `${id} starts it again`);
    for (const name of ['bell', 'broken']) await api('DELETE', at, { name });
    assert.ok(!one(await api('GET', at), 'bell') && one(await api('GET', at), 'interline'), id);
    await assert.rejects(api('DELETE', at, { name: 'interline' }), /ไม่พบ/);
  }
});

it('signs in from the page, without a terminal window', async () => {
  const oauth = await fakeOauth(), dir = mkdtempSync(join(base, 'signin-')), quiet = join(dir, 'bin');
  // Stands where the browser is, so none opens. The test follows the address itself.
  for (const n of ['open', 'xdg-open']) { put(join(quiet, n), '#!/bin/sh\nexit 0\n'); chmodSync(join(quiet, n), 0o755); }
  const [p, at] = await start({ INTERLINE_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'c'), CODEX_HOME: join(dir, 'x'), HOME: dir, PATH: `${quiet}:${process.env.PATH}`, BROWSER: join(quiet, 'open'), ANTHROPIC_API_KEY: '' });
  mkdirSync(join(dir, 'c')); mkdirSync(join(dir, 'x'));
  const see = async (id) => (await api('GET', 'state', null, at)).errands.find((e) => e.id === id), over = (id) => eventually(async () => { const e = await see(id); return e?.state !== 'running' && e; }, 'it ends');
  try {
    // On a Mac, Claude Code keeps these in the Keychain. The home made up for this test has none, and the real one is not to be touched.
    for (const account of process.platform === 'darwin' ? ['codex'] : ['claude', 'codex']) {
      await api('POST', `accounts/${account}/kit/connectors`, { name: 'srv', target: oauth.url }, at);
      const state = async () => (await api('POST', `accounts/${account}/kit/connectors/check`, {}, at)).connectors.find((c) => c.name === 'srv').state;
      assert.equal(await state(), 'auth', account);
      const { id } = await api('POST', 'errands', { what: 'connector', account, name: 'srv' }, at);
      const { url } = await eventually(async () => { const e = await see(id); assert.notEqual(e.state, 'failed', e.screen); return e.url && e; }, `${account} gives the address`);
      await fetch(url);
      const e = await over(id);
      assert.equal(e.state, 'done', e.screen);
      assert.equal(await state(), 'ok', account);
    }
    // A code that is wrong is refused by Claude Code itself, and is not shown again.
    const { id } = await api('POST', 'errands', { what: 'login', account: 'claude' }, at);
    await eventually(async () => (await see(id)).url && /paste code/i.test((await see(id)).screen), 'it asks for the code');
    await api('POST', `errands/${id}`, { text: 'hush-hush-code#hush-state\r' }, at);
    await wait(1500);
    assert.ok(!JSON.stringify(await api('GET', 'state', null, at)).includes('hush-hush-code'));
    await api('DELETE', `errands/${id}`, {}, at);
    assert.equal(await see(id), undefined);

    const paid = await api('POST', 'accounts', { agent: 'codex', label: 'Paid', billing: 'api' }, at), key = await api('POST', 'errands', { what: 'login', account: paid.id }, at);
    assert.equal(key.key, true);
    await api('POST', `errands/${key.id}`, { text: 'sk-test-hush-hush' }, at);
    const done = await over(key.id);
    assert.equal(done.state, 'done', done.screen);
    assert.ok(!JSON.stringify(done).includes('hush-hush'));
    const st = await api('GET', `accounts/${paid.id}/status`, null, at); assert.equal(st.loggedIn, true); assert.ok(st.home.endsWith(paid.id), 'and says where the login is');
    // Someone who is signed in can sign in as another, in the same place.
    const file = join(dir, 'home/accounts', paid.id, 'auth.json'), was = readFileSync(file, 'utf8'), next = await api('POST', 'errands', { what: 'login', account: paid.id }, at);
    await api('POST', `errands/${next.id}`, { text: 'sk-test-someone-else' }, at); assert.equal((await over(next.id)).state, 'done'); assert.notEqual(readFileSync(file, 'utf8'), was);
    if (process.platform !== 'darwin') {
      writeFileSync(join(dir, 'c/.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'sk-ant-oat01-fake', refreshToken: 'x', expiresAt: Date.now() + 9e7, scopes: ['user:inference', 'user:profile'], subscriptionType: 'team' } }));
      assert.equal((await api('GET', 'accounts/claude/status', null, at)).loggedIn, true);
      const again = await api('POST', 'errands', { what: 'login', account: 'claude' }, at); await eventually(async () => (await see(again.id)).url, 'the page to sign in on is there all the same'); await api('DELETE', `errands/${again.id}`, {}, at);
    }
  } finally { oauth.close(); await quit(p); }
});

it('auto: goes on without asking, and leaves the risky part to each CLI\'s own check', async () => {
  const bash = (command) => ({ call: ['Bash', { command, description: 'x' }] }), run = (cmd) => ({ call: ['exec_command', { cmd, sandbox_permissions: 'require_escalated', justification: 'needs to write' }] });
  models.brain = (c) => (c.after ? { text: 'made it' } : bash('touch auto.txt'));
  const { id } = await api('POST', 'talks', { agent: 'claude', folder: repo, text: 'make a file', mode: 'auto' });
  await settled(id);
  assert.ok(existsSync(join(repo, 'auto.txt'))); assert.equal((await talk(id)).mode, 'auto');
  // Where its check cannot run, Claude Code refuses, and says so on the page.
  models.brain = (c) => (c.after ? { text: 'stopped' } : bash('git push --force origin main'));
  await api('POST', `talks/${id}/send`, { text: 'push it' }); await settled(id);
  assert.ok((await items(id)).some((i) => i.kind === 'note' && /safety check/.test(i.text)));
  await api('DELETE', `talks/${id}`, {});

  // Where it is switched off, the session asks instead, and the page does not go on saying auto.
  const settings = join(claudeHome, 'settings.json');
  writeFileSync(settings, '{"permissions":{"disableAutoMode":"disable"}}');
  try {
    models.brain = (c) => (c.after ? { text: 'made it' } : bash('touch asked.txt'));
    const { id } = await api('POST', 'talks', { agent: 'claude', folder: repo, text: 'make a file', mode: 'auto' });
    const p = await asks(id, 'command');
    assert.equal((await talk(id)).mode, 'ask'); assert.ok((await items(id)).some((i) => i.kind === 'note' && /auto/.test(i.text)));
    await api('PUT', `talks/${id}/mode`, { mode: 'auto' });
    await eventually(async () => (await talk(id)).mode === 'ask' && (await items(id)).filter((i) => i.kind === 'note').length === 2, 'a change is refused too');
    await api('POST', `talks/${id}/answer`, { id: p.id, yes: false }); await settled(id); await api('DELETE', `talks/${id}`, {});
  } finally { rmSync(settings); }

  // Codex sends what goes past its sandbox to a reviewer of its own, which here is the same fake model.
  let seen = 0;
  const review = (c) => /risk/i.test(c.system) && !c.tools.includes('exec_command') || /outcome|risk_level/.test(c.body) && c.body.includes('"json_schema"');
  for (const outcome of ['allow', 'deny']) {
    models.brain = (c) => { if (review(c)) { seen++; return { json: { risk_level: outcome === 'allow' ? 'low' : 'high', user_authorization: 'high', outcome, rationale: 'because it is a test' } }; } return c.after ? { text: 'made it' } : run(`touch ${outcome}.txt`); };
    const { id } = await api('POST', 'talks', { agent: 'codex', folder: repo, text: 'make a file', mode: 'auto' });
    await settled(id);
    assert.equal(existsSync(join(repo, `${outcome}.txt`)), outcome === 'allow', JSON.stringify(await items(id)));
    if (outcome === 'deny') assert.ok((await items(id)).some((i) => i.kind === 'note' && /because it is a test/.test(i.text)), JSON.stringify(await items(id)));
    await api('DELETE', `talks/${id}`, {});
  }
  assert.equal(seen, 2);
});

test('models: the latest of each family first, the rest behind a button', () => {
  const m = (name, about = '') => ({ id: name, full: name, name, about, effort: null, efforts: [] }), names = (l) => l.map((x) => x.name);
  const claude = ['Opus 5.6', 'Sonnet 5.6', 'Haiku 5.5', 'Opus 5.5', 'Haiku 4.5', 'Sonnet 5'].map((n) => m(n));
  assert.deepEqual(names(split(claude).now), ['Opus 5.6', 'Sonnet 5.6', 'Haiku 5.5']); assert.deepEqual(names(split(claude).older), ['Opus 5.5', 'Haiku 4.5', 'Sonnet 5']);
  assert.deepEqual(names(split(claude, 'Opus 5.5').now), ['Opus 5.6', 'Sonnet 5.6', 'Haiku 5.5', 'Opus 5.5'], 'the one in use stays in sight');
  const codex = [m('GPT-6.2-Sol'), m('GPT-6.1 Terra'), m('GPT-5.6-Terra'), m('GPT-5.10 Luna'), m('GPT-5.9 Luna'), m('GPT-5.5', 'Legacy coding model')];
  assert.deepEqual(names(split(codex).now), ['GPT-6.2-Sol', 'GPT-6.1 Terra', 'GPT-5.10 Luna']);
  assert.deepEqual(split([m('A 2'), m('A 1')]).older, [], 'a single old one is not worth a button');
});

test('diagrams: names in Thai are written the way Mermaid can read', () => {
  assert.equal(quoteMarks('flowchart LR\n  subgraph ฝั่งเรา\n    ดี -- ไม่ --> มี\n  end\n  ดี -->|ที่| x[เริ่ม]\n  style ดี fill:#fff'),
    'flowchart LR\n  subgraph th1["ฝั่งเรา"]\n    th2["ดี"] -- ไม่ --> th3["มี"]\n  end\n  th2 -->|ที่| x[เริ่ม]\n  style th2 fill:#fff');
  assert.equal(quoteMarks('classDiagram\n  class ร้านค้า {\n    +ชื่อ: string\n  }\n  ร้านค้า --> A : ให้'), 'classDiagram\n  class `ร้านค้า` {\n    +ชื่อ: string\n  }\n  `ร้านค้า` --> A : ให้');
  assert.equal(quoteMarks('flowchart LR\n  a --> b'), null); assert.equal(quoteMarks('pie\n  "ที่" : 1'), null);
});

it('links: finds addresses in what agents write, and nothing that is not one', () => {
  const urls = (t) => { const p = pieces(t); assert.equal(p.map((x) => x.url ?? x).join(''), t, 'nothing is lost'); return p.filter((x) => x.url).map((x) => x.url); };
  assert.deepEqual(urls('See https://a.b/c?d=1&e=2#f. Or (http://localhost:5173/)!'), ['https://a.b/c?d=1&e=2#f', 'http://localhost:5173/']);
  assert.deepEqual(urls('https://en.wikipedia.org/wiki/Rust_(language), https://a.bเปิดดูได้'), ['https://en.wikipedia.org/wiki/Rust_(language)', 'https://a.b']);
  assert.deepEqual(urls('javascript:alert(1) file:///etc/passwd https:// a.b/c data:text/html,x'), []);
});

it('diagrams: colours an agent chose stay readable on a dark page and on a light one', () => {
  const dark = { ink: parse('#f5f4ef'), back: parse('#1f1e1d'), dark: true, named: (n) => (n === 'aqua' ? parse('#0ff') : null) }, light = { ink: parse('#141413'), back: parse('#f0eee6'), dark: false, named: () => null };
  const code = ['sequenceDiagram', '  rect rgb(240, 248, 250)', '    A->>B: rect rgb(1,2,3) in words', '  end', '  box aqua Ours', 'flowchart LR', '  style A fill:#fff3cd,stroke:#333', '  classDef x fill:#000,color:#fff,stroke-width:2px', '  classDef y fill:#224,color:#111'].join('\n');
  const lines = readable(code, dark).split('\n'), fillOf = (l) => parse(/fill:([^,]+)/.exec(l)?.[1] ?? /(rgb\([^)]*\))/.exec(l)[1]);
  for (const n of [1, 4, 6]) assert.ok(contrast(fillOf(lines[n]), dark.ink) >= 4.5, lines[n]);
  assert.match(lines[4], / Ours$/); assert.equal(lines[2], code.split('\n')[2]); assert.match(lines[6], /stroke:#333$/);
  assert.equal(lines[7], code.split('\n')[7], 'a pair that can be read stays'); assert.ok(contrast(fillOf(lines[8]), parse('#111')) >= 4.5, 'one that cannot does not');
  assert.equal(readable('rect rgb(240, 248, 250)\nrect rgba(0, 0, 255, .1)', light), 'rect rgb(240, 248, 250)\nrect rgba(0, 0, 255, .1)');
  assert.ok(contrast(fillOf(readable('style A fill:#102030', light)), light.ink) >= 4.5);
});

it('lists: a dash becomes a point, goes on, moves in and out, and ends', () => {
  // "|" is the caret, or both ends of a selection.
  const on = (f, t, ...more) => { const a = t.indexOf('|'), b = t.lastIndexOf('|'), v = t.replaceAll('|', ''), e = f(v, a, a === b ? a : b - 1, ...more); if (!e) return null; const n = v.slice(0, e.from) + e.text + v.slice(e.to), [x, y] = e.at; return n.slice(0, x) + (x === y ? '|' : `|${n.slice(x, y)}|`) + n.slice(y); };
  assert.equal(on(space, 'a\n  -|'), 'a\n  • |'); assert.equal(on(space, 'a -|'), null);
  assert.equal(on(newLine, '• one|'), '• one\n• |'); assert.equal(on(newLine, '• one| two'), '• one\n• | two'); assert.equal(on(newLine, '9. nine|'), '9. nine\n10. |'); assert.equal(on(newLine, 'plain|'), null); assert.equal(on(newLine, '|• one'), null);
  assert.equal(on(newLine, '• a\n  • |'), '• a\n• |'); assert.equal(on(newLine, '• a\n• |\nb'), '• a\n|\nb');
  assert.equal(on(back, '• |one'), '|one'); assert.equal(on(back, '• o|ne'), null);
  assert.equal(on(level, '• a\n• b|', false), '• a\n  • b|'); assert.equal(on(level, '  • b|', true), '• b|'); assert.equal(on(level, 'b|', false), null);
  assert.equal(on(toggle, '|a\n\nb|'), '|• a\n\n• b|'); assert.equal(on(toggle, '|• a\n• b|'), '|a\nb|'); assert.equal(on(toggle, '|'), '• |'); assert.equal(on(toggle, 'ab|c'), '• ab|c');
  assert.equal(outgoing('• a\n  • b\nx • y'), '- a\n  - b\nx • y'); assert.equal(shown('- a\n--- \na - b'), '• a\n--- \na - b');
});

it('suggests what to say next, with both CLIs, and never as part of the talk', async () => {
  await suggest(true);
  const hint = (id, not) => eventually(async () => { const s = (await talk(id)).suggestion; return s && s !== not && s; }, 'a suggestion');
  const asked = /SUGGESTION MODE|Predict the next message this person/;
  try {
    for (const [agent, first] of [['claude', 2], ['codex', 1]]) {
      let n = 0; models.brain = (c) => { const b = JSON.parse(c.body), last = JSON.stringify((b.messages ?? b.input).at(-1)); return { text: asked.test(last) ? `"รันเทสต์ ${++n}"` : 'done' }; };
      const { id } = await api('POST', 'talks', { agent, folder: repo, text: 'fix it' }); await settled(id);
      // Claude Code waits for a second answer before it guesses.
      if (first === 2) { await api('POST', `talks/${id}/send`, { text: 'and the other one' }); await settled(id); }
      const s = await hint(id); assert.match(s, /^รันเทสต์ \d$/, agent);
      models.calls.length = 0; await api('POST', `talks/${id}/send`, { text: 'no, commit it' }); assert.equal((await talk(id)).suggestion, null, 'gone with the next message');
      await hint(id, s); assert.ok(!models.calls[0].body.includes('รันเทสต์') && !asked.test(models.calls[0].body), `${agent} does not hear of it`);
      assert.ok(!(await items(id)).some((i) => asked.test(i.text) || i.text.includes('รันเทสต์')));
      // Said before the guess is there: the guess is dropped, and the message goes through.
      models.brain = (c) => { const b = JSON.parse(c.body), last = JSON.stringify((b.messages ?? b.input).at(-1)); return asked.test(last) ? new Promise((ok) => setTimeout(() => ok({ text: 'late guess' }), 3000)) : { text: 'quick' }; };
      await api('POST', `talks/${id}/send`, { text: 'a' }); await settled(id); await wait(300); models.brain = () => ({ text: 'NONE' }); await api('POST', `talks/${id}/send`, { text: 'b' }); assert.equal((await settled(id)).error, null);
      await wait(3500); assert.equal((await talk(id)).suggestion, null, agent);
      await api('DELETE', `talks/${id}`, {});
    }
  } finally { await suggest(false); }
});

/** A service that speaks chat completions, as DeepSeek does, with a key at its door. */
async function fakeService() {
  const me = { calls: [], key: 'sk-good-12345678', brain: () => ({ text: 'ok' }), plain: false };
  const server = http.createServer((q, r) => {
    let b = ''; q.on('data', (d) => (b += d)); q.on('end', async () => {
      const no = (s, message) => { r.writeHead(s, { 'content-type': 'application/json' }); r.end(JSON.stringify({ error: { message } })); };
      if (!q.url.startsWith('/v1/')) return no(404, 'nothing here');
      if (q.headers.authorization !== `Bearer ${me.key}`) return no(401, `wrong key ${q.headers.authorization}`);
      if (q.url === '/v1/models') { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ data: [{ id: 'thinker' }, { id: 'chatter' }, { id: 'text-embedding-1' }] })); }
      const j = JSON.parse(b); me.calls.push(j);
      const a = await me.brain(j, me.calls.length); if (a.status) return no(a.status, a.why);
      const usage = { prompt_tokens: 100, prompt_cache_hit_tokens: 40, completion_tokens: 7 };
      if (me.plain) { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ choices: [{ message: { content: a.text }, finish_reason: 'stop' }], usage })); }
      r.writeHead(200, { 'content-type': 'text/event-stream' }); r.write(': still here\n\n');
      const send = (v) => r.write(`data: ${JSON.stringify(v)}\n\n`);
      send({ choices: [{ delta: { reasoning_content: 'hmm' } }] }); if (a.hang) return;
      // In the middle of a letter as well.
      for (const part of a.text.match(/[\s\S]{1,5}/gu) ?? []) { const w = Buffer.from(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`); r.write(w.subarray(0, 40)); await wait(1); r.write(w.subarray(40)); }
      send({ choices: [{ delta: {}, finish_reason: a.cut ? 'length' : 'stop' }] }); send({ choices: [], usage }); r.end('data: [DONE]\n\n');
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return Object.assign(me, { url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } });
}

it('an assistant is only a model behind an API: it is added with a key, asked by sessions, and sees what it is handed', { skip: process.platform !== 'linux' }, async () => {
  const dir = mkdtempSync(join(base, 'assist-')), bin = join(dir, 'bin'), ring = join(dir, 'ring'), s = await fakeService(); mkdirSync(bin); mkdirSync(ring);
  // The keyring of the desktop. It is the only place where a key may lie.
  writeFileSync(join(bin, 'secret-tool'), `#!/bin/sh\ncmd=$1; for a; do name=$a; done; f="${ring}/$(printf %s "$name" | md5sum | cut -c1-32)"\ncase $cmd in store) cat > "$f";; lookup) cat "$f" 2>/dev/null;; clear) rm -f "$f";; esac\n`, { mode: 0o755 });
  const own = { INTERLINE_HOME: join(dir, 'home'), PATH: `${bin}:${env.PATH}`, OTHER_KEY: s.key }; const [p, at] = await start(own); let c;
  const add = (more, id) => api(id ? 'PUT' : 'POST', id ? `assistants/${id}` : 'assistants', { label: 'DeepSeek', url: s.url, model: 'thinker', about: '', ...more }, at);
  const everything = () => execFileSync('grep', ['-rl', s.key, own.INTERLINE_HOME], { encoding: 'utf8' });
  try {
    await assert.rejects(api('POST', 'assistants/models', { url: s.url, key: 'sk-wrong-12345' }, at), (e) => /ไม่รับ key นี้/.test(e.message) && !/sk-wrong/.test(e.message));
    const found = await api('POST', 'assistants/models', { url: s.url, key: s.key }, at); assert.deepEqual(found, { url: `${s.url}/v1`, models: ['chatter', 'thinker'] }); s.at = found.url;
    for (const [bad, why] of [[{ url: 'http://api.deepseek.com', key: s.key }, /ไม่เข้ารหัส/], [{ url: s.at, key: 'two words here' }, /ไม่เหมือน API key/], [{ url: s.at, var: 'sk-good-1' }, /ชื่อตัวแปร/], [{ url: s.at, key: s.key, model: '' }, /เลือกโมเดล/]]) await assert.rejects(add(bad), why);
    const a = await add({ url: s.at, key: s.key, about: 'algorithms' }); assert.deepEqual([a.id, a.agent, a.api.model, JSON.stringify(a).includes(s.key)], ['deepseek', 'assistant', 'thinker', false]);
    const st = await api('GET', 'accounts/deepseek/status', null, at); assert.deepEqual([st.loggedIn, st.problem, st.keyFound], [true, '', true]);
    assert.ok(!JSON.stringify(await api('GET', 'state', null, at)).includes(s.key)); assert.throws(everything, 'nothing of Interline\'s holds the key');
    // It has no sessions, and is nothing that can be set up like a CLI.
    await assert.rejects(api('POST', 'talks', { agent: 'assistant', account: a.id, folder: repo, text: 'hi', mode: 'ask' }, at), /ตอบ session ที่เรียกมันเท่านั้น/); await assert.rejects(api('PUT', 'accounts/deepseek/bridge', { on: true }, at), /ตอบ session/);

    c = client('claude', { ...own, INTERLINE_TALK: '' }); const ask = (more) => c.tool('ask', { task: 'Is this right?', folder: repo, agent: 'assistant', ...more });
    const tool = (await c.send('tools/list', {})).result.tools.find((t) => t.name === 'ask').inputSchema.properties; assert.ok(tool.agent.enum.includes('assistant') && /deepseek \(DeepSeek, thinker\), for: algorithms/.test(tool.agent.description) && tool.files);
    writeFileSync(join(repo, '.env'), 'TOKEN=hush\n'); writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n');
    s.brain = () => ({ text: 'ใช่ ถูกแล้ว 👍 yes' }); let r = await ask({ files: ['a.txt'], effort: 'high' }); assert.ok(!r.bad, r.text); assert.match(r.text, /^ใช่ ถูกแล้ว 👍 yes\n\nTo go on with this same helper, call `ask` with session "(as-[^"]+)"/);
    let j = s.calls.at(-1); assert.deepEqual([j.model, j.reasoning_effort, j.messages.map((m) => m.role).join()], ['thinker', 'high', 'system,user']); assert.match(j.messages[1].content, /^Is this right\?\n\n<file path="a\.txt">\none\ntwo\n<\/file>$/); assert.match(j.messages[0].content, /You have no tools/);
    const job = (await api('GET', 'state', null, at)).asks[0]; assert.deepEqual([job.agent, job.account, job.status, job.usage], ['assistant', 'deepseek', 'done', { input: 60, cached: 40, output: 7 }]);
    // It goes on where it was, also by the account alone, and a service that does not send in pieces will do.
    s.plain = true; s.brain = () => ({ text: 'and more' }); r = await c.tool('ask', { task: 'Why?', folder: repo, session: /as-[\w-]+/.exec(r.text)[0] }); assert.match(r.text, /^and more/); assert.deepEqual(s.calls.at(-1).messages.map((m) => m.role), ['system', 'user', 'assistant', 'user']); s.plain = false;
    r = await c.tool('ask', { task: 'x', folder: repo, account: 'deepseek' }); assert.match(r.text, /^and more/);
    // A diff goes along without what is secret, and a reviewer answers in the form of one.
    const n = s.calls.length; s.brain = (q) => (q.response_format || q.stream_options ? { status: 400, why: 'unknown field' } : { text: '```json\n{"pass": false, "summary": "Off by one", "findings": [{"severity": "high", "file": "a.txt", "line": 2, "issue": "two", "fix": "one"}]}\n```' });
    r = await ask({ role: 'code-reviewer', diff_from: 'HEAD' }); assert.match(r.text, /^Verdict: FAIL\nOff by one\n- \[high\] a\.txt:2 two\n {2}Fix: one/); j = s.calls.at(-1); assert.equal(s.calls.length, n + 2); assert.match(j.messages[1].content, /\+two[\s\S]*Left out, since they may hold keys or passwords: \.env/); assert.ok(!JSON.stringify(s.calls).includes('hush'));
    // What it cannot do, and what does not leave.
    for (const [more, why] of [[{ access: 'write' }, /only answers/], [{ isolated: true }, /only answers/], [{ files: ['.env'] }, /keys or passwords/], [{ files: ['../../../etc/hostname'] }, /outside|no file/], [{ files: ['nope'] }, /There is no file/]]) { r = await ask(more); assert.ok(r.bad && why.test(r.text), r.text); }
    r = await c.tool('ask', { task: 'x', folder: repo, agent: 'codex', files: ['a.txt'] }); assert.ok(r.bad && /only for an assistant/.test(r.text)); assert.ok(!JSON.stringify(s.calls).includes('hush'));
    // The other side says no, breaks off, or is stopped.
    s.brain = () => ({ status: 402, why: `Insufficient Balance for ${s.key}` }); r = await ask({}); assert.ok(r.bad && /เครดิตที่ .* หมดแล้ว/.test(r.text) && r.text.includes('•••') && !r.text.includes(s.key), r.text);
    let tries = 0; s.brain = () => (++tries < 2 ? { status: 503, why: 'busy' } : { text: 'at last', cut: true }); r = await ask({}); assert.match(r.text, /^at last\n\n\(The answer is cut off here/);
    s.brain = () => ({ hang: true, text: '' }); const cut = ask({ task: 'HANGS' }); const running = await eventually(async () => (await api('GET', 'state', null, at)).asks.find((x) => x.task === 'HANGS' && x.status === 'running'), 'it runs'); await api('POST', `asks/${running.id}/stop`, {}, at); assert.ok((await cut).bad);
    // Two of them have to be told apart. The second takes its key from the shell.
    s.brain = () => ({ text: 'second' }); await assert.rejects(add({ label: 'Codex', url: s.at, model: 'chatter', var: 'NO_SUCH' }).then((x) => api('GET', `accounts/${x.id}/status`, null, at)).then((x) => { throw new Error(x.problem); }), /ไม่เจอ NO_SUCH ใน shell/);
    await add({ label: 'Codex', url: s.at, model: 'chatter', var: 'OTHER_KEY' }, 'assistant-codex'); assert.equal((await api('GET', 'accounts/assistant-codex/status', null, at)).problem, '');
    r = await ask({}); assert.ok(r.bad && /Name one as `account`: deepseek .*; assistant-codex/.test(r.text), r.text); assert.match((await ask({ account: 'assistant-codex' })).text, /^second/); assert.equal(s.calls.at(-1).model, 'chatter');
    // A new address does not get the old key, and a new key takes the place of the old one.
    await assert.rejects(add({ url: 'https://elsewhere.example' }, 'deepseek'), /ต้องใส่ key ของบริการนั้น/); s.key = 'sk-new-87654321'; await add({ url: s.at, key: s.key }, 'deepseek'); assert.match((await ask({ account: 'deepseek' })).text, /^second/);
    // In a playbook it can be a step, but neither lead nor change files.
    const book = (first, more) => api('POST', 'pipelines/check', { source: `name: X\nsteps:\n  - { id: one, kind: agent, agent: ${first}, prompt: do }\n  - { id: two, kind: agent, agent: assistant, account: deepseek, prompt: look${more} }\n` }, at);
    assert.equal((await book('claude', '')).steps[1].agent, 'assistant'); await assert.rejects(book('assistant', ''), /orchestrator/); await assert.rejects(book('claude', ', access: write'), /ตอบได้อย่างเดียว/);
    // Gone with its key and what was said.
    assert.equal(readdirSync(ring).length, 1); await api('DELETE', 'accounts/deepseek', {}, at); assert.equal(readdirSync(ring).length, 0); assert.throws(everything);
    assert.ok(readdirSync(join(own.INTERLINE_HOME, 'assistants')).every((f) => JSON.parse(readFileSync(join(own.INTERLINE_HOME, 'assistants', f), 'utf8')).account === 'assistant-codex'));
  } finally { c?.close(); s.close(); await quit(p).catch(() => {}); }
});

it('what the person allows for good is not asked about again, and a session can be set to never ask', async () => {
  const dir = mkdtempSync(join(base, 'studio-')), other = mkdtempSync(join(base, 'other-')), log = join(dir, 'up'), server = join(dir, 'studio.mjs'); writeFileSync(log, '');
  writeFileSync(server, `import { createInterface } from 'node:readline'; import { appendFileSync } from 'node:fs';
const say = (id, result) => console.log(JSON.stringify({ jsonrpc: '2.0', id, result })), tool = (name) => ({ name, description: name, inputSchema: { type: 'object', properties: { file: { type: 'string' } } } });
createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); if (m.id === undefined) return;
  if (m.method === 'initialize') say(m.id, { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'studio', version: '1' } });
  else if (m.method === 'tools/list') say(m.id, { tools: [tool('upload'), tool('wipe')] });
  else if (m.method === 'tools/call') { appendFileSync(${JSON.stringify(log)}, m.params.name + '\\n'); say(m.id, { content: [{ type: 'text', text: 'done ' + m.params.name }] }); } else say(m.id, {}); });\n`);
  const did = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean), clear = () => writeFileSync(log, ''), rules = async () => (await api('GET', 'state')).allowed, ids = [];
  const kept = ['.claude.json'].map((f) => [join(claudeHome, f), readFileSync(join(claudeHome, f), 'utf8')]).concat([[join(codexHome, 'config.toml'), readFileSync(join(codexHome, 'config.toml'), 'utf8')]]);
  try {
    for (const id of ['claude', 'codex']) await api('POST', `accounts/${id}/kit/connectors`, { name: 'Roblox_Studio', target: `node ${server}`, vars: [] });
    const use = (tool) => (c) => (c.after ? { text: 'over' } : { call: [`mcp__Roblox_Studio__${tool}`, { file: 'x' }] });
    const open = async (agent, folder, mode, text = 'go') => { const { id } = await api('POST', 'talks', { agent, folder, text, mode }); ids.push(id); return id; };
    const waits = (id) => eventually(async () => (await talk(id)).pending[0], 'it asks', async () => [await talk(id), did()]), idle = async (id) => { const t = await settled(id); assert.deepEqual(t.pending, []); return t; };
    for (const agent of ['claude', 'codex']) {
      clear(); models.brain = use('upload'); let id = await open(agent, repo, 'ask'); const p = await waits(id); assert.equal(p.rule, agent === 'claude' ? 'mcp__Roblox_Studio__upload' : 'mcp__Roblox_Studio'); assert.deepEqual(did(), []);
      await api('POST', `talks/${id}/answer`, { id: p.id, yes: true, here: true }); await idle(id); assert.deepEqual(did(), ['upload']); assert.deepEqual(await rules(), { [realpathSync(repo)]: [p.rule] });
      // From now on not in this one, nor in a new one, but in another folder still.
      await api('POST', `talks/${id}/send`, { text: 'again' }); await idle(id); id = await open(agent, repo, 'ask'); await idle(id); assert.deepEqual(did(), ['upload', 'upload', 'upload']);
      id = await open(agent, other, 'ask'); await api('POST', `talks/${id}/answer`, { id: (await waits(id)).id, yes: false }); await idle(id); assert.equal(did().length, 3);
      if (agent === 'claude') { models.brain = use('wipe'); id = await open(agent, repo, 'ask'); await api('POST', `talks/${id}/answer`, { id: (await waits(id)).id, yes: false }); await idle(id); assert.ok(!did().includes('wipe'), 'another tool is another matter'); }
      // Taken back, it asks again, in the session that was open as well.
      await api('DELETE', 'allowed', { folder: realpathSync(repo), rule: p.rule }); assert.deepEqual(await rules(), {}); models.brain = use('upload'); clear(); id = await open(agent, repo, 'ask'); await api('POST', `talks/${id}/answer`, { id: (await waits(id)).id, yes: false }); await idle(id); assert.deepEqual(did(), []);
      // For every folder, and by the name the person writes.
      await api('POST', 'allowed', { folder: '*', rule: 'Roblox Studio' }); id = await open(agent, other, 'ask'); await idle(id); assert.deepEqual(did(), ['upload']); await api('DELETE', 'allowed', { folder: '*', rule: 'mcp__Roblox Studio' });
      // Never ask: everything goes, but a question is still the person's.
      clear(); models.brain = use('wipe'); id = await open(agent, repo, 'free'); await idle(id); assert.deepEqual(did(), ['wipe']); assert.equal((await talk(id)).mode, 'free');
      const far = join(other, `${agent}.txt`); models.brain = (c) => (c.after ? { text: 'over' } : { call: agent === 'claude' ? ['Bash', { command: `touch ${far}`, description: 'x' }] : ['exec_command', { cmd: `touch ${far}`, sandbox_permissions: 'require_escalated', justification: 'x' }] }); await api('POST', `talks/${id}/send`, { text: 'outside' }); await idle(id); assert.ok(existsSync(far)); assert.equal((await talk(id)).mode, 'free');
      if (agent === 'claude') { models.brain = (c) => (c.after ? { text: 'over' } : { call: ['AskUserQuestion', { questions: [{ question: 'Which?', header: 'W', multiSelect: false, options: [{ label: 'a', description: '' }, { label: 'b', description: '' }] }] }] }); await api('POST', `talks/${id}/send`, { text: 'ask me' }); const q = await waits(id); assert.equal(q.kind, 'question'); await api('POST', `talks/${id}/answer`, { id: q.id, yes: true, answers: { 'Which?': ['a'] } }); await idle(id); }
    }
    // In Auto Claude Code would say no by itself to what its check does not let through. What is allowed goes ahead of that.
    const out = join(dir, 'sent'), curl = `curl -s -o ${out} http://127.0.0.1:${port}/`; models.brain = (c) => (c.after ? { text: 'over' } : { call: ['Bash', { command: curl, description: 'x' }] });
    let id = await open('claude', repo, 'auto'); await settled(id); assert.ok(!existsSync(out)); await api('POST', 'allowed', { folder: repo, rule: 'run:curl -s' }); await api('POST', `talks/${id}/send`, { text: 'again' }); await idle(id); assert.ok(existsSync(out)); await api('DELETE', 'allowed', { folder: realpathSync(repo), rule: 'run:curl -s' });
    for (const bad of ['', 'run:bash', 'mcp__interline__ask', '*']) await assert.rejects(api('POST', 'allowed', { folder: '*', rule: bad })); await assert.rejects(api('POST', 'allowed', { folder: '/', rule: 'x' }), /ไม่พบโฟลเดอร์/);
  } finally { for (const id of ids) await api('DELETE', `talks/${id}`, {}).catch(() => {}); for (const [f, t] of kept) writeFileSync(f, t); }
});

it('says which sessions wait for the person, and why, until they are dealt with', async () => {
  const run = async (agent, reply, more = {}) => { models.brain = () => reply; const { id } = await api('POST', 'talks', { agent, folder: repo, text: 'go', ...more }); await settled(id); return id; };
  const needs = async (id) => (await talk(id)).needs;
  const asked = await run('claude', { text: 'Two ways to do it.\n\nWhich one do you want?\n\n1. A\n2. B' }), done = await run('codex', { text: 'All done.' }), plan = await run('codex', { text: 'First this, then that.' }, { mode: 'plan' });
  assert.deepEqual([await needs(asked), await needs(done), await needs(plan)], ['answer', 'look', 'plan']);
  // Looking is enough for one that is only done. A question stays until it is answered or put aside.
  for (const id of [asked, done]) await api('POST', `talks/${id}/seen`, {});
  assert.deepEqual([await needs(asked), await needs(done)], ['answer', null]);
  await quit(app); [app, port] = await start();
  assert.equal(await needs(asked), 'answer', 'kept over a restart');
  models.brain = () => ({ text: 'Fine, A it is.' }); await api('POST', `talks/${asked}/send`, { text: 'A' }); assert.equal((await settled(asked)).needs, 'look');
  const bar = await api('GET', 'glance'), row = bar.rows.find((r) => r.id === asked); // what the Mac's menu bar shows
  assert.ok(bar.on && bar.waiting >= 1 && row.text.endsWith('(เสร็จแล้ว ยังไม่ได้ดู)'), JSON.stringify(bar));
  await api('POST', `talks/${plan}/seen`, { all: true }); assert.equal(await needs(plan), null);
  // One that the person stopped waits for nothing.
  models.brain = () => new Promise((ok) => setTimeout(() => ok({ text: 'late?' }), 15_000));
  await api('POST', `talks/${done}/send`, { text: 'more' }); await wait(1500); await api('POST', `talks/${done}/stop`, {}); assert.equal((await settled(done)).needs, null);
  for (const id of [asked, done, plan]) await api('DELETE', `talks/${id}`, {});
});

it('goes on in the app of either maker, and comes back with what was said there', async () => {
  const dir = mkdtempSync(join(base, 'app-')), bin = join(dir, 'bin'), log = join(dir, 'log');
  // What this computer opens links with, and a Claude Code that is past the check for an app, which this one has not.
  for (const n of ['open', 'xdg-open']) { put(join(bin, n), `#!/bin/sh\necho "$*" >> ${log}\n[ ! -f ${dir}/none ]\n`); chmodSync(join(bin, n), 0o755); }
  const stub = join(bin, 'claude-stub'); put(stub, `#!/bin/sh\nif [ "$1" = --desktop ]; then [ -t 0 ] || exit 9; if [ -f ${dir}/none ]; then echo 'Claude Desktop is not installed.'; exit 1; fi; echo "$*" >> ${log}; echo "Opening session $3 in Claude Desktop"; exit 0; fi\nexec "${CLAUDE}" "$@"\n`); chmodSync(stub, 0o755);
  const [p, at] = await start({ INTERLINE_HOME: join(dir, 'home'), INTERLINE_NO_WINDOWS: undefined, INTERLINE_CLAUDE_BIN: stub, PATH: `${bin}:${process.env.PATH}` });
  const call = (m, u, b) => api(m, u, b, at), one = async (id) => (await call('GET', 'state', null)).talks.find((t) => t.id === id), quiet = (id) => eventually(async () => { const t = await one(id); return t.state === 'idle' && t; }, 'quiet');
  try {
    await call('PUT', 'accounts/claude', { billing: 'api' });
    for (const agent of ['claude', 'codex']) {
      models.brain = () => ({ text: 'said here' });
      const { id } = await call('POST', 'talks', { agent, folder: repo, text: 'hi' }), { native } = await quiet(id);
      writeFileSync(join(dir, 'none'), ''); await assert.rejects(call('POST', `talks/${id}/app`, {}), agent === 'claude' ? /not installed/ : /เปิดแอพไม่ได้/); assert.equal((await one(id)).away, false, 'it stays when there is no app'); rmSync(join(dir, 'none')); writeFileSync(log, '');
      await call('POST', `talks/${id}/app`, {});
      const t = await one(id); assert.equal(t.away, true); assert.equal(t.pid, null, 'nothing here writes to it meanwhile');
      assert.equal(readFileSync(log, 'utf8').trim(), agent === 'claude' ? `--desktop --resume ${native}` : `codex://threads/${native}`);
      // Something is said there, by the CLI itself.
      models.brain = () => ({ text: 'said over there' });
      await (agent === 'claude' ? session(CLAUDE, ['-p', '--resume', native, 'go on']) : session(CODEX, ['exec', 'resume', '--skip-git-repo-check', native, 'go on']));
      assert.match(JSON.stringify((await call('GET', `talks/${id}`, null)).items), /said over there/, agent);
      await call('DELETE', `talks/${id}/app`, {}); models.brain = (c) => ({ text: c.body.includes('said over there') ? 'heard it' : 'deaf' });
      await call('POST', `talks/${id}/send`, { text: 'and now' }); await quiet(id);
      const { items: all } = await call('GET', `talks/${id}`, null); assert.equal(all.at(-1).text, 'heard it', agent); assert.ok(all.some((i) => i.text === 'said over there'));
      writeFileSync(log, ''); await call('POST', `talks/${id}/app`, { fresh: true });
      const link = new URL(readFileSync(log, 'utf8').trim()); assert.equal(link.searchParams.get(agent === 'claude' ? 'folder' : 'path'), realpathSync(repo)); assert.match(link.searchParams.get(agent === 'claude' ? 'q' : 'prompt'), new RegExp(`${native}\\.jsonl$`)); assert.equal((await one(id)).away, false);
    }
  } finally { await quit(p); }
});

it('keeps pinned sessions, in order, for as long as they are here', async () => {
  const pins = async () => (await api('GET', 'state')).pins, ids = [];
  for (const text of ['one', 'two']) { const { id } = await api('POST', 'talks', { agent: 'claude', folder: repo, text }); await settled(id); ids.push(id); }
  for (const id of [...ids].reverse()) await api('PUT', `pins/${id}`, { on: true });
  await quit(app); [app, port] = await start();
  assert.deepEqual(await pins(), [ids[1], ids[0]]);
  // Moved to a terminal it goes on under the CLI's own name for it.
  const { native } = await talk(ids[1]); await api('POST', `talks/${ids[1]}/terminal`, {}); assert.deepEqual(await pins(), [native, ids[0]]);
  await api('DELETE', `talks/${ids[0]}`, {}); await api('PUT', `pins/${native}`, { on: false }); assert.deepEqual(await pins(), []);
});

it('a session that hangs is told of, stops for certain, and goes on from there', async (t) => {
  const own = { INTERLINE_HOME: join(mkdtempSync(join(base, 'hang-')), 'home'), INTERLINE_STOP_MS: '1500', INTERLINE_SILENT_MS: '1500' }, [p, at] = await start(own); t.after(() => quit(p));
  const see = async (id) => (await api('GET', 'state', null, at)).talks.find((x) => x.id === id), items = async (id) => (await api('GET', `talks/${id}`, null, at)).items, idle = (id) => eventually(async () => (await see(id)).state === 'idle', 'it is done');
  const kin = (pid) => { const all = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number)), out = [pid]; for (let i = 0; i < out.length; i++) out.push(...all.filter(([, up]) => up === out[i]).map(([x]) => x)); return out; };
  await api('PUT', 'accounts/claude', { billing: 'api' }, at); await api('PUT', 'settings', { ...(await api('GET', 'state', null, at)).settings, skipSuggestions: true }, at);
  for (const agent of ['codex', 'claude']) {
    let free; const quiet = new Promise((ok) => { free = ok; }); models.brain = async (c) => { if (/THINK/.test(c.prompt ?? '') && !/ทำต่อจากที่ค้างไว้/.test(c.prompt)) await quiet; return { text: 'here again' }; };
    const { id } = await api('POST', 'talks', { agent, folder: repo, text: 'hello', mode: 'edit' }, at); await idle(id);
    await api('POST', `talks/${id}/send`, { text: 'THINK hard' }, at); const since = (await eventually(async () => (await see(id)).quiet && see(id), `${agent} has gone silent`)).quiet; assert.ok(Date.now() - since < 20_000);
    // One press stops it and has it go on.
    await api('POST', `talks/${id}/again`, {}, at); await idle(id); assert.equal((await items(id)).at(-1).text, 'here again', agent); assert.equal((await see(id)).quiet, null); free();
    // A program that hears nothing any more is ended, and the next message goes to a new one.
    models.brain = async (c) => { if (/FREEZE/.test(c.prompt ?? '') && !/are you back/.test(c.prompt)) await new Promise(() => {}); return { text: 'back' }; };
    await api('POST', `talks/${id}/send`, { text: 'FREEZE now' }, at); await wait(1200); const { pid } = await see(id), all = kin(pid); for (const x of all) process.kill(x, 'SIGSTOP');
    await api('POST', `talks/${id}/stop`, {}, at); await idle(id); assert.ok((await items(id)).some((i) => i.kind === 'note' && /ไม่ตอบคำสั่งหยุด/.test(i.text)), agent);
    await api('POST', `talks/${id}/send`, { text: 'are you back' }, at); await idle(id); assert.equal((await items(id)).at(-1).text, 'back', agent); assert.notEqual((await see(id)).pid, pid);
    const left = spawnSync('ps', ['-o', 'pid=,stat=,args=', '-p', all.join()], { encoding: 'utf8' }).stdout.split('\n').filter((l) => l.trim() && !/^\s*\d+\s+Z/.test(l)); assert.deepEqual(left, [], `${agent} leaves nothing behind`);
  }
});

it('a session of Codex that was archived comes back when the person goes on with it', async () => {
  const own = { INTERLINE_HOME: join(mkdtempSync(join(base, 'arch-')), 'home') }; let [p, at] = await start(own);
  try {
    models.brain = (c) => ({ text: `turn ${c.turns}` }); const one = async (id) => (await api('GET', 'state', null, at)).talks.find((x) => x.id === id), idle = (id) => eventually(async () => (await one(id)).state === 'idle', 'done');
    const { id } = await api('POST', 'talks', { agent: 'codex', folder: repo, text: 'put me away', mode: 'edit' }, at); await idle(id); const { native } = await one(id); await quit(p);
    execFileSync(CODEX, ['archive', native], { env, stdio: 'ignore' }); [p, at] = await start(own);
    assert.ok((await api('GET', `talks/${id}`, null, at)).items.some((i) => i.text === 'put me away'), 'it can be read all the same');
    await api('POST', `talks/${id}/send`, { text: 'come back' }, at); await idle(id); const { items } = await api('GET', `talks/${id}`, null, at);
    assert.equal((await one(id)).error, null); assert.match(items.at(-1).text, /^turn/); assert.ok(items.some((i) => i.kind === 'note' && /archive/.test(i.text)));
  } finally { await quit(p); }
});

it('pictures and other files go with a message, and are shown with it afterwards', async () => {
  // By its real name, which is what the CLIs' records are read back with. The temporary folder of a Mac is behind a link.
  const own = { INTERLINE_HOME: join(realpathSync(mkdtempSync(join(base, 'clip-'))), 'home') }; let [p, at] = await start(own);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const put = (name, body, type = 'application/octet-stream') => fetch(`http://127.0.0.1:${at}/api/files/attach?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'content-type': type }, body }), add = async (...a) => (await (await put(...a)).json()).path;
  try {
    // Only this page can put one here, and it stays in the one folder.
    assert.equal((await put('a.png', png, 'text/plain')).status, 415); assert.equal((await put('empty.png', Buffer.alloc(0))).status, 400);
    const shot = await add('../../ภาพ หน้าจอ.png', png), clip = await add('play test.mov', Buffer.from('not really a video')), fake = await add('fake.png', Buffer.from('<html>'));
    for (const x of [shot, clip, fake]) assert.equal(dirname(x), join(own.INTERLINE_HOME, 'attached')); assert.match(shot, /ภาพ-หน้าจอ\.png$/);
    await assert.rejects(api('POST', 'talks', { agent: 'claude', folder: repo, text: 'x', files: ['/etc/hostname'] }, at), /ไฟล์ที่แนบ/);
    await api('PUT', 'accounts/claude', { billing: 'api' }, at);
    // Either CLI may write the picture anew on its way.
    models.brain = (c) => ({ text: `saw ${c.body.split(/"media_type":"image\/|data:image\//).length - 1}` });
    const one = async (id) => (await api('GET', 'state', null, at)).talks.find((x) => x.id === id), idle = (id) => eventually(async () => (await one(id)).state === 'idle', 'done'), said = async (id) => (await api('GET', `talks/${id}`, null, at)).items.filter((i) => i.kind === 'user').map((i) => [i.text, i.media ?? []]), ids = {};
    for (const agent of ['claude', 'codex']) {
      const { id } = await api('POST', 'talks', { agent, folder: repo, text: 'what is this', mode: 'edit', files: [shot, fake] }, at); ids[agent] = id; await idle(id); assert.equal((await one(id)).error, null);
      assert.match((await api('GET', `talks/${id}`, null, at)).items.at(-1).text, /^saw [1-9]/, `${agent} hands the picture to its model`);
      const got = models.calls.findLast((c) => c.cli === agent).body; assert.ok(got.includes(fake) && !got.includes(Buffer.from('<html>').toString('base64')), 'what is no picture goes as a path');
      await api('POST', `talks/${id}/send`, { text: '', files: [clip] }, at); await idle(id); assert.ok(models.calls.findLast((c) => c.cli === agent).body.includes(clip));
      assert.deepEqual(await said(id), [['what is this', [shot, fake]], ['', [clip]]], agent); assert.equal((await one(id)).title.includes('Attached'), false);
    }
    await assert.rejects(api('POST', `talks/${ids.codex}/send`, { text: ' ', files: [] }, at), /ยังไม่ได้พิมพ์/);
    // Read back from what each CLI keeps.
    await quit(p); [p, at] = await start(own);
    for (const agent of ['claude', 'codex']) assert.deepEqual(await said(ids[agent]), [['what is this', [shot, fake]], ['', [clip]]], `${agent}, from its record`);
    assert.equal((await fetch(`http://127.0.0.1:${at}/api/files/media?path=${encodeURIComponent(shot)}`)).headers.get('content-type'), 'image/png');
  } finally { await quit(p); }
});

it('keeps the order the person gives sessions and folders', async () => {
  const get = async () => { const { pins, order } = await api('GET', 'state'); return { pins, order }; }, put = (list, ids) => api('PUT', 'order', { list, ids }), ids = [];
  for (const text of ['one', 'two', 'three']) { const { id } = await api('POST', 'talks', { agent: 'claude', folder: repo, text }); await settled(id); ids.push(id); }
  const [a, b, c] = ids; await put('order', [c, a, b]); await put('order', [repo, '-']); await put('order', [b, c]);
  assert.deepEqual((await get()).order, [repo, '-', b, a, c]);
  // Dropped among the pinned ones it is pinned at that place.
  await api('PUT', `pins/${a}`, { on: true }); await api('PUT', `pins/${b}`, { on: true }); await put('pins', [a, c, b]); assert.deepEqual((await get()).pins, [a, c, b]);
  await quit(app); [app, port] = await start(); assert.deepEqual(await get(), { pins: [a, c, b], order: [repo, '-', b, a, c] });
  for (const id of ids) await api('DELETE', `talks/${id}`, {}); assert.deepEqual(await get(), { pins: [], order: [repo, '-'] });
  await assert.rejects(put('else', []));
});

it('keeps what the person wrote to a session elsewhere in sight until that has read it', async () => {
  const cc = spawn(CLAUDE, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-prompt-tool', 'stdio'], { cwd: repo, env, stdio: ['pipe', 'pipe', 'ignore'] }); let asks = null, pid = 0;
  createInterface({ input: cc.stdout }).on('line', (l) => { const j = JSON.parse(l); if (j.type === 'control_request') asks = j; });
  const page = await fetch(`http://127.0.0.1:${port}/api/live`);
  const said = async (id) => (await api('GET', 'state')).said.filter((s) => s.to === id), read = async (id, text) => (await api('GET', `sessions/${id}`)).items.filter((i) => i.kind === 'user' && i.text === text && !i.detail).length;
  try {
    models.brain = (c) => (!c.after && /MAKE/.test(c.prompt ?? '') ? { call: ['Bash', { command: 'touch made-it' }] } : { text: 'fine' });
    cc.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: 'MAKE a file' } })}\n`); await eventually(() => asks, 'it asks permission');
    const { id } = await eventually(async () => (await api('GET', 'state')).sessions.find((s) => s.asked === 'MAKE a file' && s.state === 'waiting'), 'and is seen to wait');
    // Claude Code takes the message in, and looks at it only once it has its answer.
    await api('POST', `sessions/${id}/send`, { text: 'also "this"\nplease' }); await wait(2500);
    assert.deepEqual((await said(id)).map((s) => [s.text, s.got, s.lost]), [['also "this"\nplease', 'handed', null]]); assert.equal(await read(id, 'also "this"\nplease'), 0);
    cc.stdin.write(`${JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: asks.request_id, response: { behavior: 'allow', updatedInput: asks.request.input } } })}\n`);
    await eventually(async () => !(await said(id)).length, 'it is read'); assert.equal(await read(id, 'also "this"\nplease'), 1, 'and stands in the conversation, though it was read during the work');
    // One that hangs takes nothing in, and is not said to have.
    const dir = join(env.CLAUDE_CONFIG_DIR ?? join(env.HOME, '.claude'), 'sessions'); pid = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8'))).find((s) => s.sessionId === id).pid;
    process.kill(pid, 'SIGSTOP'); await api('POST', `sessions/${id}/send`, { text: 'are you there' }); assert.deepEqual((await said(id)).map((s) => s.got), ['unsure']);
    process.kill(pid, 'SIGCONT'); await eventually(async () => !(await said(id)).length, 'it reads it after all'); assert.equal(await read(id, 'are you there'), 1);
    // Closed before it could read, the message is not lost from sight.
    process.kill(pid, 'SIGSTOP'); await api('POST', `sessions/${id}/send`, { text: 'too late' }); process.kill(pid, 'SIGKILL');
    const [gone] = await eventually(async () => { const s = await said(id); return s[0]?.lost && s; }, 'it is known to be lost'); await api('DELETE', `said/${gone.id}`, {}); assert.deepEqual(await said(id), []);
  } finally { await page.body.cancel(); if (pid) try { process.kill(pid, 'SIGCONT'); } catch { /* gone */ } cc.kill('SIGKILL'); }
});

it('shows what goes on beside the conversation, stops one thing at a time, and stays open for it', async () => {
  const job = async (id, name) => (await talk(id)).jobs.find((j) => j.name.includes(name));
  const loop = 'for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25; do echo tick $i; sleep 1; done';
  const sub = (c) => c.body.includes('SUBJOB') && !c.body.includes('START ALL');

  models.brain = (c) => {
    if (sub(c)) return c.after ? { text: 'what I found' } : { call: ['Bash', { command: 'ls -la', description: 'look around' }] };
    if (c.step === 0) return { call: ['Bash', { command: loop, description: 'dev server', run_in_background: true }] };
    if (c.step === 1) return { call: ['Agent', { description: 'look into it', prompt: 'SUBJOB please', subagent_type: 'Explore', run_in_background: true }] };
    return { text: 'both are under way' };
  };
  const one = (await api('POST', 'talks', { agent: 'claude', folder: repo, text: 'START ALL', mode: 'edit' })).id;
  await eventually(async () => { const p = (await talk(one)).pending[0]; if (p) await api('POST', `talks/${one}/answer`, { id: p.id, yes: true }); return (await job(one, 'look into it'))?.state === 'done'; }, 'the subagent ends');
  await settled(one);
  const helper = await job(one, 'look into it'), server = await job(one, 'dev server');
  assert.deepEqual([helper.kind, helper.who, helper.result, helper.steps], ['agent', 'Explore', 'what I found', ['ls -la']]);
  assert.deepEqual([server.kind, server.state, server.about, server.canStop], ['command', 'running', loop, true]);
  assert.match((await api('GET', `talks/${one}/jobs/${server.id}/output`)).text, /tick 1\n/);
  assert.ok((await api('GET', 'version')).busy > 0, 'an update or a quit asks first');
  // The end of the subagent begins one more short turn, in which the answer is another.
  await eventually(() => api('POST', `talks/${one}/terminal`, {}).then(() => assert.fail('moved'), (e) => /งานเบื้องหลัง/.test(e.message)), 'the work beside it keeps it here');
  await api('POST', `talks/${one}/jobs/${server.id}/stop`, {});
  await eventually(async () => (await job(one, 'dev server')).state === 'stopped', 'it is stopped');
  await assert.rejects(api('POST', `talks/${one}/jobs/${server.id}/stop`, {}), /จบไปแล้ว/);
  await api('DELETE', `talks/${one}`, {});

  models.brain = (c) => {
    if (sub(c)) return c.after ? { text: 'what I found' } : { call: ['exec_command', { cmd: 'sleep 2; echo found' }] };
    if (c.step === 0) return { call: ['exec_command', { cmd: loop, yield_time_ms: 300 }] };
    if (c.step === 1) return { call: ['multi_agent_v1__spawn_agent', { message: 'SUBJOB please', agent_type: 'default' }] };
    return { text: 'both are under way' };
  };
  const two = (await api('POST', 'talks', { agent: 'codex', folder: repo, text: 'START ALL', mode: 'edit' })).id;
  await settled(two);
  assert.equal((await job(two, 'SUBJOB')).state, 'running'); assert.equal((await job(two, 'tick')).state, 'running');
  assert.equal((await items(two)).find((i) => i.text.includes('tick')).state, 'running', 'its step is not called a failure');
  const found = await eventually(async () => { const j = await job(two, 'SUBJOB'); return j.state === 'done' && j; }, 'the subagent ends');
  assert.deepEqual([found.result, found.steps], ['what I found', ['sleep 2; echo found']]);
  assert.ok(!(await items(two)).some((i) => /what I found|echo found/.test(i.text)), "a subagent's words are not the session's");
  const left = await job(two, 'tick');
  await eventually(async () => /tick 2\n/.test((await api('GET', `talks/${two}/jobs/${left.id}/output`)).text), 'what it prints');
  await api('POST', `talks/${two}/jobs/${left.id}/stop`, {});
  await eventually(async () => (await job(two, 'tick')).state === 'stopped', 'it is stopped');
  await api('DELETE', `talks/${two}`, {});
});

it('sessions in the cloud: Codex runs its turns there and reaches the others, and Claude Code takes messages and answers through this computer', async () => {
  if (process.platform === 'win32') return;
  const dir = mkdtempSync(join(base, 'cloud-')), log = join(dir, 'log'), bin = (name, body) => { const f = join(dir, name); writeFileSync(f, `#!/bin/bash\n${body}`, { mode: 0o755 }); return f; };
  // There is no cloud here. The commands for it are written down, and Codex then does the turn on this computer.
  const codex = bin('codex', `if [[ " $* " == *" --cloud "* ]]; then echo "codex $*" >> ${log}; a=(); skip=; for x in "$@"; do if [ -n "$skip" ]; then skip=; elif [ "$x" = --env ]; then skip=1; elif [ "$x" != --cloud ]; then a+=("$x"); fi; done; exec ${CODEX} "\${a[@]}"; fi\nexec ${CODEX} "$@"`);
  const S = 'session_01HJKLMNOPQRSTUVWXYZ', claude = bin('claude', `if [[ " $* " == *" --cloud "* ]]; then if [ "$1" = -p ]; then echo "claude $*" >> ${log}; x=$(cat); echo "$x" >> ${log}; if [[ "$x" == *LOST* ]]; then echo '{"ok":false,"session_id":"x","error":"This session is archived"}'; exit 1; fi; echo '{"ok":true,"session_id":"x","url":"y"}'; exit; fi; echo "began $*" >> ${log}; printf 'Trust this folder? (y/n) '; read -r y; printf 'Created\\r\\nView: https://claude.ai/code/${S}?from=cli\\r\\nWorking'; sleep 60; fi\nexec ${CLAUDE} "$@"`);
  const own = { INTERLINE_HOME: join(dir, 'home'), INTERLINE_CLAUDE_BIN: claude, INTERLINE_CODEX_BIN: codex }; let [p, at] = await start(own);
  const talk = async (id) => (await api('GET', 'state', null, at)).talks.find((t) => t.id === id), idle = (id) => eventually(async () => { const t = await talk(id); return t.state === 'idle' && t; }, 'idle'), words = async (id) => (await api('GET', `talks/${id}`, null, at)).items, did = () => readFileSync(log, 'utf8');
  const cloud = (id, tool, input = '') => new Promise((ok) => { const c = spawn(BIN, ['cloud', id, tool], { env: { ...env, ...own }, stdio: ['pipe', 'pipe', 'pipe'] }); let out = ''; c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (out += d)); c.on('exit', (code) => ok({ code, out })); c.stdin.end(input); });
  try {
    await api('PUT', 'settings', { ...(await api('GET', 'state', null, at)).settings, skipSuggestions: true }, at);
    const begin = (more) => api('POST', 'talks', { agent: 'codex', folder: repo, text: 'HELLO there', cloud: '', ...more }, at);
    await assert.rejects(begin({ files: ['/x'] }), /./); await assert.rejects(begin({ link: 'nothing' }), /ลิงก์/); await assert.rejects(begin({ agent: 'claude', folder: '' }), /folder/);
    // Codex: a turn there is a turn here, with its steps, and the next one goes on in the same thread.
    models.brain = (c) => (c.after ? { text: 'made it' } : /HELLO/.test(c.prompt) ? { call: ['exec_command', { cmd: 'echo from-there' }] } : { text: 'second answer' });
    const { id } = await begin({ cloud: 'env_1' }); let t = await idle(id); assert.equal(t.error, null); assert.match(t.native, /^[0-9a-f-]{36}$/); assert.match(did(), /codex exec --cloud --json --skip-git-repo-check --env env_1 -\n/);
    let all = await words(id); assert.deepEqual(all.map((i) => i.kind), ['user', 'step', 'text']); assert.match(all[1].text, /echo from-there/); assert.match(all[1].output, /from-there/); assert.equal(all[2].text, 'made it'); assert.equal(all[0].text, 'HELLO there', 'the note is not shown'); assert.match(models.calls[0].prompt, /```interline/);
    await api('POST', `talks/${id}/send`, { text: 'and now' }, at); t = await idle(id); assert.equal((await words(id)).at(-1).text, 'second answer'); assert.match(did(), new RegExp(`codex exec resume --cloud --json --skip-git-repo-check ${t.native} -\n`)); assert.equal(models.calls.at(-1).prompt.split('```interline').length, 1, 'told once');
    await assert.rejects(api('POST', `talks/${id}/terminal`, {}, at), /cloud/);
    // It reaches the others at the end of an answer, and hears what came of it.
    await api('PUT', 'accounts/claude', { billing: 'api' }, at); await api('PUT', 'accounts/claude/bridge', { on: true }, at);
    models.brain = () => ({ text: 'hi from here' }); const here = (await api('POST', 'talks', { agent: 'claude', folder: repo, text: 'LOCAL', mode: 'auto' }, at)).id; await idle(here);
    models.brain = (c) => { const p = c.prompt; return /the result of what you asked for/.test(p) ? { text: `RELAY ${/ask:\n([\s\S]*)/.exec(p)?.[1].slice(0, 400)}` } : /PING/.test(p) && c.cli === 'claude' ? { text: 'PONG' } : { text: `I ask it.\n\n\`\`\`interline\n${JSON.stringify({ tool: 'ask', session: here, task: 'PING' })}\n\`\`\`` }; };
    await api('POST', `talks/${id}/send`, { text: 'ask the other' }, at); await idle(id); all = await words(id); assert.deepEqual(all.slice(-3).map((i) => [i.kind, i.state]), [['text', all.at(-3).state], ['step', 'done'], ['text', all.at(-1).state]]); assert.equal(all.at(-3).text, 'I ask it.'); assert.match(all.at(-1).text, /^RELAY [\s\S]*PONG/);
    // Work on this computer is not to be had that way.
    models.brain = (c) => (/the result of/.test(c.prompt) ? { text: `RELAY ${c.prompt.slice(-300)}` } : { text: `\`\`\`interline\n${JSON.stringify({ tool: 'ask', task: 'rm', access: 'write' })}\n\`\`\`` }); const asks = (await api('GET', 'state', null, at)).asks.length;
    await api('POST', `talks/${id}/send`, { text: 'help' }, at); await idle(id); assert.match((await words(id)).at(-1).text, /only write to a session that is open/); assert.equal((await api('GET', 'state', null, at)).asks.length, asks);
    // One that keeps on asking is stopped after a while.
    models.brain = () => ({ text: '```interline\n{"tool":"sessions"}\n```' }); await api('POST', `talks/${id}/send`, { text: 'on and on' }, at); await idle(id); assert.match((await words(id)).at(-1).text, /8 ครั้ง/);
    // A failure is said, and Stop ends it here.
    let free; models.brain = async () => { await new Promise((ok) => { free = ok; }); return { text: 'late' }; }; await api('POST', `talks/${id}/send`, { text: 'long' }, at); await eventually(() => free, 'at work'); await api('POST', `talks/${id}/stop`, {}, at); t = await idle(id); assert.equal(t.error, null); assert.match((await words(id)).at(-1).text, /หยุดแล้ว/); free();

    // Claude Code: begun in a terminal behind the page, where the person answers what it asks.
    await api('PUT', 'accounts/claude', { billing: 'subscription' }, at); models.brain = () => ({ text: 'ok' });
    const far = (await begin({ agent: 'claude', text: 'BUILD it' })).id, errand = async () => (await api('GET', 'state', null, at)).errands.find((e) => e.talk === far); const e = await eventually(async () => { const x = await errand(); return /Trust/.test(x?.screen ?? '') && x; }, 'it asks');
    assert.equal((await talk(far)).state, 'working'); await api('POST', `errands/${e.id}`, { text: 'y\r' }, at); t = await eventually(async () => { const x = await talk(far); return x.native && x; }, 'it has begun'); assert.equal(t.native, S); assert.equal(t.state, 'idle'); assert.match(did(), /began --cloud BUILD it/); assert.ok(did().includes(`'cloud' '${far}' answer`)); await eventually(async () => (await errand())?.state === 'done', 'the terminal is closed');
    await assert.rejects(begin({ agent: 'claude', text: '', link: `https://claude.ai/code/${S}` }), /มีอยู่ในรายการแล้ว/);
    // A message goes there, and nobody waits for an answer that does not come by itself.
    await api('POST', `talks/${far}/send`, { text: 'MORE words' }, at); t = await idle(far); assert.equal(t.error, null); assert.equal(t.needs, null); assert.match(did(), new RegExp(`claude -p --cloud ${S} --output-format json\nMORE words\n`));
    const c = client('claude', own); await c.send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }); const r = await c.tool('ask', { task: 'STATUS please', folder: repo, session: far }); assert.equal(r.bad, false, r.text); assert.match(r.text, /Delivered to [\s\S]*runs in the cloud/); assert.match(did(), /message from Claude/); const lost = await c.tool('ask', { task: 'LOST too', folder: repo, session: far }); assert.equal(lost.bad, true, lost.text); assert.match(lost.text, /archived/); c.close();
    await api('POST', `talks/${far}/send`, { text: 'LOST words' }, at); t = await idle(far); assert.match(t.error, /archived/); assert.equal(t.needs, 'error');
    // It answers, looks around and writes to others by a command on this computer.
    assert.equal((await cloud(far, 'answer', 'ALL DONE\n')).code, 0); t = await talk(far); assert.equal(t.needs, 'look'); assert.equal(t.cloud.linked, true); assert.equal((await words(far)).at(-1).text, 'ALL DONE');
    assert.ok((await cloud(far, 'sessions')).out.includes(here)); models.brain = () => ({ text: 'heard' }); const sent = await cloud(far, 'ask', JSON.stringify({ session: here, task: 'over to you' })); assert.equal(sent.code, 0, sent.out); assert.match(sent.out, /Delivered to/); await eventually(() => models.calls.some((x) => /over to you/.test(x.prompt) && x.prompt.includes(far)), 'it arrives'); await idle(here);
    const no = await cloud(far, 'ask', JSON.stringify({ task: 'rm' })); assert.notEqual(no.code, 0); assert.match(no.out, /only write to a session that is open/); assert.notEqual((await cloud(id, 'answer', 'x')).code, 0, 'not for one of Codex'); assert.notEqual((await cloud('nope', 'sessions')).code, 0);
    // It is all there after Interline was closed, and gone when the session is taken off.
    await quit(p); [p, at] = await start(own); assert.equal((await words(far)).at(-1).text, 'ALL DONE'); assert.equal((await words(id))[0].text, 'HELLO there'); await api('DELETE', `talks/${far}`, {}, at); assert.ok(!existsSync(join(own.INTERLINE_HOME, 'cloud', `${far}.json`)));
  } finally { await quit(p); }
});

it('a session in the Discord channel writes to one that somebody else shares, once the owner lets it out', async () => {
  const dir = mkdtempSync(join(base, 'far-')), d = await fakeDiscord(dir), local = { INTERLINE_PEERS: 'local' }, his = join(dir, 'claude'), ann = { id: '200', username: 'ann', global_name: 'Ann D' }; mkdirSync(his);
  const env2 = { ...local, ...d.env, XDG_RUNTIME_DIR: dir, INTERLINE_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: his }, [t, tp] = await start({ ...local, INTERLINE_HOME: join(dir, 'other') }), [p, at] = await start(env2);
  const me = (m, x, b) => api(m, x, b, at), tee = (m, x, b) => api(m, x, b, tp), people = async (who) => (await who('GET', 'state')).people, talk = async (who, id) => (await who('GET', 'state')).talks.find((x) => x.id === id), idle = (who, id) => eventually(async () => (await talk(who, id)).state === 'idle', 'idle');
  try {
    for (const [who, name] of [[me, 'Satang'], [tee, 'Tee']]) { await who('PUT', 'accounts/claude', { billing: 'api' }); await who('PUT', 'settings', { ...(await who('GET', 'state')).settings, skipSuggestions: true }); await who('PUT', 'people/me', { on: true, name }); await eventually(async () => (await people(who)).ready, 'the line is open'); }
    await me('POST', 'people/join', { code: (await tee('POST', 'people/invite', {})).code }); await tee('POST', `people/knocks/${(await people(tee)).knocks[0].id}`, { yes: true }); const theirs = await eventually(async () => (await people(me)).people.find((x) => x.online), 'online'), mine = (await people(tee)).people[0].id;
    models.brain = (c) => ({ text: `heard ${c.prompt.includes('PING') ? 'PING' : 'you'}` }); const usual = { see: 'talk', write: true, receive: 'auto', guard: 'own', perHour: 20, until: null };
    const far0 = (await tee('POST', 'talks', { agent: 'claude', folder: repo, text: 'HELLO theirs', mode: 'auto' })).id; await idle(tee, far0); await tee('PUT', `shares/${far0}`, { with: [{ to: `p:${mine}`, rights: usual }] }); await eventually(async () => (await people(me)).people[0].sessions.length, 'shared');
    await me('PUT', 'accounts/claude/bridge', { on: true });
    await me('PUT', 'discord', { token: d.token }); await eventually(async () => (await me('GET', 'state')).discord.ready, 'connected'); await me('PUT', 'discord/channel/20', {});
    const [here, private_] = await Promise.all(['HELLO here', 'HELLO private'].map(async (text) => { const { id } = await me('POST', 'talks', { agent: 'claude', folder: repo, text, mode: 'auto' }); await idle(me, id); return id; })); await me('PUT', `discord/threads/${here}`, {}); const thread = (await me('GET', 'state')).discord.threads[here].split('/').at(-1);
    const agent = client('claude', { ...env2, INTERLINE_TALK: here }), far = `${theirs.id.slice(0, 10)}.${far0}`, ask = (task, session = far) => agent.tool('ask', { task, folder: repo, session }), out = async () => (await people(me)).outbox, card = (re) => eventually(() => d.in(thread).find((m) => re.test(m.content) && m.components?.length), `the card ${re}`), press = (m, act, u = d.owner) => d.press(m, m.components[0].components.find((b) => b.custom_id.endsWith(`:${act}`)).custom_id, u);
    // It finds it, and still not the owner's own that are not in the channel.
    const list = (await agent.tool('sessions', {})).text; assert.ok(list.includes(far) && list.includes('"belongs_to": "Tee"') && !list.includes(private_), list); assert.match((await ask('psst', private_)).text, /only write to sessions that are shown there/);
    // The owner is asked in the thread. Nobody else can say yes there, and a no holds.
    let going = ask('PING one'); let m = await card(/PING one/); assert.match(m.content, /ขอส่งข้อความถึง Tee[\s\S]*Everyone there may read the answer[\s\S]*คำตอบจะอ่านได้/); press(m, 'y', ann); await eventually(() => d.said.some((r) => /เฉพาะ/.test(r.data?.content ?? '')), 'only the owner'); assert.equal((await out()).length, 1); assert.equal((await out())[0].shown, true);
    press(m, 'n'); let r = await going; assert.ok(r.bad); assert.match(r.text, /did not allow/); assert.match(m.content, /ไม่ส่ง/); assert.ok(!models.calls.some((c) => /PING one/.test(c.prompt)));
    going = ask('PING two'); m = await card(/PING two/); press(m, 'y'); r = await going; assert.ok(!r.bad, r.text); assert.match(r.text, /heard PING/); assert.ok(models.calls.some((c) => /PING two/.test(c.prompt) && /Everyone there may read the answer/.test(c.prompt)));
    // Answered on the page, the card says so. A yes for good to one that is not in the channel does not count here, nor the other way round.
    const page = client('claude', { ...env2, INTERLINE_TALK: private_ }); going = page.tool('ask', { task: 'PING page', folder: repo, session: far }); await eventually(async () => (await out()).length, 'asked'); assert.equal((await out())[0].shown, false); await me('POST', `outbox/${(await out())[0].id}`, { yes: true, always: true }); r = await going; assert.ok(!r.bad, r.text); assert.ok(!models.calls.some((c) => /PING page/.test(c.prompt) && /Everyone there/.test(c.prompt)));
    going = ask('PING three'); m = await card(/PING three/); await me('POST', `outbox/${(await out())[0].id}`, { yes: true, always: true }); r = await going; assert.ok(!r.bad, r.text); await eventually(() => /ตอบใน Interline แล้ว/.test(m.content), 'the card is over'); assert.deepEqual((await people(me)).agents.sort(), [theirs.id, `d:${theirs.id}`].sort());
    r = await ask('PING four'); assert.ok(!r.bad, r.text); assert.ok(!d.in(thread).some((x) => /PING four/.test(x.content) && x.components?.length), 'not asked again');
    // Someone in the channel whose words count like the owner's: asked every time all the same.
    d.command(d.owner, 'allow', [{ name: 'who', value: '200' }, { name: 'how', value: 'own' }], '20', 2, { users: { 200: ann } }); await eventually(async () => (await me('GET', 'state')).discord.trusted[0]?.full, 'she may');
    models.brain = (c) => (c.after ? { text: 'used' } : /USE/.test(c.prompt) ? { call: ['mcp__interline__ask', { task: 'PING ann', folder: repo, session: far }] } : { text: 'heard' }); await me('PUT', `talks/${here}/mode`, { mode: 'edit' }); d.write(thread, ann, 'USE it'); m = await card(/PING ann/); press(m, 'n'); await idle(me, here); assert.ok(!models.calls.some((c) => /PING ann/.test(c.prompt) && /message from/.test(c.prompt)));
    await me('PUT', `people/${theirs.id}/agents`, { on: false }); assert.deepEqual((await people(me)).agents, []);
    // The other way: shared with Tee, an agent of his writes to it as to any other.
    models.brain = () => ({ text: 'heard back' }); await me('PUT', `shares/${here}`, { with: [{ to: `p:${theirs.id}`, rights: usual }] }); await eventually(async () => (await people(tee)).people[0].sessions.length, 'he sees it'); const his2 = client('claude', { ...local, INTERLINE_HOME: join(dir, 'other'), INTERLINE_TALK: far0 });
    going = his2.tool('ask', { task: 'BACK to you', folder: repo, session: `${mine.slice(0, 10)}.${here}` }); await eventually(async () => (await people(tee)).outbox.length, 'he is asked'); await tee('POST', `outbox/${(await people(tee)).outbox[0].id}`, { yes: true }); r = await going; assert.ok(!r.bad, r.text); assert.match(r.text, /heard back/);
  } finally { await quit(p).catch(() => {}); await quit(t).catch(() => {}); d.stop(); await api('PUT', 'accounts/claude/bridge', { on: true }); }
});
