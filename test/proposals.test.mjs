import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import test from 'node:test';
import { copilotAdapter } from '../adapters/copilot/index.mjs';
import { claudeCodeAdapter } from '../adapters/claude-code/index.mjs';
import { kiroAdapter } from '../adapters/kiro/index.mjs';
import { main } from '../cli/bin/cairn.mjs';
import { runAudit, writeLatestAudit } from '../core/audit/audit.mjs';
import { measureBudget } from '../core/check/budget.mjs';
import { runChecks } from '../core/check/check.mjs';
import { installPackNames } from '../core/packs.mjs';
import { PERSONAL_HEADING, personalRoot } from '../core/personal/pack.mjs';
import { acceptProposal, rejectProposal, revertProposal } from '../core/proposals/apply.mjs';
import { createProposal } from '../core/proposals/intake.mjs';
import { listProposals, readProposal, saveProposal } from '../core/proposals/store.mjs';

// Junctions need no admin rights on Windows and report isSymbolicLink() like symlinks.
const link = (target, path) => symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');

const RULE = '- Before editing a shared config file, list every consumer of it and say which ones you checked.';
const SKILL = `---
name: flaky-triage
description: "Use when a test fails intermittently to separate flakiness from a real regression."
---

# Flaky triage

1. Rerun the single test five times and record pass/fail counts.
2. Compare with the last green run.
`;
// Built at runtime so the repository itself never contains a token-shaped string.
const TOKEN = `ghp_${'A1b2C3d4E5'.repeat(4)}`;

async function capture(action) {
  const lines = [];
  const original = [console.log, console.error];
  console.log = (...parts) => lines.push(parts.join(' '));
  console.error = (...parts) => lines.push(parts.join(' '));
  try {
    return { code: await action(), output: lines.join('\n') };
  } finally {
    [console.log, console.error] = original;
  }
}

function snapshot(root, skip) {
  const files = {};
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (path === skip) continue;
      if (entry.isDirectory()) visit(path);
      else files[relative(root, path).split(sep).join('/')] = readFileSync(path, 'utf8');
    }
  };
  visit(root);
  return files;
}

