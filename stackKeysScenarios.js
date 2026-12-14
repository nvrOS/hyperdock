'use strict';

// Nested-shell scenario `stackint-keys` (ticket #59, driven by
// tools/stackint-shell.sh through probeScenarios.js): the file hotkeys of a
// stack dropdown (table 11.2 of docs/STACK_INTERACTIONS.md) sent through the
// virtual keyboard against fixture files in the Downloads stack, the nested
// shell's own (private) Trash and a second folder stack.
//
// Every row runs twice with the same physical keys (evdev codes): once with the
// US layout active and once with the Russian one, where the keys read
// Cyrillic_es, Cyrillic_che, ... and only their xkb keycode says which letter
// they are. Rows: Ctrl+A, Ctrl+C, Ctrl+Shift+C, Ctrl+X (with the cut dimming),
// Ctrl+V (a cut moves, a copy keeps both), Delete, Ctrl+Backspace, Ctrl+Z,
// Ctrl+Shift+Z, Ctrl+Y, Shift+Delete (a dialog first), F2 (the inline entry:
// Enter, Esc, focus loss, collision), Ctrl+Shift+N, Ctrl+R, Alt+Return, Ctrl+I
// (a stub org.freedesktop.FileManager1 records the calls; a failing one proves
// the fallback). Then, once: a read-only folder and Recents refuse cut, paste,
// trash, rename, new folder and permanent delete without a toast, a dialog or
// a change.
//
// The scenario refuses to run unless HOME and the data dir are inside the temp
// tree (a nested shell with private HOME/XDG): it must never trash into a real
// Trash. Screenshots: stackint-keys-cut-dimmed, stackint-keys-rename-entry,
// stackint-keys-trash-toast.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Keyboard from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import { buildCopiedFiles, COPIED_FILES_MIME, fileUri } from './stackClipboard.js';
import { SOURCES, closeDropdown, keyboardFor, setup, stateOf, until } from './stackInteractionScenarios.js';
import { renameSelectionRange } from './stackFileCommandsRules.js';
import { menuOf, rightClickAt, rowFor, rowsOf } from './stackMenuScenarios.js';
import { StackFileOps, listLocalTrash } from './stackFileOps.js';

const S = 'stackint-keys';
const GRID = 1;

// evdev keycodes (the same physical key in every layout)
const KEY = {
  ESC: 1,
  BACKSPACE: 14,
  W: 17,
  E: 18,
  R: 19,
  Y: 21,
  I: 23,
  ENTER: 28,
  CTRL: 29,
  A: 30,
  D: 32,
  SHIFT: 42,
  Z: 44,
  X: 45,
  C: 46,
  V: 47,
  N: 49,
  M: 50,
  ALT: 56,
  F2: 60,
  DELETE: 111,
};
// what the keys R E N A M E D type on each layout
const TYPED = { us: 'renamed', ru: 'кутфьув' };
const TYPED_KEYS = [KEY.R, KEY.E, KEY.N, KEY.A, KEY.M, KEY.E, KEY.D];
// the keys that mean "remove from Recents" there, not a trash
const REMOVE_KEYS = ['Delete', 'Ctrl+Backspace'];
const FOLDER_KEY = { us: 'w', ru: 'ц' };

const enc = new TextEncoder();
const dec = new TextDecoder();
const exists = (path) => GLib.file_test(path, GLib.FileTest.EXISTS);
const readText = (path) => dec.decode(GLib.file_get_contents(path)[1]);
const write = (path, text) => GLib.file_set_contents(path, enc.encode(text));
const names = (dir) => {
  const out = [];
  const en = Gio.File.new_for_path(dir).enumerate_children('standard::name', 0, null);
  for (let i = en.next_file(null); i; i = en.next_file(null)) out.push(i.get_name());
  return out.sort();
};

function collect(actor, type, out = []) {
  if (actor instanceof type) out.push(actor);
  actor.get_children().forEach((child) => collect(child, type, out));
  return out;
}

const timeout = (ms, value) => new Promise((resolve) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(value), GLib.SOURCE_REMOVE)));

// what the clipboard offers for `mime`, null when nothing
function clipboardContent(mime) {
  const read = new Promise((resolve) =>
    St.Clipboard.get_default().get_content(St.ClipboardType.CLIPBOARD, mime, (_c, bytes) =>
      resolve(bytes ? dec.decode(bytes.get_data()) : null)
    )
  );
  return Promise.race([read, timeout(3000, null)]);
}

function clipboardText() {
  const read = new Promise((resolve) =>
    St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_c, text) => resolve(text ?? null))
  );
  return Promise.race([read, timeout(3000, null)]);
}

const toastText = (toast) => (toast.actor ? collect(toast.actor, St.Label).map((l) => l.get_text()).join(' | ') : null);
const toastButtons = (toast) => (toast.actor ? collect(toast.actor, St.Button).map((b) => b.get_label()) : []);

