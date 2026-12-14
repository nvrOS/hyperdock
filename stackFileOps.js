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
  UNDOABLE_OPS,
} from './stackFileOpsRules.js';

for (const method of [
  'trash_async',
  'make_directory_async',
  'delete_async',
  'copy_async',
  'move_async',
  'query_info_async',
  'enumerate_children_async',
  'load_contents_async',
]) {
  Gio._promisify(Gio.File.prototype, method);
}
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async');

const PRIORITY = GLib.PRIORITY_DEFAULT;
const NOFOLLOW = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;
const COPY_FLAGS = Gio.FileCopyFlags.NOFOLLOW_SYMLINKS | Gio.FileCopyFlags.ALL_METADATA;
const BATCH = 100;
const FREE_NAME_TRIES = 5;
const LOCATE_RETRIES = 4;
const LOCATE_DELAY_MS = 150;
const CHILD_ATTRS = 'standard::name,id::file,id::filesystem';

// Everything below that touches the disk uses the *_async calls: this runs on the
// Shell's main thread, where a blocking call on a slow or network drive freezes the
// whole desktop. The path helpers (get_parent, get_child, equal, has_prefix) never
// touch the disk. GIO has no async `make_directory_with_parents`: ensureDirectory
// builds it from make_directory_async.

const errorMatches = (error, code) => error?.matches?.(Gio.IOErrorEnum, code) === true;

export function fileOf(ref) {
  return refKind(ref) === 'uri' ? Gio.File.new_for_uri(ref) : Gio.File.new_for_path(ref);
}

export function refOf(file) {
  return file.get_path() ?? file.get_uri();
}

