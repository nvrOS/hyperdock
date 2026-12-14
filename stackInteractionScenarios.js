'use strict';

// Nested-shell scenarios of the stack dropdown's interaction controller
// (stackInteraction.js), driven by tools/stackint-shell.sh through
// probeScenarios.js: stackint-select, stackint-keys-nav, stackint-click,
// stackint-type, stackint-super. Everything goes through the real input path:
// a virtual pointer and a virtual keyboard (seat.create_virtual_device) feed
// the shell, which decides; the scenarios read back the controller's selection
// and the cells' styles, and what the stub `xdg-open` and the stub recent apps
// logged (D2DA_STACKS_OPENED). `h` carries probeScenarios.js's helpers: check,
// say, sleep, shot, closeOverview.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Keyboard from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import { pointerFor } from './stackScenarios.js';
import { applyNav, selectAll } from './stackSelection.js';

const VIEWS = { grid: 1, list: 2 };
export const SOURCES = "[('xkb', 'us'), ('xkb', 'ru')]";

// evdev keycodes (the same physical key in every layout)
const KEY = { CTRL: 29, A: 30, Z: 44, C: 46, I: 23, N: 49, O: 24, COMMA: 51, SHIFT: 42 };

const now = () => GLib.get_monotonic_time();

export async function until(h, ms, test) {
  const end = now() + ms * 1000;
  while (now() < end) {
    if (test()) return true;
    await h.sleep(50);
  }
  return test();
}

// what the stub launchers wrote
export function openedLog(path) {
  const file = Gio.File.new_for_path(path);
  return {
    lines() {
      try {
        return new TextDecoder().decode(file.load_contents(null)[1]).split('\n').filter(Boolean);
      } catch {
        return [];
      }
    },
    reset() {
      try {
        file.delete(null);
      } catch {
        // nothing was written yet
      }
    },
  };
}

// a virtual keyboard: chord(keyvals) presses in order and releases in reverse;
// chordCodes(evdev codes) does the same by physical key, so the active layout
// decides what the key means (the Russian layout, say)
export function keyboardFor(h) {
  const seat = global.stage.context.get_backend().get_default_seat();
  const device = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
  const run = (send) => async (keys, settle = 250) => {
    for (const key of keys) {
      send(key, Clutter.KeyState.PRESSED);
      await h.sleep(40);
    }
    for (const key of [...keys].reverse()) {
      send(key, Clutter.KeyState.RELEASED);
      await h.sleep(40);
    }
    await h.sleep(settle);
  };
  const hold = (send) => ({
    down: (key) => send(key, Clutter.KeyState.PRESSED),
    up: (key) => send(key, Clutter.KeyState.RELEASED),
  });
  const byVal = (key, state) => device.notify_keyval(now(), key, state);
  const byCode = (key, state) => device.notify_key(now(), key, state);
  return { chord: run(byVal), chordCodes: run(byCode), holdVal: hold(byVal), holdCode: hold(byCode) };
}

// the controller of the open dropdown and what it says now
export const panelOf = (dock) => dock._stackPanel;
export const stateOf = (dock) => {
  const i = panelOf(dock)?._interaction;
  return i ? { focus: i.selection.focus, selected: [...i.selection.selected], mode: i.mode } : null;
};
export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// the cell is inside the scroll window
function inView(panel, number) {
  const rect = panel._content.layout.cells[number];
  const adj = panel._content.actor.vadjustment;
  const s = panel._scale;
  return rect.y * s >= adj.value - 1 && (rect.y + rect.h) * s <= adj.value + adj.page_size + 1;
}

export async function closeDropdown(dock, h) {
  dock._destroyList?.();
  dock._stackPanel?.close();
  await h.sleep(500);
}

// Click the stack's dock item and wait for its panel to settle.
export async function openStack(ctx, which) {
  const { ext, dock, d, h } = ctx;
  if (which === 'recents') {
    ext._settings.set_int('recents-stack-view', VIEWS.grid);
  } else {
    ext._settings.set_int('downloads-stack-view', VIEWS[which]);
  }
  await h.sleep(2500);
  const item = which === 'recents' ? dock._recentsIcon : dock._folderIcons?.get('downloads');
  await d.clickOn(item._renderer ?? item);
  const opened = await until(h, 30000, () => !!panelOf(dock)?._interaction);
  await h.sleep(1000);
  return opened ? panelOf(dock) : null;
}

