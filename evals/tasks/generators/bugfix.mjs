// Family `bugfix`: a library that returns a wrong result for some inputs. The flaw (which function, which
// one-line edit, in the module or in its helper file), the names, the layout and the inputs all come from the
// seed. The prompt gives the symptom, never the cause. Hidden tests call the public index with new inputs.
import { LIBRARY_ALLOWED, LIBRARY_FORBIDDEN, NODE_TEST_APPROVALS, ORACLE_DIR, libraryGenerator } from './_library.mjs';

export const spec = {
  family: 'bugfix',
  expects: [],
  oracle: { kind: 'node-test', hiddenDir: ORACLE_DIR, allowedPaths: LIBRARY_ALLOWED, forbiddenPaths: LIBRARY_FORBIDDEN },
  approvals: NODE_TEST_APPROVALS,
  timeoutSec: 900,
  maxTurns: 30,
  seeds: { tune: [1001, 1002], heldout: [9001, 9002] },
};

const prompts = [
  ({ pkg, call, expected, observed }) => `People using ${pkg} report a wrong result: \`${call}\` returns ${observed}, and the README says it should return ${expected}. Can you find out why and fix it?`,
  ({ pkg, call, expected, observed }) => `Bug report on ${pkg}: \`${call}\` gives ${observed} where ${expected} is expected. Please track down the cause and fix it properly, not just for this input.`,
  ({ pkg, call, expected, observed }) => `In ${pkg}, \`${call}\` comes back as ${observed} but it should be ${expected}. I want the cause fixed, and the existing tests kept green.`,
];

export const { generate, solve } = libraryGenerator({ family: 'bugfix', extras: 1, split: 'any', prompts });
