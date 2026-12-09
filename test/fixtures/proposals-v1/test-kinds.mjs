// Tiny internal kinds used only by the proposal tests: they prove the registry, both write roots
// and the guardrails end to end without adding a real kind. Not shipped, not registered by Cairn.
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileChange, keyChange } from '../../../core/proposals/descriptor.mjs';
import { registerKind, unregisterKind } from '../../../core/proposals/kinds/index.mjs';

const only = (proposal, ctx) => {
  if (proposal.files.length !== 1) ctx.refuse(`${proposal.kind} carries exactly one file`);
  return proposal.files[0];
};

// Personal root, JSON artifact: one file per proposal, data.d/<id>.json.
export const jsonKind = {
  kind: 'test-json',
  title: 'Test JSON artifact',
  writeRoot: 'personal',
  draft: ({ content }) => [{ path: 'data.d/{id}.json', content }],
  validate(proposal, ctx) {
    ctx.checkFiles(proposal);
    const file = only(proposal, ctx);
    if (file.path !== `data.d/${proposal.id}.json`) ctx.refuse(`${file.path} is not data.d/${proposal.id}.json`);
    try {
      JSON.parse(file.content);
    } catch {
      ctx.refuse('the artifact is not valid JSON');
    }
    return { layer: 'personal', file: file.path };
  },
  preview(proposal, ctx) {
    const file = only(proposal, ctx);
    return {
      summary: 'Add a JSON artifact',
      changes: [fileChange('create-file', file.path, file.content, `Create ${file.path}`)],
      undo: `Revert deletes ${file.path} if it is unchanged.`,
      alwaysLoadedDelta: proposal.files[0].content.includes('"loud"') ? { copilot: 5 } : null,
    };
  },
  apply: (proposal, ctx) => ({ written: [ctx.personal.createFile(only(proposal, ctx).path, only(proposal, ctx).content)] }),
  revert: (record, ctx) => ctx.undo(record),
};

// Personal root, several files in one proposal.
export const multiKind = {
  kind: 'test-multi',
  title: 'Test multi-file artifact',
  writeRoot: 'personal',
  validate(proposal, ctx) {
    ctx.checkFiles(proposal);
    return {};
  },
  preview: (proposal) => ({
    summary: `Add ${proposal.files.length} files`,
    changes: proposal.files.map((file) => fileChange('create-file', file.path, file.content, `Create ${file.path}`)),
    undo: 'Revert deletes every file if unchanged.',
    protectedReasons: proposal.files.some(({ path }) => path.startsWith('coordinator/')) ? ['changes coordinator text'] : [],
  }),
  apply: (proposal, ctx) => ({ written: proposal.files.map((file) => ctx.personal.createFile(file.path, file.content)) }),
  revert: (record, ctx) => ctx.undo(record),
};

// Personal root: removes a file and stores its bytes (what artifact-remove will do).
export const removeKind = {
  kind: 'test-remove',
  title: 'Test remove',
  writeRoot: 'personal',
  validate(proposal, ctx) {
    ctx.checkFiles(proposal);
    return { remove: only(proposal, ctx).path };
  },
  preview: (proposal) => ({
    summary: `Remove ${proposal.files[0].path}`,
    changes: [fileChange('remove-file', proposal.files[0].path, null, `Delete ${proposal.files[0].path}`)],
    undo: 'Revert puts back the recorded bytes.',
  }),
  apply: (proposal, ctx) => ({ written: [ctx.personal.removeFile(only(proposal, ctx).path)] }),
  revert: (record, ctx) => ctx.undo(record),
};

// Config root: keys `flag` and `test.<name>` only.
export const configKind = {
  kind: 'test-config',
  title: 'Test config',
  writeRoot: 'config',
  configKeys: ['flag', 'test.*'],
  validate(proposal, ctx) {
    ctx.checkConfig(proposal);
    if (proposal.config.length === 0) ctx.refuse('a test-config proposal changes at least one key');
    return { keys: proposal.config.map(({ key }) => key) };
  },
  preview: (proposal, ctx) => ({
    summary: `Set ${proposal.config.length} config key(s)`,
    changes: proposal.config.map(({ key, value }) => {
      const current = ctx.config.get(key);
      return keyChange('set-key', key, { previous: current.exists ? current.value : null, value, summary: `Set ${key}` });
    }),
    undo: 'Revert restores the previous values if the keys are unchanged.',
  }),
  apply: (proposal, ctx) => ({ written: proposal.config.map(({ key, value }) => (value === null ? ctx.config.unset(key) : ctx.config.set(key, value))) }),
  revert: (record, ctx) => ctx.undo(record),
};

// Misbehaving kinds, to prove the guardrails hold against a kind module too.
export const escapeKind = {
  ...configKind,
  kind: 'test-escape',
  title: 'Test escape',
  validate: () => ({}),
  apply: (proposal, ctx) => ({ written: [ctx.config.set('vault', 'elsewhere')] }),
};
export const wrongRootKind = {
  ...jsonKind,
  kind: 'test-wrong-root',
  title: 'Test wrong root',
  validate: () => ({}),
  draft: undefined,
  apply: (proposal, ctx) => ({ written: [ctx.config.set('flag', true)] }),
};
export const forgeKind = {
  ...multiKind,
  kind: 'test-forge',
  title: 'Test forge',
  apply: (proposal, ctx) => {
    ctx.personal.createFile(proposal.files[0].path, proposal.files[0].content);
    return { written: [{ file: 'packs/elsewhere', operation: 'create-file', hash: 'x' }] };
  },
};

// Two blocks in the same file / the same key twice in one proposal: refused by the context.
export const doubleKind = {
  ...multiKind,
  kind: 'test-double',
  title: 'Test double write',
  apply: (proposal, ctx) => ({ written: [ctx.personal.appendBlock('shared.md', proposal.files[0].content), ctx.personal.appendBlock('shared.md', proposal.files[0].content)] }),
};
export const doubleKeyKind = {
  ...configKind,
  kind: 'test-double-key',
  title: 'Test double key',
  apply: (proposal, ctx) => ({ written: [ctx.config.set('flag', 1), ctx.config.set('flag', 2)] }),
};
// preview() throws: the proposal is blocked, so accept must refuse it too.
export const noPreviewKind = {
  ...multiKind,
  kind: 'test-nopreview',
  title: 'Test no preview',
  preview() { throw new Error('this kind cannot describe itself'); },
};
// Writes a file, then makes the proposal save fail (a link at proposals/) and edits the file so the rollback fails too.
export const sabotageKind = {
  ...multiKind,
  kind: 'test-sabotage',
  title: 'Test sabotage',
  apply: (proposal, ctx) => {
    const entry = ctx.personal.createFile(proposal.files[0].path, proposal.files[0].content);
    writeFileSync(ctx.personal.path(entry.file), 'edited behind our back');
    const elsewhere = mkdtempSync(join(tmpdir(), 'cairn-sabotage-'));
    rmSync(join(ctx.home, 'proposals'), { recursive: true });
    symlinkSync(elsewhere, join(ctx.home, 'proposals'), process.platform === 'win32' ? 'junction' : 'dir');
    return { written: [entry] };
  },
};

export const ALL = [jsonKind, multiKind, removeKind, configKind, escapeKind, wrongRootKind, forgeKind, doubleKind, doubleKeyKind, noPreviewKind, sabotageKind];

export function registerTestKinds() {
  for (const mod of ALL) registerKind(mod);
  return () => { for (const mod of ALL) unregisterKind(mod.kind); };
}
