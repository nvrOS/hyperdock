'use strict';

// Nested-shell scenarios of the fan's pointer and keyboard (fanInteraction.js),
// driven by tools/stackint-shell.sh through probeScenarios.js: stackfan-click and
// stackfan-keys. Everything goes through the real input path: a virtual
// pointer and a virtual keyboard feed the shell; the scenarios read back the
// controller's selection, the label styles and what the stub `xdg-open` logged
// (D2DA_STACKS_OPENED). The file explorer is pointed at that stub too, so
// "More..." leaves a line as well. `h` carries probeScenarios.js's helpers:
// check, say, sleep, shot, closeOverview. Run with D2DA_STACKS_POSITION=3 for a
// top dock; the keys follow the dock's edge.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { FAN_LABEL_MAX, middleCut } from './stackCaption.js';
import { pointerFor } from './stackScenarios.js';

const FAN = 0;
const LONG_NAME = 'Screenshot from 2026-10-30 10-41-08 of the quarterly financial report final 13-00.png';
const MOVE_PX = 40;

const now = () => GLib.get_monotonic_time();

async function until(h, ms, test) {
  const end = now() + ms * 1000;
  while (now() < end) {
    if (test()) return true;
    await h.sleep(50);
  }
  return test();
}

// what the stub launchers wrote
function openedLog(path) {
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

// a virtual keyboard: chord(keyvals) presses in order and releases in reverse
function keyboardFor(h) {
  const seat = global.stage.context.get_backend().get_default_seat();
  const device = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
  const chord = async (keys, settle = 300) => {
    for (const key of keys) {
      device.notify_keyval(now(), key, Clutter.KeyState.PRESSED);
      await h.sleep(40);
    }
    for (const key of [...keys].reverse()) {
      device.notify_keyval(now(), key, Clutter.KeyState.RELEASED);
      await h.sleep(40);
    }
    await h.sleep(settle);
  };
  return { chord };
}

// a pointer that can hold a button down, move, and let go
function buttonsFor(d, h) {
  const BUTTON = { left: Clutter.BUTTON_PRIMARY, middle: Clutter.BUTTON_MIDDLE, right: Clutter.BUTTON_SECONDARY };
  return {
    down: async (name) => {
      d.pointer.notify_button(now(), BUTTON[name], Clutter.ButtonState.PRESSED);
      await h.sleep(120);
    },
    up: async (name) => {
      d.pointer.notify_button(now(), BUTTON[name], Clutter.ButtonState.RELEASED);
      await h.sleep(500);
    },
  };
}

async function setup(ext, h) {
  const dock = ext.docks?.[0];
  if (!dock) {
    h.check('stackfan', 'a dock exists', false);
    return null;
  }
  const favorites = (GLib.getenv('D2DA_STACKS_FAVORITES') ?? '').split(',').filter(Boolean);
  if (favorites.length) {
    new Gio.Settings({ schema_id: 'org.gnome.shell' }).set_strv('favorite-apps', favorites);
  }
  // "More..." runs the file explorer: the stub that logs, not a real window
  ext._config['file-explorer'] = 'xdg-open';
  await h.closeOverview();
  await h.sleep(3000);
  const folder = ext._settings.get_string('downloads-path');
  GLib.file_set_contents(GLib.build_filenamev([folder, LONG_NAME]), 'x');
  ext._settings.set_int('downloads-stack-view', FAN);
  await h.sleep(2500);
  const d = pointerFor(dock, h);
  // the virtual pointer starts in the top-left corner, the hot corner of the overview
  await d.park();
  await h.closeOverview();
  return {
    ext,
    dock,
    h,
    d,
    folder,
    buttons: buttonsFor(d, h),
    k: keyboardFor(h),
    log: openedLog(GLib.getenv('D2DA_STACKS_OPENED')),
  };
}

// the fan's own grabs on the modal stack (the nested shell keeps a grab of the stage of its own)
const fanGrabs = () => Main.modalActorFocusStack.filter((m) => m.actor?.name === 'DockItemList').length;

const listOf = (dock) => dock._list;
const controllerOf = (dock) => dock._list?._interaction?.controller;
const fanOpen = (dock) => !!dock._list?.visible && !dock._list._hidden && !!dock._list._interaction;

// the entries of the open fan, as numbered, with their distance from the dock item
function entries(dock, d) {
  const list = listOf(dock);
  if (!list?._box || !list._target) return [];
  const [tx, ty] = d.centreOf(list._target);
  return list._box.get_children().map((c) => {
    const [x, y] = d.centreOf(c._icon);
    return { number: c._number, label: c._label, icon: c._icon, distance: Math.hypot(x - tx, y - ty) };
  });
}

async function openFan(ctx) {
  const { dock, d, h } = ctx;
  const item = dock._folderIcons?.get('downloads');
  await d.clickOn(item._renderer ?? item);
  const opened = await until(h, 30000, () => fanOpen(dock) && listOf(dock)._box.get_children().length > 1);
  // the entries slide out and stop
  await h.sleep(2500);
  return opened;
}

async function closeFan(ctx) {
  const { dock, h } = ctx;
  dock._destroyList?.();
  await h.sleep(500);
}

// ---- stackfan-click ------------------------------------------------------------------

export async function stackfanClickScenario(ext, h) {
  const S = 'stackfan-click';
  const ctx = await setup(ext, h);
  if (!ctx) return;
  const { dock, d, buttons, log } = ctx;
  log.reset();

  h.check(S, 'the fan opens', await openFan(ctx));
  if (!fanOpen(dock)) return;
  const all = entries(dock, d);
  const byDistance = [...all].sort((a, b) => a.distance - b.distance).map((e) => e.number);
  h.say({ scenario: S, count: all.length, byDistance });
  h.check(S, 'the fan shows the files and More...', all.length === 6, { count: all.length });
  h.check(S, 'the entries are numbered from the one nearest the dock', byDistance.join() === [...byDistance].sort((a, b) => a - b).join() && byDistance[0] === 0, { byDistance });

  const aim = async (number) => {
    const entry = entries(dock, d).find((e) => e.number === number);
    for (let i = 0; i < 2; i++) await d.moveTo(...d.centreOf(entry.icon));
  };
  // read now: the controller goes with the fan the moment an entry opens
  const paths = controllerOf(dock)._items.map((item) => item.path);
  const itemPath = (number) => paths[number];

  // a press alone opens nothing
  await aim(1);
  await buttons.down('left');
  await h.sleep(600);
  h.check(S, 'a left press alone does not open the file', log.lines().length === 0, { opened: log.lines() });
  h.check(S, 'the fan is still open with the button down', fanOpen(dock));
  // the click opens it
  await buttons.up('left');
  await until(h, 3000, () => log.lines().length > 0);
  h.check(S, 'the release completes the click: the file opens', log.lines().length === 1 && log.lines()[0] === itemPath(1), { opened: log.lines(), want: itemPath(1) });
  await until(h, 3000, () => !dock._list);
  h.check(S, 'the fan is gone after the click', !dock._list || !dock._list.visible, {});
  h.check(S, 'and its grab is released', fanGrabs() === 0, { fanGrabs: fanGrabs() });

  // a right click opens nothing and reaches the seam of the item menu
  log.reset();
  await d.park();
  h.check(S, 'the fan opens again', await openFan(ctx));
  const contexts = [];
  listOf(dock).onItemContext = (number) => contexts.push(number);
  const overviewShown = () => Main.overview.visible || Main.overview._shown;
  h.check(S, 'the overview is not showing before the right click', !overviewShown(), { visible: Main.overview.visible });
  await aim(2);
  h.check(S, 'the overview is not showing with the pointer on the entry', !overviewShown(), { visible: Main.overview.visible });
  await buttons.down('right');
  await h.sleep(400);
  h.check(S, 'a right press alone does not open the file or close the fan', log.lines().length === 0 && fanOpen(dock), { opened: log.lines() });
  h.check(S, 'the overview is not showing after the right press', !overviewShown(), { visible: Main.overview.visible });
  await buttons.up('right');
  h.check(S, 'the right click does not open the overview', !overviewShown(), { visible: Main.overview.visible });
  h.check(S, 'a right click does not open the file', log.lines().length === 0, { opened: log.lines() });
  h.check(S, 'the fan stays open after a right click', fanOpen(dock));
  h.check(S, 'a right click reaches onItemContext with the entry number', contexts.join() === '2', { contexts });
  h.check(S, 'a right click selects the entry', controllerOf(dock).selection.focus === 2, controllerOf(dock).selection);
  await h.shot('stackfan-rightclick');

  // a middle click does nothing
  await aim(3);
  await buttons.down('middle');
  await buttons.up('middle');
  h.check(S, 'a middle click opens nothing', log.lines().length === 0 && fanOpen(dock), { opened: log.lines() });
  h.check(S, 'a middle click does not reach the item menu', contexts.join() === '2', { contexts });

  // a press that moves beyond the drag threshold is not a click
  await aim(1);
  await buttons.down('left');
  const entry = entries(dock, d).find((e) => e.number === 1);
  const [x, y] = d.centreOf(entry.icon);
  await d.moveTo(x + MOVE_PX, y - MOVE_PX);
  await buttons.up('left');
  h.check(S, 'a press that is dragged away does not open the file', log.lines().length === 0, { opened: log.lines() });
  h.check(S, 'and the fan stays open', fanOpen(dock));

  // a press on the empty backdrop closes the fan
  await d.moveTo(60, 60);
  await buttons.down('left');
  await h.sleep(300);
  h.check(S, 'a press outside the entries closes the fan', !!dock._list?._hidden || !dock._list, { hidden: dock._list?._hidden });
  await buttons.up('left');
  await until(h, 5000, () => !dock._list);
  h.check(S, 'the closed fan released its grab', fanGrabs() === 0, { fanGrabs: fanGrabs() });
  h.check(S, 'nothing was opened by the outside press', log.lines().length === 0, { opened: log.lines() });

  // More... opens the folder like any entry
  await d.park();
  h.check(S, 'the fan opens a third time', await openFan(ctx));
  const more = entries(dock, d).find((e) => e.label.text === 'More...');
  await d.moveTo(...d.centreOf(more.icon));
  await d.moveTo(...d.centreOf(more.icon));
  await d.click();
  await until(h, 3000, () => log.lines().length > 0);
  h.check(S, 'a click on More... opens the folder', log.lines().length === 1 && log.lines()[0] === ctx.folder, { opened: log.lines(), folder: ctx.folder });
  await closeFan(ctx);
}

// ---- stackfan-keys -------------------------------------------------------------------

// The selection and the look of the labels when the fan opens, then the keys
// that move it. `all` is entries() of the open fan.
async function keysSelection(S, ctx, all, keys) {
  const { dock, d, k, h } = ctx;
  const { away, toward } = keys;
  const sel = () => controllerOf(dock).selection;
  const labelOf = (number) => all.find((e) => e.number === number).label;
  const dist = (number) => all.find((e) => e.number === number).distance;
  const nearest = [...all].sort((a, b) => a.distance - b.distance)[0];
  const accent = (number) => /background-color: rgba\(\d+,\d+,\d+,0\.55\)|background-color: rgba\(255,255,255,0\.22\)/.test(labelOf(number).style ?? '');

  h.check(S, 'the entry nearest the dock is selected when the fan opens', sel().focus === nearest.number && sel().selected.join() === String(nearest.number), { selection: sel(), nearest: nearest.number });
  h.check(S, 'the fan holds the grab', fanGrabs() === 1, { fanGrabs: fanGrabs() });
  const longEntry = all.find((e) => e.label.text === middleCut(LONG_NAME));
  h.check(S, `the long name keeps its start and its end in the label (${FAN_LABEL_MAX} characters)`, !!longEntry && Array.from(longEntry.label.text).length === FAN_LABEL_MAX && longEntry.label.text.startsWith('Screenshot from') && longEntry.label.text.endsWith('13-00.png'), { label: longEntry?.label.text });
  h.check(S, 'the selected label has the accent pill', accent(nearest.number), labelOf(nearest.number).style);
  h.check(S, 'the other labels have none', all.filter((e) => e.number !== nearest.number).every((e) => !accent(e.number)), all.map((e) => e.label.style));
  h.check(S, 'the selected label is fully opaque', labelOf(nearest.number).opacity === 255, { opacity: labelOf(nearest.number).opacity });

  await d.moveTo(60, 60);
  await h.sleep(300);
  h.check(S, 'a pointer parked away leaves the selection', sel().focus === nearest.number, sel());

  await k.chord([away]);
  h.check(S, 'the key away from the dock selects the next entry out', sel().focus === 1 && sel().selected.join() === '1', sel());
  await k.chord([away]);
  h.check(S, 'again: one more step out', sel().focus === 2, sel());
  h.check(S, 'entry 2 stands farther from the dock than entry 1', dist(2) > dist(1) && dist(1) > dist(0), { d0: dist(0), d1: dist(1), d2: dist(2) });
  h.check(S, 'the accent moved to that label', accent(2) && !accent(0), { l0: labelOf(0).style, l2: labelOf(2).style });
  await h.shot('stackfan-selection-moved');
  await k.chord([toward]);
  h.check(S, 'the key toward the dock steps back', sel().focus === 1, sel());
  await k.chord([toward]);
  await k.chord([toward]);
  h.check(S, 'toward the dock stops at the nearest entry (no wrap)', sel().focus === 0, sel());
  await k.chord([Clutter.KEY_Shift_L, away]);
  h.check(S, 'Shift with the arrow still selects one entry', sel().selected.length === 1, sel());
}

// Enter opens the selected entry
async function keysEnter(S, ctx, paths, away) {
  const { dock, k, h, log } = ctx;
  await k.chord([away]);
  const chosen = controllerOf(dock).selection.focus;
  await k.chord([Clutter.KEY_Return], 800);
  await until(h, 3000, () => log.lines().length > 0);
  h.check(S, 'Enter opens the selected entry', log.lines().length === 1 && log.lines()[0] === paths[chosen], { opened: log.lines(), want: paths[chosen] });
  await until(h, 3000, () => !dock._list);
  h.check(S, 'the fan is gone and the grab released', !dock._list && fanGrabs() === 0, { fanGrabs: fanGrabs() });
}

// Esc closes the fan and opens nothing
async function keysEscape(S, ctx) {
  const { dock, d, k, h, log } = ctx;
  log.reset();
  await d.park();
  h.check(S, 'the fan opens again', await openFan(ctx));
  await k.chord([Clutter.KEY_Escape], 600);
  h.check(S, 'Esc starts closing the fan', !!dock._list?._hidden || !dock._list, { hidden: dock._list?._hidden });
  await until(h, 5000, () => !dock._list);
  h.check(S, 'the fan is gone and the grab released after Esc', !dock._list && fanGrabs() === 0, { fanGrabs: fanGrabs() });
  h.check(S, 'Esc opened nothing', log.lines().length === 0, { opened: log.lines() });
}

// End is the farthest entry: More... opens the folder
async function keysMore(S, ctx) {
  const { dock, d, k, h, log } = ctx;
  await d.park();
  h.check(S, 'the fan opens a third time', await openFan(ctx));
  await k.chord([Clutter.KEY_End]);
  const sel = controllerOf(dock).selection;
  const last = entries(dock, d).sort((a, b) => b.distance - a.distance)[0];
  h.check(S, 'End selects the farthest entry, More...', sel.focus === last.number && last.label.text === 'More...', { selection: sel, label: last.label.text });
  await h.shot('stackfan-more-selected');
  await k.chord([Clutter.KEY_Return], 800);
  await until(h, 3000, () => log.lines().length > 0);
  h.check(S, 'Enter on More... opens the folder', log.lines().length === 1 && log.lines()[0] === ctx.folder, { opened: log.lines(), folder: ctx.folder });
}

export async function stackfanKeysScenario(ext, h) {
  const S = 'stackfan-keys';
  const ctx = await setup(ext, h);
  if (!ctx) return;
  const { dock, d, log } = ctx;
  // Up goes away from a bottom dock, Down from a top one
  const top = dock._position === 'top';
  const keys = { away: top ? Clutter.KEY_Down : Clutter.KEY_Up, toward: top ? Clutter.KEY_Up : Clutter.KEY_Down };
  log.reset();

  h.check(S, 'the fan opens', await openFan(ctx));
  if (!fanOpen(dock)) return;
  // read now: the controller goes with the fan the moment an entry opens
  const paths = controllerOf(dock)._items.map((item) => item.path);
  const all = entries(dock, d);
  h.say({ scenario: S, edge: dock._position, selection: controllerOf(dock).selection });

  await keysSelection(S, ctx, all, keys);
  await keysEnter(S, ctx, paths, keys.away);
  await keysEscape(S, ctx);
  await keysMore(S, ctx);
  await closeFan(ctx);
  await d.park();
  await h.shot('stackfan-closed');
}
