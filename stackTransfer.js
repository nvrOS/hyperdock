'use strict';

// The one place that decides what a drop of files onto a folder stack (or a
// mounted volume) does: move or copy, what is skipped or refused, the name each
// file gets, which route performs it, and the words shown afterwards. It is
// pure (no gi:// imports, no file system): fileDrops.js gathers the facts
// about each source (a `source`, below) and stackTransferRun.js carries the
// plan out, so every rule here runs in plain gjs (tests/stack_transfer_check.js).
//
// source: { uri, path, realPath, parent, isDir, fsId }
//   `parent` and `realPath` have every symlink resolved, as `dest.path` does,
//   so a folder reached through a link is still known for itself.
//   `path` and `parent` are null for a URI that is not a local file, `fsId` is
//   null when the file system is unknown.
// dest:   { path, fsId }  path is null for a volume that is no local folder
// mods:   { copy, move } from the pointer's modifiers at the moment of the
//         drop (Ctrl or Alt copy, Shift moves; copy wins when both are held).
//
// Assumptions: a non-`file:` URI never reaches GIO. gvfs fetches an `http:`
// URI over the network when it is copied, so a web link dropped on a stack must
// end here, as a refusal, and not as a file.

import { uniqueName } from './uniqueName.js';

// More files than this go to Nautilus when it is there: it shows progress.
const NAUTILUS_BATCH = 20;

const hasPath = (source) => typeof source.path === 'string' && source.uri.startsWith('file:');

function isInside(path, folder) {
  return path === folder || path.startsWith(`${folder}/`);
}

function refusalFor(source, dest) {
  if (!hasPath(source)) return 'not-local';
  if (source.isDir && dest.path !== null && isInside(dest.path, source.realPath ?? source.path)) {
    return 'into-itself';
  }
  return null;
}

// -> { moves: [{source, crossFs}], copies: [{source, crossFs}],
//      skipped: [source], refused: [{source, reason}] }
// reason: 'not-local' | 'into-itself'
export function planTransfer(sources, dest, mods) {
  const plan = { moves: [], copies: [], skipped: [], refused: [] };
  const seen = new Set();
  sources.forEach((source) => {
    if (seen.has(source.uri)) return;
    seen.add(source.uri);
    const reason = refusalFor(source, dest);
    if (reason) {
      plan.refused.push({ source, reason });
      return;
    }
    if (source.parent === dest.path) {
      plan.skipped.push(source);
      return;
    }
    const crossFs = source.fsId === null || dest.fsId === null || source.fsId !== dest.fsId;
    // never a blind move across (or between unknown) file systems
    const move = mods.copy ? false : mods.move ? true : !crossFs;
    plan[move ? 'moves' : 'copies'].push({ source, crossFs });
  });
  return plan;
}

const baseName = (source) => source.path.slice(source.path.lastIndexOf('/') + 1);

// The name each entry takes in the folder: its own, or a free one next to the
// names already `taken` (keep both, `a.png` -> `a 2.png`). Names given to
// earlier entries are taken for the later ones; `taken` itself is not changed.
// -> entries with `name` and `renamed` added
export function withNames(entries, taken) {
  const used = new Set(taken);
  return entries.map((entry) => {
    const own = baseName(entry.source);
    const name = uniqueName(own, used);
    used.add(name);
    return { ...entry, name, renamed: name !== own };
  });
}

// 'nautilus' when it is on the bus and the job is one it does better: folders,
// copies across file systems and long batches get its progress and conflict
// dialogs. Everything else, and everything when it is absent, goes through GIO.
export function routeFor(entries, nautilusOwned) {
  if (!nautilusOwned) return 'gio';
  const heavy =
    entries.length > NAUTILUS_BATCH || entries.some((e) => e.source.isDir || e.crossFs);
  return heavy ? 'nautilus' : 'gio';
}

// the dock label of a hovered target while a drag is over it
export function actionLabel(op, title) {
  return `${op === 'copy' ? 'Copy' : 'Move'} to ${title}`;
}

// the toast after a transfer GIO performed; `items` are what really happened
export function describeTransfer({ op, items }, title) {
  if (items.length === 0) return '';
  const verb = op === 'copy' ? 'Copied' : 'Moved';
  if (items.length > 1) return `${verb} ${items.length} items to ${title}`;
  const [{ from, to }] = items;
  const name = to.slice(to.lastIndexOf('/') + 1);
  const own = from.slice(from.lastIndexOf('/') + 1);
  return name === own ? `${verb} to ${title}` : `${verb} to ${title} as "${name}"`;
}

const REFUSALS = {
  'not-local': 'Only files on this computer can go in a stack',
  'into-itself': 'A folder cannot go inside itself',
  kind: 'Only folders and files can go in a stack',
};

export function describeRefusal(reason) {
  return Object.hasOwn(REFUSALS, reason) ? REFUSALS[reason] : REFUSALS.kind;
}

export function describeFailure(message, title) {
  return `Could not put it in ${title}: ${message}`;
}
