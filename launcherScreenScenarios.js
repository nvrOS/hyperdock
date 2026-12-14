'use strict';

// Launcher screen scenario for the nested smoke shell (D2DA_PROBE=1,
// D2DA_PROBE_SCENARIO=launcher, driven by tools/launcher-screen-shell.sh).
// Everything goes through the real input path: a virtual keyboard taps Super,
// types and presses arrows, a virtual pointer clicks the dock's apps icon,
// right-clicks and drags tiles. A launcher fixture (d2da-launcher-probe.desktop)
// appends to D2DA_LAUNCHER_LOG when started, which proves the launch reached the
// app. `h` carries probeScenarios.js's helpers: check, say, sleep, shot,
// closeOverview.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Compat from './compat.js';

const S = 'launcher';
const FIXTURE_NAME = 'Launcher Probe';
const PAINT_BUDGET_MS = 150;

const now = () => GLib.get_monotonic_time();

async function until(h, done, seconds = 10) {
  for (let i = 0; i < seconds * 20 && !done(); i++) await h.sleep(50);
  return !!done();
}

// the virtual devices of the nested seat
function devices(h) {
  const seat = global.stage.context.get_backend().get_default_seat();
  const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
  const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
  const key = async (keyval) => {
    keyboard.notify_keyval(now(), keyval, Clutter.KeyState.PRESSED);
    await h.sleep(30);
    keyboard.notify_keyval(now(), keyval, Clutter.KeyState.RELEASED);
    await h.sleep(60);
  };
  const type = async (text) => {
    for (const ch of text) await key(Clutter.unicode_to_keysym(ch.codePointAt(0)));
  };
  const move = async (x, y) => {
    pointer.notify_absolute_motion(now(), x, y);
    await h.sleep(60);
  };
  const button = async (which, state) => {
    pointer.notify_button(now(), which, state);
    await h.sleep(60);
  };
  const click = async (which = Clutter.BUTTON_PRIMARY) => {
    await button(which, Clutter.ButtonState.PRESSED);
    await button(which, Clutter.ButtonState.RELEASED);
    await h.sleep(300);
  };
  return { key, type, move, button, click };
}

const centreOf = (actor) => {
  const [x, y] = actor.get_transformed_position();
  const [w, ht] = actor.get_transformed_size();
  return [x + w / 2, y + ht / 2];
};

const view = (ext) => ext.launcherScreen._view;
const tiles = (ext) => view(ext)._blocks.flatMap((block) => block.tiles);
const keysOf = (ext) => view(ext)._blocks.map((block) => block.key);
const idsIn = (ext, key) => view(ext)._blocks.find((block) => block.key === key)?.tiles.map((t) => t.id) ?? [];

function favoriteIds() {
  return new Gio.Settings({ schema_id: 'org.gnome.shell' }).get_strv('favorite-apps');
}

function launched() {
  try {
    const path = GLib.getenv('D2DA_LAUNCHER_LOG');
    return new TextDecoder().decode(Gio.File.new_for_path(path).load_contents(null)[1]).trim();
  } catch {
    return '';
  }
}

function resetLaunched() {
  try {
    Gio.File.new_for_path(GLib.getenv('D2DA_LAUNCHER_LOG')).delete(null);
  } catch {
    // nothing written yet
  }
}

async function closeScreen(ext, h) {
  ext.launcherScreen.close();
  await until(h, () => !view(ext).visible, 3);
  await h.sleep(200);
}

// what the screen looks like right now, for the report
function describe(ext) {
  const layout = view(ext)._layout;
  return {
    size: `${global.stage.width}x${global.stage.height}`,
    columns: layout.columns,
    perRow: layout.perRow,
    blocks: layout.blocks.map((b) => `${b.key}:${b.tiles.length}@c${b.column}`),
    contentHeight: layout.contentHeight,
  };
}

async function openFromDock(ext, dock, io, h) {
  const icon = Compat.getDashShowAppsIcon(dock.dash);
  for (let i = 0; i < 3; i++) {
    await io.move(...centreOf(icon._icon ?? icon));
    dock.animate?.(16);
  }
  await io.click();
  const opened = await until(h, () => ext.launcherScreen.isOpen, 3);
  h.check(S, 'a click on the dock apps icon opens the launcher screen', opened);
  h.check(S, 'the Overview did not open', !Main.overview.visible);
  await h.sleep(500);
  return opened;
}