// the nested shell's own Trash directory: what a trash puts in files/
const trashed = (name) => exists(`${GLib.get_user_data_dir()}/Trash/files/${name}`);

// a stand-in org.freedesktop.FileManager1 on the nested bus that records its calls
function stubFileManager() {
  const calls = [];
  const state = { fail: false };
  const xml = `<node><interface name="org.freedesktop.FileManager1">
    <method name="ShowItems"><arg type="as" direction="in" name="URIs"/><arg type="s" direction="in" name="StartupId"/></method>
    <method name="ShowItemProperties"><arg type="as" direction="in" name="URIs"/><arg type="s" direction="in" name="StartupId"/></method>
  </interface></node>`;
  const record = (method) => (uris) => {
    calls.push({ method, uris });
    if (state.fail) throw new Error('the stub file manager refuses');
  };
  const exported = Gio.DBusExportedObject.wrapJSObject(xml, {
    ShowItems: record('ShowItems'),
    ShowItemProperties: record('ShowItemProperties'),
  });
  exported.export(Gio.DBus.session, '/org/freedesktop/FileManager1');
  const owner = Gio.bus_own_name_on_connection(Gio.DBus.session, 'org.freedesktop.FileManager1', Gio.BusNameOwnerFlags.NONE, null, null);
  return {
    calls,
    state,
    stop() {
      Gio.bus_unown_name(owner);
      exported.unexport();
    },
  };
}

// ---- one pass of every row ----------------------------------------------------------

const all = (...conditions) => conditions.every(Boolean);

// The pieces one pass shares: its naming (every file of a pass starts with the
// layout's tag), the dropdown it works in (`r.panel`) and what to do with it.
function rigFor(ctx, p, env) {
  const { ext, dock, d, h, k } = ctx;
  const r = {
    ...env,
    ...ctx,
    p,
    panel: null,
    ops: ext.stackFileOps,
    toast: ext.stackToast,
    dialogs: ext.stackDialogs,
    f: (name) => `${env.downloads}/${p}-${name}.txt`,
    base: (name) => `${p}-${name}.txt`,
    check: (text, ok, detail = null) => h.check(S, `[${p}] ${text}`, ok, detail),
    key: (codes, settle) => k.chordCodes(codes, settle),
    until: (test, ms = 10000) => until(h, ms, test),
  };
  r.open = async (stack) => {
    await ext.services.checkFolderStack(stack);
    await h.sleep(1500);
    const item = dock._folderIcons?.get(stack.key);
    await d.clickOn(item._renderer ?? item);
    const ok = await until(h, 30000, () => !!dock._stackPanel?._interaction);
    await h.sleep(1000);
    await d.moveTo(40, 400);
    r.panel = ok ? dock._stackPanel : null;
    return r.panel;
  };
  r.reopen = async (stack) => {
    await closeDropdown(dock, h);
    return r.open(stack);
  };
  r.items = () => r.panel._interaction.items;
  r.numberOf = (name) => r.items().findIndex((item) => item.name === name);
  r.has = (name) => r.numberOf(name) >= 0;
  r.select = (list) => {
    const numbers = list.map((name) => r.numberOf(name));
    r.panel._interaction.setSelection({ focus: numbers[0], anchor: numbers[0], selected: numbers });
    r.panel._interaction.reveal(numbers[0]);
  };
  r.selectedNames = () => r.panel._interaction.selectedItems().map((item) => item.name);
  r.cell = (name) => r.panel._content.cellActor(r.numberOf(name));
  r.iconOpacity = (name) => r.cell(name)?.get_child()?.get_first_child()?.opacity;
  r.entryOf = (name) => {
    const cell = r.cell(name);
    return cell ? (collect(cell, St.Entry)[0] ?? null) : null;
  };
  r.mode = () => r.panel._interaction.mode;
  r.settled = (ms) => h.sleep(ms);
  return r;
}

async function rowsSelectAndCopy(r) {
  await r.key([KEY.CTRL, KEY.A]);
  r.check('Ctrl+A selects every item', stateOf(r.dock).selected.length === r.items().length, stateOf(r.dock).selected.length);

  r.select([r.base('a')]);
  await r.key([KEY.CTRL, KEY.C]);
  const copied = await clipboardContent(COPIED_FILES_MIME);
  r.check('Ctrl+C puts "copy" and the file URI on the clipboard', copied === buildCopiedFiles([fileUri(r.f('a'))], false), copied);
  r.check('a copy leaves the file and dims nothing', all(exists(r.f('a')), r.iconOpacity(r.base('a')) === 255), r.iconOpacity(r.base('a')));

  r.select([r.base('a'), r.base('b')]);
  const both = r.panel._interaction.selectedItems().map((item) => item.path);
  await r.key([KEY.CTRL, KEY.C]);
  r.check('Ctrl+C with two items puts both on the clipboard', (await clipboardContent(COPIED_FILES_MIME)) === buildCopiedFiles(both.map(fileUri), false));
  await r.key([KEY.CTRL, KEY.SHIFT, KEY.C]);
  const text = await clipboardText();
  r.check('Ctrl+Shift+C puts the paths, one per line, as text', text === both.join('\n'), text);
}

