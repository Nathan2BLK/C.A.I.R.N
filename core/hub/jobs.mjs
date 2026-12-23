import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { HubError } from './util.mjs';
import { errorInfo, logEvent } from '../log/events.mjs';

export const JOB_KINDS = ['audit', 'replay', 'baseline', 'collect', 'brain-index', 'doctor-fix'];
// Background maintenance kinds (maintenance.mjs); started by the scheduler or its run-now action only.
export const MAINTENANCE_KINDS = ['brains-pull', 'brains-share', 'brains-index', 'architecture-check', 'packs-update', 'packs-apply', 'update-check', 'update-apply', 'brain-digest-weekly', 'backup-watch', 'backup-run', 'learn-sessions'];
const LOG_TAIL = 50;
const KEEP = 20;
const WORKER = new URL('./job-worker.mjs', import.meta.url);

/**
 * Runs a long action in a worker thread so the server keeps answering while it works.
 * The worker imports the core functions itself; nothing is passed to a shell.
 */
export function workerRunner({ kind, args, context, log, signal }) {
  return new Promise((resolvePromise, reject) => {
    const worker = new Worker(WORKER, { workerData: { kind, args, context } });
    let settled = false;
    const finish = (action, value) => {
      if (settled) return;
      settled = true;
      action(value);
    };
    signal?.addEventListener('abort', () => { worker.terminate(); finish(reject, new Error('stopped: the hub is shutting down')); });
    worker.on('message', (message) => {
      if (message?.type === 'log') log(message.line);
      else if (message?.type === 'result') finish(resolvePromise, message.result);
      else if (message?.type === 'error') finish(reject, Object.assign(new Error(message.message), message.details ?? {}));
    });
    worker.on('error', (error) => finish(reject, error));
    worker.on('exit', (code) => finish(reject, new Error(`job worker exited with code ${code} before reporting a result`)));
  });
}

/** In-memory job registry: one running job per kind, the last 20 jobs kept with a log tail. */
export class JobManager {
  constructor({ context, runners = {}, onDone = () => {} }) {
    this.context = context;
    this.runners = runners;
    this.onDone = onDone;
    this.jobs = new Map();
    this.controller = new AbortController();
  }

  start(kind, args) {
    if (!JOB_KINDS.includes(kind) && !MAINTENANCE_KINDS.includes(kind)) throw new HubError(400, 'unknown_job', `Unknown job kind: ${kind}`);
    const running = [...this.jobs.values()].find((job) => job.kind === kind && job.status === 'running');
    if (running) throw new HubError(409, 'job_running', `A ${kind} job is already running (${running.id}); wait for it to finish.`, { jobId: running.id });
    const job = { id: randomUUID(), kind, args, status: 'running', startedAt: new Date().toISOString(), finishedAt: null, result: null, error: null, log: [], logLines: 0 };
    this.jobs.set(job.id, job);
    const log = (line) => {
      job.logLines += 1;
      job.log.push(String(line));
      if (job.log.length > LOG_TAIL) job.log.shift();
    };
    const runner = this.runners[kind] ?? workerRunner;
    const started = performance.now();
    let failure = null;
    Promise.resolve()
      .then(() => runner({ kind, args, context: this.context, log, signal: this.controller.signal }))
      .then((result) => { job.status = 'done'; job.result = result; })
      .catch((error) => { job.status = 'failed'; job.error = error.message; failure = error; })
      .finally(() => {
        job.finishedAt = new Date().toISOString();
        logEvent('job.end', { kind, ok: !failure, ms: performance.now() - started, ...(failure ? errorInfo(failure) : {}) },
          { home: this.context?.home, level: failure ? 'error' : 'info' });
        this.prune();
        this.onDone(job);
      });
    return job;
  }

  prune() {
    const finished = [...this.jobs.values()].filter((job) => job.status !== 'running');
    for (const job of finished.slice(0, Math.max(0, this.jobs.size - KEEP))) this.jobs.delete(job.id);
  }

  view(job) {
    const { log, logLines, ...rest } = job;
    return { ...rest, log, logOmitted: Math.max(0, logLines - log.length) };
  }

  get(id) {
    const job = this.jobs.get(id);
    if (!job) throw new HubError(404, 'not_found', `Unknown job: ${id}`);
    return this.view(job);
  }

  list() {
    return [...this.jobs.values()].map((job) => this.view(job));
  }

  stop() {
    this.controller.abort();
  }
}
