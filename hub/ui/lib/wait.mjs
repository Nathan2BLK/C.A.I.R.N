// The loading state every button and switch shares. A handler that returns a promise keeps its own control
// busy until the promise ends, whether it worked or failed: a screen writes no code for it. An action that asks
// first (a preview dialog) returns createWait().promise, whose `started` says when the person confirmed, so the
// control only shows work once there is some. Pure, no DOM (test/hub-wait.test.mjs).

// Work shorter than this shows nothing: a spinner that flashes reads as a glitch.
export const SHOW_AFTER_MS = 120;

const isPromise = (value) => Boolean(value) && typeof value.then === 'function';

/** { promise, begin(), end() }: `begin` when the person confirmed, `end` when the new state is on screen or they cancelled. */
export function createWait() {
  let begin;
  let end;
  const promise = new Promise((resolve) => { end = () => resolve(); });
  promise.started = new Promise((resolve) => { begin = () => resolve(); });
  return { promise, begin, end };
}

/**
 * follow(result, show): show(true) while the promise a handler returned is pending, then show(false), also when
 * it fails: `failed(error)` then says why, for a handler that did not catch its own error. Returns true when
 * there is something to wait for.
 */
export function follow(result, show, { delay = SHOW_AFTER_MS, failed = () => {} } = {}) {
  if (!isPromise(result)) return false;
  let ended = false;
  let timer = null;
  const start = () => { if (!ended) timer = setTimeout(() => { if (!ended) show(true); }, delay); };
  if (isPromise(result.started)) result.started.then(start); else start();
  const stop = () => { ended = true; clearTimeout(timer); show(false); };
  result.then(stop, (error) => { stop(); failed(error); });
  return true;
}
