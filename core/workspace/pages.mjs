// Is a request only a web page to open or a web search? A scheduled task (core/schedule/run.mjs) says yes to such
// a request with nobody watching, so this file lists what is known to be harmless and refuses everything else.
import { isIP } from 'node:net';

const ADDRESS_KEY = /^(url|urls|uri|uris|href)$/i;
const SEARCH_KEY = /^(query|queries|q)$/i;
// What a tool may add about how it reads the page. Plain values only: nothing here can hold another request.
const DETAIL_KEY = /^(prompt|description|intention|purpose|reason|title|format|mode|raw|timeout|limit|count|(max|start)[_-]?(length|index|results|chars|tokens)|num[_-]?results|search[_-]?terms)$/i;
const DOMAINS_KEY = /^(allowed|blocked)[_-]?domains$/i;
const LOCAL_NAME = /(^|\.)(localhost|local|internal|lan|home|intranet|corp|home\.arpa)$/;
const CALL_CAP = 1000;
const SAID_CAP = 100;

const isText = (value) => typeof value === 'string' && value.trim() !== '';
const allOf = (value, test) => (Array.isArray(value) ? value.length > 0 && value.every(test) : test(value));

function isPrivateIPv4(host) {
  const [a, b] = host.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19));
}

/**
 * True for an http(s) address outside this computer and its network. Bare IPv6 addresses are refused. A public
 * name that leads to a private address is not seen here: only the tool resolves names.
 */
export function isPublicPage(value) {
  if (!isText(value)) return false;
  let url;
  try { url = new URL(value.trim()); } catch { return false; } // also turns 127.1 or 0x7f000001 into 127.0.0.1
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (isIP(host) === 4) return !isPrivateIPv4(host);
  return host.includes('.') && !host.startsWith('[') && !LOCAL_NAME.test(host);
}

// A search is words. One that is itself an address is held to the same rule as a page.
const isSearch = (value) => isText(value) && (!/^\s*[a-z][a-z0-9+.-]*:\/\//i.test(value) || isPublicPage(value));

/** True when `input` holds a page or a search and nothing that is not known to be harmless; null when it is empty. */
export function isPageInput(input) {
  if (input == null) return null;
  if (typeof input !== 'object' || Array.isArray(input)) return false;
  let page = null;
  for (const [key, value] of Object.entries(input)) {
    if (value == null) continue;
    if (ADDRESS_KEY.test(key)) { if (!allOf(value, isPublicPage)) return false; page = true; }
    else if (SEARCH_KEY.test(key)) { if (!allOf(value, isSearch)) return false; page = true; }
    else if (/^method$/i.test(key)) { if (!/^(get|head)$/i.test(String(value))) return false; }
    else if (DOMAINS_KEY.test(key)) { if (!Array.isArray(value) || !value.every((one) => typeof one === 'string')) return false; }
    else if (!DETAIL_KEY.test(key) || typeof value === 'object') return false;
  }
  return page;
}

/**
 * True when everything an agent said about one call, from its first announcement to the request, is a web page to
 * open or a web search, and nothing else. Any doubt is a no.
 * @param {{ kind?: string, rawInput?: unknown }[]} said oldest first; the last one is the request
 */
export function onlyOpensPages(said) {
  if (!said.length || said.at(-1).kind !== 'fetch') return false;
  if (said.some(({ kind }) => kind != null && kind !== 'fetch')) return false;
  const inputs = said.map(({ rawInput }) => isPageInput(rawInput));
  return !inputs.includes(false) && inputs.includes(true);
}

/** What an agent said about each of its calls, kept within bounds: a very long session must not grow without end. */
export function createCallNotes() {
  const said = new Map(); // tool call id -> [{ kind, rawInput }], the least recently mentioned call first
  return {
    add(call) {
      if (!call?.toolCallId || (call.kind == null && call.rawInput == null)) return;
      const list = said.get(call.toolCallId) ?? [];
      // Past the cap the call counts as unclear for good, so it is never accepted by itself.
      if (list.length < SAID_CAP) list.push({ kind: call.kind, rawInput: call.rawInput });
      else if (list.length === SAID_CAP) list.push({ kind: 'other' });
      said.delete(call.toolCallId);
      said.set(call.toolCallId, list);
      if (said.size > CALL_CAP) said.delete(said.keys().next().value);
    },
    of: (id) => said.get(id) ?? [],
    get size() { return said.size; },
  };
}
