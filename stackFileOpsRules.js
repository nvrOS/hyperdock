'use strict';

// What the stack file operations decide, as pure text and data (no gi:// imports,
// so gjs checks run it as it is): which trash entry is the one just trashed, which
// name a restored, pasted, renamed or new item gets, what the toasts and the
// permanent-delete dialog say, how a clipboard is read when several formats
// are offered, which URIs are cut, and where the toast stands. stackFileOps.js
// (Gio) and the Shell glue (stackToast.js, stackDialogs.js, stackClipboardGlue.js)
// only do what these functions return.
//
// Choices where the design document (section 9) is silent:
//  - The text/uri-list and text/plain fallbacks of a paste accept file: URIs and
//    absolute paths only: a copied web link is not a file to paste. The
//    x-special/gnome-copied-files payload keeps any URI scheme (Nautilus copies
//    from sftp:, smb:, mtp: too).
//  - A name entered for a rename is taken as typed (no trimming of inner spaces)
//    but must be a single path component of at most 255 UTF-8 bytes.

import { fileUri, parseCopiedFiles, parseUriList } from './stackClipboard.js';
import { uniqueName } from './uniqueName.js';

export const TOAST_UNDO_MS = 6000;
export const TOAST_NOTICE_MS = 2000;
export const PROGRESS_AFTER_MS = 700;
export const NEW_FOLDER_NAME = 'untitled folder';
// The ops the shared UndoLog can invert; any other op gets a plain note, no Undo.
export const UNDOABLE_OPS = new Set(['trash', 'move', 'copy', 'rename', 'mkdir']);

const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]+:/;
const NAME_MAX_BYTES = 255;
const SHORT_NAME_CHARS = 48;
const encoder = new TextEncoder();

// 'uri' for `scheme:...`, 'path' for everything else (callers pass absolute paths).
export function refKind(ref) {
  return !String(ref).startsWith('/') && SCHEME_RE.test(ref) ? 'uri' : 'path';
}

// The form two references to one file agree on (the cut set compares these).
export function normalizeRef(ref) {
  return refKind(ref) === 'uri' ? String(ref) : fileUri(ref);
}

// The last component; a URI's is percent-decoded (it is shown in messages).
export function baseName(ref) {
  const text = String(ref).replace(/\/+$/, '');
  const last = text.slice(text.lastIndexOf('/') + 1);
  if (refKind(ref) !== 'uri') return last;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

export function dirName(ref) {
  const text = String(ref).replace(/\/+$/, '');
  const cut = text.lastIndexOf('/');
  return cut <= 0 ? '/' : text.slice(0, cut);
}

// A long name for a dialog or a toast: the start and the end are kept (the end
// tells screenshots apart).
export function shortName(name) {
  const chars = [...name];
  if (chars.length <= SHORT_NAME_CHARS) return name;
  const keep = SHORT_NAME_CHARS - 1;
  const head = Math.ceil(keep / 2);
  return `${chars.slice(0, head).join('')}\u2026${chars.slice(chars.length - (keep - head)).join('')}`;
}

// ---- trash ----------------------------------------------------------------

// One `.trashinfo` file of the freedesktop trash spec: the original absolute path
// (percent-encoded in the file) and the deletion date. null for anything else.
export function parseTrashInfo(text) {
  if (typeof text !== 'string') return null;
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== '[Trash Info]') return null;
  const value = (key) => lines.find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1);
  const rawPath = value('Path');
  if (!rawPath || !rawPath.startsWith('/')) return null;
  let origPath;
  try {
    origPath = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  return { origPath, deletionDate: value('DeletionDate') ?? '' };
}

// `<trash>/info/<name>.trashinfo` of a path `<trash>/files/<name>`; null when the
// path is not inside a `files` directory.
export function trashInfoPathFor(filesPath) {
  const dir = dirName(filesPath);
  if (baseName(dir) !== 'files') return null;
  return `${dirName(dir)}/info/${baseName(filesPath)}.trashinfo`;
}

// The trash entry a path was just moved into. `candidates` are
// `{ location, origPath, deletionDate }`; `claimed` is a Set of locations that
// belonged to something else (what the Trash held before, plus the entries
// already matched to earlier items of the batch). Of several unclaimed entries
// with the same original path the newest wins; two of one second keep the later
// one listed. null when nothing matches.
export function pickTrashEntry(candidates, origPath, claimed = new Set()) {
  let best = null;
  for (const candidate of candidates) {
    if (candidate.origPath !== origPath || claimed.has(candidate.location)) continue;
    if (best === null || candidate.deletionDate >= best.deletionDate) best = candidate;
  }
  return best;
}

