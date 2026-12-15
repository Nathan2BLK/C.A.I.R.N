import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cairnHome } from '../../core/install/state.mjs';
import { acceptProposal, rejectProposal, revertProposal } from '../../core/proposals/apply.mjs';
import { createProposal } from '../../core/proposals/intake.mjs';
import { kindNames } from '../../core/proposals/kinds/index.mjs';
import { previewProposal, viewProposal } from '../../core/proposals/preview.mjs';
import { listProposals, readProposal } from '../../core/proposals/store.mjs';

const usage = () => `Usage: cairn propose new --from-audit <finding-id> --kind <${kindNames().join('|')}> --file <draft.md> | list | show <id> | accept <id> | reject <id> [--reason <text>] | revert <id>  [--json] [--home <dir>]`;

function parse(args) {
  const options = { positional: [], json: false };
  const values = { '--from-audit': 'fromAudit', '--kind': 'kind', '--file': 'file', '--reason': 'reason', '--home': 'home' };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--json') options.json = true;
    else if (argument in values) {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`);
      options[values[argument]] = value;
    } else if (argument.startsWith('--')) throw new Error(`Unknown propose option: ${argument}`);
    else options.positional.push(argument);
  }
  return options;
}

const summary = (item) => `${item.id}  ${String(item.status).padEnd(9)} ${String(item.kind).padEnd(16)} ${item.evidence?.findingId ?? '-'}  ${item.target?.skill ?? ''}`.trimEnd();

const where = (entry) => (entry.root === 'config' ? `${entry.file}:${entry.key}` : entry.file);

function describe(preview) {
  const lines = [`${preview.summary}${preview.protected ? ' [protected: ' + preview.protectedReasons.join('; ') + ']' : ''}`];
  for (const change of preview.changes) lines.push(`  ${change.operation} ${change.root === 'config' ? 'config.json:' : ''}${change.target}: ${change.summary}`);
  lines.push(`Undo: ${preview.undo}`);
  if (preview.blocked) lines.push(`Blocked: ${preview.blocked}`);
  return lines.join('\n');
}

// --json: every answer carries a schema id; a value's own `schema` is never replaced.
function print(options, value, text, schema = 'cairn.proposal/1') {
  console.log(options.json ? JSON.stringify({ schema, ...value }, null, 2) : text);
}

export function runPropose(args = []) {
  try {
    const [command, ...rest] = args;
    const options = parse(rest);
    const home = cairnHome(options.home);
    const view = (proposal) => viewProposal({ home, proposal });
    const [id, ...extra] = options.positional;
    if (extra.length > 0) throw new Error(`Unexpected argument: ${extra[0]}`);
    if (command === 'new') {
      if (id) throw new Error(`Unexpected argument: ${id}`);
      if (!options.kind || !options.file) throw new Error(usage());
      const content = readFileSync(resolve(options.file), 'utf8');
      const { proposal: created, file } = createProposal({ home, findingId: options.fromAudit, kind: options.kind, content });
      const proposal = view(created);
      print(options, { ...proposal, file }, `Proposal ${proposal.id} recorded (${proposal.kind}, evidence ${proposal.evidence.findingId}).\nReview: cairn propose show ${proposal.id}; then accept or reject it.`);
      return 0;
    }
    if (command === 'list') {
      const { proposals: stored, unreadable } = listProposals(home);
      const proposals = stored.map(view);
      const lines = proposals.length ? proposals.map(summary) : ['No proposals.'];
      for (const name of unreadable) lines.push(`unreadable: ${name}`);
      print(options, { proposals: proposals.map(({ content, files, ...item }) => item), unreadable }, lines.join('\n'), 'cairn.proposals/1');
      return 0;
    }
    if (!['show', 'accept', 'reject', 'revert'].includes(command) || !id) throw new Error(usage());
    if (command === 'show') {
      const stored = readProposal(home, id);
      const proposal = view(stored);
      let preview = null;
      try {
        preview = previewProposal({ home, proposal: stored });
      } catch (error) {
        preview = null;
        console.error(`No preview: ${error.message}`);
      }
      print(options, { ...proposal, preview }, `${summary(proposal)}\nEvidence: ${proposal.evidence.check}/${proposal.evidence.rule} ${proposal.evidence.subject}: ${proposal.evidence.message}\n${preview ? describe(preview) : ''}\n\n${proposal.content}`);
      return 0;
    }
    if (command === 'accept') {
      const { proposal: accepted, root } = acceptProposal({ home, id });
      const proposal = view(accepted);
      print(options, proposal, `Accepted ${id}; wrote ${proposal.written.map(where).join(', ')} in ${root}.\nRun \`cairn install --apply\` to render it; \`cairn propose revert ${id}\` undoes it.`);
      return 0;
    }
    if (command === 'reject') {
      const { proposal } = rejectProposal({ home, id, reason: options.reason ?? null });
      print(options, view(proposal), `Rejected ${id}.`);
      return 0;
    }
    const { proposal: reverted } = revertProposal({ home, id });
    const proposal = view(reverted);
    print(options, proposal, `Reverted ${id}: ${proposal.restored.map((entry) => `${where(entry)} ${entry.result}`).join(', ')}.\nRun \`cairn install --apply\` to update the rendered files.`);
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