async function rowsCutDimming(r) {
  r.select([r.base('c'), r.base('a')]);
  await r.key([KEY.CTRL, KEY.X]);
  await r.settled(400);
  const payload = await clipboardContent(COPIED_FILES_MIME);
  r.check('Ctrl+X puts "cut" and the URIs on the clipboard and deletes nothing', all(payload?.startsWith('cut\n'), exists(r.f('a')), exists(r.f('c'))), payload);
  const opacity = { c: r.iconOpacity(r.base('c')), a: r.iconOpacity(r.base('a')), b: r.iconOpacity(r.base('b')) };
  r.check('the cut items are dimmed to half opacity, the others are not', all(opacity.c === 128, opacity.a === 128, opacity.b === 255), opacity);
  if (r.p === 'us') await r.h.shot('stackint-keys-cut-dimmed');
  r.select([r.base('b')]);
  await r.key([KEY.CTRL, KEY.C]);
  await r.settled(700);
  r.check('copying something else ends the dimming', all(r.iconOpacity(r.base('c')) === 255, r.iconOpacity(r.base('a')) === 255));
}

// a cut moves into the other stack
async function rowsPasteMove(r) {
  const { screenshots } = r;
  r.select([r.base('cut')]);
  await r.key([KEY.CTRL, KEY.X]);
  await r.reopen(r.screenshotsStack);
  r.check('the Screenshots dropdown opens', !!r.panel);
  if (!r.panel) return false;
  const before = names(r.downloads).length;
  await r.key([KEY.CTRL, KEY.V]);
  const target = `${screenshots}/${r.base('cut')}`;
  const moved = await r.until(() => exists(target));
  const content = moved ? readText(target) : null;
  r.check('Ctrl+V of a cut moves the file into the folder of the stack', all(moved, !exists(r.f('cut')), content === `content of ${r.base('cut')}`, names(r.downloads).length === before - 1), names(screenshots));
  await r.settled(800);
  r.check('the dropdown lists the pasted file and selects it', all(r.has(r.base('cut')), r.selectedNames().includes(r.base('cut'))), r.selectedNames());
  const left = await clipboardContent(COPIED_FILES_MIME);
  r.check('a cut paste empties the clipboard', !left, left);
  return true;
}

// a copy onto a taken name keeps both
async function rowsPasteKeepBoth(r) {
  const { screenshots, p } = r;
  await r.reopen(r.downloadsStack);
  r.select([r.base('dup')]);
  await r.key([KEY.CTRL, KEY.C]);
  await r.reopen(r.screenshotsStack);
  await r.key([KEY.CTRL, KEY.V]);
  const second = `${screenshots}/${p}-dup 2.txt`;
  const kept = await r.until(() => exists(second));
  const original = kept ? readText(`${screenshots}/${r.base('dup')}`) : null;
  const copy = kept ? readText(second) : null;
  r.check('Ctrl+V of a copy into a folder with that name keeps both', all(original === 'already in the screenshots folder', copy === `content of ${r.base('dup')}`, exists(r.f('dup'))), names(screenshots));
}

// the empty popover (the title line): a right click there is the background menu's
const titleCentre = (r) => r.d.centreOf(r.panel._panel.get_children()[0]);

// With files on the clipboard and an entry in the undo log the background menu
// enables Paste and Undo; the keys do not need the menu, the menu must agree.
async function rowsBackgroundMenu(r) {
  r.check('the clipboard holds files and the log an entry (what the menu reads)', all(r.ext.stackClipboard.hasFiles(), r.ext.stackFileOps.canUndo()));
  await rightClickAt(r.d, r.h, ...titleCentre(r));
  const menu = menuOf(r.dock);
  r.check('right click on the empty popover opens the background menu', !!menu && menu.isOpen);
  if (!menu) return;
  const rows = rowsOf(menu);
  const paste = rowFor(rows, 'Paste');
  const undo = rowFor(rows, 'Undo');
  r.check('Paste and Undo are enabled in the background menu', all(paste?.sensitive, undo?.sensitive), { paste: paste?.sensitive, undo: undo?.sensitive });
  await r.key([KEY.ESC]);
  await r.settled(400);
  r.check('Esc closes the menu and leaves the dropdown browsing', all(!menuOf(r.dock)?.isOpen, r.mode() === 'browse', !!r.dock._stackPanel), r.mode());
}

