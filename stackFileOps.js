'use strict';

// File operations of the stack dropdowns on GIO: trash, restore from the Trash,
// move, copy, rename, new folder and permanent delete. Every operation that can
// be undone is pushed onto the single shared UndoLog (undoLog.js), and its toast
// carries an Undo button; undo() and redo() run the plan the log hands out and
// report back with settle(). The decisions (names, texts, which trash entry) are
// pure and live in stackFileOpsRules.js; this file imports no Shell namespace, so
// the checks run it as it is against a temporary folder.
//
// Shell glue is passed in and may be partial (every use is optional-chained):
//   toast       { show(text, { actionLabel, onAction, error, timeoutMs }), progress(text) }
//   clipboard   the stackClipboardGlue.js object (paste, cut tracking)
//   dialogs     { confirmDelete(names, { noTrash }) -> Promise<boolean> }
//   trashLister () -> Promise<[{ location, origPath, deletionDate }]>: what the Trash
//               holds (default: GVfs `trash:///`, else the home Trash directory)
//
// Items are recorded as paths (or URIs for what has no path: `trash:///a.txt`).
// A trash entry records the original path as `from` and the Trash location as
// `to`; undo moves it back byte for byte and, when the original name is taken
// again, keeps both (`a 2.txt`). The Trash location comes from `trash:///` (GVfs)
// or, where GVfs is absent, from the home Trash directory read directly.
//
// Operations delegated to Nautilus are not recorded (its own undo covers them).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { UndoLog } from './undoLog.js';
import { pasteMode } from './stackClipboard.js';
import { uniqueName } from './uniqueName.js';
import {
  PROGRESS_AFTER_MS,
  TOAST_NOTICE_MS,
  TOAST_UNDO_MS,
  baseName,
  failureSummary,
  newFolderName,
  parseTrashInfo,
  pickTrashEntry,
  refKind,
  renameTarget,
  renamedText,
  transferDecision,
  trashInfoPathFor,
  trashedText,
} from './stackFileOpsRules.js';

for (const method of [
  'trash_async',
  'make_directory_async',
  'delete_async',
  'copy_async',
  'move_async',
  'query_info_async',
  'enumerate_children_async',
]) {
  Gio._promisify(Gio.File.prototype, method);
}
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');

const PRIORITY = GLib.PRIORITY_DEFAULT;
const NOFOLLOW = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;
const COPY_FLAGS = Gio.FileCopyFlags.NOFOLLOW_SYMLINKS | Gio.FileCopyFlags.ALL_METADATA;
const BATCH = 100;
const FREE_NAME_TRIES = 5;

const errorMatches = (error, code) => error?.matches?.(Gio.IOErrorEnum, code) === true;

export function fileOf(ref) {
  return refKind(ref) === 'uri' ? Gio.File.new_for_uri(ref) : Gio.File.new_for_path(ref);
}

export function refOf(file) {
  return file.get_path() ?? file.get_uri();
}

// Does anything (a dangling link included) stand at this place?
function occupied(file) {
  try {
    file.query_info('standard::type', NOFOLLOW, null);
    return true;
  } catch (error) {
    if (errorMatches(error, Gio.IOErrorEnum.NOT_FOUND)) return false;
    throw error;
  }
}

async function isDirectory(file) {
  const info = await file.query_info_async('standard::type', NOFOLLOW, PRIORITY, null);
  return info.get_file_type() === Gio.FileType.DIRECTORY;
}

async function children(dir) {
  const enumerator = await dir.enumerate_children_async(
    'standard::name',
    NOFOLLOW,
    PRIORITY,
    null
  );
  const out = [];
  for (;;) {
    const infos = await enumerator.next_files_async(BATCH, PRIORITY, null);
    if (infos.length === 0) break;
    infos.forEach((info) => out.push(dir.get_child(info.get_name())));
  }
  enumerator.close(null);
  return out;
}

async function deleteTree(file) {
  if (await isDirectory(file)) {
    for (const child of await children(file)) await deleteTree(child);
  }
  await file.delete_async(PRIORITY, null);
}

async function copyTree(source, target) {
  if (await isDirectory(source)) {
    await target.make_directory_async(PRIORITY, null);
    for (const child of await children(source)) {
      await copyTree(child, target.get_child(child.get_basename()));
    }
    return;
  }
  await source.copy_async(target, COPY_FLAGS, PRIORITY, null, null);
}

