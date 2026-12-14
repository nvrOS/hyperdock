'use strict';

// stackFileCommandsRules.js - what the file commands of a stack dropdown do,
// decided on plain data (no `gi://` imports, so tests/stack_file_commands_check.js
// runs it under `gjs -m`). stackFileCommands.js carries the plans out against
// stackFileOps, the clipboard glue, the toast and the Shell.
//
// A command name is one of stackHotkeys.commandFor's (table 11.2 of
// docs/STACK_INTERACTIONS.md). The commands that touch no file (copy path, show
// in Files, properties, remove from Recents) are the context menu's
// (stackContextMenu.js) and are not planned here. The keyboard has already filtered by the stack
// (commandFor answers 'nop' for what the stack does not allow); the context
// menu calls the same names without that filter, so `planFor` checks again and
// answers `{ op: 'refuse' }`: nothing happens and nothing is reported.

import { splitName } from './uniqueName.js';

// the cut items' icons are drawn at half opacity (4.8)
export const CUT_ICON_OPACITY = 128;
export const FULL_ICON_OPACITY = 255;

// Commands that change or read the folder's files, by what the stack must be.
const ANY_FOLDER = new Set(['copy']);
const WRITABLE_FOLDER = new Set(['cut', 'trash', 'deletePermanently', 'rename']);
const NEEDS_SELECTION = new Set([...ANY_FOLDER, ...WRITABLE_FOLDER]);

// the commands this module plans
export const FILE_COMMANDS = [
  'copy',
  'cut',
  'paste',
  'trash',
  'deletePermanently',
  'rename',
  'undo',
  'redo',
  'newFolder',
];

// The `{ kind, writable }` the hotkey map takes: a stack with a folder is a
// 'folder' stack, writable only when its folder can be written; Recents has no
// folder and is never writable.
export function stackContextFor(stack, folderWritable) {
  if (!stack?.path) return { kind: 'recents', writable: false };
  return { kind: 'folder', writable: folderWritable === true };
}

// the file paths of the items (items without one, such as a recent app, drop out)
export function refsOf(items) {
  return items.map((item) => item?.path).filter((path) => typeof path === 'string' && path !== '');
}

// The text selected first when rename opens: the name without its extension
// (`archive.tar.gz` keeps both parts of it out, `.bashrc` is all stem). Counted
// in characters, as Clutter.Text.set_selection counts.
export function renameSelectionRange(name) {
  const { stem } = splitName(name);
  return { start: 0, end: [...stem].length };
}

// Where the selection goes after items left the view: the first item that was
// after the first removed one and is still there, else the last one left, else
// -1. `before` and `after` are the item lists; `gone` the removed paths.
export function selectionAfterRemoval(before, after, gone) {
  const removed = new Set(gone);
  const first = before.findIndex((item) => removed.has(item.path));
  if (first < 0 || after.length === 0) return after.length === 0 ? -1 : 0;
  for (let i = first + 1; i < before.length; i++) {
    if (removed.has(before[i].path)) continue;
    const at = after.findIndex((item) => item.path === before[i].path);
    if (at >= 0) return at;
  }
  return after.length - 1;
}

// the index of the item at `path` in `items`, -1 when it is not there
export function indexOfPath(items, path) {
  return items.findIndex((item) => item.path === path);
}

// Does `name` run now? `ctx` is { stack: { kind, writable }, items,
// clipboardHasFiles }; `items` are the selected items.
export function commandEnabled(name, ctx) {
  const kind = ctx.stack?.kind;
  const writable = kind === 'folder' && ctx.stack.writable === true;
  const count = refsOf(ctx.items ?? []).length;
  if (name === 'undo' || name === 'redo') return true;
  const folder = typeof ctx.folderPath === 'string' && ctx.folderPath !== '';
  if (name === 'newFolder') return writable && folder;
  if (name === 'paste') return writable && folder && ctx.clipboardHasFiles === true;
  if (NEEDS_SELECTION.has(name) && count === 0) return false;
  if (name === 'rename') return writable && count === 1;
  if (WRITABLE_FOLDER.has(name)) return writable;
  if (ANY_FOLDER.has(name)) return kind === 'folder';
  return false;
}

const refuse = { op: 'refuse' };

// What carrying out `name` means: { op, ...arguments } or { op: 'refuse' }.
// `ctx.folderPath` is the folder a paste or a new folder goes into (without
// one those two are refused).
export function planFor(name, ctx) {
  if (!commandEnabled(name, ctx)) return refuse;
  const refs = refsOf(ctx.items ?? []);
  switch (name) {
    case 'copy':
    case 'cut':
    case 'trash':
    case 'deletePermanently':
      return { op: name, refs };
    case 'rename':
      return { op: 'rename', ref: refs[0] };
    case 'paste':
      return { op: 'paste', dest: ctx.folderPath };
    case 'newFolder':
      return { op: 'newFolder', parent: ctx.folderPath };
    case 'undo':
    case 'redo':
      return { op: name };
    default:
      return refuse;
  }
}
