'use strict';

// stackNav.js - the folder levels of a Grid dropdown
// (docs/STACKS.md, "Folders inside a Grid dropdown").
//
// A Grid stack of a folder lets you walk into its sub-folders without leaving
// the dropdown: the stack's own folder is the root level, every click on a
// sub-folder pushes a level, the back button / Backspace / Alt+Left pops one.
// This module keeps that stack of levels and decides what is "current", and
// holds the small pure rules around it: what makes an item a folder, the
// badge text of a count and which key presses go back. It never touches the
// file system (the deleted-folder check is a predicate the caller supplies) and
// has no `gi://` imports, so tests/stack_nav_check.js runs it under plain
// `gjs -m`. StackPanel rebuilds its items for `current()`.
//
// A nav is an immutable `{ stack: [{ path, title }] }`, the root first and never
// empty (a root that is no absolute path has no nav: `createNav` gives null). Every function returns the very same object when nothing changes, so
// callers can test `next === nav` to know that.

const freeze = (stack) => Object.freeze({ stack: Object.freeze(stack) });

// An absolute path without repeated or trailing slashes and without `.` and
// `..` segments; null for anything that is not an absolute path (the caller
// ignores it). `..` never climbs above `/`.
export function normalizePath(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) return null;
  const parts = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `/${parts.join('/')}`;
}

function baseName(path) {
  return path === '/' ? '/' : path.slice(path.lastIndexOf('/') + 1);
}

function levelOf(entry) {
  const path = normalizePath(entry?.path);
  if (path === null) return null;
  const title = [entry.title, entry.name].find((t) => typeof t === 'string' && t !== '') ?? baseName(path);
  return Object.freeze({ path, title });
}

// Whether a stack item is a folder the Grid walks into: GIO's directory
// content type or the model's `isDir` flag.
export function isFolder(item) {
  return item?.isDir === true || item?.type === 'inode/directory';
}

// The nav of a stack whose folder is `root` ({ path, title? }). A stack that
// has no folder (Recents) or whose folder is no absolute path has no nav: null.
export function createNav(root) {
  const level = levelOf(root);
  return level === null ? null : freeze([level]);
}

export const current = (nav) => nav.stack[nav.stack.length - 1];
export const depth = (nav) => nav.stack.length - 1;
export const isRoot = (nav) => nav.stack.length === 1;

// Goes into `entry` ({ path, title? | name? }), a folder shown in the current
// level. The title is the explicit one, else the folder's name. Entering the
// folder you are in changes nothing; entering a path already on the way jumps
// back to that level. (A symlink that leads back up has another path: the
// navigator spots it by file-system identity and uses `backTo`.)
export function enter(nav, entry) {
  const level = levelOf(entry);
  if (level === null) return nav;
  const at = nav.stack.findIndex((l) => l.path === level.path);
  if (at === nav.stack.length - 1) return nav;
  if (at >= 0) return freeze(nav.stack.slice(0, at + 1));
  return freeze([...nav.stack, level]);
}

// The nav cut back to level `index` (0 = the root); out of range changes nothing.
export function backTo(nav, index) {
  if (!Number.isInteger(index) || index < 0 || index >= nav.stack.length - 1) return nav;
  return freeze(nav.stack.slice(0, index + 1));
}

// One level up; at the root there is nowhere to go.
export function back(nav) {
  return isRoot(nav) ? nav : freeze(nav.stack.slice(0, -1));
}

// The nav with every level cut off from the first one whose folder is gone:
// `exists(path)` is asked for each level below the root, from the top down, and
// the first `false` takes that level and all below it. The root is never cut
// (when the stack's own folder is gone the stack itself handles that).
export function survive(nav, exists) {
  for (let i = 1; i < nav.stack.length; i++) {
    if (!exists(nav.stack[i].path)) return freeze(nav.stack.slice(0, i));
  }
  return nav;
}

// The biggest count the badge writes out; one more is "99+". The folder peek
// counts up to one past it (stackFolderPeek.COUNT_CAP), so that "99+" is known.
export const COUNT_SHOWN = 99;

// What the item-count badge of a folder cell says. A count that is not known
// yet (the folder is still being read) has no badge; a big one is capped so
// the badge stays the size of the icon's corner.
export function countLabel(count) {
  if (!Number.isInteger(count) || count < 0) return '';
  return count > COUNT_SHOWN ? `${COUNT_SHOWN}+` : `${count}`;
}

// Whether a key press leaves the current folder level: Backspace (Finder's
// back in a column view) and Alt+Left (browser style). `press` is the object
// StackPanel builds (key, ctrl, shift, alt, super). Ctrl+Backspace is Move to Trash and every other
// modifier belongs to the Shell (layout and workspace switching), so only the
// two exact combinations count.
export function isBackPress(press) {
  if (!press || press.ctrl || press.shift || press.super) return false;
  if (press.key === 'BackSpace') return !press.alt;
  return press.alt === true && (press.key === 'Left' || press.key === 'KP_Left');
}