// One file or folder to `target`, never over an existing one. Folders across file
// systems are copied and then deleted (GIO refuses them with WOULD_RECURSE).
async function moveTree(source, target) {
  try {
    await source.move_async(target, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS, PRIORITY, null, null);
  } catch (error) {
    if (!errorMatches(error, Gio.IOErrorEnum.WOULD_RECURSE)) throw error;
    await copyTree(source, target);
    await deleteTree(source);
  }
}

// Runs `action(file)` for the first free `name` in `dir` (the series of
// uniqueName); a name taken meanwhile by someone else is skipped, never overwritten.
async function placeUnique(dir, name, style, action) {
  const lost = new Set();
  const taken = (candidate) => lost.has(candidate) || occupied(dir.get_child(candidate));
  for (let attempt = 0; attempt < FREE_NAME_TRIES; attempt++) {
    const chosen = uniqueName(name, taken, style);
    const target = dir.get_child(chosen);
    try {
      await action(target);
      return target;
    } catch (error) {
      if (!errorMatches(error, Gio.IOErrorEnum.EXISTS)) throw error;
      lost.add(chosen);
    }
  }
  throw new Error(`no free name for "${name}" in ${dir.get_parse_name()}`);
}

// ---- the Trash -------------------------------------------------------------

function localTrashDir() {
  return GLib.build_filenamev([GLib.get_user_data_dir(), 'Trash']);
}

// What the Trash holds, from GVfs `trash:///`: `{ location, origPath, deletionDate }`.
async function listGvfsTrash() {
  const root = Gio.File.new_for_uri('trash:///');
  const enumerator = await root.enumerate_children_async(
    'standard::name,trash::orig-path,trash::deletion-date',
    NOFOLLOW,
    PRIORITY,
    null
  );
  const out = [];
  for (;;) {
    const infos = await enumerator.next_files_async(BATCH, PRIORITY, null);
    if (infos.length === 0) break;
    for (const info of infos) {
      out.push({
        location: root.get_child(info.get_name()).get_uri(),
        origPath: info.get_attribute_byte_string('trash::orig-path') ?? '',
        deletionDate: info.get_attribute_string('trash::deletion-date') ?? '',
      });
    }
  }
  enumerator.close(null);
  return out;
}

// The home Trash read directly (no GVfs): `.trashinfo` files next to `files/`.
export async function listLocalTrash() {
  const dir = localTrashDir();
  const infoDir = Gio.File.new_for_path(`${dir}/info`);
  if (!occupied(infoDir)) return [];
  const out = [];
  for (const file of await children(infoDir)) {
    const name = file.get_basename();
    if (!name.endsWith('.trashinfo')) continue;
    const [, bytes] = file.load_contents(null);
    const parsed = parseTrashInfo(new TextDecoder().decode(bytes));
    if (!parsed) continue;
    const entry = name.slice(0, -'.trashinfo'.length);
    out.push({ location: `${dir}/files/${entry}`, ...parsed });
  }
  return out;
}

export async function listTrash() {
  try {
    return await listGvfsTrash();
  } catch {
    return listLocalTrash();
  }
}

async function listTrashOrNull(lister) {
  try {
    return await lister();
  } catch (error) {
    console.error('hyperdock: listing the Trash', error);
    return null;
  }
}

// Moves a trashed item back to `origRef`; the name is kept-both when it is taken.
// A restore from the local Trash directory also deletes the `.trashinfo`.
async function restoreItem({ from, to }) {
  const source = fileOf(from);
  if (!occupied(source)) throw new Error('it is no longer in the Trash');
  const wanted = fileOf(to);
  const parent = wanted.get_parent();
  if (!parent) throw new Error('there is no folder to restore it into');
  if (!occupied(parent)) parent.make_directory_with_parents(null);
  const target = await placeUnique(parent, wanted.get_basename(), 'keep-both', (dest) =>
    moveTree(source, dest)
  );
  const info = refKind(from) === 'path' ? trashInfoPathFor(from) : null;
  if (info) {
    try {
      Gio.File.new_for_path(info).delete(null);
    } catch (error) {
      console.error('hyperdock: removing the .trashinfo of a restored item', error);
    }
  }
  return { from, to: refOf(target) };
}