// Delete, the toast and the dropdown's list
async function rowsTrash(r) {
  await r.reopen(r.downloadsStack);
  r.select([r.base('a')]);
  await r.key([KEY.DELETE]);
  const gone = await r.until(() => !exists(r.f('a')) && trashed(r.base('a')));
  r.check('Delete moves the file to the Trash', gone, { exists: exists(r.f('a')), trash: trashed(r.base('a')) });
  const text = toastText(r.toast);
  r.check('the toast says "Moved 1 item to Trash" and offers Undo', all(text?.startsWith('Moved 1 item to Trash'), toastButtons(r.toast).includes('Undo')), text);
  r.check('the dropdown no longer lists the file and still has a selection', all(!r.has(r.base('a')), r.selectedNames().length === 1), r.selectedNames());
  if (r.p === 'us') await r.h.shot('stackint-keys-trash-toast');
  await rowsBackgroundMenu(r);
}

// Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y on the file Delete just trashed
async function rowsUndoRedo(r) {
  const original = `content of ${r.base('a')}`;
  const present = () => exists(r.f('a'));
  await r.key([KEY.CTRL, KEY.Z]);
  const back = await r.until(present);
  r.check('Ctrl+Z brings the file back byte for byte', all(back, back && readText(r.f('a')) === original, !trashed(r.base('a'))), present());
  await r.settled(800);
  r.check('and the dropdown lists it again', r.has(r.base('a')));
  await r.key([KEY.CTRL, KEY.SHIFT, KEY.Z]);
  const again = await r.until(() => !present());
  r.check('Ctrl+Shift+Z trashes it again', all(again, trashed(r.base('a'))));
  await r.key([KEY.CTRL, KEY.Z]);
  await r.until(present);
  await r.settled(600);
  await r.key([KEY.CTRL, KEY.Y]);
  const third = await r.until(() => !present());
  r.check('Ctrl+Y redoes as well', all(third, trashed(r.base('a'))));
  await r.key([KEY.CTRL, KEY.Z]);
  const last = await r.until(present);
  r.check('the last Ctrl+Z restores it for good', all(last, last && readText(r.f('a')) === original));
  await r.settled(800);
}

// Ctrl+Backspace, and two items under one toast
async function rowsTrashVariants(r) {
  r.select([r.base('b')]);
  await r.key([KEY.CTRL, KEY.BACKSPACE]);
  r.check('Ctrl+Backspace moves the file to the Trash', await r.until(() => !exists(r.f('b')) && trashed(r.base('b'))));
  await r.key([KEY.CTRL, KEY.Z]);
  r.check('and Ctrl+Z restores it', await r.until(() => exists(r.f('b'))));
  await r.settled(800);

  r.select([r.base('a'), r.base('b')]);
  await r.key([KEY.DELETE]);
  const pairGone = await r.until(() => !exists(r.f('a')) && !exists(r.f('b')));
  await r.settled(500);
  const text = toastText(r.toast);
  r.check('Delete on two items trashes both under one toast', all(pairGone, text?.startsWith('Moved 2 items to Trash')), text);
  await r.key([KEY.CTRL, KEY.Z]);
  r.check('one Ctrl+Z restores both', await r.until(() => exists(r.f('a')) && exists(r.f('b'))));
  await r.settled(800);
}

async function rowsPermanentDelete(r) {
  const { dialogs } = r;
  const button = (label) => collect(dialogs.current, St.Button).find((b) => b.get_label() === label);
  r.select([r.base('g')]);
  await r.key([KEY.SHIFT, KEY.DELETE]);
  const asked = await r.until(() => dialogs.current !== null, 8000);
  r.check('Shift+Delete asks first and has deleted nothing', all(asked, exists(r.f('g'))), asked);
  button('Cancel')?.emit('clicked', 1);
  await r.settled(800);
  r.check('Cancel keeps the file', all(exists(r.f('g')), dialogs.current === null));
  await r.key([KEY.SHIFT, KEY.DELETE]);
  await r.until(() => dialogs.current !== null, 8000);
  button('Delete Permanently')?.emit('clicked', 1);
  const deleted = await r.until(() => !exists(r.f('g')));
  r.check('Delete Permanently removes it for good (not in the Trash)', all(deleted, !trashed(r.base('g'))));
  await r.settled(900);
  r.check('the dropdown dropped the item and takes keys again', all(!r.has(r.base('g')), r.mode() === 'browse', !!r.dock._stackPanel), r.mode());
}

