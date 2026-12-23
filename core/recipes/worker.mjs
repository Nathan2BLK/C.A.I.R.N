// The thread a recipe runs in, so one that takes too long (a slow pattern on a long file) is stopped by
// core/recipes/run.mjs instead of holding Cairn. It gets values and gives values: it opens no file.
import { workerData } from 'node:worker_threads';
import { runSteps } from './steps.mjs';

const { port, signal, recipe, values } = workerData;
let answer;
try { answer = { ok: true, result: runSteps(recipe, values) }; } catch (error) {
  answer = { ok: false, known: error?.name === 'RecipeError', message: String(error?.message ?? error).slice(0, 600) };
}
port.postMessage(answer);
Atomics.store(signal, 0, 1);
Atomics.notify(signal, 0);
