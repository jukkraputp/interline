// Stands in for `codex app-server proxy` with a signed-in Codex behind it: WebSocket over stdio,
// which is what the real one speaks (checked against codex 0.180.0).
import { createHash } from 'node:crypto';
let buf = Buffer.alloc(0), up = false;
const send = (o) => {
  const d = Buffer.from(JSON.stringify(o)), h = d.length < 126 ? Buffer.from([0x81, d.length]) : Buffer.from([0x81, 126, d.length >> 8, d.length & 255]);
  process.stdout.write(Buffer.concat([h, d]));
};
process.stdin.on('data', (d) => {
  buf = Buffer.concat([buf, d]);
  if (!up) {
    const end = buf.indexOf('\r\n\r\n'); if (end < 0) return;
    const key = /sec-websocket-key: (\S+)/i.exec(buf.toString('latin1', 0, end))?.[1]; if (!key) process.exit(1);
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    process.stdout.write(`HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: websocket\r\nsec-websocket-accept: ${accept}\r\n\r\n`);
    up = true; buf = buf.subarray(end + 4);
  }
  while (buf.length >= 6) {
    let n = buf[1] & 127, at = 2; if (n === 126) { n = buf.readUInt16BE(2); at = 4; }
    if (!(buf[1] & 128)) process.exit(1); // a client has to mask
    if (buf.length < at + 4 + n) return;
    const mask = buf.subarray(at, at + 4), m = JSON.parse(Buffer.from(buf.subarray(at + 4, at + 4 + n).map((b, i) => b ^ mask[i % 4])).toString());
    buf = buf.subarray(at + 4 + n);
    if (m.method === 'initialize') send({ id: m.id, result: { userAgent: 'x' } });
    if (m.method === 'remoteControl/status/read') {
      send({ method: 'remoteControl/status/changed', params: { status: 'connected' } });
      send({ id: m.id, result: { status: 'connected', serverName: process.argv[2] ?? 'my-mac', environmentId: 'e' } });
    }
  }
});
process.stdin.on('end', () => process.exit());
