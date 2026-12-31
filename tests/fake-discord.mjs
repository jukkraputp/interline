/**
 * Stands in for Discord: its REST API and its gateway, as far as the bot uses them, over TLS as the real one is.
 * Not on a Mac: there only the keychain says whom to trust, and a test has no business in that.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { join } from 'node:path';

export async function fakeDiscord(dir) {
  const made = process.platform !== 'darwin' && spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-addext', 'basicConstraints=critical,CA:FALSE', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' }).status === 0;
  const me = { token: 'tok.en-1', owner: { id: '100', username: 'satang', global_name: 'Satang' }, messages: [], threads: [], said: [], past: {}, read: [], edits: 0, hellos: [], refuse: null, close: null };
  let n = 1000, socks = new Set(), seq = 0;
  const id = () => String(++n), tell = (t, d) => { for (const s of socks) s.send({ op: 0, t, s: ++seq, d }); };
  const channels = [{ id: '20', name: 'dev', type: 0 }, { id: '21', name: 'voice', type: 2 }];
  const answer = async (q, body) => {
    const [, path] = /^\/api\/v10(\/.*)$/.exec(q.url) ?? [], is = (m, re) => (q.method === m ? re.exec(path) : null); let m;
    if (path?.startsWith('/files/')) return [200, 'hello from a file'];
    const open = /^\/(interactions|webhooks)\//.test(path ?? '');
    if (!open && q.headers.authorization !== `Bot ${me.token}`) return [401, { message: '401: Unauthorized', code: 0 }];
    if (is('GET', /^\/applications\/@me$/)) return [200, { id: '9', name: 'Line Bot', owner: me.owner }];
    if (is('GET', /^\/gateway\/bot$/)) return [200, { url: `${made ? 'wss' : 'ws'}://localhost:${server.address().port}` }];
    if (is('PUT', /^\/applications\/9\/guilds\/10\/commands$/)) { me.commands = body; return [200, body]; }
    if ((m = is('POST', /^\/channels\/(\d+)\/threads$/))) { const t = { id: id(), name: body.name, parent: m[1] }; me.threads.push(t); return [201, t]; }
    if ((m = is('PATCH', /^\/channels\/(\d+)$/))) { const t = me.threads.find((x) => x.id === m[1]); Object.assign(t, body); return [200, t]; }
    if ((m = is('GET', /^\/channels\/(\d+)\/messages\?limit=(\d+)$/))) { me.read.push([m[1], +m[2]]); return me.deaf ? [403, { code: 50013, message: 'Missing Permissions' }] : [200, (me.past[m[1]] ?? []).slice(0, +m[2])]; }
    if ((m = is('POST', /^\/channels\/(\d+)\/messages$/))) {
      if (me.refuse) return me.refuse;
      if (me.slow) { me.slow = false; return [429, { retry_after: 0.1, message: 'You are being rate limited.' }]; }
      if ([...body.content].length > 2000 || !body.content.trim()) return [400, { code: 50035, message: 'Invalid Form Body' }];
      if (m[1] !== '20' && !me.threads.some((t) => t.id === m[1])) return [404, { code: 10003, message: 'Unknown Channel' }];
      const x = { ...body, id: id(), channel: m[1] }; me.messages.push(x); tell('MESSAGE_CREATE', { ...x, channel_id: m[1], type: 0, author: { id: '9', bot: true } }); return [200, x];
    }
    if ((m = is('PATCH', /^\/channels\/(\d+)\/messages\/(\d+)$/))) { me.edits += 1; Object.assign(me.messages.find((x) => x.id === m[2]), body); return [200, {}]; }
    if ((m = is('POST', /^\/interactions\/(\d+)\/tk\/callback$/))) { me.said.push({ to: m[1], ...body }); if (body.type === 7) Object.assign(me.messages.find((x) => x.id === me.pressed), body.data); return [204, null]; }
    if (is('PATCH', /^\/webhooks\/9\/tk\/messages\/@original$/)) { me.said.push({ after: true, ...body }); return [200, {}]; }
    return [404, { code: 0, message: `no ${q.method} ${path}` }];
  };
  const on = (q, r) => { let b = ''; q.on('data', (d) => (b += d)); q.on('end', async () => { const [s, v] = await answer(q, b ? JSON.parse(b) : null); r.writeHead(s, { 'content-type': 'application/json' }); r.end(v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v)); }); };
  const server = made ? https.createServer({ key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) }, on) : http.createServer(on);
  server.on('upgrade', (q, s) => {
    s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash('sha1').update(`${q.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`);
    const frame = (op, b) => s.write(Buffer.concat([Buffer.from([0x80 | op, ...(b.length < 126 ? [b.length] : [126, b.length >> 8, b.length & 255])]), b]));
    const one = { send: (v) => frame(1, Buffer.from(JSON.stringify(v))), end: (code) => { frame(8, Buffer.from([code >> 8, code & 255])); s.end(); }, cut: () => s.destroy() };
    s.on('error', () => {}); s.on('close', () => socks.delete(one)); let got = Buffer.alloc(0);
    s.on('data', (d) => {
      got = Buffer.concat([got, d]);
      for (;;) {
        if (got.length < 6) return; const l = got[1] & 127, at = l === 126 ? 4 : 2, size = l === 126 ? got.readUInt16BE(2) : l; if (got.length < at + 4 + size) return;
        const mask = got.subarray(at, at + 4), t = Buffer.from(got.subarray(at + 4, at + 4 + size).map((x, i) => x ^ mask[i % 4])), op = got[0] & 15; got = got.subarray(at + 4 + size); if (op !== 1) continue;
        const v = JSON.parse(t.toString()); if (v.op === 1) { me.beats = (me.beats ?? 0) + 1; one.send({ op: 11 }); }
        if (v.op === 2 || v.op === 6) {
          me.hellos.push(v); if (me.close) { one.end(me.close); return; } socks.add(one);
          if (v.op === 6) { one.send({ op: 0, t: 'RESUMED', s: ++seq, d: {} }); return; }
          one.send({ op: 0, t: 'READY', s: ++seq, d: { session_id: 'sess', resume_gateway_url: `${made ? 'wss' : 'ws'}://localhost:${server.address().port}`, user: { id: '9' } } });
          one.send({ op: 0, t: 'GUILD_CREATE', s: ++seq, d: { id: '10', name: 'Team', channels, roles: [{ id: '10', name: '@everyone' }, { id: '30', name: 'Devs' }, { id: '31', name: 'Line Bot', managed: true }] } });
        }
      }
    });
    one.send({ op: 10, d: { heartbeat_interval: 400 } });
  });
  await new Promise((ok) => server.listen(0, 'localhost', ok));
  const url = `${made ? 'https' : 'http'}://localhost:${server.address().port}/api/v10`, user = (u) => ({ id: u.id, username: u.username, global_name: u.global_name ?? null });
  return Object.assign(me, {
    url, env: { INTERLINE_DISCORD: url, ...(made ? { SSL_CERT_FILE: join(dir, 'cert.pem') } : {}) },
    in: (thread) => me.messages.filter((x) => x.channel === thread),
    write: (thread, u, content, attachments = [], roles = []) => tell('MESSAGE_CREATE', { id: id(), channel_id: thread, guild_id: '10', type: 0, content, attachments, author: user(u), member: { nick: null, roles } }),
    press: (msg, custom_id, u, values) => { me.pressed = msg.id; const x = id(); tell('INTERACTION_CREATE', { id: x, token: 'tk', type: 3, guild_id: '10', channel_id: msg.channel, member: { user: user(u) }, data: { custom_id, values } }); return x; },
    command: (u, name, options = [], channel_id = '20', type = 2, resolved = undefined, roles = [], channel = { type: 0 }) => { const x = id(); tell('INTERACTION_CREATE', { id: x, token: 'tk', type, guild_id: '10', channel_id, channel: { id: channel_id, ...channel }, member: { user: user(u), roles }, data: { name: 'interline', resolved, options: [{ name, type: 1, options }] } }); return x; },
    drop: () => { for (const s of socks) s.cut(); }, stop: () => { for (const s of socks) s.cut(); server.closeAllConnections(); server.close(); },
  });
}
