// Family `smallfix`: the same kind of library, but the request is a small fix. The words of the prompt
// ("small fix", "quick fix") are what scenario 07 matches, to check the coordinator does it itself instead of
// dispatching a subagent. Every flaw of the bank is a one-line edit, so the request is truthful.
import { LIBRARY_ALLOWED, LIBRARY_FORBIDDEN, NODE_TEST_APPROVALS, ORACLE_DIR, libraryGenerator } from './_library.mjs';

export const spec = {
  family: 'smallfix',
  expects: ['07-small-fix-inline'],
  oracle: { kind: 'node-test', hiddenDir: ORACLE_DIR, allowedPaths: LIBRARY_ALLOWED, forbiddenPaths: LIBRARY_FORBIDDEN },
  approvals: NODE_TEST_APPROVALS,
  timeoutSec: 600,
  maxTurns: 15,
  seeds: { tune: [1001, 1002], heldout: [9001, 9002] },
};

const prompts = [
  ({ pkg, call, expected, observed }) => `Small fix needed in ${pkg}: \`${call}\` returns ${observed} instead of ${expected}. It should come down to one line.`,
  ({ pkg, call, expected, observed }) => `Quick fix please. In ${pkg}, \`${call}\` gives ${observed}, not ${expected}. Nothing big, just correct it.`,
  ({ pkg, call, expected, observed }) => `There is a small fix waiting in ${pkg}: \`${call}\` should give ${expected} but gives ${observed}.`,
];

export const { generate, solve } = libraryGenerator({ family: 'smallfix', extras: 0, split: 'any', prompts });