async function structure(ext, h, label) {
  const keys = keysOf(ext);
  h.say({ scenario: S, label, layout: describe(ext) });
  h.check(S, `${label}: Recently Installed and Most Used are the first groups`, keys[0] === 'recent' && keys[1] === 'frequent', keys);
  h.check(S, `${label}: at least one group by kind`, keys.length > 2, keys);
  const used = idsIn(ext, 'frequent');
  h.check(S, `${label}: Most Used lists the seeded usage ranking`, used.length > 0, used);
  const kindsHave = keys.slice(2).some((key) => used.some((id) => idsIn(ext, key).includes(id)));
  h.check(S, `${label}: a most used app is also in its group by kind (duplicates allowed)`, kindsHave, { used });
  h.check(S, `${label}: no dock helper launcher is listed`, !tiles(ext).some((t) => t.id.endsWith('-hyperdock.desktop')));
  const layout = view(ext)._layout;
  h.check(S, `${label}: every block lies inside the screen`, layout.blocks.every((b) => b.x >= 0 && b.x + b.w <= global.stage.width));
}

async function keyboardWalk(ext, io, h) {
  await io.key(Clutter.KEY_Down);
  const first = view(ext)._selected;
  h.check(S, 'an arrow key selects the first tile', first?.block === 0 && first?.tile === 0, first);
  await io.key(Clutter.KEY_Right);
  h.check(S, 'Right moves along the row', view(ext)._selected.tile === 1 || view(ext)._selected.block === 1, view(ext)._selected);
  await io.key(Clutter.KEY_Tab);
  h.check(S, 'Tab jumps to the next group', view(ext)._selected.block >= 1, view(ext)._selected);
  await io.key(Clutter.KEY_ISO_Left_Tab);
  h.check(S, 'Shift+Tab jumps back', view(ext)._selected.block === 0, view(ext)._selected);
  await io.key(Clutter.KEY_Down);
  await h.sleep(300);
  await h.shot('launcher-keyboard-selection');
  const before = view(ext)._selected;
  await io.key(Clutter.KEY_Up);
  await io.key(Clutter.KEY_Up);
  h.check(S, 'Up from the top row stays on the first tile', view(ext)._selected.block === 0, { before, now: view(ext)._selected });
}

async function searching(ext, io, h) {
  resetLaunched();
  await io.type('launcher pro');
  await h.sleep(500);
  const keys = keysOf(ext);
  h.check(S, 'typing shows one flat Results block', keys.length === 1 && keys[0] === 'results', keys);
  h.check(S, 'the fixture is the first result', idsIn(ext, 'results')[0] === 'd2da-launcher-probe.desktop', idsIn(ext, 'results'));
  h.check(S, 'the first result is selected', view(ext)._selected?.block === 0 && view(ext)._selected?.tile === 0);
  await h.shot('launcher-search');
  await io.key(Clutter.KEY_Return);
  const ran = await until(h, () => launched().length > 0, 5);
  h.check(S, 'Enter launches the first result', ran, launched());
  h.check(S, 'launching closes the screen', !ext.launcherScreen.isOpen);
  await h.sleep(300);
}

async function escapeSteps(ext, io, h) {
  ext.launcherScreen.open();
  await h.sleep(500);
  await io.type('zzzz');
  await h.sleep(300);
  h.check(S, 'a search with no match says so', view(ext)._empty.visible);
  await h.shot('launcher-search-empty');
  await io.key(Clutter.KEY_Escape);
  const cleared = await until(h, () => view(ext)._query === '', 2);
  h.check(S, 'the first Escape clears the search and keeps the screen', cleared && ext.launcherScreen.isOpen, { open: ext.launcherScreen.isOpen, query: view(ext)._query });
  await io.key(Clutter.KEY_Escape);
  const closed = await until(h, () => !ext.launcherScreen.isOpen, 2);
  h.check(S, 'the second Escape closes the screen', closed);
  await h.sleep(300);
}

// a click where a tile lies must not launch anything while the screen is closed
async function warmUpIsInert(ext, io, h) {
  resetLaunched();
  const tile = tiles(ext).find((t) => t.id === 'd2da-launcher-probe.desktop');
  const [x, y] = tile ? centreOf(tile) : [0, 0];
  const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
  h.check(S, 'a closed screen has no tile under the pointer', !tile || !view(ext).contains(picked), picked?.constructor?.name);
  await io.move(x, y);
  await io.click();
  await h.sleep(500);
  h.check(S, 'a click where a tile lies launches nothing while the screen is closed', launched() === '', launched());
}

