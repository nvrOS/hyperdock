'use strict';

// Scenario `stackint-dragout` for the nested smoke shell (D2DA_PROBE=1, run by
// tools/stacks-shell.sh; design section 5.7). A virtual pointer presses the
// first item of a dropdown (Fan, Grid, List), moves beyond the drag threshold
// and on to a target while its button stays down; a second virtual device
// inside the extension (stackDragOut.js) presses the spare button. The targets
// are a test client (apps/drag-sink.js) standing in for another app, the
// Downloads and Screenshots stacks, the Trash item and empty desktop. What is
// proven is read from the receivers: the URIs the sink was given, the files on
// disk. D2DA_DRAGOUT_ICON_DUMP (set by the script) makes the helper save the
// drag icon it composed; the scenario copies it to the shots directory because
// a nested Shell.Screenshot does not include a client's drag icon.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { TestClient } from './scenarioClient.js';
import { firstTarget, pointerFor } from './stackScenarios.js';

const S = 'stackint-dragout';
const VIEWS = { fan: 0, grid: 1, list: 2 };
const SINK_RECT = [830, 40, 300, 200];
const SINK_CENTRE = [980, 140];
const EMPTY_SPOT = [560, 300];
const URI_LIST = 'text/uri-list';
const FILE_LIST = 'GdkFileList';

const now = () => GLib.get_monotonic_time();

// the user's pointer and keyboard: virtual devices, separate from the one the
// extension injects the spare button with
function virtualInput() {
  const seat = global.stage.context.get_backend().get_default_seat();
  const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
  const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
  const button = (state) => pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, state);
  return {
    move: (x, y) => pointer.notify_absolute_motion(now(), x, y),
    press: () => button(Clutter.ButtonState.PRESSED),
    release: () => button(Clutter.ButtonState.RELEASED),
    key: (sym) => {
      keyboard.notify_keyval(now(), sym, Clutter.KeyState.PRESSED);
      keyboard.notify_keyval(now(), sym, Clutter.KeyState.RELEASED);
    },
  };
}

async function until(h, test, timeoutMs) {
  for (let waited = 0; waited < timeoutMs; waited += 50) {
    if (test()) return true;
    await h.sleep(50);
  }
  return test();
}

// GIO trashes into $XDG_DATA_HOME/Trash (the nested shell sets it), and only
// for a file on the same device as that directory: the nested shell runs with
// a HOME next to its fixtures
const trashed = (name) => exists(`${GLib.get_user_data_dir()}/Trash/files/${name}`);

const exists = (path) => GLib.file_test(path, GLib.FileTest.EXISTS);
const pathOf = (uri) => Gio.File.new_for_uri(uri).get_path();

// Press on `actor`, move beyond the threshold, wait for the drag to run, then
// carry it to where `target()` says (chasing a dock item that magnifies) and
// release, or press Escape first.
async function dragTo(c, actor, target, { escape = false, onto = null } = {}) {
  const { h, input, dock, ext } = c;
  const [x, y] = c.d.centreOf(actor);
  input.move(x, y);
  await h.sleep(200);
  input.press();
  await h.sleep(80);
  for (let i = 1; i <= 6; i++) {
    input.move(x + i * 3, y);
    await h.sleep(16);
  }
  const started = await until(h, () => ext.dragOut._dragging, 4000);
  if (!started) {
    input.release();
    await h.sleep(500);
    return { started: false };
  }
  let [px, py] = global.get_pointer();
  const [tx, ty] = target();
  for (let i = 1; i <= 12; i++) {
    input.move(px + ((tx - px) * i) / 12, py + ((ty - py) * i) / 12);
    await h.sleep(20);
  }
  // a dock item magnifies under the pointer: settle on where it ends up
  for (let i = 0; i < 3; i++) {
    const [cx, cy] = target();
    input.move(cx, cy);
    for (let k = 0; k < 10; k++) {
      dock.animate?.(16);
      await h.sleep(24);
    }
  }
  // the dock's drop windows map on demand: give them the time a person gives
  // them before letting go
  const hovered = onto ? await until(h, () => ext._fileDrops?._target?.item === onto, 4000) : null;
  if (escape) {
    input.key(Clutter.KEY_Escape);
    await h.sleep(400);
  }
  input.release();
  const over = await until(h, () => !ext.dragOut._busy, 4000);
  await h.sleep(600);
  return { started: true, over, spareReleased: ext.dragOut._pressed === null, hovered };
}