export async function setup(ext, h) {
  const dock = ext.docks?.[0];
  if (!dock) {
    h.check('stackint', 'a dock exists', false);
    return null;
  }
  const favorites = (GLib.getenv('D2DA_STACKS_FAVORITES') ?? '').split(',').filter(Boolean);
  if (favorites.length) {
    new Gio.Settings({ schema_id: 'org.gnome.shell' }).set_strv('favorite-apps', favorites);
  }
  ext._settings.set_strv('recent-apps', (GLib.getenv('D2DA_STACKS_RECENTS') ?? '').split(',').filter(Boolean));
  await h.closeOverview();
  await h.sleep(3000);
  const d = pointerFor(dock, h);
  // the virtual pointer starts in the top-left corner, the hot corner of the overview
  await d.park();
  await h.closeOverview();
  return {
    ext,
    dock,
    h,
    d,
    k: keyboardFor(h),
    log: openedLog(GLib.getenv('D2DA_STACKS_OPENED')),
  };
}

// ---- stackint-select ---------------------------------------------------------------

export async function stackintSelectScenario(ext, h) {
  const S = 'stackint-select';
  const ctx = await setup(ext, h);
  if (!ctx) return;
  const { dock, d } = ctx;
  for (const view of ['grid', 'list']) {
    const panel = await openStack(ctx, view);
    h.check(S, `${view}: the dropdown opens`, !!panel);
    if (!panel) continue;
    const st = stateOf(dock);
    h.check(S, `${view}: the first item is selected and focused when it opens`, same(st, { focus: 0, selected: [0], mode: 'browse' }), st);
    const count = panel._content.items.length;
    const first = panel._content.cellActor(0);
    const second = panel._content.cellActor(1);
    h.check(S, `${view}: cell 0 carries its number`, first?._number === 0 && second?._number === 1, { n0: first?._number, n1: second?._number });
    // the accent plate (55% accent, or white 22% without an accent) and the focus ring
    h.check(S, `${view}: the selected cell has the accent plate`, /background-color: rgba\(\d+,\d+,\d+,0\.55\)|background-color: rgba\(255,255,255,0\.22\)/.test(first?.style ?? ''), first?.style);
    h.check(S, `${view}: the focused cell has the white focus ring`, /border: 1px solid rgba\(255,255,255,0\.7\)/.test(first?.style ?? ''), first?.style);
    h.check(S, `${view}: another cell has neither`, !/background-color/.test(second?.style ?? '') && /transparent/.test(second?.style ?? ''), second?.style);
    if (view === 'grid') {
      h.check(S, 'grid: the selected name sits on an accent pill', /border-radius: 8px/.test(first?._nameLabel?.style ?? '') && !/border-radius: 8px/.test(second?._nameLabel?.style ?? ''), first?._nameLabel?.style);
    }
    h.say({ scenario: S, view, count, accent: String(St.Settings.get().accent_color) });
    // the pointer beside the dropdown, not over a cell that would take the selection
    await d.moveTo(60, 450);
    await h.sleep(600);
    h.check(S, `${view}: the default selection is still the first item`, same(stateOf(dock)?.selected, [0]), stateOf(dock));
    await h.shot(`stackint-${view}-default-selection`);
    await closeDropdown(dock, h);
  }
  const recents = await openStack(ctx, 'recents');
  h.check(S, 'recents: the dropdown opens', !!recents);
  if (recents) {
    h.check(S, 'recents: the first app is selected and focused', same(stateOf(dock)?.selected, [0]), stateOf(dock));
    await closeDropdown(dock, h);
  }
}

// ---- stackint-keys-nav -------------------------------------------------------------