// <root> plays the user profile; <root>/.cairn is the Cairn home; drafts sit outside it.
async function world() {
  const root = mkdtempSync(join(tmpdir(), 'cairn-propose-'));
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: ['core', 'dev', 'brain-skill'] }));
  const audit = await runAudit({
    home, packs: ['core', 'dev', 'brain-skill'], adapters: [copilotAdapter, kiroAdapter],
    roots: { copilot: join(root, 'none'), kiro: join(root, 'none'), vscode: join(root, 'none') }, ledgerPath: join(root, 'none.jsonl'),
  });
  writeLatestAudit(home, audit);
  const draft = (name, content) => {
    const path = join(root, 'drafts', name);
    mkdirSync(join(root, 'drafts'), { recursive: true });
    writeFileSync(path, content);
    return path;
  };
  return { root, home, finding: audit.findings[0].id, draft, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

async function render(adapter, home) {
  return adapter.render({ home, packs: new Set(installPackNames({ home })) });
}
const fileOf = (entries, ...parts) => entries.find(({ path }) => path.endsWith(join(...parts)))?.content;

test('proposal lifecycle: new -> accept -> render -> revert restores exactly; nothing is written outside ~/.cairn', async () => {
  const w = await world();
  try {
    const coreCopilot = fileOf(await render(copilotAdapter, w.home), '.copilot', 'copilot-instructions.md');
    const coreKiro = fileOf(await render(kiroAdapter, w.home), '.kiro', 'steering', 'cairn.md');
    const ruleDraft = w.draft('rule.md', `${RULE}\r\n`);
    const outside = snapshot(w.root, w.home);

    const rule = await capture(() => main(['propose', 'new', '--from-audit', w.finding, '--kind', 'instruction-add', '--file', ruleDraft, '--home', w.home, '--json']));
    assert.equal(rule.code, 0, rule.output);
    const ruleId = JSON.parse(rule.output).id;
    const stored = readProposal(w.home, ruleId);
    assert.equal(stored.status, 'proposed');
    assert.equal(stored.evidence.findingId, w.finding);
    assert.ok(stored.evidence.check && stored.evidence.evidence, 'evidence is copied from the audit');
    assert.match(stored.contentHash, /^[0-9a-f]{64}$/);
    assert.ok(stored.created);
    assert.equal(existsSync(personalRoot(w.home)), false, 'intake writes nothing to the personal pack');

    const skill = createProposal({ home: w.home, findingId: w.finding, kind: 'skill-add', content: SKILL });
    assert.equal(skill.proposal.target.skill, 'flaky-triage');

    assert.equal((await capture(() => main(['propose', 'accept', ruleId, '--home', w.home]))).code, 0);
    const accepted = acceptProposal({ home: w.home, id: skill.proposal.id });
    assert.deepEqual(accepted.proposal.written.map(({ file }) => file), ['skills/flaky-triage/SKILL.md']);
    assert.ok(readProposal(w.home, ruleId).decided);

    // Adapters render the personal pack after core.
    assert.deepEqual(installPackNames({ home: w.home }), ['core', 'dev', 'brain-skill', 'personal']);
    const copilot = await render(copilotAdapter, w.home);
    const instructions = fileOf(copilot, '.copilot', 'copilot-instructions.md');
    assert.equal(instructions, `${coreCopilot}\n\n${PERSONAL_HEADING}\n\n${RULE}`);
    assert.ok(!instructions.includes('proposal:'), 'proposal markers are not rendered');
    assert.match(fileOf(copilot, '.copilot', 'skills', 'flaky-triage', 'SKILL.md'), /cairn:managed-file[\s\S]*# Flaky triage/);
    const kiro = await render(kiroAdapter, w.home);
    assert.ok(fileOf(kiro, '.kiro', 'steering', 'cairn.md').includes(`${PERSONAL_HEADING}\n\n${RULE}\n`));
    assert.ok(fileOf(kiro, '.kiro', 'skills', 'flaky-triage', 'SKILL.md'));

    // Budget counts the personal pack as an advisory pack addition.
    const budget = await measureBudget({ home: w.home, packs: installPackNames({ home: w.home }), adapters: [copilotAdapter, kiroAdapter, claudeCodeAdapter] });
    for (const harness of budget.harnesses) {
      const personal = harness.packAdditions.find(({ pack }) => pack === 'personal');
      assert.ok(personal.words > 0 && personal.limit === 200, `${harness.harness} counts personal words`);
    }

    const list = await capture(() => main(['propose', 'list', '--home', w.home]));
    assert.match(list.output, new RegExp(`${ruleId}\\s+accepted`));
    assert.match((await capture(() => main(['propose', 'show', ruleId, '--home', w.home]))).output, /Before editing a shared config/);

    revertProposal({ home: w.home, id: skill.proposal.id });
    assert.equal((await capture(() => main(['propose', 'revert', ruleId, '--home', w.home]))).code, 0);
    assert.equal(readProposal(w.home, ruleId).status, 'reverted');
    assert.equal(existsSync(join(w.home, 'packs')), false, 'revert removes what accept created');
    assert.equal(fileOf(await render(copilotAdapter, w.home), '.copilot', 'copilot-instructions.md'), coreCopilot);
    assert.equal(fileOf(await render(kiroAdapter, w.home), '.kiro', 'steering', 'cairn.md'), coreKiro);
    assert.deepEqual(snapshot(w.root, w.home), outside, 'nothing changed outside the Cairn home');
    assert.equal((await capture(() => main(['propose', 'revert', ruleId, '--home', w.home]))).code, 1, 'a reverted proposal cannot be reverted again');
  } finally {
    w.cleanup();
  }
});

test('revert keeps user content in the personal instructions byte for byte and refuses after a hand edit', async () => {
  const w = await world();
  try {
    const path = join(personalRoot(w.home), 'instructions.md');
    mkdirSync(personalRoot(w.home), { recursive: true });
    writeFileSync(path, '- my own rule without newline');
    const first = createProposal({ home: w.home, findingId: w.finding, kind: 'instruction-add', content: '- rule one' }).proposal;
    const second = createProposal({ home: w.home, findingId: w.finding, kind: 'instruction-add', content: '- rule two' }).proposal;
    acceptProposal({ home: w.home, id: first.id });
    acceptProposal({ home: w.home, id: second.id });
    revertProposal({ home: w.home, id: first.id });
    assert.equal(readFileSync(path, 'utf8'), `- my own rule without newline\n<!-- proposal:${second.id} -->\n- rule two\n<!-- /proposal:${second.id} -->\n`);
    revertProposal({ home: w.home, id: second.id });
    assert.equal(readFileSync(path, 'utf8'), '- my own rule without newline');

    const note = createProposal({ home: w.home, findingId: w.finding, kind: 'note', content: 'Watch the coach usage next month.' }).proposal;
    const { proposal } = acceptProposal({ home: w.home, id: note.id });
    writeFileSync(join(personalRoot(w.home), proposal.written[0].file), 'changed by hand');
    assert.throws(() => revertProposal({ home: w.home, id: note.id }), /edited since accept/);
    assert.equal(readProposal(w.home, note.id).status, 'accepted');
  } finally {
    w.cleanup();
  }
});

test('intake refuses a proposal without evidence and writes nothing', async () => {
  const w = await world();
  try {
    const file = w.draft('rule.md', RULE);
    const missing = await capture(() => main(['propose', 'new', '--kind', 'instruction-add', '--file', file, '--home', w.home]));
    assert.equal(missing.code, 1);
    assert.match(missing.output, /Refused: a proposal needs evidence/);
    const unknown = await capture(() => main(['propose', 'new', '--from-audit', 'unused-0000000000', '--kind', 'instruction-add', '--file', file, '--home', w.home]));
    assert.match(unknown.output, /Refused: finding unused-0000000000 is not in the latest audit/);
    rmSync(join(w.home, 'audit'), { recursive: true });
    assert.throws(() => createProposal({ home: w.home, findingId: w.finding, kind: 'note', content: 'x' }), /no saved audit/);
    assert.deepEqual(listProposals(w.home).proposals, []);
    assert.equal(existsSync(join(w.home, 'proposals')), false);
  } finally {
    w.cleanup();
  }
});

test('intake and accept refuse secrets without echoing them', async () => {
  const w = await world();
  try {
    const result = await capture(() => main(['propose', 'new', '--from-audit', w.finding, '--kind', 'note', '--file', w.draft('leak.md', `Use this:\ntoken ${TOKEN}\n`), '--home', w.home]));
    assert.equal(result.code, 1);
    assert.match(result.output, /Refused: content looks like it contains a secret \(GitHub token, line 2\)/);
    assert.ok(!result.output.includes(TOKEN));
    assert.equal(existsSync(join(w.home, 'proposals')), false);
    // A proposal file edited after intake is checked again at accept.
    const { proposal, file } = createProposal({ home: w.home, findingId: w.finding, kind: 'note', content: 'clean' });
    writeFileSync(file, JSON.stringify({ ...proposal, files: [{ ...proposal.files[0], content: TOKEN }] }));
    assert.throws(() => acceptProposal({ home: w.home, id: proposal.id }), /hash mismatch/);
    assert.throws(() => rejectProposal({ home: w.home, id: proposal.id, reason: `see ${TOKEN}` }), /secret/);
    assert.equal(existsSync(personalRoot(w.home)), false);
  } finally {
    w.cleanup();
  }
});

test('a skill-add that collides with a core skill is refused; a hand-made collision is not rendered and is reported', async () => {
  const w = await world();
  try {
    for (const name of ['review', 'cairn']) {
      assert.throws(() => createProposal({ home: w.home, findingId: w.finding, kind: 'skill-add', content: SKILL.replace('flaky-triage', name) }),
        new RegExp(`skill "${name}" collides with a core skill`));
    }
    assert.throws(() => createProposal({ home: w.home, findingId: w.finding, kind: 'skill-add', content: '# no frontmatter' }), /kebab-case name/);
    const { proposal } = createProposal({ home: w.home, findingId: w.finding, kind: 'skill-add', content: SKILL });
    assert.equal(rejectProposal({ home: w.home, id: proposal.id, reason: 'not now' }).proposal.status, 'rejected');
    assert.throws(() => acceptProposal({ home: w.home, id: proposal.id }), /only a proposed proposal can be accepted/);

    // Hand-made personal skill with a core name: core wins and check reports it.
    const own = join(personalRoot(w.home), 'skills', 'review');
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, 'SKILL.md'), '---\nname: review\ndescription: mine\n---\n\nPERSONAL-REVIEW\n');
    const entries = await render(copilotAdapter, w.home);
    const reviews = entries.filter(({ path }) => path.endsWith(join('.copilot', 'skills', 'review', 'SKILL.md')));
    assert.equal(reviews.length, 1);
    assert.ok(!reviews[0].content.includes('PERSONAL-REVIEW'), 'core skill wins');
    const checks = await runChecks({ home: w.home, packs: installPackNames({ home: w.home }), adapters: [] });
    const collision = checks.findings.find(({ rule }) => rule === 'personal-skill-collision');
    assert.equal(collision.severity, 'warn');
    assert.match(collision.message, /pack dev/);
  } finally {
    w.cleanup();
  }
});

