import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cairnHome } from '../../core/install/state.mjs';
import { acceptProposal, rejectProposal, revertProposal } from '../../core/proposals/apply.mjs';
import { createProposal } from '../../core/proposals/intake.mjs';
import { listProposals, readProposal } from '../../core/proposals/store.mjs';

const USAGE = 'Usage: cairn propose new --from-audit <finding-id> --kind <instruction-add|skill-add|note> --file <draft.md> | list | show <id> | accept <id> | reject <id> [--reason <text>] | revert <id>  [--json] [--home <dir>]';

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

function print(options, value, text) {
  console.log(options.json ? JSON.stringify(value, null, 2) : text);
}

export function runPropose(args = []) {
  try {
    const [command, ...rest] = args;
    const options = parse(rest);
    const home = cairnHome(options.home);
    const [id, ...extra] = options.positional;
    if (extra.length > 0) throw new Error(`Unexpected argument: ${extra[0]}`);
    if (command === 'new') {
      if (id) throw new Error(`Unexpected argument: ${id}`);
      if (!options.kind || !options.file) throw new Error(USAGE);
      const content = readFileSync(resolve(options.file), 'utf8');
      const { proposal, file } = createProposal({ home, findingId: options.fromAudit, kind: options.kind, content });
      print(options, { ...proposal, file }, `Proposal ${proposal.id} recorded (${proposal.kind}, evidence ${proposal.evidence.findingId}).\nReview: cairn propose show ${proposal.id}; then accept or reject it.`);
      return 0;
    }
    if (command === 'list') {
      const { proposals, unreadable } = listProposals(home);
      const lines = proposals.length ? proposals.map(summary) : ['No proposals.'];
      for (const name of unreadable) lines.push(`unreadable: ${name}`);
      print(options, { proposals: proposals.map(({ content, ...item }) => item), unreadable }, lines.join('\n'));
      return 0;
    }
    if (!['show', 'accept', 'reject', 'revert'].includes(command) || !id) throw new Error(USAGE);
    if (command === 'show') {
      const proposal = readProposal(home, id);
      print(options, proposal, `${summary(proposal)}\nEvidence: ${proposal.evidence.check}/${proposal.evidence.rule} ${proposal.evidence.subject}: ${proposal.evidence.message}\n\n${proposal.content}`);
      return 0;
    }
    if (command === 'accept') {
      const { proposal, root } = acceptProposal({ home, id });
      print(options, proposal, `Accepted ${id}; wrote ${proposal.written.map(({ file }) => file).join(', ')} in ${root}.\nRun \`cairn install --apply\` to render it; \`cairn propose revert ${id}\` undoes it.`);
      return 0;
    }
    if (command === 'reject') {
      const { proposal } = rejectProposal({ home, id, reason: options.reason ?? null });
      print(options, proposal, `Rejected ${id}.`);
      return 0;
    }
    const { proposal } = revertProposal({ home, id });
    print(options, proposal, `Reverted ${id}: ${proposal.restored.map(({ file, result }) => `${file} ${result}`).join(', ')}.\nRun \`cairn install --apply\` to update the rendered files.`);
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