// ---- names ----------------------------------------------------------------

// What a transfer into `destDir` does with one item.
//   inOwnFolder  the item already lives in the destination folder
//   intoItself   the destination is the item or inside it (a folder into itself)
// A move into its own folder changes nothing and is skipped; a copy there is a
// duplicate (`a copy.png`); everything else keeps both on a name collision.
export function transferDecision({ mode, inOwnFolder, intoItself }) {
  if (intoItself) return { action: 'refuse', message: 'a folder cannot be put into itself' };
  if (inOwnFolder) {
    return mode === 'move' ? { action: 'skip' } : { action: 'go', style: 'copy' };
  }
  return { action: 'go', style: 'keep-both' };
}

// The name a rename ends with: { noop } when unchanged, { error } when `typed`
// cannot be a name, else { name, keptBoth } where keptBoth tells that the typed
// name was taken and the number was added.
export function renameTarget(oldName, typed, exists) {
  if (typeof typed !== 'string' || typed === '') return { error: 'the name is empty' };
  if (typed === oldName) return { noop: true };
  if (typed === '.' || typed === '..') return { error: `"${typed}" is not a valid name` };
  if (typed.includes('/') || typed.includes('\0')) {
    return { error: 'a name cannot contain "/"' };
  }
  if (encoder.encode(typed).length > NAME_MAX_BYTES) return { error: 'the name is too long' };
  const name = uniqueName(typed, exists, 'keep-both');
  return { name, keptBoth: name !== typed };
}

export function newFolderName(exists) {
  return uniqueName(NEW_FOLDER_NAME, exists, 'keep-both');
}

// ---- text -----------------------------------------------------------------

const FAILURE_VERBS = {
  trash: (name) => `move "${name}" to the Trash`,
  restore: (name) => `restore "${name}"`,
  move: (name) => `move "${name}"`,
  copy: (name) => `copy "${name}"`,
  rename: (name) => `rename "${name}"`,
  mkdir: (name) => `create the folder "${name}"`,
  delete: (name) => `delete "${name}"`,
};

const REASON_MAX_CHARS = 120;
// GIO words its errors `Error trashing file /path/x: No such file or directory`: the
// reason after the last colon is what the user needs, the path is in the name.
const GIO_PREFIX_RE = /^Error [^:/]*\b(?:file|directory|folder)\b/;

// One short line: GIO's `Error ... file <path>:` lead-in dropped, whitespace
// collapsed, cut at REASON_MAX_CHARS.
function oneLine(message) {
  let text = String(message ?? '').replace(/\s+/g, ' ').trim();
  if (GIO_PREFIX_RE.test(text) && text.includes(': ')) {
    text = text.slice(text.lastIndexOf(': ') + 2);
  }
  const chars = [...text];
  return chars.length > REASON_MAX_CHARS ? `${chars.slice(0, REASON_MAX_CHARS - 1).join('')}\u2026` : text;
}

// `Could not move "a.png": Permission denied` (the design's error toast).
export function failureText(op, name, message) {
  const verb = (FAILURE_VERBS[op] ?? FAILURE_VERBS.move)(shortName(name));
  const reason = oneLine(message);
  return reason === '' ? `Could not ${verb}` : `Could not ${verb}: ${reason}`;
}

const BATCH_VERBS = {
  trash: (n) => `move ${n} items to the Trash`,
  restore: (n) => `restore ${n} items`,
  move: (n) => `move ${n} items`,
  copy: (n) => `copy ${n} items`,
  rename: (n) => `rename ${n} items`,
  mkdir: (n) => `create ${n} folders`,
  delete: (n) => `delete ${n} items`,
};

// One toast for a batch: the single failure in full, else the count and the first
// reason. `failures` are `{ name, message }`.
export function failureSummary(op, failures) {
  if (failures.length === 1) return failureText(op, failures[0].name, failures[0].message);
  const head = `Could not ${(BATCH_VERBS[op] ?? BATCH_VERBS.move)(failures.length)}`;
  const first = oneLine(failures[0].message);
  return first === '' ? head : `${head}: ${first}`;
}