// The real warm-up: the built view is laid out far off the stage for 400 ms. A click where
// a tile will lie when the screen is open must reach nothing during that window.
async function warmUpWindowIsInert(ext, io, h) {
  resetLaunched();
  const screen = ext.launcherScreen;
  const tile = tiles(ext).find((t) => t.id === 'd2da-launcher-probe.desktop');
  if (!tile) return h.check(S, 'the probe tile exists for the warm-up click', false);
  screen._warmUp();
  await h.sleep(50);
  const v = view(ext);
  const [cx, cy] = centreOf(tile);
  const [x, y] = [cx - v.translation_x, cy];
  h.check(S, 'warm-up: the view is laid out off the stage', v.visible && v.translation_x < -1000, v.translation_x);
  await io.move(x, y);
  const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
  h.check(S, 'warm-up: no tile is under the pointer where it will lie', !v.contains(picked), picked?.constructor?.name);
  await io.button(Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
  const stillWarming = v.visible && v.translation_x < -1000;
  await io.button(Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
  h.check(S, 'warm-up: the click fell inside the warm-up window', stillWarming);
  await h.sleep(700);
  h.check(S, 'warm-up: a click on a tile\'s coordinates launches nothing', launched() === '', launched());
  h.check(S, 'warm-up: the view is hidden again afterwards', !v.visible && !screen.isOpen);
}

// With Sticky Keys on a Super tap latches the modifier and opens nothing
async function stickyKeys(ext, io, h) {
  const a11y = new Gio.Settings({ schema_id: 'org.gnome.desktop.a11y.keyboard' });
  a11y.set_boolean('stickykeys-enable', true);
  await h.sleep(300);
  await io.key(Clutter.KEY_Super_L);
  await h.sleep(600);
  h.check(S, 'with Sticky Keys on a Super tap opens nothing', !ext.launcherScreen.isOpen && !Main.overview.visible);
  a11y.set_boolean('stickykeys-enable', false);
  await h.sleep(300);
}

const labelShown = (icon) => !!icon.label?.visible && icon.label.opacity > 0;

// The "Show Apps" tooltip of the apps icon: gone while the screen the icon opened is
// open (the pointer still rests on the icon), and back on a normal hover.
async function appsLabel(ext, dock, io, h) {
  const icon = Compat.getDashShowAppsIcon(dock.dash);
  const [x, y] = centreOf(icon._icon ?? icon);
  await io.move(x + 2, y);
  await io.move(x - 2, y);
  await h.sleep(700);
  h.check(S, 'the Show Apps label is not shown over the open screen', ext.launcherScreen.isOpen && !labelShown(icon));
  await h.shot('launcher-apps-label-suppressed');
  await closeScreen(ext, h);
  await io.move(global.stage.width / 2, 100);
  await h.sleep(300);
  await io.move(x, y);
  const shown = await until(h, () => labelShown(icon), 3);
  await h.sleep(300);
  h.check(S, 'with the screen closed a hover shows the Show Apps label', shown);
  await h.shot('launcher-apps-label-hover');
  await io.move(global.stage.width / 2, 100);
  await h.sleep(500);
  ext.launcherScreen.open();
  await h.sleep(500);
}

async function superTaps(ext, io, h) {
  await io.key(Clutter.KEY_Super_L);
  const opened = await until(h, () => ext.launcherScreen.isOpen, 3);
  h.check(S, 'a Super tap opens the launcher screen', opened);
  h.check(S, 'the Overview did not open on Super', !Main.overview.visible);
  h.check(S, 'a reopened screen has no tile left selected', !tiles(ext).some((t) => t.has_style_pseudo_class('selected')));
  await h.sleep(500);
  await io.key(Clutter.KEY_Super_L);
  const closed = await until(h, () => !ext.launcherScreen.isOpen, 3);
  h.check(S, 'a second Super tap closes it', closed);
  await h.sleep(300);
}

async function latency(ext, io, h) {
  const paints = [];
  const opens = [];
  for (let i = 0; i < 8; i++) {
    await io.key(Clutter.KEY_Super_L);
    await until(h, () => ext.launcherScreen.stats.paintMs !== null, 3);
    paints.push(ext.launcherScreen.stats.paintMs);
    opens.push(ext.launcherScreen.stats.openMs);
    await io.key(Clutter.KEY_Super_L);
    await h.sleep(400);
  }
  const sorted = [...paints].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  h.say({ scenario: S, latency: { paintMs: paints.map((p) => +p.toFixed(1)), openMs: opens.map((p) => +p.toFixed(1)), medianPaintMs: +median.toFixed(1) } });
  h.check(S, `open to first paint, median of ${paints.length} (budget ${PAINT_BUDGET_MS} ms)`, median < PAINT_BUDGET_MS, median);
}

async function contextMenu(ext, io, h) {
  ext.launcherScreen.open();
  await h.sleep(600);
  const tile = tiles(ext).find((t) => t.id === 'd2da-launcher-probe.desktop') ?? tiles(ext)[0];
  await io.move(...centreOf(tile));
  await h.sleep(200);
  await io.click(Clutter.BUTTON_SECONDARY);
  await h.sleep(500);
  const open = !!tile._menu?.isOpen;
  h.check(S, 'a right click opens the app menu', open);
  const labels = open ? tile._menu._getMenuItems().map((item) => item.label?.text).filter(Boolean) : [];
  h.check(S, 'the menu offers Add to Dock or Remove from Dock and Show Details', labels.some((l) => l === 'Add to Dock' || l === 'Remove from Dock') && labels.includes('Show Details'), labels);
  h.check(S, 'the menu offers New Window', labels.includes('New Window') || tile.app.can_open_new_window() === false, labels);
  await h.shot('launcher-menu');
  await io.key(Clutter.KEY_Escape);
  await h.sleep(400);
  h.check(S, 'Escape closes the menu first and keeps the screen', !tile._menu?.isOpen && ext.launcherScreen.isOpen);
}

// a click during the fade-out launches nothing
async function clickWhileClosing(ext, io, h) {
  ext.launcherScreen.open();
  await h.sleep(600);
  resetLaunched();
  const tile = tiles(ext).find((t) => t.id === 'd2da-launcher-probe.desktop');
  const [x, y] = centreOf(tile);
  await io.move(x, y);
  ext.launcherScreen.close();
  await io.click();
  await h.sleep(500);
  h.check(S, 'a click while the screen fades out launches nothing', launched() === '', launched());
  await until(h, () => !view(ext).visible, 3);
}

async function clicking(ext, io, h) {
  resetLaunched();
  const tile = tiles(ext).find((t) => t.id === 'd2da-launcher-probe.desktop');
  if (!tile) return h.check(S, 'the fixture tile exists', false);
  await io.move(...centreOf(tile));
  await io.click();
  const ran = await until(h, () => launched().length > 0, 5);
  h.check(S, 'a click on a tile launches the app', ran, launched());
  await until(h, () => !ext.launcherScreen.isOpen, 2);
  h.check(S, 'and closes the screen', !ext.launcherScreen.isOpen);
  await h.sleep(300);
}

// press on a tile, drag it over the dock, drop: it is pinned
async function draggingToDock(ext, dock, io, h) {
  ext.launcherScreen.open();
  await h.sleep(600);
  const id = 'd2da-launcher-probe.desktop';
  const tile = tiles(ext).find((t) => t.id === id);
  const pinnedBefore = favoriteIds().includes(id);
  h.check(S, 'the fixture is not pinned yet', !pinnedBefore, favoriteIds());
  const [fx, fy] = centreOf(tile);
  await io.move(fx, fy);
  await io.button(Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
  await h.sleep(350);
  const [dx, dy] = centreOf(dock._background ?? dock);
  for (let step = 1; step <= 20; step++) {
    await io.move(fx + ((dx - fx) * step) / 20, fy + ((dy - fy) * step) / 20);
    dock.animate?.(16);
  }
  await h.sleep(300);
  await h.shot('launcher-drag-to-dock');
  await io.button(Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
  const pinned = await until(h, () => favoriteIds().includes(id), 4);
  h.check(S, 'dropping a tile on the dock pins the app', pinned, favoriteIds());
  h.check(S, 'the screen stays open after a drop', ext.launcherScreen.isOpen);
  await closeScreen(ext, h);
}

async function themes(ext, io, h) {
  const settings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
  for (const scheme of ['prefer-dark', 'default']) {
    settings.set_string('color-scheme', scheme);
    ext.launcherScreen.open();
    await h.sleep(700);
    const light = view(ext).has_style_class_name('light');
    h.check(S, `colour scheme ${scheme}: the screen is ${scheme === 'default' ? 'light' : 'dark'}`, light === (scheme === 'default'));
    await h.shot(`launcher-${scheme === 'default' ? 'light' : 'dark'}`);
    await closeScreen(ext, h);
  }
}

async function settingsOff(ext, dock, io, h) {
  const settings = ext._settings;
  settings.set_boolean('launcher-screen', false);
  await h.sleep(600);
  await io.key(Clutter.KEY_Super_L);
  const overview = await until(h, () => Main.overview.visible, 3);
  h.check(S, 'with the launcher screen off a Super tap opens the Overview', overview && !ext.launcherScreen.isOpen);
  await io.key(Clutter.KEY_Super_L);
  await until(h, () => !Main.overview.visible, 3);
  await h.sleep(600);
  settings.set_boolean('launcher-screen', true);
  settings.set_boolean('launcher-screen-on-super', false);
  await h.sleep(600);
  await io.key(Clutter.KEY_Super_L);
  const stock = await until(h, () => Main.overview.visible, 3);
  h.check(S, 'with "open with Super" off a Super tap opens the Overview', stock && !ext.launcherScreen.isOpen);
  await io.key(Clutter.KEY_Super_L);
  await until(h, () => !Main.overview.visible, 3);
  await h.sleep(600);
  settings.set_boolean('launcher-screen-on-super', true);
  await h.sleep(400);
}

// the Overview's own Show Apps request ends in the launcher screen
async function overviewShowApps(ext, h) {
  Main.overview.show();
  await until(h, () => Main.overview.visible && !Main.overview.animationInProgress, 5);
  Main.overview.dash.showAppsButton.checked = true;
  const opened = await until(h, () => ext.launcherScreen.isOpen, 3);
  h.check(S, 'Show Apps inside the Overview opens the launcher screen', opened);
  await until(h, () => !Main.overview.visible, 3);
  h.check(S, 'and the Overview is gone', !Main.overview.visible);
  await closeScreen(ext, h);
}

async function restoring(ext, io, h) {
  ext.launcherScreen._keys.restore();
  await h.sleep(300);
  await io.key(Clutter.KEY_Super_L);
  const overview = await until(h, () => Main.overview.visible, 3);
  h.check(S, 'after restore() the stock Super tap opens the Overview again', overview && !ext.launcherScreen.isOpen);
  await io.key(Clutter.KEY_Super_L);
  await until(h, () => !Main.overview.visible, 3);
  await h.sleep(600);
  ext.launcherScreen._keys.install();
  await h.sleep(300);
  await io.key(Clutter.KEY_Super_L);
  const ours = await until(h, () => ext.launcherScreen.isOpen, 3);
  h.check(S, 'after install() Super opens the launcher screen again', ours);
  await closeScreen(ext, h);
}

export async function launcherScenario(ext, h) {
  await h.closeOverview();
  await h.sleep(7000);
  const dock = ext.docks?.[0];
  if (!dock || !ext.launcherScreen) return h.check(S, 'a dock and a launcher screen exist', false);
  const io = devices(h);
  h.check(S, 'the screen was built ahead of the first opening', !!ext.launcherScreen._view);
  await openFromDock(ext, dock, io, h);
  await structure(ext, h, 'dock icon');
  await h.shot(`launcher-grouped-${global.stage.width}x${global.stage.height}`);
  await appsLabel(ext, dock, io, h);
  await keyboardWalk(ext, io, h);
  await io.key(Clutter.KEY_Escape);
  await until(h, () => !ext.launcherScreen.isOpen, 2);
  await h.sleep(300);
  await warmUpIsInert(ext, io, h);
  await warmUpWindowIsInert(ext, io, h);
  await stickyKeys(ext, io, h);
  await superTaps(ext, io, h);
  await latency(ext, io, h);
  await io.key(Clutter.KEY_Super_L);
  await h.sleep(600);
  await searching(ext, io, h);
  await escapeSteps(ext, io, h);
  await contextMenu(ext, io, h);
  await closeScreen(ext, h);
  ext.launcherScreen.open();
  await h.sleep(600);
  await clickWhileClosing(ext, io, h);
  ext.launcherScreen.open();
  await h.sleep(600);
  await clicking(ext, io, h);
  await draggingToDock(ext, dock, io, h);
  await themes(ext, io, h);
  await settingsOff(ext, dock, io, h);
  await overviewShowApps(ext, h);
  await restoring(ext, io, h);
}