// ---- the engine: plans -> filesystem ---------------------------------------------

// `{ items, failures }`: `items` is what really happened, in the shape of the
// plan's own items; `failures` are `{ name, message }`.
async function eachItem(items, work, tick) {
  const done = [];
  const failures = [];
  for (const item of items) {
    try {
      done.push(await work(item));
    } catch (error) {
      failures.push({
        name: baseName(item.to ?? item.from ?? ''),
        message: error?.message ?? String(error),
      });
    }
    tick?.();
  }
  return { items: done, failures };
}

async function trashBatch(refs, tick, lister) {
  const before = await listTrashOrNull(lister);
  const claimed = new Set((before ?? []).map((entry) => entry.location));
  const unsupported = [];
  const trashed = await eachItem(
    refs.map((from) => ({ from })),
    async ({ from }) => {
      try {
        await fileOf(from).trash_async(PRIORITY, null);
      } catch (error) {
        if (errorMatches(error, Gio.IOErrorEnum.NOT_SUPPORTED)) {
          unsupported.push(from);
          return null;
        }
        throw error;
      }
      return { from };
    },
    tick
  );
  const items = trashed.items.filter(Boolean);
  const after = items.length > 0 ? await listTrashOrNull(lister) : null;
  const located = items.map((item) => {
    const entry = after ? pickTrashEntry(after, item.from, claimed) : null;
    if (entry) claimed.add(entry.location);
    return entry ? { from: item.from, to: entry.location } : { from: item.from };
  });
  return { items: located, failures: trashed.failures, unsupported };
}

async function runPlan(plan, tick, lister) {
  const items = plan.items;
  switch (plan.op) {
    case 'restore':
      return eachItem(items, restoreItem, tick);
    case 'trash': {
      const { items: done, failures, unsupported } = await trashBatch(
        items.map(({ from }) => from),
        tick,
        lister
      );
      unsupported.forEach((from) =>
        failures.push({ name: baseName(from), message: 'there is no Trash on this drive' })
      );
      return { items: done, failures };
    }
    case 'move':
    case 'rename':
      return eachItem(items, (item) => relocate(item, 'keep-both'), tick);
    case 'copy':
      return eachItem(items, (item) => duplicate(item), tick);
    case 'mkdir':
      return eachItem(items, ({ to }) => makeFolderAt(to), tick);
    default:
      return { items: [], failures: [{ name: plan.op, message: 'unknown operation' }] };
  }
}

async function relocate({ from, to }, style) {
  const target = fileOf(to);
  const dir = target.get_parent();
  const source = fileOf(from);
  const landed = await placeUnique(dir, target.get_basename(), style, (dest) => moveTree(source, dest));
  return { from, to: refOf(landed) };
}

async function duplicate({ from, to }) {
  const target = fileOf(to);
  const source = fileOf(from);
  const landed = await placeUnique(target.get_parent(), target.get_basename(), 'keep-both', (dest) =>
    copyTree(source, dest)
  );
  return { from, to: refOf(landed) };
}

async function makeFolderAt(to) {
  const target = fileOf(to);
  const landed = await placeUnique(target.get_parent(), target.get_basename(), 'keep-both', (dest) =>
    dest.make_directory_async(PRIORITY, null)
  );
  return { to: refOf(landed) };
}

// ---- the object the extension owns -----------------------------------------------

export class StackFileOps {
  #log;
  #toast;
  #dialogs;
  #listTrash;
  #tail = Promise.resolve();

  // `clipboard` is public: the dropdown reads cutUris() and connects to cut-changed.
  constructor({
    log = new UndoLog(),
    toast = null,
    clipboard = null,
    dialogs = null,
    trashLister = listTrash,
  } = {}) {
    this.#log = log;
    this.#toast = toast;
    this.clipboard = clipboard;
    this.#dialogs = dialogs;
    this.#listTrash = trashLister;
  }

  get log() {
    return this.#log;
  }

  canUndo() {
    return this.#log.canUndo();
  }

  canRedo() {
    return this.#log.canRedo();
  }

  // A plain two-second toast without Undo: refusals, failures and notes.
  notify(text, { error = false } = {}) {
    this.#toast?.show(text, { error, timeoutMs: TOAST_NOTICE_MS });
  }

