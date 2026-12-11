import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const template = fileURLToPath(new URL('../vault-template', import.meta.url));
const MCP_TOOLS = ['brain_context', 'brain_search', 'brain_ask', 'brain_get', 'brain_new', 'brain_append', 'brain_link', 'brain_log'];

// A bare `brain <command>` runs whatever `brain` is first on PATH, which can be the
// legacy brain-cli. Agent-facing text says MCP tool names or `cairn brain <command>`.
// The plan's pattern (a code span starting with a brain command) ...
const LEGACY_CODE_SPAN = /`brain (search|get|new|append|link|lint|context)/;
// ... and any bare `brain <command>` in prose or code, including legacy-only commands.
const BARE_BRAIN = /(?<!cairn )(?<![\w-])brain (search|get|new|append|link|lint|context|set|log|index|eval|info|ingest|jira|daily|doctor|changes|curated|sync|init|list|recent|status|open|repos|graph|migrate|export|import)\b/;

const textFiles = (directory) => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
  const path = join(directory, entry.name);
  if (entry.isDirectory()) return textFiles(path);
  return /\.(md|json)$/.test(entry.name) ? [path] : [];
});

test('contract: the vault template never tells agents to run a bare legacy brain command', () => {
  const files = textFiles(template);
  assert.ok(files.length > 10, 'the scan covers the template files');
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, LEGACY_CODE_SPAN, relative(template, file));
    assert.doesNotMatch(text, BARE_BRAIN, relative(template, file));
  }
  // The guard itself: it flags bare commands and accepts the Cairn forms.
  for (const bad of ['run `brain search x`', 'then brain ingest done', 'use brain doctor']) assert.match(bad, BARE_BRAIN, bad);
  for (const good of ['`cairn brain search x`', 'MCP `brain_search`', 'the brain tools', 'second-brain search']) assert.doesNotMatch(good, BARE_BRAIN, good);
});

test('contract: the template AGENTS.md names the Cairn brain access and the recall-on-failure rule, ASCII only', () => {
  const text = readFileSync(join(template, 'AGENTS.md'), 'utf8');
  const access = text.split(/\n\s*\n/).find((paragraph) => paragraph.startsWith('Access:'));
  assert.ok(access, 'an Access paragraph');
  for (const tool of MCP_TOOLS) assert.ok(access.includes(`\`${tool}\``), tool);
  assert.ok(access.includes('`cairn brain <command>`'));
  assert.match(text, /^When a tool, sign-in or MCP server fails, search the brain for the symptom first\.$/m);
  assert.doesNotMatch(text, /[^\x00-\x7f]/, 'no non-ASCII characters (mojibake risk on copy)');
});
