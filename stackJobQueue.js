'use strict';

// stackJobQueue.js - a bounded queue of jobs that each run once per key, for
// the work a Grid dropdown does per sub-folder cell (counting a folder's
// items, drawing its pile: stackFolderPeek.js, stackFolderPile.js).
//
// - at most `limit` jobs run at once, in the order they were asked for;
// - a key is run once per queue however many cells ask: later askers wait for
//   the same answer, and a key answered before answers at once;
// - an asker that is not interested any more (its cell was destroyed, the level
//   was left) calls the `cancel` it got back; a job nobody waits for that has
//   not started is dropped, so the cells on screen never wait behind cells that
//   are gone. A job that already runs finishes and its answer is kept;
// - `destroy` drops everything and cancels what runs, nothing is delivered
//   afterwards.
//
// `run(key, args, cancellable)` does the work and resolves the answer, or
// `null` when there is none; it rejects only for a failure nobody expected
// (logged, the answer is `null`) or when `cancellable` was cancelled.

import Gio from 'gi://Gio';

export class StackJobQueue {
  constructor({ limit, run, label }) {
    this.limit = limit;
    // the most jobs that ever ran together (what the checks look at)
    this.peakRunning = 0;
    this._run = run;
    this._label = label;
    this._answers = new Map();
    this._askers = new Map();
    this._waiting = new Map();
    this._running = 0;
    this._cancellable = new Gio.Cancellable();
  }

  // Calls `done(answer)` once the job of `key` has answered. Returns the
  // function that withdraws the question.
  ask(key, args, done) {
    if (this._cancellable.is_cancelled()) return () => {};
    if (this._answers.has(key)) {
      done(this._answers.get(key));
      return () => {};
    }
    let askers = this._askers.get(key);
    if (!askers) {
      askers = new Set();
      this._askers.set(key, askers);
      this._waiting.set(key, args);
    }
    askers.add(done);
    this._pump();
    return () => this._withdraw(key, done);
  }

  _withdraw(key, done) {
    const askers = this._askers.get(key);
    if (!askers) return;
    askers.delete(done);
    // nobody left to wait for it: a job that has not started never will
    if (askers.size === 0 && this._waiting.delete(key)) this._askers.delete(key);
  }

  _pump() {
    while (this._running < this.limit && this._waiting.size > 0) {
      const [key, args] = this._waiting.entries().next().value;
      this._waiting.delete(key);
      this._running++;
      this.peakRunning = Math.max(this.peakRunning, this._running);
      this._run(key, args, this._cancellable).then(
        (answer) => this._settled(key, answer),
        (error) => {
          if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
            console.error(`d2da: ${this._label}`, error);
          }
          this._settled(key, null);
        }
      );
    }
  }

  _settled(key, answer) {
    this._running--;
    if (this._cancellable.is_cancelled()) return;
    this._answers.set(key, answer);
    const askers = this._askers.get(key) ?? [];
    this._askers.delete(key);
    askers.forEach((done) => done(answer));
    this._pump();
  }

  destroy() {
    this._cancellable.cancel();
    this._waiting.clear();
    this._askers.clear();
    this._answers.clear();
  }
}