export async function stackintKeysNavScenario(ext, h) {
  const S = 'stackint-keys-nav';
  const ctx = await setup(ext, h);
  if (!ctx) return;
  const { dock, d, k } = ctx;
  const panel = await openStack(ctx, 'grid');
  h.check(S, 'the Grid opens', !!panel);
  if (!panel) return;
  const shape = panel._interaction._shape;
  h.say({ scenario: S, shape });
  h.check(S, 'the Grid has batches and more than two pages', shape.groupSizes.length >= 3 && shape.count > 2 * shape.columns * shape.pageRows, shape);
  const at = () => stateOf(dock);

  // each key goes through the shell and must land where the pure model says
  const model = (sel, key, mods = {}) => applyNav(sel, key, mods, shape);
  let sel = panel._interaction.selection;
  const step = async (name, keys, key, mods = {}) => {
    await k.chord(keys);
    sel = model(sel, key, mods);
    const got = at();
    h.check(S, name, !!got && got.focus === sel.focus && same(got.selected, sel.selected), { got, want: sel });
  };
  await step('Right moves one item', [Clutter.KEY_Right], 'Right');
  await step('Down moves one row, same column', [Clutter.KEY_Down], 'Down');
  h.check(S, 'Down is one row below', at().focus === 1 + shape.columns, at());
  await step('Left moves back', [Clutter.KEY_Left], 'Left');
  await step('Up moves up a row', [Clutter.KEY_Up], 'Up');
  await step('Shift+Down extends the range', [Clutter.KEY_Shift_L, Clutter.KEY_Down], 'Down', { shift: true });
  h.check(S, 'the range spans the rows between anchor and focus', at().selected.length > shape.columns, at());
  await step('Shift+Right extends it', [Clutter.KEY_Shift_L, Clutter.KEY_Right], 'Right', { shift: true });
  await step('Ctrl+Down moves only the focus', [Clutter.KEY_Control_L, Clutter.KEY_Down], 'Down', { ctrl: true });
  const kept = at().selected.length;
  await k.chord([Clutter.KEY_Control_L, Clutter.KEY_space]);
  h.check(S, 'Ctrl+Space toggles the focused item into the selection', at().selected.length === kept + 1 && at().selected.includes(at().focus), at());
  await k.chord([Clutter.KEY_Control_L, Clutter.KEY_space]);
  h.check(S, 'Ctrl+Space again takes it out', at().selected.length === kept, at());
  await step('Home goes to the first item', [Clutter.KEY_Home], 'Home');
  await step('PageDown moves a page of rows', [Clutter.KEY_Page_Down], 'PageDown');
  h.check(S, 'PageDown moved pageRows rows', at().focus >= shape.pageRows * shape.columns - shape.columns, at());
  await step('PageDown again', [Clutter.KEY_Page_Down], 'PageDown');
  await h.sleep(300);
  h.check(S, 'the focused cell is scrolled into view', inView(panel, at().focus), { focus: at().focus, value: panel._content.actor.vadjustment.value });
  await step('PageUp moves back a page', [Clutter.KEY_Page_Up], 'PageUp');
  await step('End goes to the last item', [Clutter.KEY_End], 'End');
  await h.sleep(400);
  h.check(S, 'End is the last item', at().focus === shape.count - 1, at());
  h.check(S, 'the last item is scrolled into view and its cell exists', inView(panel, shape.count - 1) && !!panel._content.cellActor(shape.count - 1), { value: panel._content.actor.vadjustment.value });
  const last = panel._content.cellActor(shape.count - 1);
  h.check(S, 'its cell carries the selection look', /background-color/.test(last?.style ?? ''), last?.style);
  const far = panel._content.cellActor(0);
  h.check(S, 'a cell scrolled far away is not styled as selected', !far || !/background-color/.test(far.style ?? ''), far?.style);
  await step('Down at the end changes nothing', [Clutter.KEY_Down], 'Down');
  await step('Home returns to the top', [Clutter.KEY_Home], 'Home');
  await h.sleep(400);
  h.check(S, 'scrolled back to the top', inView(panel, 0) && panel._content.actor.vadjustment.value === 0, { value: panel._content.actor.vadjustment.value });
  await k.chord([Clutter.KEY_Control_L, Clutter.KEY_a]);
  const all = selectAll(shape);
  h.check(S, 'Ctrl+A selects everything', at().selected.length === shape.count && at().focus === all.focus, { n: at().selected.length, count: shape.count });
  await h.sleep(300);
  await h.shot('stackint-grid-select-all');
  await closeDropdown(dock, h);

  // the List: one column, Left and Right do nothing
  const list = await openStack(ctx, 'list');
  h.check(S, 'the List opens', !!list);
  if (list) {
    const ls = list._interaction._shape;
    await k.chord([Clutter.KEY_Down]);
    await k.chord([Clutter.KEY_Down]);
    h.check(S, 'list: Down moves one row each', at().focus === 2, at());
    await k.chord([Clutter.KEY_Right]);
    await k.chord([Clutter.KEY_Left]);
    h.check(S, 'list: Left and Right do nothing', at().focus === 2, at());
    await k.chord([Clutter.KEY_Page_Down]);
    h.check(S, 'list: PageDown moves pageRows rows', at().focus === 2 + ls.pageRows, { got: at().focus, pageRows: ls.pageRows });
    await k.chord([Clutter.KEY_End]);
    await h.sleep(400);
    h.check(S, 'list: End scrolls the last row into view', at().focus === ls.count - 1 && inView(list, ls.count - 1), at());
    await k.chord([Clutter.KEY_Shift_L, Clutter.KEY_Up]);
    h.check(S, 'list: Shift+Up selects two rows', at().selected.length === 2, at());
    await h.shot('stackint-list-multi-select');
    await k.chord([Clutter.KEY_Escape]);
    await h.sleep(500);
    h.check(S, 'Escape closes the dropdown', !dock._stackPanel);
  }
  await d.park();
}

