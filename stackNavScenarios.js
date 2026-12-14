'use strict';

// Scenario `stackint-nav` of the nested smoke shell (D2DA_PROBE_SCENARIO=
// stackint-nav, tools/stacks-shell.sh): walking into the sub-folders of a Grid
// dropdown with the real pointer and keyboard (virtual devices). A stub
// `nautilus` and `xdg-open` record what Open in Files and the fan opened
// (D2DA_STACKS_OPENED). docs/STACKS.md, "Folders inside a Grid dropdown", ticket #67.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import { pointerFor } from './stackScenarios.js';

const S = 'stackint-nav';
// longer than the 240 px the header's title gets
const LONG_NAME = 'Quarterly invoices archive for fiscal year 2026 final';

function collect(actor, type, out = []) {
  if (actor instanceof type) out.push(actor);
  actor.get_children().forEach((c) => collect(c, type, out));
  return out;
}

const write = (path, text = 'x') =>
  Gio.File.new_for_path(path).replace_contents(new TextEncoder().encode(text), null, false, Gio.FileCreateFlags.NONE, null);
const mkdirs = (path) => GLib.mkdir_with_parents(path, 0o755);

// Projects/{Invoices/{2026/{q1.pdf,q2.pdf},jan.pdf,feb.pdf}, Photos/, Big/(120 files), notes.txt, todo.md}
function makeFixture() {
  const root = GLib.dir_make_tmp('d2da-nav-XXXXXX');
  const at = (...p) => GLib.build_filenamev([root, ...p]);
  mkdirs(at('Invoices', '2026'));
  mkdirs(at('Photos'));
  mkdirs(at('Big'));
  mkdirs(at(LONG_NAME));
  write(at(LONG_NAME, 'only.txt'));
  ['jan.pdf', 'feb.pdf'].forEach((n) => write(at('Invoices', n)));
  ['q1.pdf', 'q2.pdf'].forEach((n) => write(at('Invoices', '2026', n)));
  for (let i = 0; i < 120; i++) write(at('Big', `f${i}.txt`));
  ['notes.txt', 'todo.md'].forEach((n) => write(at(n)));
  return { root, at };
}

// the virtual keyboard of the nested shell
function keyboardFor(h) {
  const seat = global.stage.context.get_backend().get_default_seat();
  const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
  const tap = async (...keys) => {
    const now = () => GLib.get_monotonic_time();
    for (const key of keys) keyboard.notify_keyval(now(), key, Clutter.KeyState.PRESSED);
    await h.sleep(30);
    for (const key of [...keys].reverse()) keyboard.notify_keyval(now(), key, Clutter.KeyState.RELEASED);
    await h.sleep(500);
  };
  return { tap };
}

async function until(h, ms, test) {
  for (let waited = 0; waited < ms; waited += 100) {
    if (test()) return true;
    await h.sleep(100);
  }
  return test();
}

const text = (actor) => actor.text ?? actor.label ?? '';
// the folder cells and their count badges, by the folder's name
const cellsOf = (panel) => collect(panel._scroll, St.Button);
const cellNamed = (panel, name) =>
  cellsOf(panel).find((c) => collect(c, St.Label).some((l) => l.name !== 'd2daStackCount' && text(l).replace(/\n/g, '') === name));
// the cell of `name`; a missing one fails the scenario instead of reading another cell
const needCell = (panel, name) => {
  const cell = cellNamed(panel, name);
  if (!cell) throw new Error(`no cell named ${name} in ${namesIn(panel)}`);
  return cell;
};
const badgeOf = (cell) => collect(cell, St.Label).find((l) => l.name === 'd2daStackCount');
const namesIn = (panel) =>
  cellsOf(panel)
    .map((c) => collect(c, St.Label).find((l) => l.name !== 'd2daStackCount'))
    .filter(Boolean)
    .map((l) => text(l).replace(/\n/g, ''));

