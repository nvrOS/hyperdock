'use strict';

// Scenario `stackint-band` of the nested smoke shell (D2DA_PROBE_SCENARIO=
// stackint-band, tools/stacks-shell.sh): the rubber band of the Grid with the
// real pointer and keyboard (virtual devices). The expected cells are worked
// out by hand from the 96 x 108 cell grid (see each step), not by calling the
// module under test. docs/STACKS.md, "Rubber band in the Grid", ticket #73.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import { pointerFor } from './stackScenarios.js';
import { PANEL } from './stackLayout.js';

const S = 'stackint-band';
const C = PANEL.GRID_CELL;
const R = PANEL.GRID_ROW;

function collect(actor, type, out = []) {
  if (actor instanceof type) out.push(actor);
  actor.get_children().forEach((c) => collect(c, type, out));
  return out;
}

const write = (path) =>
  Gio.File.new_for_path(path).replace_contents(new Uint8Array(1), null, false, Gio.FileCreateFlags.NONE, null);

async function until(h, ms, test) {
  for (let waited = 0; waited < ms; waited += 100) {
    if (test()) return true;
    await h.sleep(100);
  }
  return test();
}

// a folder of `count` files f00.txt, f01.txt ... in name order
function makeFolder(count) {
  const root = GLib.dir_make_tmp('d2da-band-XXXXXX');
  for (let i = 0; i < count; i++) write(GLib.build_filenamev([root, `f${String(i).padStart(2, '0')}.txt`]));
  return root;
}