// ---- stackint-click ----------------------------------------------------------------

export async function stackintClickScenario(ext, h) {
  const S = 'stackint-click';
  const ctx = await setup(ext, h);
  if (!ctx) return;
  const { dock, d, k, log } = ctx;
  log.reset();
  const panel = await openStack(ctx, 'grid');
  h.check(S, 'the Grid opens', !!panel);
  if (!panel) return;
  const cell = (n) => panelOf(dock)?._content.cellActor(n);
  const over = async (n) => {
    const target = d.centreOf(cell(n));
    await d.moveTo(target[0] - 6, target[1] - 6);
    await d.moveTo(...target);
    await h.sleep(250);
  };
  const at = () => stateOf(dock);
  const stillOpen = () => !!dock._stackPanel && log.lines().length === 0;

  // hover selects on real motion
  await over(3);
  h.check(S, 'moving the pointer onto a cell selects it', same(at()?.selected, [3]) && at().focus === 3, at());
  await over(4);
  h.check(S, 'and onto the next one', same(at()?.selected, [4]), at());
  h.check(S, 'hovering did not open anything', stillOpen());

  // content moving under a stationary pointer does not select
  const adj = panel._content.actor.vadjustment;
  const row = panel._content.layout.cells[0].h * panel._scale;
  adj.value = Math.min(adj.upper - adj.page_size, adj.value + 2 * row);
  await h.sleep(800);
  h.check(S, 'the content scrolled under the pointer', adj.value > 0, { value: adj.value });
  h.check(S, 'scrolling under a stationary pointer does not change the selection', same(at()?.selected, [4]), at());
  adj.value = 0;
  await h.sleep(800);
  h.check(S, 'scrolling back does not either', same(at()?.selected, [4]), at());

  // Ctrl+click toggles, Shift+click selects a range; neither opens. The pointer
  // selected the cell on its way there: the click builds on what was selected
  // before the pointer's run of hovers (cell 0 of the default selection).
  await over(6);
  k.holdVal.down(Clutter.KEY_Control_L);
  await h.sleep(60);
  await d.click();
  k.holdVal.up(Clutter.KEY_Control_L);
  await h.sleep(300);
  h.check(S, 'Ctrl+click adds the cell to the selection from before the hover', same(at()?.selected, [0, 6]), at());
  await over(2);
  h.check(S, 'hovering over a multi-selection never destroys it', same(at()?.selected, [0, 6]), at());
  k.holdVal.down(Clutter.KEY_Shift_L);
  await h.sleep(60);
  await over(8);
  await d.click();
  k.holdVal.up(Clutter.KEY_Shift_L);
  await h.sleep(300);
  h.check(S, 'Shift+click selects the range from the anchor to the cell', same(at()?.selected, [6, 7, 8]) && at().focus === 8, at());
  h.check(S, 'Ctrl+click and Shift+click did not open anything', stillOpen());
  await h.shot('stackint-grid-multi-select');

  // a multi-selection survives the pointer passing over cells
  const multi = at().selected;
  await over(12);
  await over(13);
  h.check(S, 'the pointer passing over cells leaves a multi-selection alone', same(at().selected, multi), { multi, now: at().selected });

  // right click: selects the item and opens no file; the item menu, once the
  // menu slice has plugged in, is closed with Esc (which then leaves the dropdown)
  await over(5);
  d.pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.PRESSED);
  await h.sleep(40);
  d.pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
  await h.sleep(300);
  h.check(S, 'right click selects the item and opens no file', same(at()?.selected, [5]) && stillOpen(), at());
  if (at()?.mode === 'menu') {
    await k.chord([Clutter.KEY_Escape]);
    await h.sleep(300);
    h.check(S, 'Esc closes the item menu and leaves the dropdown', at()?.mode === 'browse' && stillOpen(), at());
  }

  // Return opens the selected items: all of them
  await k.chord([Clutter.KEY_Home]);
  await k.chord([Clutter.KEY_Shift_L, Clutter.KEY_Right]);
  await k.chord([Clutter.KEY_Shift_L, Clutter.KEY_Right]);
  h.check(S, 'three items are selected', at()?.selected.length === 3, at());
  const names = panelOf(dock)._interaction.selectedItems().map((i) => i.path);
  await k.chord([Clutter.KEY_Return]);
  await h.sleep(1500);
  const opened = log.lines();
  h.check(S, 'Return opened all three selected items', names.every((p) => opened.some((l) => l.includes(p))) && opened.length === 3, { names, opened });
  h.check(S, 'and closed the dropdown', !dock._stackPanel);

  // Ctrl+O opens the one selected item
  log.reset();
  const p2 = await openStack(ctx, 'grid');
  h.check(S, 'the Grid opens again', !!p2);
  if (p2) {
    await k.chord([Clutter.KEY_Right]);
    const want = panelOf(dock)._interaction.selectedItems()[0].path;
    await k.chord([Clutter.KEY_Control_L, Clutter.KEY_o]);
    await h.sleep(1200);
    h.check(S, 'Ctrl+O opens the selected item', same(log.lines(), [want]), { opened: log.lines(), want });
    h.check(S, 'and closes the dropdown', !dock._stackPanel);
  }

  // a plain click opens
  log.reset();
  const p3 = await openStack(ctx, 'grid');
  if (p3) {
    const want = p3._content.items[7].path;
    await over(7);
    await d.click();
    await h.sleep(1200);
    h.check(S, 'a plain click opens the item', same(log.lines(), [want]), { opened: log.lines(), want });
    h.check(S, 'and closes the dropdown', !dock._stackPanel);
  }

  // a recent app starts itself
  log.reset();
  const rec = await openStack(ctx, 'recents');
  h.check(S, 'the Recents dropdown opens', !!rec);
  if (rec) {
    await k.chord([Clutter.KEY_Return]);
    await h.sleep(1500);
    h.check(S, 'Return starts the selected recent app', log.lines().some((l) => /launched/.test(l)), { opened: log.lines() });
  }
  await d.park();
}