test('accept, revert, proposal saves and audit saves refuse links below the Cairn home and write nothing through them', async () => {
  const w = await world();
  try {
    const outside = join(w.root, 'repo-pack');
    mkdirSync(outside, { recursive: true });
    // Accept through a junctioned skills folder.
    mkdirSync(personalRoot(w.home), { recursive: true });
    link(outside, join(personalRoot(w.home), 'skills'));
    const skill = createProposal({ home: w.home, findingId: w.finding, kind: 'skill-add', content: SKILL }).proposal;
    assert.throws(() => acceptProposal({ home: w.home, id: skill.id }), /Refused: .* is a link/);
    assert.deepEqual(readdirSync(outside), [], 'accept wrote nothing through the link');
    assert.equal(readProposal(w.home, skill.id).status, 'proposed');

    // Revert after the accepted skill folder was swapped for a junction.
    rmSync(join(personalRoot(w.home), 'skills'), { recursive: true });
    const { proposal } = acceptProposal({ home: w.home, id: skill.id });
    const written = join(personalRoot(w.home), proposal.written[0].file);
    mkdirSync(join(outside, 'flaky-triage'), { recursive: true });
    writeFileSync(join(outside, 'flaky-triage', 'SKILL.md'), readFileSync(written, 'utf8'));
    rmSync(join(personalRoot(w.home), 'skills'), { recursive: true });
    link(outside, join(personalRoot(w.home), 'skills'));
    assert.throws(() => revertProposal({ home: w.home, id: skill.id }), /Refused: .* is a link/);
    assert.ok(existsSync(join(outside, 'flaky-triage', 'SKILL.md')), 'revert deleted nothing through the link');
    assert.equal(readProposal(w.home, skill.id).status, 'accepted');

    // Proposal and audit stores.
    const proposals = join(w.root, 'elsewhere-proposals');
    mkdirSync(proposals);
    rmSync(join(w.home, 'proposals'), { recursive: true });
    link(proposals, join(w.home, 'proposals'));
    assert.throws(() => saveProposal(w.home, proposal), /Refused: .* is a link/);
    assert.deepEqual(readdirSync(proposals), []);
    const audits = join(w.root, 'elsewhere-audit');
    mkdirSync(audits);
    rmSync(join(w.home, 'audit'), { recursive: true });
    link(audits, join(w.home, 'audit'));
    assert.throws(() => writeLatestAudit(w.home, { findings: [] }), /Refused: .* is a link/);
    assert.deepEqual(readdirSync(audits), []);
  } finally {
    w.cleanup();
  }
});