// F2: the entry, its selection, its keys; returns the entry
async function rowsRenameOpen(r) {
  r.select([r.base('a'), r.base('b')]);
  await r.key([KEY.F2]);
  await r.settled(400);
  r.check('F2 on two items does nothing', all(r.mode() === 'browse', !r.entryOf(r.base('a')), !r.entryOf(r.base('b'))));

  r.select([r.base('d')]);
  await r.key([KEY.F2]);
  const entry = r.entryOf(r.base('d'));
  r.check('F2 opens an entry in the cell holding the name', all(r.mode() === 'rename', !!entry, entry?.get_text() === r.base('d')), { mode: r.mode(), text: entry?.get_text() });
  if (!entry) return null;
  const range = renameSelectionRange(r.base('d'));
  const text = entry.clutter_text;
  const lo = Math.min(text.cursor_position, text.selection_bound);
  const hi = Math.max(text.cursor_position, text.selection_bound);
  r.check('the name without its extension is selected', lo === range.start && hi === range.end, { lo, hi, range });
  if (r.p === 'us') {
    await r.settled(300);
    await r.h.shot('stackint-keys-rename-entry');
  }
  // a right click on the background opens no menu while the entry is open (it would take its focus)
  await rightClickAt(r.d, r.h, ...titleCentre(r));
  r.check('right click on the background during a rename opens no menu and keeps the entry', all(!menuOf(r.dock)?.isOpen, r.mode() === 'rename', r.entryOf(r.base('d')) === entry), r.mode());
  // keys that mean something to the dropdown belong to the entry now
  await r.key([KEY.DELETE]);
  await r.key([KEY.CTRL, KEY.Z]);
  r.check('Delete and Ctrl+Z inside the entry trash and undo nothing', all(exists(r.f('d')), r.mode() === 'rename', entry.get_text() === '.txt'), entry.get_text());
  for (const code of TYPED_KEYS) await r.key([code], 60);
  r.check('typing goes into the entry', entry.get_text() === `${TYPED[r.p]}.txt`, entry.get_text());
  return entry;
}

async function rowsRenameCommit(r) {
  const renamed = `${r.downloads}/${TYPED[r.p]}.txt`;
  await r.key([KEY.ENTER]);
  const did = await r.until(() => exists(renamed));
  const content = did ? readText(renamed) : null;
  r.check('Enter renames the file, the extension kept', all(did, !exists(r.f('d')), content === `content of ${r.base('d')}`), names(r.downloads).slice(0, 12));
  await r.settled(900);
  const typed = `${TYPED[r.p]}.txt`;
  r.check('the entry is gone, the dropdown lists the new name and selects it', all(r.mode() === 'browse', !!r.dock._stackPanel, r.has(typed), !r.has(r.base('d')), r.selectedNames()[0] === typed), r.selectedNames());
  await r.key([KEY.CTRL, KEY.Z]);
  r.check('Ctrl+Z undoes the rename', await r.until(() => exists(r.f('d')) && !exists(renamed)));
  await r.settled(900);
}

async function rowsRenameCancel(r) {
  r.select([r.base('d')]);
  await r.key([KEY.F2]);
  await r.key([KEY.ESC]);
  await r.settled(300);
  const labels = (r.cell(r.base('d'))?.get_child()?.get_children() ?? []).filter((c) => c instanceof St.Label);
  r.check('Esc cancels the rename: the dropdown stays open, the name is back', all(r.mode() === 'browse', !!r.dock._stackPanel, !r.entryOf(r.base('d')), exists(r.f('d')), labels.at(-1)?.visible === true), { mode: r.mode() });

  await r.key([KEY.F2]);
  r.panel.grab_key_focus();
  await r.settled(300);
  r.check('losing the key focus cancels the rename', all(r.mode() === 'browse', !r.entryOf(r.base('d')), exists(r.f('d'))), r.mode());
}

async function rowsRenameCollision(r) {
  const second = `${r.downloads}/${r.p}-e 2.txt`;
  await r.key([KEY.F2]);
  r.entryOf(r.base('d'))?.set_text(r.base('e'));
  await r.key([KEY.ENTER]);
  const keepBoth = await r.until(() => exists(second));
  const untouched = readText(r.f('e')) === `content of ${r.base('e')}`;
  const moved = keepBoth && readText(second) === `content of ${r.base('d')}`;
  r.check('a rename onto an existing name keeps both ("… 2")', all(keepBoth, !exists(r.f('d')), untouched, moved), names(r.downloads).filter((n) => n.startsWith(r.p)));
  await r.settled(900);
}

async function rowsNewFolder(r) {
  const { downloads } = r;
  const before = names(downloads).length;
  await r.key([KEY.CTRL, KEY.SHIFT, KEY.N]);
  const made = await r.until(() => exists(`${downloads}/untitled folder`));
  await r.settled(900);
  const entry = r.entryOf('untitled folder');
  r.check('Ctrl+Shift+N creates a folder and opens its name for rename', all(made, names(downloads).length === before + 1, r.mode() === 'rename', entry?.get_text() === 'untitled folder'), { made, mode: r.mode(), text: entry?.get_text() });
  await r.key([KEY.ESC]);
  await r.settled(300);
  r.check('Esc keeps the proposed name', all(exists(`${downloads}/untitled folder`), r.mode() === 'browse'));
  r.select(['untitled folder']);
  await r.key([KEY.F2]);
  await r.key([KEY.W], 100);
  await r.key([KEY.ENTER]);
  const done = await r.until(() => exists(`${downloads}/${FOLDER_KEY[r.p]}`));
  r.check('the new folder can be renamed with F2 and Enter', all(done, !exists(`${downloads}/untitled folder`)), names(downloads).filter((n) => !n.includes('-')).slice(0, 8));
  await r.settled(900);
}