function copyIcon(shots, name) {
  const dump = GLib.getenv('D2DA_DRAGOUT_ICON_DUMP');
  if (!dump || !exists(dump)) return false;
  Gio.File.new_for_path(dump).copy(
    Gio.File.new_for_path(`${shots}/${name}.png`),
    Gio.FileCopyFlags.OVERWRITE,
    null,
    null
  );
  return true;
}

async function openStack(c, label, item, view) {
  const { h, d, dock } = c;
  await d.clickOn(item._renderer ?? item);
  if (view === 'fan') await h.sleep(1500);
  await h.sleep(500);
  const first = firstTarget(dock, view);
  h.check(S, `${label}: the dropdown opens`, !!first);
  return first;
}

async function closeDropdown(c) {
  c.dock._destroyList?.();
  c.dock._stackPanel?.close();
  await c.d.park();
  await c.h.sleep(500);
}

// dragging the first item of each view onto the sink delivers its URI
async function viewsToSink(c) {
  const { h, ext, dock, sink, shots, downloads } = c;
  const wanted = (GLib.getenv('D2DA_STACKS_VIEWS') ?? '').split(',').filter(Boolean);
  for (const [name, view] of Object.entries(VIEWS)) {
    if (wanted.length && !wanted.includes(name)) continue;
    ext._settings.set_int('downloads-stack-view', view);
    await h.sleep(2500);
    const label = `Downloads ${name}`;
    const item = dock._folderIcons?.get('downloads');
    if (!item) {
      h.check(S, `${label}: the stack item exists`, false);
      continue;
    }
    const first = await openStack(c, label, item, view);
    if (!first) {
      await closeDropdown(c);
      continue;
    }
    const mark = sink.mark();
    const run = await dragTo(c, first, () => SINK_CENTRE);
    h.check(S, `${label}: the drag starts`, run.started, run);
    const got = sink.since(mark);
    const enter = got.find((e) => e.dragEnter)?.dragEnter;
    const data = got.find((e) => e.dropData)?.dropData;
    h.check(S, `${label}: the sink is offered ${URI_LIST} and a ${FILE_LIST}`, !!enter && enter.formats.includes(URI_LIST) && enter.formats.includes(FILE_LIST), enter);
    h.check(S, `${label}: the sink receives exactly one file URI of the dropdown's folder`, data?.uris.length === 1 && pathOf(data.uris[0]).startsWith(`${downloads}/`), data);
    h.check(S, `${label}: the file list carries the same URI`, JSON.stringify(data?.files) === JSON.stringify(data?.uris), data);
    h.check(S, `${label}: a copy leaves the file where it was`, !!data && exists(pathOf(data.uris[0])));
    h.check(S, `${label}: the spare button is released and the drag is over`, run.over && run.spareReleased, run);
    h.check(S, `${label}: the drag icon was composed`, copyIcon(shots, `stackint-dragout-${name}-icon`));
    await closeDropdown(c);
  }
}

// drop on the Screenshots stack moves the file, on the Trash trashes it
async function dockTargets(c) {
  const { h, ext, dock, sink, downloads, screenshots } = c;
  ext._settings.set_int('downloads-stack-view', VIEWS.list);
  await h.sleep(2500);
  const downloadsItem = dock._folderIcons.get('downloads');
  const stackItem = [...dock._folderIcons.values()].find((i) => i._folderStack?.path === screenshots);
  const trash = dock._trashIcon;
  h.check(S, 'the Screenshots stack and the Trash are on the dock', !!stackItem && !!trash);
  if (!stackItem || !trash) return;
  const centre = (item) => () => c.d.centreOf(item._renderer ?? item);

  for (const [label, item, landed] of [
    ['onto the Screenshots stack', stackItem, (name) => exists(`${screenshots}/${name}`)],
    ['onto the Trash', trash, (name) => trashed(name)],
  ]) {
    const first = await openStack(c, `Downloads list ${label}`, downloadsItem, 'list');
    if (!first) {
      await closeDropdown(c);
      continue;
    }
    const mark = sink.mark();
    const run = await dragTo(c, first, centre(item), { onto: item });
    // the transfer runs asynchronously after the drop
    await until(h, () => c.listing(downloads).length < c.before.size, 6000);
    const names = new Set(c.listing(downloads));
    h.check(S, `${label}: the drag starts and ends over the dock item`, run.started && run.over && run.spareReleased && run.hovered, run);
    const gone = [...c.before].filter((n) => !names.has(n));
    h.check(S, `${label}: exactly one file left Downloads`, gone.length === 1, { gone });
    h.check(S, `${label}: and it is there`, gone.length === 1 && landed(gone[0]), { gone });
    h.check(S, `${label}: the sink saw nothing`, sink.since(mark).length === 0, sink.since(mark));
    c.before = new Set(names);
    await closeDropdown(c);
  }
}