const bandActor = (panel) => collect(panel._content.canvas, St.Widget).find((w) => w.name === 'd2daStackBand') ?? null;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function stackBandScenario(ext, h) {
  const dock = ext.docks?.[0];
  if (!dock) return h.check(S, 'a dock exists', false);
  const seat = global.stage.context.get_backend().get_default_seat();
  const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
  const key = (keyval, down) =>
    keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
  await h.closeOverview();
  await h.sleep(3000);
  const d = pointerFor(dock, h);
  const button = (down) =>
    d.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, down ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);

  const openStack = async (root, title) => {
    ext._settings.set_string(
      'folder-stacks',
      JSON.stringify([{ path: root, title, view: 'grid', sort: 'name', display: 'folder', group: 'none' }])
    );
    await h.sleep(3000);
    const item = [...(dock._folderIcons?.values() ?? [])].find((i) => i._folderStack?.path === root);
    await d.clickOn(item._renderer ?? item);
    await until(h, 4000, () => dock._stackPanel && collect(dock._stackPanel._scroll, St.Button).length > 0);
    return dock._stackPanel;
  };
  const closeIt = async () => {
    await d.park();
    dock._stackPanel?.close();
    await h.sleep(500);
  };
  // a point of the content canvas (layout px) as a stage point, scroll included
  const stage = (panel, [x, y]) => {
    const [ox, oy] = panel._content.canvas.get_transformed_position();
    return [ox + x * panel._scale, oy + y * panel._scale];
  };
  // press at `from` (canvas px), move in `steps` to `to`, button stays down
  const sweep = async (panel, from, to, steps = 8) => {
    await d.moveTo(...stage(panel, from));
    button(true);
    await h.sleep(60);
    for (let i = 1; i <= steps; i++) {
      const at = [from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps];
      d.pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...stage(panel, at));
      await h.sleep(40);
    }
  };

  // ---- 12 files in 5 columns: rows of 5, 5 and 2 (cells 10 and 11 in columns 0 and 1) ---------------------------
  // the only background is the empty end of the last row: x >= 2 columns, y in row 2
  const root = makeFolder(12);
  const panel = await openStack(root, 'Band');
  if (!panel) return h.check(S, 'the Grid opens', false);
  h.check(S, 'the Grid opens with 12 cells', collect(panel._scroll, St.Button).length === 12);
  const selection = { get: () => panel._sel };
  const band = panel._band;

  // from (4C+20, 2R+50) up and left to (C+14, R+12): x 110..404 touches columns 1-4, y 120..266 rows 1 and 2;
  // row 1 has cells 5..9, row 2 only 10 and 11, so the cells are 6 7 8 9 and 11
  const empty = [4 * C + 20, 2 * R + 50];
  await sweep(panel, empty, [C + 14, R + 12]);
  h.check(S, 'a band is drawn while the button is down', !!bandActor(panel));
  h.check(S, 'it selects exactly the cells it touches', same(selection.get().selected, [6, 7, 8, 9, 11]), selection.get());
  await h.shot('stackint-band-1-sweep');
  button(false);
  await h.sleep(300);
  h.check(S, 'the band is gone after the release', !bandActor(panel));
  h.check(S, 'the selection stays after the release', same(selection.get().selected, [6, 7, 8, 9, 11]), selection.get());
  h.check(S, 'the dropdown is still open', !panel._closed);

  // from (300, 300) to (150, 130): x 150..300 is columns 1 2 3, y 130..300 rows 1 and 2: cells 6 7 8 and 11
  await sweep(panel, [300, 300], [150, 130]);
  button(false);
  await h.sleep(300);
  h.check(S, 'a new band without Ctrl replaces the selection', same(selection.get().selected, [6, 7, 8, 11]), selection.get());

  // Ctrl held: from (300, 300) to (350, 10): x 300..350 is column 3, all rows: cells 3 and 8 are added
  key(Clutter.KEY_Control_L, true);
  await sweep(panel, [300, 300], [350, 10]);
  button(false);
  key(Clutter.KEY_Control_L, false);
  await h.sleep(300);
  h.check(S, 'a Ctrl band adds to the selection', same(selection.get().selected, [3, 6, 7, 8, 11]), selection.get());

  // a press on a cell (cell 1) is not a band; it ends over cell 3, so the release is no click on cell 1
  const before = JSON.stringify(selection.get());
  await sweep(panel, [C + 40, 40], [3 * C + 40, 60], 6);
  h.check(S, 'a drag that starts on a cell draws no band', !bandActor(panel) && !band.busy);
  h.check(S, 'and does not change the selection', JSON.stringify(selection.get()) === before, selection.get());
  button(false);
  await h.sleep(300);
  h.check(S, 'and the dropdown stays open', !panel._closed);

  // a click on the background clears nothing
  await d.moveTo(...stage(panel, empty));
  button(true);
  await h.sleep(60);
  button(false);
  await h.sleep(300);
  h.check(S, 'a click on the background changes nothing', JSON.stringify(selection.get()) === before && !bandActor(panel), selection.get());

  // Escape puts the selection back
  await sweep(panel, empty, [C + 14, R + 12]);
  const during = selection.get().selected.length;
  key(Clutter.KEY_Escape, true);
  key(Clutter.KEY_Escape, false);
  await h.sleep(300);
  h.check(S, 'a band changed the selection before Escape', during === 5, during);
  const afterEscape = {
    restored: JSON.stringify(selection.get()) === before,
    bandDrawn: !!bandActor(panel),
    bandBusy: band.busy,
    closed: panel._closed === true,
  };
  h.check(S, 'Escape puts the selection back and ends the band without closing the dropdown', afterEscape.restored && !afterEscape.bandDrawn && !afterEscape.bandBusy && !afterEscape.closed, afterEscape);
  button(false);
  await h.sleep(200);
  await closeIt();

  // ---- 42 files: nine rows scroll (row 8 holds cells 40 and 41); a band held above the view scrolls it up ------------
  const big = makeFolder(42);
  const tall = await openStack(big, 'Tall');
  if (!tall) return h.check(S, 'the tall Grid opens', false);
  const tallSelection = { get: () => tall._sel };
  tall._content.scrollBy(10000);
  await h.sleep(600);
  const scrolledTo = tall._content.viewWindow().top;
  h.check(S, 'the content scrolls to its end', scrolledTo > 0, scrolledTo);
  // press on the empty end of the last row, then hold the pointer just above the view at column 1..4's left edge
  const [, viewTop] = tall._scroll.get_transformed_position();
  await d.moveTo(...stage(tall, [4 * C + 20, 8 * R + 50]));
  button(true);
  await h.sleep(60);
  const [leftOfColumn1] = stage(tall, [C + 14, 0]);
  for (let i = 0; i < 4; i++) {
    d.pointer.notify_absolute_motion(GLib.get_monotonic_time(), leftOfColumn1, viewTop - 6);
    await h.sleep(60);
  }
  await until(h, 6000, () => tall._content.viewWindow().top === 0);
  const top = tall._content.viewWindow().top;
  h.check(S, 'a band held above the view scrolls the content up', top < scrolledTo, { from: scrolledTo, to: top });
  // columns 1-4 of rows 0-7 (4 x 8) and column 1 of the last row (cell 41)
  const picked = tallSelection.get().selected;
  h.say({ scenario: S, picked: picked.length, top });
  h.check(S, 'the band then covers every row it scrolled past', top === 0 && picked.length === 33 && picked.includes(41) && !picked.includes(40) && picked.includes(1) && !picked.includes(0), picked);
  await h.shot('stackint-band-2-scrolled');
  button(false);
  await h.sleep(300);
  h.check(S, 'the band is gone after the release', !bandActor(tall));
  await closeIt();

  GLib.spawn_command_line_sync(`rm -rf ${GLib.shell_quote(root)} ${GLib.shell_quote(big)}`);
}
