// gjs -m tests/stack_job_queue_check.js - the bounded per-key job queue behind
// the folder counts and piles of a dropdown (no GNOME Shell). Exits 1 on failure.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { createChecker } from './harness.js';
import { StackJobQueue } from '../stackJobQueue.js';

const { check, finish } = createChecker();
const sleep = (ms) => new Promise((resolve) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)));

// a queue whose jobs wait for `release(key)`; `started` lists the keys in the order they began
function gated(limit, outcome = (key) => `answer-${key}`) {
  const started = [];
  const gates = new Map();
  const queue = new StackJobQueue({
    limit,
    label: 'test',
    run: (key) => {
      started.push(key);
      return new Promise((resolve, reject) => gates.set(key, () => {
        try {
          resolve(outcome(key));
        } catch (error) {
          reject(error);
        }
      }));
    },
  });
  return { queue, started, release: (key) => gates.get(key)?.() };
}

// at most `limit` run together, in the order asked; a finished job frees its place
{
  const { queue, started, release } = gated(2);
  const got = [];
  ['a', 'b', 'c', 'd'].forEach((key) => queue.ask(key, null, (answer) => got.push(answer)));
  check(started.join() === 'a,b', `two jobs start at once, in order (${started.join()})`);
  release('a');
  await sleep(20);
  check(started.join() === 'a,b,c' && got.join() === 'answer-a', `a finished job lets the next start (${started.join()} / ${got.join()})`);
  for (const key of ['b', 'c', 'd']) {
    release(key);
    await sleep(20);
  }
  check(got.join() === 'answer-a,answer-b,answer-c,answer-d', 'every key is answered');
  check(queue.peakRunning <= 2, `never more than the limit ran together (${queue.peakRunning})`);
  queue.destroy();
}

// one run per key however many ask; a key answered before answers at once
{
  const { queue, started, release } = gated(3);
  const got = [];
  queue.ask('k', null, (answer) => got.push(`1:${answer}`));
  queue.ask('k', null, (answer) => got.push(`2:${answer}`));
  release('k');
  await sleep(20);
  check(started.length === 1 && got.join() === '1:answer-k,2:answer-k', 'two askers of one key share one run');
  let late = null;
  queue.ask('k', null, (answer) => (late = answer));
  check(late === 'answer-k' && started.length === 1, 'a key answered before answers at once, without a run');
  queue.destroy();
}

// a withdrawn question: a queued job nobody waits for is dropped, a running one finishes
{
  const { queue, started, release } = gated(1);
  const got = [];
  const first = queue.ask('run', null, (answer) => got.push(answer));
  const queued = queue.ask('queued', null, (answer) => got.push(answer));
  const shared = queue.ask('shared', null, (answer) => got.push(`s1:${answer}`));
  queue.ask('shared', null, (answer) => got.push(`s2:${answer}`));
  queued();
  shared();
  first();
  release('run');
  await sleep(20);
  check(started.join() === 'run,shared', `a queued job nobody asks for is never started (${started.join()})`);
  release('shared');
  await sleep(20);
  check(got.join() === 's2:answer-shared', `a job somebody still waits for runs, only for the askers left (${got.join()})`);
  let cached = null;
  queue.ask('run', null, (answer) => (cached = answer));
  check(cached === 'answer-run', 'the answer of a running job whose asker left is kept');
  queue.destroy();
}

// a job that fails answers null and does not block the queue; a null answer is an answer
{
  const { queue, release } = gated(1, (key) => {
    if (key === 'bad') throw new Error('boom');
    return key === 'none' ? null : `answer-${key}`;
  });
  const got = {};
  ['bad', 'none', 'good'].forEach((key) => queue.ask(key, null, (answer) => (got[key] = answer)));
  release('bad');
  await sleep(20);
  release('none');
  await sleep(20);
  release('good');
  await sleep(20);
  check(got.bad === null && got.none === null && got.good === 'answer-good', `a failure answers null and the queue goes on (${JSON.stringify(got)})`);
  queue.destroy();
}

// destroy: pending questions are dropped, nothing is delivered, the run is cancelled
{
  let cancelled = false;
  const queue = new StackJobQueue({
    limit: 1,
    label: 'test',
    run: (key, args, cancellable) =>
      new Promise((resolve, reject) =>
        cancellable.connect(() => {
          cancelled = true;
          reject(new GLib.Error(Gio.io_error_quark(), Gio.IOErrorEnum.CANCELLED, 'cancelled'));
        })
      ),
  });
  let delivered = 0;
  ['a', 'b'].forEach((key) => queue.ask(key, null, () => delivered++));
  queue.destroy();
  await sleep(50);
  check(cancelled && delivered === 0, 'destroy cancels the running job and delivers nothing');
  let after = 'untouched';
  queue.ask('c', null, (answer) => (after = answer));
  check(after === 'untouched', 'asking a destroyed queue does nothing');
}

finish();