// ---- stackint-type -----------------------------------------------------------------

async function addCyrillicFiles(ext, h) {
  const dir = GLib.getenv('D2DA_STACKS_DOWNLOADS_DIR') ?? ext._settings.get_string('downloads-path');
  for (const name of ['Борис.txt', 'берёза.txt', 'Яблоко.txt']) {
    const file = Gio.File.new_for_path(GLib.build_filenamev([dir, name]));
    file.replace_contents(new TextEncoder().encode('x'), null, false, Gio.FileCreateFlags.NONE, null);
  }
  const stack = ext.services?.folderStacks?.find((s) => s.isDownloads);
  await ext.services.checkFolderStack(stack);
  await h.sleep(1500);
}

export async function stackintTypeScenario(ext, h) {
  const S = 'stackint-type';
  const ctx = await setup(ext, h);
  if (!ctx) return;
  const { dock, d, k } = ctx;
  await addCyrillicFiles(ext, h);
  const panel = await openStack(ctx, 'grid');
  h.check(S, 'the Grid opens', !!panel);
  if (!panel) return;
  const items = panel._content.items;
  const nameAt = () => items[stateOf(dock).focus]?.name ?? '';
  const lower = (s) => s.toLocaleLowerCase();
  h.check(S, 'the fixture holds the Cyrillic names', ['Борис.txt', 'берёза.txt', 'Яблоко.txt'].every((n) => items.some((i) => i.name === n)));

  // Latin: the typed character, case-insensitive; a repeated letter cycles
  await k.chord([Clutter.KEY_i], 100);
  const first = stateOf(dock).focus;
  h.check(S, 'typing "i" selects an item whose name starts with i', lower(nameAt()).startsWith('i'), { name: nameAt() });
  h.check(S, 'it is the only selection', same(stateOf(dock).selected, [first]));
  await k.chord([Clutter.KEY_i], 100);
  const second = stateOf(dock).focus;
  h.check(S, 'typing "i" again within the window cycles to the next one', second !== first && lower(nameAt()).startsWith('i'), { first, second });
  await h.sleep(1300);
  await k.chord([Clutter.KEY_N], 100);
  h.check(S, 'after a pause a new character starts a new prefix ("N" finds notes)', lower(nameAt()).startsWith('n'), { name: nameAt() });
  await k.chord([Clutter.KEY_o], 100);
  h.check(S, '"no" keeps a name starting with no', lower(nameAt()).startsWith('no'), { name: nameAt() });
  await h.sleep(300);
  h.check(S, 'the typed-to item is scrolled into view', inView(panel, stateOf(dock).focus));
  await h.sleep(1300);
  await k.chord([Clutter.KEY_z], 100);
  h.check(S, 'a letter nothing starts with keeps the selection', lower(nameAt()).startsWith('no'), { name: nameAt() });

  // Cyrillic by the typed character, with the Russian layout active
  new Gio.Settings({ schema_id: 'org.gnome.desktop.input-sources' }).set_value('sources', GLib.Variant.parse(null, SOURCES, null, null));
  await h.sleep(1500);
  const manager = Keyboard.getInputSourceManager();
  const sources = Object.values(manager.inputSources);
  h.check(S, 'two input sources are configured', sources.length === 2, sources.map((s) => s.id));
  const ru = sources.find((s) => s.id === 'ru');
  ru?.activate();
  await h.sleep(1200);
  h.check(S, 'the Russian layout is active', manager.currentSource?.id === 'ru', manager.currentSource?.id);
  await h.sleep(1300);
  await k.chordCodes([KEY.COMMA], 100);
  const b1 = stateOf(dock).focus;
  h.check(S, 'the Russian key "б" selects a name starting with б', lower(nameAt()).startsWith('б'), { name: nameAt() });
  await k.chordCodes([KEY.COMMA], 100);
  h.check(S, '"б" again cycles to the other б name', stateOf(dock).focus !== b1 && lower(nameAt()).startsWith('б'), { name: nameAt() });
  await h.sleep(1300);
  await k.chordCodes([KEY.Z], 100);
  h.check(S, 'the Russian key "я" selects Яблоко', nameAt() === 'Яблоко.txt', { name: nameAt() });
  await h.shot('stackint-type-cyrillic');

  // hotkeys are layout independent: Ctrl+С and Ctrl+Ф in the Russian layout
  const copies = [];
  panel._interaction.registerCommand('copy', (cmd) => {
    copies.push(cmd);
  });
  await k.chordCodes([KEY.CTRL, KEY.C]);
  h.check(S, 'Ctrl+С in the Russian layout is the copy command', copies.length === 1 && copies[0].command === 'copy', copies);
  await h.sleep(300);
  await k.chordCodes([KEY.CTRL, KEY.A]);
  h.check(S, 'Ctrl+Ф in the Russian layout selects all', stateOf(dock).selected.length === items.length, { n: stateOf(dock).selected.length });
  h.check(S, 'neither closed the dropdown', !!dock._stackPanel);
  manager.inputSources[Object.keys(manager.inputSources).find((key) => manager.inputSources[key].id === 'us')]?.activate();
  await closeDropdown(dock, h);
  await d.park();
}

