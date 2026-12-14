// gjs -m tests/stack_file_commands_check.js - what the file commands of a stack
// dropdown do on plain data: the command -> action plan, the selection -> paths,
// the rename selection range, the cut look, which commands a stack kind enables
// and that this agrees with the hotkey map (no GNOME Shell). Exits 1 on failure.
import { createChecker } from './harness.js';
import { commandFor } from '../stackHotkeys.js';
import {
  CUT_ICON_OPACITY,
  FILE_COMMANDS,
  FULL_ICON_OPACITY,
  commandEnabled,
  indexOfPath,
  planFor,
  refsOf,
  renameSelectionRange,
  selectionAfterRemoval,
  stackContextFor,
} from '../stackFileCommandsRules.js';

const { check, finish } = createChecker();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const file = (name) => ({ name, path: `/home/u/Downloads/${name}` });
const ONE = [file('a.png')];
const TWO = [file('a.png'), file('b report.pdf')];
const FOLDER = { kind: 'folder', writable: true };
const READ_ONLY = { kind: 'folder', writable: false };
const RECENTS = { kind: 'recents', writable: false };
const ctx = (over = {}) => ({
  stack: FOLDER,
  items: ONE,
  folderPath: '/home/u/Downloads',
  clipboardHasFiles: true,
  ...over,
});

// ---- the stack's kind ----------------------------------------------------------
check(same(stackContextFor({ path: '/x' }, true), { kind: 'folder', writable: true }), 'a stack with a folder and a writable folder is writable');
check(same(stackContextFor({ path: '/x' }, false), { kind: 'folder', writable: false }), 'a folder that cannot be written is a read-only folder stack');
check(same(stackContextFor({ path: '/x' }, undefined), { kind: 'folder', writable: false }), 'an unknown writability counts as read-only');
check(same(stackContextFor({ title: 'Recents' }, true), { kind: 'recents', writable: false }), 'a stack without a folder is Recents and never writable');
check(same(stackContextFor(null, true), { kind: 'recents', writable: false }), 'no stack at all is not writable');

// ---- selection -> paths --------------------------------------------------------
check(same(refsOf(TWO), ['/home/u/Downloads/a.png', '/home/u/Downloads/b report.pdf']), 'the paths of the items, in order');
check(same(refsOf([{ name: 'Firefox', activate() {} }, file('x')]), ['/home/u/Downloads/x']), 'an item without a path (a recent app) drops out');
check(same(refsOf([null, { path: '' }]), []), 'empty and missing paths drop out');

// ---- plans ------------------------------------------------------------------------
check(same(planFor('copy', ctx({ items: TWO })), { op: 'copy', refs: refsOf(TWO) }), 'copy takes every selected path');
check(same(planFor('cut', ctx()), { op: 'cut', refs: ['/home/u/Downloads/a.png'] }), 'cut takes the selected path');
check(same(planFor('trash', ctx({ items: TWO })), { op: 'trash', refs: refsOf(TWO) }), 'trash takes every selected path');
check(same(planFor('deletePermanently', ctx()), { op: 'deletePermanently', refs: ['/home/u/Downloads/a.png'] }), 'permanent delete takes the selected path');
check(same(planFor('paste', ctx()), { op: 'paste', dest: '/home/u/Downloads' }), 'paste goes into the stack folder');
check(same(planFor('paste', ctx({ folderPath: '/home/u/Downloads/sub' })), { op: 'paste', dest: '/home/u/Downloads/sub' }), 'paste goes into the folder the Grid is in');
check(same(planFor('newFolder', ctx({ items: [] })), { op: 'newFolder', parent: '/home/u/Downloads' }), 'a new folder needs no selection');
check(same(planFor('rename', ctx()), { op: 'rename', ref: '/home/u/Downloads/a.png' }), 'rename takes the one selected path');
check(same(planFor('undo', ctx({ items: [] })), { op: 'undo' }), 'undo needs no selection');
check(same(planFor('redo', ctx({ items: [], stack: RECENTS })), { op: 'redo' }), 'redo works in any stack');
check(same(planFor('undo', ctx({ stack: RECENTS, items: [] })), { op: 'undo' }), 'undo works in Recents');
check(planFor('no-such-command', ctx()).op === 'refuse', 'an unknown command is refused');
for (const name of ['copyPath', 'showInFiles', 'properties', 'removeFromRecents']) {
  check(planFor(name, ctx()).op === 'refuse' && !FILE_COMMANDS.includes(name), `${name} belongs to the context menu, not to this module`);
}

// ---- what a stack enables --------------------------------------------------------
const enabled = (over) => FILE_COMMANDS.filter((name) => commandEnabled(name, ctx(over)));
check(same(enabled({}), ['copy', 'cut', 'paste', 'trash', 'deletePermanently', 'rename', 'undo', 'redo', 'newFolder']), 'a writable folder with one selected item and files on the clipboard enables everything');
check(same(enabled({ stack: READ_ONLY }), ['copy', 'undo', 'redo']), 'a read-only folder disables cut, paste, trash, delete, rename and new folder');
check(same(enabled({ stack: RECENTS }), ['undo', 'redo']), 'Recents disables every command that touches files');
check(same(enabled({ items: [] }), ['paste', 'undo', 'redo', 'newFolder']), 'without a selection only paste, undo, redo and new folder run');
check(!commandEnabled('paste', ctx({ clipboardHasFiles: false })), 'paste needs files on the clipboard');
check(!commandEnabled('paste', ctx({ folderPath: '' })) && !commandEnabled('newFolder', ctx({ folderPath: undefined })), 'paste and new folder need a folder');
check(!commandEnabled('rename', ctx({ items: TWO })), 'rename needs exactly one item');
check(commandEnabled('trash', ctx({ items: TWO })) && commandEnabled('cut', ctx({ items: TWO })), 'trash and cut take several items');
check(!commandEnabled('copy', ctx({ items: [{ name: 'Firefox' }] })), 'an item with no path cannot be copied');
for (const name of FILE_COMMANDS) {
  check(planFor(name, ctx({ stack: READ_ONLY, items: ONE })).op === (commandEnabled(name, ctx({ stack: READ_ONLY, items: ONE })) ? name : 'refuse'), `${name}: the plan is a refusal exactly when it is disabled`);
}