// A stack sorted by name whose new folder lands below the first page: the
// rebuilt list starts at the top, and the rename entry opens at once all the same
async function rowsNewFolderBelowFold(r) {
  const { ext, downloads } = r;
  const fill = Array.from({ length: 150 }, (_, i) => `${downloads}/aa-fill-${String(i).padStart(3, '0')}.txt`);
  fill.forEach((path) => write(path, 'x'));
  const sortBefore = ext._settings.get_int('downloads-stack-sort');
  ext._settings.set_int('downloads-stack-sort', 1);
  await r.settled(3000);
  try {
    const stack = ext.services.folderStacks.find((s) => s.isDownloads);
    r.check('the Downloads stack is sorted by name', stack?.sort === 'name', stack?.sort);
    await r.reopen(stack);
    r.check('the filled Downloads dropdown opens', !!r.panel && r.has('aa-fill-149.txt'));
    if (!r.panel) return;
    await r.key([KEY.CTRL, KEY.SHIFT, KEY.N]);
    const made = await r.until(() => exists(`${downloads}/untitled folder`));
    const entry = await r.until(() => !!r.entryOf('untitled folder'), 5000).then(() => r.entryOf('untitled folder'));
    const number = r.numberOf('untitled folder');
    r.check('the new folder sorts below the first page', all(made, number > 100), { number });
    r.check('its name opens for rename at once', all(r.mode() === 'rename', entry?.get_text() === 'untitled folder'), { mode: r.mode(), number, text: entry?.get_text() });
    r.check('the list is scrolled to it', all(r.panel._content.actor.vadjustment.value > 0, r.selectedNames()[0] === 'untitled folder'), { scroll: r.panel._content.actor.vadjustment.value, selected: r.selectedNames() });
    await r.key([KEY.ESC]);
    await r.settled(300);
  } finally {
    fill.forEach((path) => GLib.unlink(path));
    try {
      Gio.File.new_for_path(`${downloads}/untitled folder`).delete(null);
    } catch {
      // the row failed before the folder was made
    }
    ext._settings.set_int('downloads-stack-sort', sortBefore);
    await r.settled(3000);
    await r.reopen(ext.services.folderStacks.find((s) => s.isDownloads));
  }
}

// Ctrl+R, Alt+Return, Ctrl+I reach FileManager1 (a stub on the nested bus); with
// the stub refusing, the file explorer opens on the item
async function rowsFileManager(r) {
  const { fileManager, explorerLog } = r;
  const uri = Gio.File.new_for_path(r.f('a')).get_uri();
  const called = async (keys, method) => {
    fileManager.calls.length = 0;
    r.select([r.base('a')]);
    await r.key(keys);
    await r.until(() => fileManager.calls.length > 0, 8000);
    const [call] = fileManager.calls;
    return all(fileManager.calls.length === 1, call?.method === method, call?.uris.length === 1, call?.uris[0] === uri);
  };
  const shortcuts = [
    ['Ctrl+R', [KEY.CTRL, KEY.R], 'ShowItems'],
    ['Alt+Return', [KEY.ALT, KEY.ENTER], 'ShowItemProperties'],
    ['Ctrl+I', [KEY.CTRL, KEY.I], 'ShowItemProperties'],
  ];
  for (const [label, keys, method] of shortcuts) {
    r.check(`${label} calls FileManager1.${method} with the item's URI`, await called(keys, method), fileManager.calls);
    await r.settled(900);
    r.check(`${label} closes the dropdown`, !r.dock._stackPanel);
    await r.open(r.downloadsStack);
  }
  if (r.p !== 'us') return;
  fileManager.state.fail = true;
  r.select([r.base('a')]);
  await r.key([KEY.CTRL, KEY.R]);
  const fell = await r.until(() => explorerLog.lines().length > 0);
  r.check('without a working FileManager1, Ctrl+R opens the file explorer on the item', all(fell, explorerLog.lines()[0]?.includes(r.f('a'))), explorerLog.lines());
  fileManager.state.fail = false;
  explorerLog.reset();
  await r.settled(600);
}

async function pass(ctx, p, env) {
  const r = rigFor(ctx, p, env);
  // the fixtures: files of known content (what Undo must bring back byte for byte)
  for (const name of ['a', 'b', 'c', 'cut', 'dup', 'd', 'e', 'g']) write(r.f(name), `content of ${r.base(name)}`);
  write(`${env.screenshots}/${r.base('dup')}`, 'already in the screenshots folder');

  await r.open(env.downloadsStack);
  r.check('the Downloads dropdown opens and lists the fixtures', all(!!r.panel, r.panel && r.has(r.base('a')), r.panel && r.has(r.base('g'))), names(env.downloads).length);
  if (!r.panel) return;

  await rowsSelectAndCopy(r);
  await rowsCutDimming(r);
  if (!(await rowsPasteMove(r))) return;
  await rowsPasteKeepBoth(r);
  await rowsTrash(r);
  await rowsUndoRedo(r);
  await rowsTrashVariants(r);
  await rowsPermanentDelete(r);
  if (await rowsRenameOpen(r)) await rowsRenameCommit(r);
  await rowsRenameCancel(r);
  await rowsRenameCollision(r);
  await rowsNewFolder(r);
  if (p === 'us') await rowsNewFolderBelowFold(r);
  await rowsFileManager(r);
  await closeDropdown(r.dock, r.h);
}