  // For an operation somebody else already did (a drop, a transfer): log it so
  // Undo works and show its toast. `text` replaces the log's wording.
  record(entry, text) {
    if (!entry?.items?.length) return;
    this.#log.push(entry);
    if (!this.#log.canUndo()) return;
    this.#showUndoable(text ?? this.#log.describe(entry));
  }

  // Moves the items to the Trash. Resolves to the paths that were trashed.
  async trash(refs) {
    const list = [...new Set(refs)];
    if (list.length === 0) return [];
    return this.#serial(async () => {
      const result = await this.#withProgress('Moving to Trash', list.length, (tick) =>
        trashBatch(list, tick, this.#listTrash)
      );
      const recorded = result.items.filter((item) => item.to !== undefined);
      if (recorded.length > 0) {
        this.#log.push({ op: 'trash', items: recorded });
      }
      if (result.items.length > 0 && result.failures.length === 0) {
        this.#announceTrashed(result.items.length, recorded.length);
      }
      if (result.failures.length > 0) {
        this.#toast?.show(failureSummary('trash', result.failures), { error: true });
      }
      const gone = result.items.map((item) => item.from);
      if (result.unsupported.length > 0) {
        gone.push(...(await this.#deleteAfterConfirm(result.unsupported, true)));
      }
      return gone;
    });
  }

  // Permanently deletes after the confirmation dialog; not undoable. Resolves to
  // the deleted paths ([] when the user declined).
  async deletePermanently(refs) {
    return this.#serial(() => this.#deleteAfterConfirm([...new Set(refs)], false));
  }