// Escape in flight cancels, a release over empty desktop drops on nothing
async function cancelAndNothing(c) {
  const { h, sink, downloads } = c;
  const downloadsItem = c.dock._folderIcons.get('downloads');
  for (const [label, target, escape] of [
    ['Escape over the sink', SINK_CENTRE, true],
    ['a release over empty desktop', EMPTY_SPOT, false],
  ]) {
    const first = await openStack(c, label, downloadsItem, 'list');
    if (!first) {
      await closeDropdown(c);
      continue;
    }
    const mark = sink.mark();
    const run = await dragTo(c, first, () => target, { escape });
    const got = sink.since(mark);
    h.check(S, `${label}: the drag starts and ends`, run.started && run.over && run.spareReleased, run);
    h.check(S, `${label}: nothing is dropped on the sink`, !got.some((e) => e.drop || e.dropData), got);
    h.check(S, `${label}: no file left Downloads`, c.listing(downloads).length === c.before.size, { now: c.listing(downloads).length, before: c.before.size });
    if (escape) h.check(S, `${label}: the sink sees the drag leave`, got.some((e) => e.dragLeave), got);
    await closeDropdown(c);
  }
}

// Three files at once, as a selection of three would be dragged: the sink gets
// all of them and the helper composes the stacked icon with the count badge.
async function severalToSink(c) {
  const { h, ext, input, sink, shots, downloads, listing } = c;
  const uris = listing(downloads)
    .sort()
    .slice(0, 3)
    .map((name) => Gio.File.new_for_path(`${downloads}/${name}`).get_uri());
  const mark = sink.mark();
  input.move(...EMPTY_SPOT);
  await h.sleep(300);
  input.press();
  await h.sleep(100);
  const closed = { n: 0 };
  await ext.dragOut.start({ uris, close: () => closed.n++ });
  h.check(S, 'several items: the drag starts', ext.dragOut._dragging && closed.n === 1);
  let [x, y] = global.get_pointer();
  for (let i = 1; i <= 12; i++) {
    input.move(x + ((SINK_CENTRE[0] - x) * i) / 12, y + ((SINK_CENTRE[1] - y) * i) / 12);
    await h.sleep(20);
  }
  await h.sleep(300);
  input.release();
  await until(h, () => !ext.dragOut._busy, 4000);
  await h.sleep(600);
  const data = sink.since(mark).find((e) => e.dropData)?.dropData;
  h.check(S, 'several items: the sink receives all three URIs, in order', JSON.stringify(data?.uris) === JSON.stringify(uris), data);
  h.check(S, 'several items: the file list carries the same three', JSON.stringify(data?.files) === JSON.stringify(uris), data);
  h.check(S, 'several items: the stacked icon with its badge was composed', copyIcon(shots, 'stackint-dragout-several-icon'));
}

// The helper dies in the middle of a drag: nothing stays pressed, the next
// drag works once it has restarted, and a drag started while it is down says so
async function helperCrash(c) {
  const { h, ext, input, sink, downloads, listing } = c;
  const uris = [Gio.File.new_for_path(`${downloads}/${listing(downloads).sort()[0]}`).get_uri()];
  input.move(...EMPTY_SPOT);
  await h.sleep(300);
  input.press();
  await h.sleep(100);
  await ext.dragOut.start({ uris, close: () => {} });
  h.check(S, 'crash: the drag runs', ext.dragOut._dragging);
  ext.dragOut._helper._proc.force_exit();
  await h.sleep(500);
  input.release();
  h.check(S, 'crash: nothing stays pressed or busy once the helper is gone', await until(h, () => !ext.dragOut._busy && ext.dragOut._pressed === null, 4000), { busy: ext.dragOut._busy, pressed: ext.dragOut._pressed });
  h.check(S, 'crash: the helper restarts and is warmed up again', await until(h, () => ext.dragOut._ready, 20000));
  const mark = sink.mark();
  input.move(...EMPTY_SPOT);
  await h.sleep(300);
  input.press();
  await h.sleep(100);
  await ext.dragOut.start({ uris, close: () => {} });
  const [x, y] = global.get_pointer();
  for (let i = 1; i <= 12; i++) {
    input.move(x + ((SINK_CENTRE[0] - x) * i) / 12, y + ((SINK_CENTRE[1] - y) * i) / 12);
    await h.sleep(20);
  }
  await h.sleep(300);
  input.release();
  await until(h, () => !ext.dragOut._busy, 4000);
  await h.sleep(600);
  h.check(S, 'crash: the next drag delivers its file', JSON.stringify(sink.since(mark).find((e) => e.dropData)?.dropData.uris) === JSON.stringify(uris));
}

