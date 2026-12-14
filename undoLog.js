'use strict';

// Undo / redo bookkeeping for file operations done from the stack dropdown
// (trash, move, copy, rename, new folder). Nothing here touches the filesystem
// or imports gi://: the log only decides which plan the glue must execute
// next, so it can be checked in plain gjs.
//
// Plans are `{ id, seq, dir, op, items }`; `id` ties a plan back to its log entry so
// settle() can find it, `seq` numbers the plans issued for it (only the last one
// settles), `dir` is 'undo' for the inverse that undo() returns and 'redo' for the
// forward plan that redo() returns (the two have different item shapes, so settle
// needs to know which one reported back). Entries and plans are copied on the way
// in and out, so a caller mutating what it got never changes the log. The undo
// stack is trimmed to `limit` after every push and every redo. Entries whose op
// has no inverse (`restore`, unknown) are ignored by push.

const swap = ({ from, to }) => ({ from: to, to: from });

const INVERSE_BUILDERS = {
  trash: (items) => ({ op: 'restore', items: items.map(swap) }),
  move: (items) => ({ op: 'move', items: items.map(swap) }),
  rename: (items) => ({ op: 'rename', items: items.map(swap) }),
  copy: (items) => ({ op: 'trash', items: items.map(({ to }) => ({ from: to })) }),
  mkdir: (items) => ({ op: 'trash', items: items.map(({ to }) => ({ from: to })) }),
};

// The ops whose undo report says where the entry's items really went (the other
// direction of INVERSE_BUILDERS). The inverse of a copy or mkdir is a trash of the
// created path, which cannot end up anywhere else, so those entries keep their
// items.
const ENTRY_FROM_UNDO = new Set(['trash', 'move', 'rename']);

const VERBS = {
  trash: ['Moved', 'to Trash'],
  restore: ['Restored', ''],
  move: ['Moved', ''],
  copy: ['Copied', ''],
  rename: ['Renamed', ''],
};

// Tables are plain objects: an op like '__proto__' or 'constructor' must find
// nothing, not an inherited member.
const isOwn = (table, op) => typeof op === 'string' && Object.hasOwn(table, op);

const copyItems = (items) => items.map((item) => ({ ...item }));

function describeCount(op, count) {
  const [verb, tail] = VERBS[op];
  const noun = count === 1 ? 'item' : 'items';
  return [verb, count, noun, tail].filter((part) => part !== '').join(' ');
}

export class UndoLog {
  #limit;
  #undoStack = [];
  #redoStack = [];
  #nextId = 1;
  #nextSeq = 1;

  constructor(limit = 20) {
    this.#limit = limit;
  }

  push(entry) {
    if (!isOwn(INVERSE_BUILDERS, entry?.op)) return;
    this.#undoStack.push({
      id: this.#nextId++,
      op: entry.op,
      items: copyItems(entry.items ?? []),
    });
    this.#redoStack = [];
    this.#trim();
  }

  canUndo() {
    return this.#undoStack.length > 0;
  }

  canRedo() {
    return this.#redoStack.length > 0;
  }

  undo() {
    const entry = this.#undoStack.pop();
    if (!entry) return null;
    this.#redoStack.push(entry);
    entry.seq = this.#nextSeq++;
    return { id: entry.id, seq: entry.seq, dir: 'undo', ...INVERSE_BUILDERS[entry.op](entry.items) };
  }

  redo() {
    const entry = this.#redoStack.pop();
    if (!entry) return null;
    this.#undoStack.push(entry);
    this.#trim();
    entry.seq = this.#nextSeq++;
    return { id: entry.id, seq: entry.seq, dir: 'redo', op: entry.op, items: copyItems(entry.items) };
  }

  // A failed plan drops its entry. A successful one may carry the paths the
  // operation really produced (a redo renamed `a copy.png` to `a copy 2.png`, an
  // undo restored `a.png` as `a 2.png`); the entry adopts them so its next undo or
  // redo targets the real paths. A plan is only settled while its entry still waits
  // where the plan left it (an undo plan: in the redo stack; a redo plan: in the
  // undo stack) and was not handed out again since
  // (`seq` is the number of the plan issued last for the entry): after an undo and a
  // redo overlapped, an undo repeated before the first reported back, or after a push
  // cleared the redo stack, the late report of the other plan changes nothing.
  settle(plan, ok, actualItems) {
    const entry = this.#pendingEntry(plan);
    if (!entry) return;
    if (ok) {
      this.#adoptItems(entry, plan.dir, actualItems);
      return;
    }
    const keep = (e) => e.id !== entry.id;
    this.#undoStack = this.#undoStack.filter(keep);
    this.#redoStack = this.#redoStack.filter(keep);
  }

  clear() {
    this.#undoStack = [];
    this.#redoStack = [];
  }

  describe(entry) {
    if (entry?.op === 'mkdir') return 'Created folder';
    if (!isOwn(VERBS, entry?.op)) return '';
    return describeCount(entry.op, entry.items?.length ?? 0);
  }

  #pendingEntry(plan) {
    if (!plan || !Number.isInteger(plan.seq)) return undefined;
    if (plan.dir !== 'undo' && plan.dir !== 'redo') return undefined;
    const stack = plan.dir === 'undo' ? this.#redoStack : this.#undoStack;
    return stack.find((entry) => entry.id === plan.id && entry.seq === plan.seq);
  }

  // Only the items the report mentions change: a partial report (some files of a
  // batch were not touched) must not drop the others from the entry. A redo plan
  // repeats the entry's items, so its report is matched on `from`; an undo plan is
  // the inverse, so its `from` is the entry's `to`.
  #adoptItems(entry, dir, actualItems) {
    if (!Array.isArray(actualItems)) return;
    const actual = copyItems(actualItems);
    if (dir === 'undo') {
      if (!ENTRY_FROM_UNDO.has(entry.op)) return;
      entry.items = entry.items.map((old) => {
        const hit = actual.find((item) => item.from === old.to);
        return hit ? swap(hit) : old;
      });
      return;
    }
    // mkdir items have no `from` to match on: its report replaces the entry's
    // items only when it names as many (a partial one changes nothing)
    if (entry.items.some((old) => old.from === undefined)) {
      if (actual.length === entry.items.length) entry.items = actual;
      return;
    }
    entry.items = entry.items.map(
      (old) => actual.find((item) => item.from === old.from) ?? old
    );
  }

  #trim() {
    const excess = this.#undoStack.length - this.#limit;
    if (excess > 0) this.#undoStack.splice(0, excess);
  }
}
