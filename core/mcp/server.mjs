import { createRequire } from 'node:module';

import { watchBrainVault } from '../brain/retrieval.mjs';
import { brainTools, callBrainTool, redactOutput } from './tools.mjs';
import { parseJson } from '../fs/json.mjs';
import { RECIPE_TOOL, callRecipeTool, recipeTool } from '../recipes/mcp.mjs';

const SUPPORTED_PROTOCOLS = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);
const WRITE_TOOLS = new Set(['brain_new', 'brain_capture', 'brain_append', 'brain_link', 'brain_log', 'brain_handoff_write']);
const require = createRequire(import.meta.url);
const serverPackage = require('../../package.json');

function response(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function error(id, code, message, data) {
  const value = { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
  if (data !== undefined) value.error.data = data;
  return value;
}

function writeMessage(stream, message) {
  stream.write(`${JSON.stringify(message)}\n`);
}

function toolResult(value) {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
    structuredContent: Array.isArray(value) ? { results: value } : value,
    isError: false,
  };
}

function toolError(name, cause) {
  const secretRefusal = /^Refused:/.test(cause?.message ?? '');
  if (WRITE_TOOLS.has(name)) {
    return {
      content: [{
        type: 'text',
        // The real reason (duplicate, exists, schema, no write access, zone, ceiling) so the agent can fix its
        // call; absolute paths and tokens are scrubbed. Only a secret-guard refusal stays generic: its message
        // could quote the secret.
        text: secretRefusal ? 'Write refused by the secret guard.' : `Write failed: ${safeMessage(cause)}`,
      }],
      isError: true,
    };
  }
  return {
    content: [{
      type: 'text',
      text: secretRefusal ? 'Write refused by the secret guard.' : `Tool failed: ${safeMessage(cause)}`,
    }],
    isError: true,
  };
}

export function safeMessage(cause) {
  const message = String(cause?.message ?? 'Unknown error');
  return message
    .replace(/gh[po]_[A-Za-z0-9_]+/g, '[redacted]')
    // Absolute paths (Windows drive, UNC, or POSIX) never leave the server: a brain id or note name
    // is useful to the model, a filesystem layout on the user's machine is not.
    // A POSIX path starts the word (`/home/me/x`), so a vault-relative note path (`Knowledge/a.md`) stays.
    .replace(/(?:[A-Za-z]:[\\/]|\\\\|(?<![\w.@~-])\/)[^\s'"]+/g, '[path]')
    .slice(0, 300);
}

async function handleRequest(request, findVault) {
  if (!request || typeof request !== 'object' || Array.isArray(request)
    || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    return error(request?.id, -32600, 'Invalid Request');
  }
  const { id, method, params = {} } = request;
  if (method === 'notifications/initialized' || method.startsWith('notifications/')) return null;
  if (method === 'initialize') {
    const requested = params?.protocolVersion;
    return response(id, {
      protocolVersion: SUPPORTED_PROTOCOLS.has(requested) ? requested : '2024-11-05',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'cairn-brain', version: serverPackage.version },
    });
  }
  if (method === 'ping') return response(id, {});
  if (method === 'tools/list') return response(id, { tools: [...(findVault() ? brainTools : []), recipeTool()].filter(Boolean) });
  if (method === 'tools/call') {
    const name = params?.name;
    if (name === RECIPE_TOOL && recipeTool()) {
      try { return response(id, toolResult(redactOutput(callRecipeTool(params?.arguments ?? {})))); } catch (cause) { return response(id, toolError(name, cause)); }
    }
    if (typeof name !== 'string' || !brainTools.some((candidate) => candidate.name === name)) {
      return response(id, {
        content: [{ type: 'text', text: 'Unknown tool.' }], isError: true,
      });
    }
    const vault = findVault();
    if (!vault) return response(id, { content: [{ type: 'text', text: NO_BRAIN }], isError: true });
    try {
      return response(id, toolResult(await callBrainTool(vault, name, params?.arguments)));
    } catch (cause) {
      return response(id, toolError(name, cause));
    }
  }
  return error(id, -32601, 'Method not found');
}

const NO_BRAIN = 'No brain is connected to Cairn yet. The person can connect one on the Setup screen of Cairn, or with `cairn setup`.';

/**
 * `findVault`: called while no brain is known. A server that left because there was none yet would be remembered
 * as broken: Claude Code then skips it for about 15 minutes, also after the brain is connected. So it stays,
 * offers no brain tool, and finds the brain once there is one.
 */
export async function serveMcp({ vault = null, findVault = null, input = process.stdin, output = process.stdout } = {}) {
  if (!vault && !findVault) throw new Error('A vault is required.');
  let buffer = Buffer.alloc(0);
  let processing = Promise.resolve();

  const submit = async (text) => {
    let request;
    try {
      request = parseJson(text);
    } catch {
      writeMessage(output, error(null, -32700, 'Parse error'));
      return;
    }
    const result = await handleRequest(request, current);
    if (result) writeMessage(output, result);
  };

  const queue = (text) => {
    if (!text.trim()) return;
    processing = processing.then(() => submit(text));
  };

  const drain = (flush = false) => {
    while (true) {
      const headerEnd = buffer.indexOf('\r\n\r\n');
      const alternateHeaderEnd = headerEnd < 0 ? buffer.indexOf('\n\n') : -1;
      const separator = headerEnd >= 0 ? headerEnd : alternateHeaderEnd;
      const separatorLength = headerEnd >= 0 ? 4 : 2;
      if (buffer.length > 0 && buffer.toString('ascii', 0, 20).match(/^content-length:/i)) {
        if (separator < 0) break;
        const headers = buffer.subarray(0, separator).toString('utf8');
        const match = headers.match(/^content-length:\s*(\d+)\s*$/im);
        if (!match) {
          buffer = buffer.subarray(separator + separatorLength);
          writeMessage(output, error(null, -32700, 'Parse error'));
          continue;
        }
        const length = Number(match[1]);
        const bodyStart = separator + separatorLength;
        if (buffer.length < bodyStart + length) break;
        const body = buffer.subarray(bodyStart, bodyStart + length).toString('utf8');
        buffer = buffer.subarray(bodyStart + length);
        queue(body);
        continue;
      }
      const newline = buffer.indexOf('\n');
      if (newline < 0) break;
      let line = buffer.subarray(0, newline).toString('utf8');
      buffer = buffer.subarray(newline + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      queue(line);
    }
    if (flush && buffer.length) {
      queue(buffer.toString('utf8'));
      buffer = Buffer.alloc(0);
    }
  };

  // A long-lived server watches the vault, so each search refreshes only the notes that changed.
  let watcher = null;
  const current = () => {
    vault ??= findVault();
    if (vault) watcher ??= watchBrainVault(vault);
    return vault;
  };
  current();
  try {
    input.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, Buffer.from(chunk)]);
      drain();
    });
    await new Promise((resolve) => input.on('end', resolve));
    drain(true);
    await processing;
  } finally {
    watcher?.close();
  }
}