// ---- the same answer as the hotkey map -------------------------------------------
const KEYS = {
  copy: { key: 'c', keycode: 54, ctrl: true },
  cut: { key: 'x', keycode: 53, ctrl: true },
  paste: { key: 'v', keycode: 55, ctrl: true },
  trash: { key: 'Delete', keycode: 119 },
  deletePermanently: { key: 'Delete', keycode: 119, shift: true },
  rename: { key: 'F2', keycode: 68 },
  undo: { key: 'z', keycode: 52, ctrl: true },
  redo: { key: 'z', keycode: 52, ctrl: true, shift: true },
  newFolder: { key: 'N', keycode: 57, ctrl: true, shift: true },
};
check(same(Object.keys(KEYS).sort(), [...FILE_COMMANDS].sort()), 'every file command has a key in this check');
for (const [kindName, stack] of [['a writable folder', FOLDER], ['a read-only folder', READ_ONLY], ['Recents', RECENTS]]) {
  for (const [name, spec] of Object.entries(KEYS)) {
    const press = { ctrl: false, shift: false, alt: false, super: false, text: '', ...spec };
    const hotkey = commandFor(press, { mode: 'browse', stack, hasSelection: true, clipboardHasFiles: true });
    const runs = hotkey?.command === name;
    check(runs === commandEnabled(name, ctx({ stack, items: ONE })), `${kindName}: the key of ${name} runs it exactly when the plan does`, { hotkey, runs });
  }
}
// Ctrl+Y is the other key of redo; Backspace with Ctrl the other of trash
check(commandFor({ key: 'y', keycode: 29, ctrl: true, shift: false, alt: false, super: false, text: '' }, { stack: FOLDER, hasSelection: false }).command === 'redo', 'Ctrl+Y is redo');
check(commandFor({ key: 'BackSpace', keycode: 22, ctrl: true, shift: false, alt: false, super: false, text: '' }, { stack: FOLDER, hasSelection: true }).command === 'trash', 'Ctrl+Backspace is trash');
check(commandFor({ key: 'Cyrillic_es', keycode: 54, ctrl: true, shift: false, alt: false, super: false, text: 'с' }, { stack: FOLDER, hasSelection: true }).command === 'copy', 'Ctrl+C on the Russian layout is copy');

// ---- rename: the first selection ---------------------------------------------------
check(same(renameSelectionRange('photo.png'), { start: 0, end: 5 }), 'the extension is left out of the selection');
check(same(renameSelectionRange('report final.tar.gz'), { start: 0, end: 12 }), '.tar.gz is left out as one extension');
check(same(renameSelectionRange('.bashrc'), { start: 0, end: 7 }), 'a dot file is all name');
check(same(renameSelectionRange('Makefile'), { start: 0, end: 8 }), 'a name without an extension is selected whole');
check(same(renameSelectionRange('Скриншот 2026.png'), { start: 0, end: 13 }), 'the range counts characters, not bytes');
check(same(renameSelectionRange('📷 shot.jpeg'), { start: 0, end: 6 }), 'an astral character counts once');
check(same(renameSelectionRange('v1.2 notes'), { start: 0, end: 10 }), 'a dot followed by a non-extension keeps the whole name');
check(same(renameSelectionRange('untitled folder'), { start: 0, end: 15 }), 'a new folder is selected whole');
check(same(renameSelectionRange(''), { start: 0, end: 0 }), 'an empty name selects nothing');

// ---- the cut look ---------------------------------------------------------------------
check(CUT_ICON_OPACITY === 128 && FULL_ICON_OPACITY === 255, 'cut icons are drawn at half opacity (4.8)');

// ---- where the selection goes ------------------------------------------------------------
const list = (...names) => names.map(file);
check(selectionAfterRemoval(list('a', 'b', 'c', 'd'), list('a', 'c', 'd'), [file('b').path]) === 1, 'after a trash the selection goes to the item that followed it');
check(selectionAfterRemoval(list('a', 'b', 'c', 'd'), list('a', 'b', 'c'), [file('d').path]) === 2, 'after trashing the last item the new last one is selected');
check(selectionAfterRemoval(list('a', 'b', 'c', 'd'), list('c', 'd'), [file('a').path, file('b').path]) === 0, 'after trashing the first items the first remaining one is selected');
check(selectionAfterRemoval(list('a', 'b', 'c', 'd'), list('a', 'd'), [file('b').path, file('c').path]) === 1, 'a removed run leads to the item after the run');
check(selectionAfterRemoval(list('a'), [], [file('a').path]) === -1, 'an emptied folder leaves nothing selected');
check(selectionAfterRemoval(list('a', 'b'), list('a', 'b'), []) === 0, 'nothing removed falls back to the first item');
check(indexOfPath(list('a', 'b'), file('b').path) === 1 && indexOfPath(list('a'), '/nope') === -1, 'an item is found by its path');

finish();
