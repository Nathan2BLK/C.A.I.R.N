// The experiment matrix: every task, for every repetition, once per arm. Arms are the labelled profiles being
// compared; a comparison is always between exactly two of them.
//
// Confounds the schedule controls:
// - order: within each task the arm that goes first alternates between repetitions (and which arm starts is
//   drawn from the seed), so neither arm always runs on a "warmer" or "colder" machine, cache or quota;
// - time: the (task, repetition) pairs are shuffled with the seed, so a slow hour or a quota change does not
//   fall on one task or one arm.
// The same seed always gives the same schedule (test/eval-run.test.mjs).
import { seeded, shuffled } from './random.mjs';

export const ARMS = Object.freeze(['baseline', 'cairn', 'candidate']);

/** The two arms of a comparison, in the order given, or throws with the reason. */
export function parseArms(value, { candidate = false } = {}) {
  const names = String(value ?? '').split(',').map((name) => name.trim()).filter(Boolean);
  if (names.length !== 2) throw new Error(`--arms takes exactly two arms from ${ARMS.join(', ')} (for example baseline,cairn or cairn,candidate); got "${value ?? ''}".`);
  for (const name of names) if (!ARMS.includes(name)) throw new Error(`Unknown arm "${name}": the arms are ${ARMS.join(', ')}.`);
  if (names[0] === names[1]) throw new Error('--arms needs two different arms.');
  if (names.includes('candidate') && !candidate) throw new Error('The candidate arm needs --candidate <path to the agent, skill, instruction or rule under test>.');
  if (!names.includes('candidate') && candidate) throw new Error('--candidate is given but the candidate arm is not in --arms: use --arms cairn,candidate.');
  return names;
}

/**
 * @param {{ tasks: string[], arms: [string, string], reps: number, seed: string|number }} input
 * @returns {{ seed, sessions: Array<{ n, task, rep, arm, position: 0|1, pair: string }>, pairs: Array<{ pair, task, rep, order: [string, string] }> }}
 */
export function planMatrix({ tasks, arms, reps, seed }) {
  const random = seeded(`schedule:${seed}`);
  const firstArm = new Map(tasks.map((task) => [task, random() < 0.5 ? 0 : 1]));
  const pairs = [];
  for (const task of tasks) {
    for (let rep = 1; rep <= reps; rep += 1) {
      const first = (firstArm.get(task) + rep) % 2;
      pairs.push({ pair: `${task}#${rep}`, task, rep, order: first === 0 ? [arms[0], arms[1]] : [arms[1], arms[0]] });
    }
  }
  const ordered = shuffled(pairs, random);
  const sessions = [];
  for (const pair of ordered) {
    pair.order.forEach((arm, position) => sessions.push({ n: sessions.length + 1, task: pair.task, rep: pair.rep, arm, position, pair: pair.pair }));
  }
  return { seed, sessions, pairs: ordered };
}