// The user lets go while the helper's window is still mapping: nothing is
// injected, nothing stays pressed, the next drag works
async function earlyRelease(c) {
  const { h, ext, input, sink, downloads, listing } = c;
  const uris = [Gio.File.new_for_path(`${downloads}/${listing(downloads).sort()[0]}`).get_uri()];
  for (const delay of [5, 40]) {
    const mark = sink.mark();
    input.move(...EMPTY_SPOT);
    await h.sleep(300);
    input.press();
    await h.sleep(100);
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
      input.release();
      return GLib.SOURCE_REMOVE;
    });
    await ext.dragOut.start({ uris, close: () => {} });
    await h.sleep(600);
    h.check(S, `early release after ${delay} ms: no drag runs and nothing stays pressed`, !ext.dragOut._dragging && !ext.dragOut._busy && ext.dragOut._pressed === null && sink.since(mark).length === 0, { dragging: ext.dragOut._dragging, busy: ext.dragOut._busy, pressed: ext.dragOut._pressed });
  }
}

export async function dragOutScenario(ext, h) {
  const dock = ext.docks?.[0];
  if (!dock) return h.check(S, 'a dock exists', false);
  const shots = GLib.getenv('D2DA_PROBE_SHOTS');
  const favorites = (GLib.getenv('D2DA_STACKS_FAVORITES') ?? '').split(',').filter(Boolean);
  if (favorites.length) new Gio.Settings({ schema_id: 'org.gnome.shell' }).set_strv('favorite-apps', favorites);
  await h.closeOverview();
  await h.sleep(3000);
  // the virtual pointer starts in the top-left hot corner: leave it before
  // anything else, then put away the overview it opened
  const input = virtualInput();
  input.move(...EMPTY_SPOT);
  await h.sleep(1000);
  await h.closeOverview();
  await h.sleep(1500);
  h.check(S, 'no overview or other modal grab is up before the first drag', !Main.overview.visible && Main.modalCount === 0, { modalCount: Main.modalCount });

  ext.dragOut.prepare();
  const ready = await until(h, () => ext.dragOut?._ready, 20000);
  h.check(S, 'the helper was spawned and warmed up on first use', ready);
  if (!ready) return;

  const downloads = ext._settings.get_string('downloads-path');
  const screenshots = JSON.parse(ext._settings.get_string('folder-stacks'))[0].path;
  const listing = (dir) => {
    const names = [];
    const children = Gio.File.new_for_path(dir).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    for (let info = children.next_file(null); info; info = children.next_file(null)) names.push(info.get_name());
    return names;
  };
  const sink = new TestClient(`${ext.path}/apps/drag-sink.js`, SINK_RECT);
  const c = {
    h, ext, dock, sink, shots, downloads, screenshots, listing,
    d: pointerFor(dock, h),
    input,
    before: new Set(listing(downloads)),
  };
  try {
    h.check(S, 'the sink client is up', await until(h, () => sink.events.some((e) => e.map) && sink.window, 15000));
    await h.sleep(500);
    const only = (GLib.getenv('D2DA_STACKS_ONLY') ?? '').split(',').filter(Boolean);
    const steps = { views: viewsToSink, dock: dockTargets, cancel: cancelAndNothing, several: severalToSink, crash: helperCrash, early: earlyRelease };
    for (const [name, step] of Object.entries(steps)) {
      if (only.length && !only.includes(name)) continue;
      c.before = new Set(listing(downloads));
      await step(c);
    }
  } finally {
    sink.stop();
  }
}