// ---- Recents and a read-only folder ---------------------------------------------------------------------

async function refusals(ctx, env) {
  const { ext, dock, d, h, k } = ctx;
  const { downloads, screenshots, screenshotsStack, downloadsStack } = env;
  const toast = ext.stackToast;
  const dialogs = ext.stackDialogs;
  const T = (text) => `[refusals] ${text}`;
  const open = async (item) => {
    await d.clickOn(item._renderer ?? item);
    const ok = await until(h, 30000, () => !!dock._stackPanel?._interaction);
    await h.sleep(1000);
    await d.moveTo(40, 400);
    return ok ? dock._stackPanel : null;
  };
  const toFiles = async () => {
    // something is on the clipboard that a paste would take
    await ext.services.checkFolderStack(downloadsStack);
    await h.sleep(1500);
    const panel = await open(dock._folderIcons.get(downloadsStack.key));
    const first = panel._interaction.items.find((item) => item.path);
    panel._interaction.setSelection({ focus: 0, anchor: 0, selected: [panel._interaction.items.indexOf(first)] });
    await k.chordCodes([KEY.CTRL, KEY.C]);
    await closeDropdown(dock, h);
    return first;
  };
  const refused = [
    ['Ctrl+X', [KEY.CTRL, KEY.X]],
    ['Ctrl+V', [KEY.CTRL, KEY.V]],
    ['Delete', [KEY.DELETE]],
    ['Ctrl+Backspace', [KEY.CTRL, KEY.BACKSPACE]],
    ['F2', [KEY.F2]],
    ['Ctrl+Shift+N', [KEY.CTRL, KEY.SHIFT, KEY.N]],
    ['Shift+Delete', [KEY.SHIFT, KEY.DELETE]],
  ];
  const quiet = (panel) => mode(panel) === 'browse' && !!dock._stackPanel && dialogs.current === null && !toast.actor;
  const mode = (panel) => panel._interaction.mode;

  await toFiles();
  h.check(S, T('the clipboard holds a file a paste could take'), !!ext.stackClipboard.hasFiles());
  await h.sleep(7000);

  // a read-only folder
  GLib.chmod(screenshots, 0o555);
  try {
    await ext.services.checkFolderStack(screenshotsStack);
    await h.sleep(1500);
    const panel = await open(dock._folderIcons.get(screenshotsStack.key));
    h.check(S, T('the read-only Screenshots dropdown opens'), !!panel);
    if (panel) {
      const snapshot = JSON.stringify([names(screenshots), panel._interaction.items.map((i) => i.name)]);
      const context = panel._interaction._context();
      h.check(S, T('the stack reports a folder that is not writable'), context.stack.kind === 'folder' && context.stack.writable === false && context.clipboardHasFiles === true, context.stack);
      for (const [label, keys] of refused) {
        await k.chordCodes(keys);
        await h.sleep(300);
        h.check(S, T(`read-only folder: ${label} does nothing, silently`), quiet(panel) && JSON.stringify([names(screenshots), panel._interaction.items.map((i) => i.name)]) === snapshot, { mode: mode(panel), toast: toastText(toast), dialog: dialogs.current !== null });
      }
      await k.chordCodes([KEY.CTRL, KEY.C]);
      const copyPayload = await clipboardContent(COPIED_FILES_MIME);
      h.check(S, T('read-only folder: Ctrl+C still copies'), copyPayload?.startsWith('copy\n'), copyPayload);
      await closeDropdown(dock, h);
    }
  } finally {
    GLib.chmod(screenshots, 0o755);
  }

  // Recents
  await toFiles();
  await h.sleep(7000);
  const recentsBefore = JSON.stringify(ext._settings.get_strv('recent-apps'));
  const downloadsBefore = JSON.stringify(names(downloads));
  const recents = await open(dock._recentsIcon);
  h.check(S, T('the Recents dropdown opens'), !!recents);
  if (recents) {
    const items = JSON.stringify(recents._interaction.items.map((i) => i.name));
    const context = recents._interaction._context();
    h.check(S, T('Recents reports a stack that is not a writable folder'), context.stack.kind === 'recents' && context.stack.writable === false, context.stack);
    for (const [label, keys] of refused.filter(([name]) => !REMOVE_KEYS.includes(name))) {
      await k.chordCodes(keys);
      await h.sleep(300);
      h.check(S, T(`Recents: ${label} does nothing, silently`), quiet(recents) && JSON.stringify(recents._interaction.items.map((i) => i.name)) === items && JSON.stringify(ext._settings.get_strv('recent-apps')) === recentsBefore && JSON.stringify(names(downloads)) === downloadsBefore, { mode: mode(recents), toast: toastText(toast) });
    }
    // Delete in Recents means "remove from Recents" (11.2), never a trash: whatever
    // else it does, no file moves and nothing is announced
    const trashFiles = () => names(`${GLib.get_user_data_dir()}/Trash/files`);
    const trashBefore = JSON.stringify(trashFiles());
    for (const [label, keys] of refused.filter(([name]) => REMOVE_KEYS.includes(name))) {
      await k.chordCodes(keys);
      await h.sleep(300);
      h.check(S, T(`Recents: ${label} trashes no file and announces nothing`), mode(recents) === 'browse' && toast.actor === null && JSON.stringify(names(downloads)) === downloadsBefore && JSON.stringify(trashFiles()) === trashBefore, { mode: mode(recents), toast: toastText(toast) });
    }
    await closeDropdown(dock, h);
  }
}

