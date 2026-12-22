import { measureBudget } from '../../check/budget.mjs';
import { finding, ran } from '../finding.mjs';

// A budget is reported when it is over, or within this share of, its limit.
export const NEAR_LIMIT = 0.9;

function targets(harness) {
  return [
    { target: 'always-loaded', ...harness.alwaysLoaded },
    { target: 'instructions', ...harness.instructions },
    { target: 'coordinator', ...harness.coordinator },
    ...harness.packAdditions.filter((item) => !item.error)
      .map((item) => ({ target: `pack:${item.pack}`, ...item, advisory: true })),
    ...harness.artifacts.filter((item) => item.limit !== null && !['instructions', 'coordinator'].includes(item.kind))
      .map((item) => ({ target: item.file, ...item })),
  ];
}

// `installed`: the tools Cairn is set up in (null: all). VS Code loads the Copilot files.
export async function auditBudgets({ home, packs, adapters, installed = null }) {
  const result = await measureBudget({ home, packs, adapters });
  const findings = [];
  let measured = 0;
  const used = (id) => !installed || installed.includes(id) || (id === 'copilot' && installed.includes('vscode'));
  for (const harness of result.harnesses.filter(({ harness: id }) => used(id))) {
    if (harness.error) {
      findings.push(finding('budgets', 'render-failed', 'warn', harness.harness, `Budget not measured: ${harness.error}`, { harness: harness.harness }));
      continue;
    }
    for (const item of harness.packAdditions.filter((addition) => addition.error)) {
      findings.push(finding('budgets', 'render-failed', 'warn', `${harness.harness}:pack:${item.pack}`, `Pack addition not measured: ${item.error}`, { harness: harness.harness, pack: item.pack }));
    }
    for (const item of targets(harness)) {
      measured += 1;
      const percent = Math.round((item.words / item.limit) * 100);
      const evidence = { harness: harness.harness, target: item.target, words: item.words, limit: item.limit, percent, advisory: Boolean(item.advisory) };
      const subject = `${harness.harness}:${item.target}`;
      if (item.words > item.limit) {
        findings.push(finding('budgets', 'over-budget', item.advisory ? 'info' : 'warn', subject,
          `${subject}: ${item.words} words; budget ${item.limit} (${percent}%)${item.advisory ? ', advisory' : ''}.`, evidence));
      } else if (item.words >= item.limit * NEAR_LIMIT) {
        findings.push(finding('budgets', 'near-budget', 'info', subject,
          `${subject}: ${item.words} words; within 10% of budget ${item.limit} (${percent}%).`, evidence));
      }
    }
  }
  return ran('budgets', findings, { packs: result.packs, measured });
}