export function renamedText(oldName, newName, keptBoth) {
  const [from, to] = [shortName(oldName), shortName(newName)];
  return keptBoth
    ? `Renamed "${from}" to "${to}" (the name was taken, both are kept)`
    : `Renamed "${from}" to "${to}"`;
}

// The toast of a trash batch where some items were trashed but cannot be found in
// the Trash again (no undo for those): `restorable` of `total`.
export function trashedText(total, restorable) {
  const noun = total === 1 ? 'item' : 'items';
  const base = `Moved ${total} ${noun} to Trash`;
  return restorable === total ? base : `${base} (${total - restorable} cannot be undone)`;
}

// The permanent-delete dialog. `noTrash`: the drive has no Trash, so this is the
// fallback of a trash that could not be done.
export function confirmDeleteText(names, { noTrash = false } = {}) {
  const count = names.length;
  const title =
    count === 1 ? `Delete "${shortName(names[0])}" permanently?` : `Delete ${count} items permanently?`;
  const subject = count === 1 ? `"${shortName(names[0])}"` : `These ${count} items`;
  const reason = noTrash ? `${subject} cannot be moved to the Trash on this drive. ` : '';
  return { title, body: `${reason}This cannot be undone.`, confirmLabel: 'Delete Permanently' };
}

// ---- clipboard ------------------------------------------------------------

function fileUrisOnly(lines) {
  const uris = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (line === '') continue;
    if (line.startsWith('/')) uris.push(fileUri(line));
    else if (/^file:\/\//i.test(line)) uris.push(line);
    else return [];
  }
  return uris;
}

// What a paste reads: `{ copied, uriList, text }` are the clipboard's three
// formats (a missing one is null). The first that yields files wins:
// x-special/gnome-copied-files (keeps cut or copy), then text/uri-list, then
// plain text lines that are absolute paths or file: URIs; the last two are copies.
export function parseClipboard({ copied = null, uriList = null, text = null } = {}) {
  const parsed = parseCopiedFiles(copied);
  if (parsed) return parsed;
  const fromList = typeof uriList === 'string' ? fileUrisOnly(parseUriList(uriList)) : [];
  if (fromList.length > 0) return { cut: false, uris: fromList };
  if (typeof text === 'string') {
    const lines = text.replace(/\0+$/, '').split(/\r\n|\n|\r/);
    const fromText = fileUrisOnly(lines);
    // a mixed text (one line that is not a file) is not a paste
    if (fromText.length > 0 && fromText.length === lines.filter((l) => l.trim() !== '').length) {
      return { cut: false, uris: fromText };
    }
  }
  return null;
}

// The set of items cut to the clipboard and the listeners that redraw the dimming.
export class CutSet {
  #uris = new Set();
  #handlers = new Map();
  #nextId = 1;

  uris() {
    return [...this.#uris];
  }

  has(ref) {
    return this.#uris.has(normalizeRef(ref));
  }

  // Replaces the set; the listeners run only when it really changed.
  set(refs) {
    const next = new Set(refs.map(normalizeRef));
    const same = next.size === this.#uris.size && [...next].every((uri) => this.#uris.has(uri));
    this.#uris = next;
    if (!same) this.#emit();
  }

  clear() {
    this.set([]);
  }

  connect(name, handler) {
    if (name !== 'cut-changed') throw new Error(`CutSet has no signal '${name}'`);
    const id = this.#nextId++;
    this.#handlers.set(id, handler);
    return id;
  }

  disconnect(id) {
    this.#handlers.delete(id);
  }

  #emit() {
    for (const handler of [...this.#handlers.values()]) handler(this.uris());
  }
}

// ---- toast ----------------------------------------------------------------

// Where the toast (a pill) stands: centred on the monitor, a `gap` above the dock
// when the dock is at the bottom and on screen, else `margin` above the bottom
// edge (a side or top dock, an auto-hidden dock below the edge, no dock). The
// result stays inside the monitor. Rectangles are `{ x, y, width, height }`.
export function toastPlacement({ monitor, dock, location, size, gap = 14, margin = 24 }) {
  const screenBottom = monitor.y + monitor.height - margin;
  const edge = dock && location === 'bottom' ? Math.min(dock.y - gap, screenBottom) : screenBottom;
  const y = Math.max(monitor.y + margin, Math.round(edge - size.height));
  const x = Math.max(monitor.x, Math.round(monitor.x + (monitor.width - size.width) / 2));
  return { x, y };
}