export async function stackNavScenario(ext, h) {
  const dock = ext.docks?.[0];
  if (!dock) return h.check(S, 'a dock exists', false);
  const opened = GLib.getenv('D2DA_STACKS_OPENED');
  const log = {
    read: () => {
      try {
        return new TextDecoder().decode(Gio.File.new_for_path(opened).load_contents(null)[1]).trim();
      } catch {
        return '';
      }
    },
    reset: () => {
      try {
        Gio.File.new_for_path(opened).delete(null);
      } catch {
        // nothing was written yet
      }
    },
  };
  await h.closeOverview();
  await h.sleep(3000);

  const { root, at } = makeFixture();
  ext._settings.set_string(
    'folder-stacks',
    JSON.stringify([{ path: root, title: 'Projects', view: 'grid', sort: 'name', display: 'folder', group: 'none' }])
  );
  await h.sleep(3000);
  const item = [...(dock._folderIcons?.values() ?? [])].find((i) => i._folderStack?.path === root);
  if (!item) return h.check(S, 'the Projects stack item exists', false, [...(dock._folderIcons?.keys() ?? [])]);

  const d = pointerFor(dock, h);
  const keys = keyboardFor(h);
  const panel = () => dock._stackPanel;
  const close = async () => {
    await d.park();
    panel()?.close();
    await h.sleep(500);
  };

  // ---- the root level: folders carry their item count ---------------------------------
  await d.clickOn(item._renderer ?? item);
  await until(h, 4000, () => panel() && cellsOf(panel()).length > 0);
  h.check(S, 'clicking the dock item opens the Grid', !!panel() && cellsOf(panel()).length > 0);
  if (!panel()) return;
  await until(h, 4000, () => cellsOf(panel()).filter((c) => badgeOf(c)?.visible).length >= 3);
  const badges = Object.fromEntries(
    ['Invoices', 'Photos', 'Big'].map((n) => [n, badgeOf(needCell(panel(), n))?.visible ? text(badgeOf(needCell(panel(), n))) : null])
  );
  h.say({ scenario: S, badges });
  h.check(S, 'Invoices shows 3 items (two files and a folder)', badges.Invoices === '3', badges);
  h.check(S, 'an empty folder shows 0', badges.Photos === '0', badges);
  h.check(S, 'a folder of 120 files shows 99+', badges.Big === '99+', badges);
  h.check(S, 'a plain file has no badge', !badgeOf(needCell(panel(), 'notes.txt')));
  h.check(S, 'the root shows the stack title and no back button', text(panel()._title) === 'Projects' && !panel()._backButton.visible);
  await h.shot('stackint-nav-1-root');

  // the cell-hit API a drop into a sub-folder uses
  const centre = (actor) => {
    const [x, y] = actor.get_transformed_position();
    const [w, ht] = actor.get_transformed_size();
    return [x + w / 2, y + ht / 2];
  };
  const folderHit = panel().folderAt(...centre(cellNamed(panel(), 'Invoices')));
  h.check(S, 'folderAt finds the sub-folder under a point', folderHit?.item.path === at('Invoices') && folderHit.item.name === 'Invoices', folderHit?.item.path);
  h.check(S, 'folderAt finds nothing over a file', panel().folderAt(...centre(cellNamed(panel(), 'notes.txt'))) === null);
  h.check(S, 'folderAt finds nothing off the content', panel().folderAt(1, 1) === null);

  // ---- click a sub-folder: its items, its name, a back button -----------------------------
  await d.clickOn(cellNamed(panel(), 'Invoices'));
  await until(h, 4000, () => text(panel()._title) === 'Invoices');
  h.check(S, 'the title becomes the folder name', text(panel()._title) === 'Invoices', text(panel()._title));
  h.check(S, 'the back button appears', panel()._backButton.visible);
  const inside = namesIn(panel()).sort();
  h.check(S, 'the Grid shows the items of that folder', JSON.stringify(inside) === JSON.stringify(['2026', 'feb.pdf', 'jan.pdf']), inside);
  h.check(S, 'the navigator is one level deep at that path', panel()._navigator.depth === 1 && panel()._navigator.path === at('Invoices'));
  await h.sleep(600);
  const geometry = (a) => {
    const [x, y] = a.get_transformed_position();
    const [w, ht] = a.get_transformed_size();
    return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(ht), opacity: a.opacity, mapped: a.mapped };
  };
  h.say({ scenario: S, back: geometry(panel()._backButton), title: geometry(panel()._title), popover: geometry(panel()._popover) });
  const back = geometry(panel()._backButton);
  const bounds = geometry(panel()._popover);
  h.check(S, 'the back button is drawn inside the popover, left of the title', back.w > 0 && back.h > 0 && back.x >= bounds.x && back.x + back.w <= geometry(panel()._title).x + 1 && back.mapped, back);
  await h.shot('stackint-nav-2-invoices');

  // ---- Open in Files opens the current level -------------------------------------------------
  log.reset();
  const openButton = collect(panel(), St.Button).find((b) => b.label === 'Open in Files');
  h.check(S, 'Open in Files is there', !!openButton);
  const level = panel()._navigator.path;
  const panelAtClick = panel();
  await d.clickOn(openButton);
  await h.sleep(800);
  const launched = log.read();
  h.say({ scenario: S, launched });
  h.check(S, 'Open in Files runs the explorer with exactly the folder the dropdown is in (no --select, which would open its parent)', launched.trim() === level, launched);
  h.check(S, 'and the dropdown closed', !panel() || panelAtClick._closed);

  // ---- a second level, Backspace, Alt+Left, the back button ------------------------------------
  await d.park();
  await d.clickOn(item._renderer ?? item);
  await until(h, 4000, () => panel() && cellsOf(panel()).length > 0);
  await d.clickOn(cellNamed(panel(), 'Invoices'));
  await until(h, 4000, () => text(panel()._title) === 'Invoices');
  await d.clickOn(cellNamed(panel(), '2026'));
  await until(h, 4000, () => text(panel()._title) === '2026');
  h.check(S, 'two levels deep: the title is 2026', text(panel()._title) === '2026' && panel()._navigator.depth === 2);
  h.check(S, 'the grid shows q1.pdf and q2.pdf', JSON.stringify(namesIn(panel()).sort()) === JSON.stringify(['q1.pdf', 'q2.pdf']), namesIn(panel()));
  await h.sleep(600);
  await h.shot('stackint-nav-3-two-levels');

  await keys.tap(Clutter.KEY_BackSpace);
  h.check(S, 'Backspace goes up one level', text(panel()._title) === 'Invoices' && panel()._navigator.depth === 1, text(panel()._title));
  await keys.tap(Clutter.KEY_Alt_L, Clutter.KEY_Left);
  h.check(S, 'Alt+Left goes up to the root', text(panel()._title) === 'Projects' && !panel()._backButton.visible, text(panel()._title));
  await keys.tap(Clutter.KEY_BackSpace);
  h.check(S, 'Backspace at the root does nothing (the dropdown stays)', !!panel() && !panel()._closed && text(panel()._title) === 'Projects');

  await d.clickOn(cellNamed(panel(), 'Invoices'));
  await until(h, 4000, () => text(panel()._title) === 'Invoices');
  await d.clickOn(panel()._backButton);
  await until(h, 2000, () => text(panel()._title) === 'Projects');
  h.check(S, 'the back button goes up', text(panel()._title) === 'Projects' && !panel()._backButton.visible);
  h.check(S, 'the root level shows its own files again', namesIn(panel()).includes('Invoices') && namesIn(panel()).includes('notes.txt'), namesIn(panel()));

  // a long folder name is cut in the header instead of widening the dropdown
  const wide = panel()._popover.width;
  await d.clickOn(collect(panel(), St.Button).find((c) => collect(c, St.Label).some((l) => l.name !== 'd2daStackCount' && text(l).startsWith('Quarterly'))));
  await until(h, 4000, () => text(panel()._title) === LONG_NAME);
  await h.sleep(600);
  const [titleWidth] = panel()._title.get_transformed_size();
  h.check(S, 'a long folder name becomes the title', text(panel()._title) === LONG_NAME, text(panel()._title));
  h.check(S, 'a long title is cut at 240 px', titleWidth <= 240 * panel()._scale + 1, titleWidth);
  h.check(S, 'the dropdown does not grow past the Grid because of the title', panel()._popover.width <= Math.max(wide, 240 * panel()._scale + 2 * 36 * panel()._scale + 24), panel()._popover.width);
  await h.shot('stackint-nav-4-long-title');
  await keys.tap(Clutter.KEY_BackSpace);

  // an empty folder says so; Back still works
  await d.clickOn(cellNamed(panel(), 'Photos'));
  await until(h, 4000, () => text(panel()._title) === 'Photos');
  await h.sleep(600);
  h.check(S, 'an empty folder shows a note instead of a Grid', panel()._emptyNote.visible && !panel()._scroll.visible && text(panel()._emptyNote) === 'Empty folder');
  h.check(S, 'and still has its back button', panel()._backButton.visible);
  await h.shot('stackint-nav-5-empty');
  await keys.tap(Clutter.KEY_BackSpace);
  h.check(S, 'Backspace leaves the empty folder', text(panel()._title) === 'Projects' && panel()._scroll.visible && !panel()._emptyNote.visible);

  // ---- Esc leaves the dropdown, not the level ----------------------------------------------------------
  await d.clickOn(cellNamed(panel(), 'Invoices'));
  await until(h, 4000, () => text(panel()._title) === 'Invoices');
  const inPanel = panel();
  await keys.tap(Clutter.KEY_Escape);
  await h.sleep(300);
  h.check(S, 'Esc inside a sub-folder closes the dropdown', inPanel._closed === true);
  await close();

  // ---- a file in a level opens, it does not navigate --------------------------------------------------------
  log.reset();
  await d.clickOn(item._renderer ?? item);
  await until(h, 4000, () => panel() && cellsOf(panel()).length > 0);
  await d.clickOn(cellNamed(panel(), 'notes.txt'));
  await h.sleep(600);
  h.check(S, 'a plain click on a file still opens it', log.read().includes('notes.txt'), log.read());
  await close();

  // ---- the List has no levels: a folder row opens in Files ---------------------------------------------
  ext._settings.set_string(
    'folder-stacks',
    JSON.stringify([{ path: root, title: 'Projects', view: 'list', sort: 'name', display: 'folder', group: 'none' }])
  );
  await h.sleep(3000);
  const listItem = [...(dock._folderIcons?.values() ?? [])].find((i) => i._folderStack?.path === root);
  log.reset();
  await d.clickOn(listItem._renderer ?? listItem);
  await until(h, 4000, () => panel() && cellsOf(panel()).length > 0);
  h.check(S, 'the List has no navigator', !!panel() && !panel()._navigator);
  await d.clickOn(cellNamed(panel(), 'Invoices') ?? cellsOf(panel())[0]);
  await h.sleep(800);
  h.check(S, 'a folder row of the List opens in Files', log.read().includes('Invoices'), log.read());
  await close();

  // ---- the Fan opens a folder in Files ---------------------------------------------------------------------------
  ext._settings.set_string(
    'folder-stacks',
    JSON.stringify([{ path: root, title: 'Projects', view: 'fan', sort: 'name', display: 'folder', group: 'none' }])
  );
  await h.sleep(3000);
  const fanItem = [...(dock._folderIcons?.values() ?? [])].find((i) => i._folderStack?.path === root);
  log.reset();
  await d.clickOn(fanItem._renderer ?? fanItem);
  await h.sleep(1500);
  const entry = dock._list?._box?.get_children().find((c) => c._label?.text === 'Invoices');
  h.check(S, 'the Fan lists the folder', !!entry, dock._list?._box?.get_children().map((c) => c._label?.text));
  if (entry) {
    await d.clickOn(entry._icon);
    await h.sleep(800);
    h.check(S, 'a folder in the Fan opens in Files', log.read().includes('Invoices'), log.read());
  }
  dock._destroyList?.();
  GLib.spawn_command_line_sync(`rm -rf ${GLib.shell_quote(root)}`);
}