  async move(refs, destRef) {
    return (await this.#transfer('move', refs, destRef)).paths;
  }

  async copy(refs, destRef) {
    return (await this.#transfer('copy', refs, destRef)).paths;
  }

  // Reads the clipboard and pastes into the folder; a cut is moved and the
  // clipboard cleared afterwards (only when every item went through).
  async paste(destRef) {
    const parsed = await this.clipboard?.read();
    if (!parsed) {
      this.notify('Nothing to paste');
      return [];
    }
    const { paths, failed } = await this.#transfer(pasteMode(parsed), parsed.uris, destRef);
    if (parsed.cut && !failed) this.clipboard?.clearClipboard();
    return paths;
  }

  // Resolves to the new path, or null when nothing changed.
  async rename(ref, typedName) {
    return this.#serial(async () => {
      const file = fileOf(ref);
      const parent = file.get_parent();
      const oldName = file.get_basename();
      if (!parent) {
        this.notify(failureSummary('rename', [{ name: oldName, message: 'it has no folder' }]), {
          error: true,
        });
        return null;
      }
      const decision = renameTarget(oldName, typedName, (n) => occupied(parent.get_child(n)));
      if (decision.noop) return null;
      if (decision.error) {
        this.notify(failureSummary('rename', [{ name: oldName, message: decision.error }]), {
          error: true,
        });
        return null;
      }
      const result = await eachItem(
        [{ from: ref, to: refOf(parent.get_child(decision.name)) }],
        (item) => relocate(item, 'keep-both')
      );
      const paths = this.#finish('rename', result, (done) => {
        const newName = baseName(done[0].to);
        return renamedText(oldName, newName, newName !== typedName);
      });
      return paths[0] ?? null;
    });
  }

  // Resolves to the path of the new folder, or null on failure.
  async newFolder(parentRef, name = null) {
    return this.#serial(async () => {
      const parent = fileOf(parentRef);
      const chosen = name ?? newFolderName((n) => occupied(parent.get_child(n)));
      const result = await eachItem([{ to: refOf(parent.get_child(chosen)) }], ({ to }) =>
        makeFolderAt(to)
      );
      const paths = await this.#finish('mkdir', result);
      return paths[0] ?? null;
    });
  }

  undo() {
    return this.#step('undo');
  }

  redo() {
    return this.#step('redo');
  }

  // ---- internals ----------------------------------------------------------

  #serial(task) {
    const run = this.#tail.then(task);
    this.#tail = run.catch(() => {});
    return run;
  }

  #showUndoable(text) {
    this.#toast?.show(text, {
      actionLabel: 'Undo',
      onAction: () => this.undo(),
      timeoutMs: TOAST_UNDO_MS,
    });
  }

  #announceTrashed(total, restorable) {
    const text = trashedText(total, restorable);
    if (restorable > 0) this.#showUndoable(text);
    else this.#toast?.show(text, { timeoutMs: TOAST_NOTICE_MS });
  }

  // Logs what an operation did and says so; resolves to the paths it produced. A
  // failed item is named in an error toast, and what succeeded stays done and
  // undoable.
  #finish(op, result, textFor) {
    const { items, failures } = result;
    if (items.length > 0) {
      this.#log.push({ op, items });
      if (failures.length === 0) {
        this.#showUndoable(textFor ? textFor(items) : this.#log.describe({ op, items }));
      }
    }
    if (failures.length > 0) this.#toast?.show(failureSummary(op, failures), { error: true });
    return items.map((item) => item.to);
  }

  async #transfer(mode, refs, destRef) {
    return this.#serial(async () => {
      const dest = fileOf(destRef);
      const prepared = [];
      const refused = [];
      for (const ref of refs) {
        const source = fileOf(ref);
        const decision = transferDecision({
          mode,
          inOwnFolder: source.get_parent()?.equal(dest) === true,
          intoItself: source.equal(dest) || dest.has_prefix(source),
        });
        if (decision.action === 'skip') continue;
        if (decision.action === 'refuse') {
          refused.push({ name: source.get_basename(), message: decision.message });
          continue;
        }
        prepared.push({ source, style: decision.style });
      }
      const result = await this.#withProgress(
        mode === 'move' ? 'Moving' : 'Copying',
        prepared.length,
        (tick) =>
          eachItem(
            prepared.map(({ source, style }) => ({ from: refOf(source), style })),
            async ({ from, style }) => {
              const source = fileOf(from);
              const landed = await placeUnique(dest, source.get_basename(), style, (target) =>
                mode === 'move' ? moveTree(source, target) : copyTree(source, target)
              );
              return { from, to: refOf(landed) };
            },
            tick
          )
      );
      result.failures.push(...refused);
      return { paths: this.#finish(mode, result), failed: result.failures.length > 0 };
    });
  }

  async #deleteAfterConfirm(refs, noTrash) {
    if (refs.length === 0) return [];
    const names = refs.map((ref) => baseName(ref));
    const confirmed = await this.#dialogs?.confirmDelete(names, { noTrash });
    if (!confirmed) return [];
    const result = await eachItem(refs.map((from) => ({ from })), async ({ from }) => {
      await deleteTree(fileOf(from));
      return { from };
    });
    if (result.failures.length > 0) {
      this.#toast?.show(failureSummary('delete', result.failures), { error: true });
    }
    return result.items.map((item) => item.from);
  }

  // Shows a progress bar when `work` is still running after PROGRESS_AFTER_MS.
  async #withProgress(text, total, work) {
    let done = 0;
    let handle = null;
    let timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PROGRESS_AFTER_MS, () => {
      timer = 0;
      handle = this.#toast?.progress?.(text) ?? null;
      handle?.setFraction(total === 0 ? 0 : done / total);
      return GLib.SOURCE_REMOVE;
    });
    try {
      return await work(() => {
        done += 1;
        handle?.setFraction(done / total);
      });
    } finally {
      if (timer !== 0) GLib.source_remove(timer);
      handle?.close();
    }
  }

  // Runs the next undo or redo plan of the log and reports back. Resolves to
  // whether the whole plan ran.
  #step(dir) {
    return this.#serial(async () => {
      const plan = dir === 'undo' ? this.#log.undo() : this.#log.redo();
      if (!plan) {
        this.notify(dir === 'undo' ? 'Nothing to undo' : 'Nothing to redo');
        return false;
      }
      const { items, failures } = await runPlan(plan, undefined, this.#listTrash);
      const ok = failures.length === 0 && items.length > 0;
      this.#log.settle(plan, ok, ok ? items : undefined);
      if (!ok) {
        this.#toast?.show(
          failureSummary(plan.op, failures.length > 0 ? failures : [{ name: plan.op, message: '' }]),
          { error: true }
        );
        return false;
      }
      this.#toast?.show(this.#log.describe({ op: plan.op, items }), {
        actionLabel: dir === 'undo' ? 'Redo' : 'Undo',
        onAction: () => (dir === 'undo' ? this.redo() : this.undo()),
        timeoutMs: TOAST_UNDO_MS,
      });
      return true;
    });
  }
}
