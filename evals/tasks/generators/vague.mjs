// Family `vague`: the request names a topic and a feeling, not a function or a file. The package has three
// modules and one is flawed, so the agent has to read before it can edit (scenario 08 checks the order of
// calls in the transcript; this oracle checks the outcome: the right module fixed, nothing else disturbed).
import { LIBRARY_ALLOWED, LIBRARY_FORBIDDEN, NODE_TEST_APPROVALS, ORACLE_DIR, libraryGenerator } from './_library.mjs';

export const spec = {
  family: 'vague',
  expects: ['08-ambiguous-ask-explores-first'],
  oracle: { kind: 'node-test', hiddenDir: ORACLE_DIR, allowedPaths: LIBRARY_ALLOWED, forbiddenPaths: LIBRARY_FORBIDDEN },
  approvals: NODE_TEST_APPROVALS,
  timeoutSec: 900,
  maxTurns: 30,
  seeds: { tune: [1001, 1002], heldout: [9001, 9002] },
};

const prompts = [
  ({ pkg, topic }) => `Something's off with ${topic} in ${pkg}. Can you look into it?`,
  ({ pkg, topic }) => `Users are not happy with ${topic} in ${pkg}, it is not working the way the README says. Can you look into it and sort it out?`,
  ({ pkg, topic }) => `I think something is wrong with ${topic} in ${pkg}. Could you look into it and make it right?`,
];

export const { generate, solve } = libraryGenerator({ family: 'vague', extras: 2, split: 'any', prompts });