// ---- stackint-super ----------------------------------------------------------------

// Needs the dropdown's grab to pass the Shell's own keybindings (PR #99,
// pushPopoverGrab with the POPUP action mode): without it Super never arrives.
export async function stackintSuperScenario(ext, h) {
  const S = 'stackint-super';
  const ctx = await setup(ext, h);
  if (!ctx) return;
  const { dock, d, k } = ctx;
  new Gio.Settings({ schema_id: 'org.gnome.desktop.input-sources' }).set_value('sources', GLib.Variant.parse(null, SOURCES, null, null));
  await h.sleep(1500);
  const manager = Keyboard.getInputSourceManager();
  const sourceId = () => manager.currentSource?.id ?? null;
  const panel = await openStack(ctx, 'grid');
  h.check(S, 'the Grid opens', !!panel);
  if (!panel) return;
  h.say({ scenario: S, actionMode: Main.actionMode });
  const before = sourceId();
  await k.chord([Clutter.KEY_Super_L, Clutter.KEY_space]);
  h.check(S, 'Super+Space switches the input source while the dropdown is open', sourceId() !== before, { before, after: sourceId() });
  h.check(S, 'and leaves the dropdown open with its selection', !!dock._stackPanel && same(stateOf(dock)?.selected, [0]), stateOf(dock));
  await k.chord([Clutter.KEY_Super_L, Clutter.KEY_space]);
  await k.chord([Clutter.KEY_Super_L]);
  await h.sleep(1200);
  h.check(S, 'a tap of Super opens the overview and closes the dropdown', Main.overview.visible && !dock._stackPanel, { overview: Main.overview.visible });
  await h.closeOverview();
  await d.park();
}