test('a personal skill folder that is not kebab-case (Review) is not rendered over core review and is reported', async () => {
  const w = await world();
  try {
    const own = join(personalRoot(w.home), 'skills', 'Review');
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, 'SKILL.md'), '---\nname: Review\ndescription: mine\n---\n\nPERSONAL-REVIEW\n');
    for (const adapter of [copilotAdapter, kiroAdapter]) {
      const entries = await render(adapter, w.home);
      const reviews = entries.filter(({ path }) => path.toLowerCase().endsWith(join('skills', 'review', 'SKILL.md').toLowerCase()));
      assert.ok(reviews.length > 0, `${adapter.id} renders core review`);
      for (const review of reviews) assert.ok(!review.content.includes('PERSONAL-REVIEW'), 'core skill wins');
      assert.ok(!entries.some(({ path }) => path.includes(`${sep}Review${sep}`)), 'the invalid folder is not rendered');
    }
    const checks = await runChecks({ home: w.home, packs: installPackNames({ home: w.home }), adapters: [] });
    const invalid = checks.findings.find(({ rule }) => rule === 'personal-skill-invalid-name');
    assert.equal(invalid?.severity, 'warn');
    assert.match(invalid.message, /"Review" is not rendered/);
  } finally {
    w.cleanup();
  }
});