// ---- the scenario ------------------------------------------------------------------------------------------

export async function stackintKeysScenario(ext, h) {
  const ctx = await setup(ext, h);
  if (!ctx) return;
  const { dock, d } = ctx;
  if (!ext.stackFileOps || !ext.stackToast || !ext.stackClipboard || !ext.stackDialogs) {
    return h.check(S, 'the stack file operations exist on the extension', false);
  }
  const tmp = GLib.get_tmp_dir();
  if (!GLib.get_user_data_dir().startsWith(`${tmp}/`) || !GLib.get_home_dir().startsWith(`${tmp}/`)) {
    return h.check(S, 'private HOME and data dir (refusing to touch a real Trash)', false, `${GLib.get_home_dir()} ${GLib.get_user_data_dir()}`);
  }
  ext._settings.set_int('downloads-stack-view', GRID);
  ext._settings.set_int('recents-stack-view', GRID);
  await h.sleep(2500);
  const downloadsStack = ext.services.folderStacks.find((s) => s.isDownloads);
  const screenshotsStack = ext.services.folderStacks.find((s) => s.path?.endsWith('/Pictures/Screenshots'));
  h.check(S, 'the Downloads and Screenshots stacks exist', !!downloadsStack && !!screenshotsStack);
  if (!downloadsStack || !screenshotsStack) return;

  const scratch = GLib.dir_make_tmp('d2da-keys-XXXXXX');
  const explorerPath = `${scratch}/explorer-stub.sh`;
  const explorerLogPath = `${scratch}/explorer.log`;
  write(explorerPath, `#!/bin/sh\necho "$@" >>"${explorerLogPath}"\n`);
  GLib.chmod(explorerPath, 0o755);
  const explorerLog = {
    lines() {
      try {
        return dec.decode(GLib.file_get_contents(explorerLogPath)[1]).split('\n').filter(Boolean);
      } catch {
        return [];
      }
    },
    reset() {
      try {
        Gio.File.new_for_path(explorerLogPath).delete(null);
      } catch {
        // nothing was logged yet
      }
    },
  };
  ext.file_explorer = () => explorerPath;
  // The nested shell's GVfs daemons are activated by the launcher's private bus
  // with the launcher's own HOME, so trash:/// would list the real Trash, not the
  // private one the shell trashes into. The ops read the private Trash directory.
  const realOps = ext.stackFileOps;
  ext.stackFileOps = new StackFileOps({
    toast: ext.stackToast,
    clipboard: ext.stackClipboard,
    dialogs: ext.stackDialogs,
    trashLister: listLocalTrash,
  });
  const fileManager = stubFileManager();
  await h.sleep(500);

  const env = {
    downloads: downloadsStack.path,
    screenshots: screenshotsStack.path,
    downloadsStack,
    screenshotsStack,
    fileManager,
    explorerLog,
  };
  const manager = Keyboard.getInputSourceManager();
  try {
    await pass(ctx, 'us', env);
    // let the closed dropdown be destroyed before the layout changes under it: the
    // nested shell segfaulted in libmutter-clutter twice when both overlapped
    await h.sleep(2500);

    new Gio.Settings({ schema_id: 'org.gnome.desktop.input-sources' }).set_value('sources', GLib.Variant.parse(null, SOURCES, null, null));
    await h.sleep(1500);
    Object.values(manager.inputSources).find((source) => source.id === 'ru')?.activate();
    await h.sleep(1500);
    h.check(S, 'the Russian layout is active for the second pass', manager.currentSource?.id === 'ru', manager.currentSource?.id);
    await pass(ctx, 'ru', env);
    Object.values(manager.inputSources).find((source) => source.id === 'us')?.activate();
    await h.sleep(1000);

    await refusals(ctx, env);
  } finally {
    GLib.chmod(env.screenshots, 0o755);
    fileManager.stop();
    ext.stackFileOps = realOps;
    delete ext.file_explorer;
    await closeDropdown(dock, h);
    await d.park();
  }
}
