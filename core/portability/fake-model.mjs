// A stand-in for the model provider, on this computer only: it speaks just enough of the three wire formats
// the tools use (OpenAI Responses, OpenAI Chat Completions, Anthropic Messages) to let the real tool start,
// send its first request and follow a short script. What the tool sends IS the evidence: the instructions, the
// agents and the tools the model would have received. No account, no key, no credit, no answer from any model.
//
// It listens on 127.0.0.1, on a port the system picks, below a random path; every other path is refused, so
// another program of this computer cannot read or feed it by guessing the port.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { parseJson } from '../fs/json.mjs';

const MAX_BODY = 8 * 1024 * 1024;
const MAX_REQUESTS = 40;

const textOf = (value) => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join('\n');
  if (value && typeof value === 'object') return [value.text, value.content, value.output, value.instructions].map(textOf).filter(Boolean).join('\n');
  return '';
};

// Every tool of a request as { name, namespace, definition }: Codex groups its own and MCP tools in namespaces.
function toolsOf(tools) {
  return (Array.isArray(tools) ? tools : []).flatMap((tool) => {
    if (Array.isArray(tool?.tools)) return tool.tools.map((inner) => ({ name: inner.name, namespace: tool.name, definition: inner }));
    const definition = tool?.function ?? tool;
    return definition?.name || tool?.type ? [{ name: definition.name ?? tool.type, namespace: null, definition }] : [];
  });
}

/** One request of the tool, in one shape whatever the wire format. */
export function readRequest(protocol, body) {
  const messages = body.input ?? body.messages ?? [];
  return {
    protocol,
    model: typeof body.model === 'string' ? body.model : null,
    text: [textOf(body.instructions), textOf(body.system), textOf(messages)].filter(Boolean).join('\n'),
    tools: toolsOf(body.tools),
    // The answers of the calls the script made, by call id.
    results: Object.fromEntries((Array.isArray(messages) ? messages : []).flatMap((item) => {
      if (item?.type === 'function_call_output') return [[item.call_id, textOf(item.output)]];
      if (item?.role === 'tool') return [[item.tool_call_id, textOf(item.content)]];
      return (Array.isArray(item?.content) ? item.content : []).filter((part) => part?.type === 'tool_result').map((part) => [part.tool_use_id, textOf(part.content)]);
    })),
  };
}

function sse(response, events) {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
  for (const [event, data] of events) response.write(`${event ? `event: ${event}\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`);
  response.end();
}

// `answer`: { text } or { call: { id, name, namespace, input } }.
const WIRE = {
  responses(response, answer) {
    const id = `resp_${randomBytes(4).toString('hex')}`;
    const item = answer.call
      ? { type: 'function_call', id: `fc_${answer.call.id}`, call_id: answer.call.id, name: answer.call.name, ...(answer.call.namespace ? { namespace: answer.call.namespace } : {}), arguments: JSON.stringify(answer.call.input), status: 'completed' }
      : { type: 'message', id: `msg_${id}`, status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: answer.text, annotations: [] }] };
    sse(response, [
      ['response.created', { type: 'response.created', response: { id } }],
      ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item }],
      ['response.completed', { type: 'response.completed', response: { id, output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }],
    ]);
  },
  chat(response, answer) {
    const chunk = (choice, extra = {}) => ['', { id: 'chatcmpl-cairn', object: 'chat.completion.chunk', created: 1, model: 'cairn-check', choices: [{ index: 0, ...choice }], ...extra }];
    const delta = answer.call
      ? { role: 'assistant', content: null, tool_calls: [{ index: 0, id: answer.call.id, type: 'function', function: { name: answer.call.name, arguments: JSON.stringify(answer.call.input) } }] }
      : { role: 'assistant', content: answer.text };
    sse(response, [
      chunk({ delta, finish_reason: null }),
      chunk({ delta: {}, finish_reason: answer.call ? 'tool_calls' : 'stop' }, { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }),
      ['', '[DONE]'],
    ]);
  },
  messages(response, answer) {
    const block = answer.call ? { type: 'tool_use', id: answer.call.id, name: answer.call.name, input: {} } : { type: 'text', text: '' };
    const delta = answer.call ? { type: 'input_json_delta', partial_json: JSON.stringify(answer.call.input) } : { type: 'text_delta', text: answer.text };
    sse(response, [
      ['message_start', { type: 'message_start', message: { id: `msg_${randomBytes(4).toString('hex')}`, type: 'message', role: 'assistant', model: 'cairn-check', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: block }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: answer.call ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 1 } }],
      ['message_stop', { type: 'message_stop' }],
    ]);
  },
};

const PROTOCOLS = [[/\/responses$/, 'responses'], [/\/chat\/completions$/, 'chat'], [/\/messages$/, 'messages']];

/**
 * @param {{ answer: (request: object, index: number) => object | Promise<object> }} options `answer` is the script
 * @returns {Promise<{ url: string, requests: object[], close: () => Promise<void> }>}
 */
export async function startFakeModel({ answer }) {
  const secret = `/${randomBytes(18).toString('hex')}`;
  const requests = [];
  const server = createServer((request, response) => {
    const path = (request.url ?? '').split('?')[0];
    const json = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (!path.startsWith(`${secret}/`)) { request.resume(); json(404, { error: { message: 'not found' } }); return; }
    const chunks = [];
    let size = 0;
    request.on('error', () => {});
    request.on('data', (chunk) => { size += chunk.length; if (size > MAX_BODY) request.destroy(); else chunks.push(chunk); });
    request.on('end', async () => {
      const protocol = PROTOCOLS.find(([pattern]) => pattern.test(path))?.[1];
      if (request.method !== 'POST' || !protocol) { json(200, path.endsWith('/count_tokens') ? { input_tokens: 1 } : { object: 'list', data: [], models: [] }); return; }
      let body;
      try { body = parseJson(Buffer.concat(chunks).toString('utf8')); } catch { json(400, { error: { message: 'not JSON' } }); return; }
      if (requests.length >= MAX_REQUESTS) { json(400, { error: { message: 'the check is over' } }); return; }
      const read = readRequest(protocol, body);
      requests.push(read);
      try { WIRE[protocol](response, await answer(read, requests.length - 1)); } catch { if (!response.headersSent) json(500, { error: { message: 'script error' } }); else response.end(); }
    });
  });
  await new Promise((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done); });
  return {
    url: `http://127.0.0.1:${server.address().port}${secret}`,
    requests,
    close: () => new Promise((done) => { server.closeAllConnections?.(); server.close(() => done()); }),
  };
}