test('accept writes the skill named by the validated content and refuses a tampered target.skill', async () => {
  const w = await world();
  try {
    const { proposal, file } = createProposal({ home: w.home, findingId: w.finding, kind: 'skill-add', content: SKILL });
    for (const skill of ['..', 'review', 'other-name']) {
      writeFileSync(file, JSON.stringify({ ...proposal, target: { skill } }));
      assert.throws(() => acceptProposal({ home: w.home, id: proposal.id }), /Refused: proposal .* targets skill/);
      assert.equal(existsSync(personalRoot(w.home)), false, `nothing written for target ${skill}`);
    }
    writeFileSync(file, JSON.stringify(proposal));
    assert.deepEqual(acceptProposal({ home: w.home, id: proposal.id }).proposal.written.map(({ file: name }) => name), ['skills/flaky-triage/SKILL.md']);
  } finally {
    w.cleanup();
  }
});

test('revert removes only directories accept created and keeps a pre-existing empty instructions file', async () => {
  const w = await world();
  try {
    const skills = join(personalRoot(w.home), 'skills');
    mkdirSync(skills, { recursive: true });
    const instructions = join(personalRoot(w.home), 'instructions.md');
    writeFileSync(instructions, '');
    const skill = createProposal({ home: w.home, findingId: w.finding, kind: 'skill-add', content: SKILL }).proposal;
    const rule = createProposal({ home: w.home, findingId: w.finding, kind: 'instruction-add', content: RULE }).proposal;
    const accepted = acceptProposal({ home: w.home, id: skill.id }).proposal;
    assert.deepEqual(accepted.written[0].directories, ['packs/personal/skills/flaky-triage']);
    acceptProposal({ home: w.home, id: rule.id });
    revertProposal({ home: w.home, id: skill.id });
    revertProposal({ home: w.home, id: rule.id });
    assert.ok(existsSync(skills), 'the user-made skills folder stays');
    assert.equal(existsSync(join(skills, 'flaky-triage')), false, 'the folder accept created is removed');
    assert.equal(readFileSync(instructions, 'utf8'), '', 'the empty file that existed before accept is restored, not deleted');
  } finally {
    w.cleanup();
  }
});
