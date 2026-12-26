/** Stands in for the Anthropic and OpenAI APIs, so the real CLIs can be driven without an account.
 *  `brain` decides every reply: { text }, { text, call } for Claude, { json } for a structured answer, or { call: [name, input] }.
 *  { signedOut: true } turns the login away, and `token` in the call says which one it was.
 *  { sealed } adds Codex reasoning that is encrypted, and { refused } is an error of the API.
 *  { used } is how many tokens the conversation takes up by now.
 *  { full: seconds } says that the plan's quota is used up until then. */
import http from 'node:http';

export async function fakeModels() {
  const calls = [], me = { calls, brain: () => ({ text: 'ok' }), /** What a session is to be called. Asked for beside the work, so these are counted apart. */ name: () => '', named: 0 };
  let n = 0;
  const server = http.createServer((q, r) => {
    let b = '';
    q.on('data', (d) => (b += d));
    q.on('end', async () => {
      let j = {};
      try { j = JSON.parse(b); } catch {}
      const id = ++n;
      const sse = (list) => { r.writeHead(200, { 'content-type': 'text/event-stream' }); for (const d of list) r.write(`event: ${d.type}\ndata: ${JSON.stringify(d)}\n\n`); r.end(); };
      if (q.url === '/v1/models') { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ object: 'list', data: ['qwen3-coder', 'gpt-oss:20b', 'nomic-embed-text'].map((id) => ({ id, object: 'model' })) })); }
      if (q.url.startsWith('/v1/messages') && !q.url.includes('count_tokens')) {
        const users = j.messages.filter((m) => m.role === 'user');
        const parts = [users.at(-1).content].flatMap((c) => (typeof c === 'string' ? [{ type: 'text', text: c }] : c)).filter((c) => c.type !== 'text' || !c.text.startsWith('<system-reminder>'));
        const results = parts.filter((c) => c.type === 'tool_result');
        const said = parts.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
        const c = {
          cli: 'claude', model: j.model, step: b.split('"type":"tool_use"').length - 1, body: b, helper: b.includes('You are helping another coding agent'), after: results.length > 0 && !said, prompt: said, turns: users.length, system: JSON.stringify(j.system ?? '') + JSON.stringify(j.messages.filter((m) => m.role === 'system')),
          result: results.map((x) => (typeof x.content === 'string' ? x.content : (x.content ?? []).map((y) => y.text).join('\n'))).join('\n'), tools: (j.tools ?? []).map((t) => t.name), cwd: /Primary working directory: ([^\\\n"]+)/.exec(b)?.[1],
        };
        c.token = (q.headers.authorization ?? '').slice(7);
        const naming = c.system.includes('You are naming a coding session');
        if (naming) me.named += 1; else calls.push(c);
        const a = naming ? { text: JSON.stringify({ title: me.name(c) }) } : await me.brain(c, id);
        if (a.signedOut) { r.writeHead(401, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'token no longer valid' } })); }
        if (a.full) { const at = String(a.full); r.writeHead(429, { 'content-type': 'application/json', 'anthropic-ratelimit-unified-status': 'rejected', 'anthropic-ratelimit-unified-reset': at, 'anthropic-ratelimit-unified-representative-claim': 'five_hour', 'anthropic-ratelimit-unified-5h-utilization': '1.0', 'anthropic-ratelimit-unified-5h-reset': at, 'anthropic-ratelimit-unified-5h-status': 'rejected' }); return r.end('{"type":"error","error":{"type":"rate_limit_error","message":"No more"}}'); }
        const block = a.call ? { type: 'tool_use', id: `toolu_${id}`, name: a.call[0], input: a.call[1] } : a.json ? { type: 'tool_use', id: `toolu_${id}`, name: 'StructuredOutput', input: a.json } : { type: 'text', text: a.text };
        const text = block.type === 'text';
        const lead = a.call && a.text ? [{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: a.text } }, { type: 'content_block_stop', index: 0 }] : [], at = lead.length ? 1 : 0;
        return sse([
          { type: 'message_start', message: { id: `msg_${id}`, type: 'message', role: 'assistant', model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: a.used ?? 10, output_tokens: 1 } } },
          ...lead,
          { type: 'content_block_start', index: at, content_block: text ? { type: 'text', text: '' } : { ...block, input: {} } },
          { type: 'content_block_delta', index: at, delta: text ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } },
          { type: 'content_block_stop', index: at }, { type: 'message_delta', delta: { stop_reason: text ? 'end_turn' : 'tool_use', stop_sequence: null }, usage: { output_tokens: 20 } }, { type: 'message_stop' },
        ]);
      }
      if (q.url.startsWith('/v1/responses')) {
        const last = j.input.at(-1), after = !!last?.type?.endsWith('_output');
        const users = j.input.filter((i) => i.role === 'user').map((i) => i.content.map((c) => c.text ?? '').join('')).filter((t) => !t.startsWith('<environment_context>'));
        const c = {
          cli: 'codex', model: j.model, step: b.split('"type":"function_call"').length - 1, body: b, helper: b.includes('You are helping another coding agent'), after, prompt: users.at(-1), turns: users.length, system: JSON.stringify(j.input.filter((i) => i.role === 'developer')) + (j.instructions ?? ''),
          result: after ? (typeof last.output === 'string' ? last.output : last.output.map((o) => o.text).join('\n')) : '', tools: (j.tools ?? []).map((t) => t.name ?? t.type),
        };
        c.token = (q.headers.authorization ?? '').slice(7);
        const naming = (c.prompt ?? '').startsWith('Name this conversation');
        if (naming) me.named += 1; else calls.push(c);
        const a = naming ? { text: me.name(c) } : await me.brain(c, id);
        if (a.signedOut) { r.writeHead(401, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'token no longer valid' } })); }
        if (a.full) { r.writeHead(429, { 'content-type': 'application/json', 'x-codex-primary-used-percent': '100', 'x-codex-primary-window-minutes': '300', 'x-codex-primary-reset-at': String(a.full) }); return r.end(JSON.stringify({ error: { type: 'usage_limit_reached', message: 'No more', plan_type: 'plus', resets_at: a.full } })); }
        const item = a.call ? { type: 'function_call', id: `fc_${id}`, call_id: `call_${id}`, name: a.call[0].split('__').pop(), ...(a.call[0].includes('__') ? { namespace: a.call[0].split('__').slice(0, -1).join('__') } : {}), arguments: JSON.stringify(a.call[1]) }
          : { type: 'message', id: `msg_${id}`, role: 'assistant', content: [{ type: 'output_text', text: a.json ? JSON.stringify(a.json) : a.text }] };
        if (a.refused) { r.writeHead(400, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ error: a.refused })); }
        return sse([{ type: 'response.created', response: { id: `resp_${id}` } }, ...(a.sealed ? [{ type: 'response.output_item.done', output_index: 0, item: { type: 'reasoning', id: `rs_${id}`, summary: [], encrypted_content: a.sealed } }] : []), { type: 'response.output_item.done', output_index: a.sealed ? 1 : 0, item },
          { type: 'response.completed', response: { id: `resp_${id}`, usage: { input_tokens: a.used ?? 11, input_tokens_details: { cached_tokens: 0 }, output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: (a.used ?? 11) + 5 } } }]);
      }
      // Signed in with ChatGPT, Codex also asks after the plan and its apps. There is nothing to say about those.
      if (q.url.includes('/backend-api/')) { r.writeHead(200, { 'content-type': 'application/json' }); return r.end('{}'); }
      r.writeHead(200, { 'content-type': 'application/json' });
      r.end('{"input_tokens":1,"data":[],"models":[]}');
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return Object.assign(me, { url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } });
}
