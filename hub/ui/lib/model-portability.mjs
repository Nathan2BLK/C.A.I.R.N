// View model of Control › Portability: what `cairn portability --json` says, ready to draw. Pure functions
// (test/hub-portability.test.mjs). The words are those of the command, so both answers read the same.
import { plural } from './format.mjs';

export const LEVEL_WORDS = {
  applied: { word: 'Yes', tone: 'ok', text: 'The tool applies it. The model cannot do otherwise.' },
  asked: { word: 'Asked', tone: 'neutral', text: 'Written in the instructions only: the tool would let the model do otherwise.' },
  missing: { word: 'No', tone: 'neutral', text: 'This tool has no such thing, or Cairn does not install it there yet.' },
};
const LEVEL_ORDER = ['missing', 'asked'];
export const CHECK_COMMAND = 'cairn portability check';

const day = (at) => String(at || '').slice(0, 10);
const inWords = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

// How much the answers for one tool are worth: seen in a real run, or read in its documentation.
function checkOf(tool) {
  const { state, version, at, installedVersion, reason } = tool.check;
  const command = `${CHECK_COMMAND} ${tool.id}`;
  const seen = `Seen in the real program, version ${version || 'unknown'}, on ${day(at)}.`;
  if (state === 'impossible') return { short: 'documentation', word: 'From its documentation', tone: 'neutral', text: `${reason} Read on ${tool.documentedOn}.`, command: null };
  if (state === 'never') return { short: 'documentation', word: 'Never checked here', tone: 'neutral', text: `These are its documentation's answers, read on ${tool.documentedOn}. Check the real program:`, command };
  if (state === 'changed') return { short: 'changed since', word: 'Changed since its check', tone: 'attention', text: `${seen} The program changed since${installedVersion && installedVersion !== version ? ` (now ${installedVersion})` : ''}. Check it again:`, command };
  return { short: 'checked', word: 'Checked', tone: 'ok', text: seen, command: null };
}

function signalOf(tools) {
  for (const tool of tools) {
    if (tool.broken.length) return { tone: 'error', text: `${tool.title} no longer applies ${tool.broken.length === 1 ? 'a promise' : `${tool.broken.length} promises`} of your team: ${tool.broken[0].title.toLowerCase()}` };
  }
  const blind = tools.find((tool) => tool.installed && tool.warnings.length);
  if (blind) return { tone: 'warn', text: `A setting may hide your team from ${blind.title}` };
  const changed = tools.filter((tool) => tool.check.tone === 'attention').map((tool) => tool.title);
  if (changed.length) return { tone: 'attention', text: `${inWords(changed)} changed since the last check: see if your team still holds there` };
  return null;
}

/**
 * @param {{ tools: Array }} report `cairn.portability/1`
 * @returns {{ tools, absent, rows, checked, headline, detail, tone, signal }} `tools` are those of this computer;
 *   `rows` is one line per promise with a cell per tool, in the same order.
 */
export function portabilityModel(report) {
  const all = (report && report.tools) || [];
  const tools = all.filter((tool) => tool.present).map((tool) => ({
    id: tool.id, title: tool.title, start: tool.start, installed: tool.installed !== false, warnings: tool.warnings, counts: tool.counts,
    check: checkOf(tool),
    broken: tool.promises.filter((item) => item.broken),
    gaps: tool.promises.filter((item) => item.level !== 'applied')
      .sort((a, b) => Number(!!b.broken) - Number(!!a.broken) || LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level))
      .map((item) => ({ id: item.id, title: item.title, note: item.note, broken: !!item.broken, ...LEVEL_WORDS[item.level] })),
    promises: tool.promises,
  }));
  const rows = tools.length ? tools[0].promises.map(({ id, title }) => ({
    id, title,
    cells: tools.map((tool) => {
      const item = tool.promises.find((entry) => entry.id === id);
      const { word, tone } = LEVEL_WORDS[item.level];
      return { tool: tool.id, word: item.broken ? 'Broken' : word, tone: item.broken ? 'error' : item.basis === 'seen' ? tone : 'neutral', level: item.level, seen: item.basis === 'seen', note: item.note };
    }),
  })) : [];
  const ready = tools.filter((tool) => tool.installed);
  const checked = tools.filter((tool) => tool.check.tone === 'ok').length;
  const signal = signalOf(tools);
  return {
    tools, rows, checked, signal,
    absent: all.filter((tool) => !tool.present && !tool.ignored).map((tool) => tool.title),
    leftAlone: all.filter((tool) => tool.ignored).map((tool) => tool.title),
    ready: ready.length,
    tone: signal ? signal.tone : 'ok',
    headline: !tools.length ? 'No AI tool found on this computer' : ready.length === tools.length ? `Your team is in ${tools.length === 1 ? tools[0].title : `all ${tools.length} tools`}` : `Your team is in ${ready.length} of ${plural(tools.length, 'tool')}`,
    detail: !tools.length ? 'Install one, then set it up from Setup.' : signal ? `${signal.text}.` : checked ? `${checked === tools.length ? 'Each one was' : `${plural(checked, 'tool')} ${checked === 1 ? 'was' : 'were'}`} started for real and looked at.` : 'What each tool applies comes from its documentation until you check it.',
  };
}
