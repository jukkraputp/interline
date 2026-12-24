/** An MCP server that wants a sign-in, and the sign-in itself. Its page says yes at once. */
import http from 'node:http';

export async function fakeOauth() {
  const server = http.createServer((q, r) => {
    let b = '';
    q.on('data', (d) => (b += d));
    q.on('end', () => {
      const own = `http://127.0.0.1:${server.address().port}`, u = new URL(q.url, own);
      const json = (code, o, more = {}) => { r.writeHead(code, { 'content-type': 'application/json', ...more }); r.end(JSON.stringify(o)); };
      if (u.pathname.includes('oauth-protected-resource')) return json(200, { resource: `${own}/mcp`, authorization_servers: [own] });
      if (u.pathname.includes('well-known')) return json(200, { issuer: own, authorization_endpoint: `${own}/authorize`, token_endpoint: `${own}/token`, registration_endpoint: `${own}/register`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] });
      if (u.pathname === '/register') return json(201, { ...JSON.parse(b), client_id: 'c1' });
      if (u.pathname === '/authorize') { r.writeHead(302, { location: `${u.searchParams.get('redirect_uri')}?code=abc&state=${u.searchParams.get('state')}&iss=${encodeURIComponent(own)}` }); return r.end(); }
      if (u.pathname === '/token') return json(200, { access_token: 'tok', token_type: 'Bearer', expires_in: 3600, refresh_token: 'r' });
      if (q.headers.authorization !== 'Bearer tok') return json(401, { error: 'invalid_token' }, { 'www-authenticate': `Bearer resource_metadata="${own}/.well-known/oauth-protected-resource/mcp"` });
      if (q.method !== 'POST') { r.writeHead(405); return r.end(); }
      const m = JSON.parse(b);
      if (m.id === undefined) { r.writeHead(202); return r.end(); }
      json(200, { jsonrpc: '2.0', id: m.id, result: m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 's', version: '1' } } : m.method === 'tools/list' ? { tools: [{ name: 'ring', inputSchema: { type: 'object' } }] } : {} });
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, close: () => { server.closeAllConnections(); server.close(); } };
}