// Does anything (a dangling link included) stand at this place?
async function occupied(file) {
  try {
    await file.query_info_async('standard::type', NOFOLLOW, PRIORITY, null);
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

// `fs:file`, or null when the backend (GVfs sftp/smb/mtp) gives no ids.
const identityOfInfo = (info) => {
  const filesystem = info.get_attribute_string('id::filesystem');
  const file = info.get_attribute_string('id::file');
  return filesystem && file ? `${filesystem}:${file}` : null;
};

// Which file this really is, symlinks resolved (two paths of one folder agree).
async function identityOf(file, identify = identityOfInfo) {
  const info = await file.query_info_async(
    'id::file,id::filesystem',
    Gio.FileQueryInfoFlags.NONE,
    PRIORITY,
    null
  );
  return identify(info);
}

// `[{ name, id }]` of what a folder holds (links are not followed).
async function listChildren(dir, identify = identityOfInfo) {
  const enumerator = await dir.enumerate_children_async(CHILD_ATTRS, NOFOLLOW, PRIORITY, null);
  const out = [];
  try {
    for (;;) {
      const infos = await enumerator.next_files_async(BATCH, PRIORITY, null);
      if (infos.length === 0) break;
      infos.forEach((info) => out.push({ name: info.get_name(), id: identify(info) }));
    }
  } finally {
    await enumerator.close_async(PRIORITY, null);
  }
  return out;
}

async function children(dir) {
  return (await listChildren(dir)).map(({ name }) => dir.get_child(name));
}

// The names in a folder, for uniqueName.
async function namesIn(dir) {
  return new Set((await listChildren(dir)).map(({ name }) => name));
}

async function ensureDirectory(dir) {
  if (await occupied(dir)) return;
  const parent = dir.get_parent();
  if (parent) await ensureDirectory(parent);
  try {
    await dir.make_directory_async(PRIORITY, null);
  } catch (error) {
    if (!errorMatches(error, Gio.IOErrorEnum.EXISTS)) throw error;
  }
}

async function deleteTree(file) {
  if (await isDirectory(file)) {
    for (const child of await children(file)) await deleteTree(child);
  }
  await file.delete_async(PRIORITY, null);
}

// Removes what a failed copy left behind; a failure here is only logged (the copy's
// own error is the one the user needs).
async function discard(file) {
  try {
    await deleteTree(file);
  } catch (error) {
    if (!errorMatches(error, Gio.IOErrorEnum.NOT_FOUND)) {
      console.error('hyperdock: removing the leftovers of a failed copy', error);
    }
  }
}

// Copies a file or a folder with its content to `target` (which must not exist). A
// copy that fails leaves nothing of itself behind. `skipId` is the identity of the
// top target folder: when the destination resolves (through a symlink) into the
// folder being copied, the new folder shows up among the source's children and is
// skipped, else the copy would copy itself forever. A backend that reports no
// identity (null) never skips: a missing id must not drop a child from the copy.
// `identify` turns a file info into that identity (a parameter for the checks).
async function copyTree(source, target, skipId = null, identify = identityOfInfo) {
  if (await isDirectory(source)) {
    await target.make_directory_async(PRIORITY, null);
    try {
      const skip = skipId ?? (await identityOf(target, identify));
      for (const child of await listChildren(source, identify)) {
        if (skip !== null && child.id === skip) continue;
        await copyTree(source.get_child(child.name), target.get_child(child.name), skip, identify);
      }
    } catch (error) {
      await discard(target);
      throw error;
    }
    return;
  }
  try {
    await source.copy_async(target, COPY_FLAGS, PRIORITY, null, null);
  } catch (error) {
    // EXISTS: the place belongs to somebody else, nothing of ours is there
    if (!errorMatches(error, Gio.IOErrorEnum.EXISTS)) await discard(target);
    throw error;
  }
}

const nativeMove = (source, target) =>
  source.move_async(target, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS, PRIORITY, null, null);

// One file or folder to `target`, never over an existing one. A folder across file
// systems is copied and then deleted (GIO refuses it with WOULD_RECURSE). `move` is
// a parameter so a check can simulate that refusal on one file system.
export async function moveTree(source, target, move = nativeMove, identify = identityOfInfo) {
  try {
    await move(source, target);
  } catch (error) {
    if (!errorMatches(error, Gio.IOErrorEnum.WOULD_RECURSE)) throw error;
    await copyTree(source, target, null, identify);
    // When deleting the original fails halfway both copies stay: nothing is lost.
    await deleteTree(source);
  }
}

// Runs `action(file)` for the first free `name` in `dir` (the series of
// uniqueName); a name taken meanwhile by someone else is skipped, never overwritten.
async function placeUnique(dir, name, style, action) {
  const names = await namesIn(dir);
  const taken = (candidate) => names.has(candidate);
  for (let attempt = 0; attempt < FREE_NAME_TRIES; attempt++) {
    const chosen = uniqueName(name, taken, style);
    const target = dir.get_child(chosen);
    try {
      await action(target);
      return target;
    } catch (error) {
      if (!errorMatches(error, Gio.IOErrorEnum.EXISTS) && !errorMatches(error, Gio.IOErrorEnum.WOULD_MERGE)) {
        throw error;
      }
      names.add(chosen);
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
  try {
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
  } finally {
    await enumerator.close_async(PRIORITY, null);
  }
  return out;
}

// The home Trash read directly (no GVfs): `.trashinfo` files next to `files/`.
export async function listLocalTrash() {
  const dir = localTrashDir();
  const infoDir = Gio.File.new_for_path(`${dir}/info`);
  if (!(await occupied(infoDir))) return [];
  const decoder = new TextDecoder();
  const out = [];
  for (const file of await children(infoDir)) {
    const name = file.get_basename();
    if (!name.endsWith('.trashinfo')) continue;
    const [bytes] = await file.load_contents_async(null);
    const parsed = parseTrashInfo(decoder.decode(bytes));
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
  if (!(await occupied(source))) throw new Error('it is no longer in the Trash');
  const wanted = fileOf(to);
  const parent = wanted.get_parent();
  if (!parent) throw new Error('there is no folder to restore it into');
  await ensureDirectory(parent);
  const target = await placeUnique(parent, wanted.get_basename(), 'keep-both', (dest) =>
    moveTree(source, dest)
  );
  const info = refKind(from) === 'path' ? trashInfoPathFor(from) : null;
  if (info) {
    try {
      await Gio.File.new_for_path(info).delete_async(PRIORITY, null);
    } catch (error) {
      console.error('hyperdock: removing the .trashinfo of a restored item', error);
    }
  }
  return { from, to: refOf(target) };
}

// ---- the engine: plans -> filesystem ---------------------------------------------

// `{ items, failures }`: `items` is what really happened, in the shape of the
// plan's own items; `failures` are `{ name, message }`. A failure names the
// file the user acted on (`nameOf`): the source of a move or rename, the created
// path of a new folder.
async function eachItem(items, work, tick, nameOf = (item) => item.from ?? item.to ?? '') {
  const done = [];
  const failures = [];
  for (const item of items) {
    try {
      done.push(await work(item));
    } catch (error) {
      failures.push({ name: baseName(nameOf(item)), message: error?.message ?? String(error) });
    }
    tick?.();
  }
  return { items: done, failures };
}

const sleep = (ms) =>
  new Promise((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    });
  });

// Where each just-trashed path now is in the Trash: `Map(from -> location)`. The
// listing (GVfs's `trash:///` in particular) can trail the trash call by a moment,
// so what is missing is looked for again a few times; a listing that fails outright
// is not retried (the items then simply cannot be undone).
async function locateInTrash(froms, claimed, lister) {
  const found = new Map();
  for (let attempt = 0; attempt <= LOCATE_RETRIES && found.size < froms.length; attempt++) {
    if (attempt > 0) await sleep(LOCATE_DELAY_MS);
    const listing = await listTrashOrNull(lister);
    if (listing === null) break;
    for (const from of froms) {
      if (found.has(from)) continue;
      const entry = pickTrashEntry(listing, fileOf(from).get_path() ?? from, claimed);
      if (!entry) continue;
      claimed.add(entry.location);
      found.set(from, entry.location);
    }
  }
  return found;
}

async function trashBatch(refs, tick, lister) {
  const before = await listTrashOrNull(lister);
  // Without the listing from before the call a stale entry of the same original
  // path could be taken for the new one: such items are not given a location (and
  // so are not undoable) rather than risk restoring the wrong file.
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
  const found =
    items.length > 0 && before !== null ? await locateInTrash(items.map((i) => i.from), claimed, lister) : new Map();
  const located = items.map((item) =>
    found.has(item.from) ? { from: item.from, to: found.get(item.from) } : { from: item.from }
  );
  return { items: located, failures: trashed.failures, unsupported };
}

async function runPlan(plan, tick, lister) {
  const items = plan.items;
  switch (plan.op) {
    case 'restore':
      return eachItem(items, restoreItem, tick, (item) => item.to);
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
      return eachItem(items, (item) => relocate(item), tick);
    case 'copy':
      return eachItem(items, (item) => duplicate(item), tick);
    case 'mkdir':
      return eachItem(items, ({ to }) => makeFolderAt(to), tick);
    default:
      return { items: [], failures: [{ name: plan.op, message: 'unknown operation' }] };
  }
}

async function relocate({ from, to }) {
  const target = fileOf(to);
  const dir = target.get_parent();
  const source = fileOf(from);
  const landed = await placeUnique(dir, target.get_basename(), 'keep-both', (dest) => moveTree(source, dest));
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
    const wording = text ?? this.#log.describe(entry);
    // the log ignores an op it cannot invert: an Undo button would do nothing
    if (UNDOABLE_OPS.has(entry.op) && this.#log.canUndo()) this.#showUndoable(wording);
    else this.notify(wording);
  }

  // Moves the items to the Trash. Resolves to the paths that were trashed.
  async trash(refs) {
    const list = [...new Set(refs.map((ref) => refOf(fileOf(ref))))];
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
  // clipboard cleared afterwards, when every item went through and the clipboard
  // still holds that cut (something copied meanwhile is left alone).
  async paste(destRef) {
    const parsed = await this.clipboard?.read();
    if (!parsed) {
      this.notify('Nothing to paste');
      return [];
    }
    const { paths, failed } = await this.#transfer(pasteMode(parsed), parsed.uris, destRef);
    if (parsed.cut && !failed && paths.length > 0) await this.clipboard?.clearIfHolding(parsed);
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
      let siblings;
      try {
        siblings = await namesIn(parent);
      } catch (error) {
        this.notify(failureSummary('rename', [{ name: oldName, message: error?.message ?? String(error) }]), {
          error: true,
        });
        return null;
      }
      const decision = renameTarget(oldName, typedName, siblings);
      if (decision.noop) return null;
      if (decision.error) {
        this.notify(failureSummary('rename', [{ name: oldName, message: decision.error }]), {
          error: true,
        });
        return null;
      }
      const result = await eachItem(
        [{ from: ref, to: refOf(parent.get_child(decision.name)) }],
        (item) => relocate(item)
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
      let chosen = name;
      if (chosen === null) {
        try {
          chosen = newFolderName(await namesIn(parent));
        } catch (error) {
          this.notify(
            failureSummary('mkdir', [{ name: parent.get_basename() ?? '', message: error?.message ?? String(error) }]),
            { error: true }
          );
          return null;
        }
      }
      const result = await eachItem([{ to: refOf(parent.get_child(chosen)) }], ({ to }) =>
        makeFolderAt(to)
      );
      const paths = this.#finish('mkdir', result);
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
      const ran = failures.length === 0 && items.length > 0;
      // A redo of a trash whose Trash listing failed has no restore location for the
      // entry to adopt (its old one is gone): the entry is dropped, the move stands.
      const located = plan.dir !== 'redo' || plan.op !== 'trash' || items.every((i) => i.to !== undefined);
      this.#log.settle(plan, ran && located, ran && located ? items : undefined);
      if (!ran) {
        this.#toast?.show(
          failureSummary(plan.op, failures.length > 0 ? failures : [{ name: plan.op, message: '' }]),
          { error: true }
        );
        return false;
      }
      if (!located) {
        this.#toast?.show(trashedText(items.length, 0), { timeoutMs: TOAST_NOTICE_MS });
        return true;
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
