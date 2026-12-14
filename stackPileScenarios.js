'use strict';

// Scenario `stackint-piles` of the nested smoke shell (D2DA_PROBE_SCENARIO=
// stackint-piles, tools/stacks-shell.sh): the sub-folder cells of a Grid show a
// pile of their newest items, and a dropdown with a hundred sub-folders opens
// as fast as one with none (the grid-speed budget of stackOpenScenarios.js).
// docs/STACKS.md, "Folders inside a Grid dropdown", ticket #71.

import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import St from 'gi://St';
import { pointerFor } from './stackScenarios.js';
import { timedOpen, watchdog } from './stackOpenScenarios.js';

const S = 'stackint-piles';
// the budget of the grid-speed scenario: generous, the nested shell draws in software and shares the machine
const FIRST_FRAME_MS = 1500;
const MAX_STALL_MS = 1000;
const FOLDERS = 100;

function collect(actor, type, out = []) {
  if (actor instanceof type) out.push(actor);
  actor.get_children().forEach((c) => collect(c, type, out));
  return out;
}

const write = (path, text = 'x') =>
  Gio.File.new_for_path(path).replace_contents(new TextEncoder().encode(text), null, false, Gio.FileCreateFlags.NONE, null);

// a solid picture, so the pile's top card is a real photo
function writePicture(path, rgba) {
  const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 160, 100);
  pixbuf.fill(rgba);
  pixbuf.savev(path, 'png', [], []);
}

// Many/d000 .. d099, each with a text file, a picture and a pdf; e0 and e1 empty; five loose files
function makeFixture() {
  const root = GLib.dir_make_tmp('d2da-piles-XXXXXX');
  const at = (...p) => GLib.build_filenamev([root, ...p]);
  for (let i = 0; i < FOLDERS; i++) {
    const folder = at(`d${String(i).padStart(3, '0')}`);
    GLib.mkdir_with_parents(folder, 0o755);
    write(GLib.build_filenamev([folder, 'a.txt']), 'hello\n');
    writePicture(GLib.build_filenamev([folder, 'b.png']), [0xe0a03000, 0x30a0e000, 0x40c04000, 0xd04080ff][i % 4]);
    write(GLib.build_filenamev([folder, 'c.pdf']), '%PDF-1.4\n');
  }
  ['e0', 'e1'].forEach((n) => GLib.mkdir_with_parents(at(n), 0o755));
  for (let i = 0; i < 5; i++) write(at(`loose${i}.txt`));
  return root;
}

const piles = (panel) => collect(panel._scroll, St.Icon).filter((i) => i.name === 'd2daStackPile');
const badges = (panel) => collect(panel._scroll, St.Label).filter((l) => l.name === 'd2daStackCount' && l.visible);

export async function stackPileScenario(ext, h) {
  const dock = ext.docks?.[0];
  if (!dock) return h.check(S, 'a dock exists', false);
  await h.closeOverview();
  await h.sleep(3000);
  const root = makeFixture();
  ext._settings.set_string(
    'folder-stacks',
    JSON.stringify([{ path: root, title: 'Many', view: 'grid', sort: 'name', display: 'folder', group: 'none' }])
  );
  await h.sleep(3000);
  const item = [...(dock._folderIcons?.values() ?? [])].find((i) => i._folderStack?.path === root);
  if (!item) return h.check(S, 'the Many stack item exists', false);
  const d = pointerFor(dock, h);
  const wd = watchdog();

  const opened = await timedOpen(d, dock, h, wd, item);
  h.check(S, 'the dropdown opens', opened.opened);
  if (!opened.opened) return wd.stop();
  const { panel, ...numbers } = opened;
  h.say({ scenario: S, folders: FOLDERS, firstPaintMs: opened.firstPaintMs, blockMs: opened.blockMs, cells: panel._content.layout.cells.length });
  h.check(S, `${FOLDERS} sub-folders and 5 files: the first frame is within ${FIRST_FRAME_MS} ms`, opened.firstPaintMs < FIRST_FRAME_MS, numbers);
  h.check(S, `the main loop never stalls ${MAX_STALL_MS} ms while it opens`, opened.blockMs < MAX_STALL_MS, numbers);

  // the piles arrive a few at a time; every folder cell that exists gets its own
  wd.reset();
  const t0 = GLib.get_monotonic_time() / 1000;
  const realizedFolders = () => collect(panel._scroll, St.Label).filter((l) => l.name === 'd2daStackCount');
  let ready = false;
  for (let waited = 0; waited < 90000 && !ready; waited += 250) {
    await h.sleep(250);
    // the empty folders stand at the end of the name order, so every folder cell now realised holds files
    const folders = realizedFolders().length;
    ready = folders > 0 && badges(panel).length === folders && piles(panel).length === folders;
  }
  const pilesMs = Math.round(GLib.get_monotonic_time() / 1000 - t0);
  h.say({ scenario: S, pilesMs, piles: piles(panel).length, folderCells: realizedFolders().length, blockMs: wd.worst() });
  h.check(S, 'every folder cell on screen shows a pile', ready, { piles: piles(panel).length, folders: realizedFolders().length });
  h.check(S, `the main loop never stalls ${MAX_STALL_MS} ms while the piles are drawn`, wd.worst() < MAX_STALL_MS, wd.worst());
  h.check(S, 'every folder cell shows its item count (3 files each)', badges(panel).length > 0 && badges(panel).every((b) => b.text === '3'), badges(panel).map((b) => b.text));
  const first = collect(panel._scroll, St.Label).find((l) => l.name === 'd2daStackCount');
  const [bx, by] = first.get_transformed_position();
  const [bw, bh] = first.get_transformed_size();
  const [px, py] = first.get_parent().get_transformed_position();
  const [pw, ph] = first.get_parent().get_transformed_size();
  h.check(S, 'the count badge sits in the bottom right corner of the icon', Math.abs(bx + bw - (px + pw)) <= 2 && Math.abs(by + bh - (py + ph)) <= 2, { badge: [bx, by, bw, bh], icon: [px, py, pw, ph] });
  await h.shot('stackint-piles-1-grid');

  // the empty folders are at the end of the name order: scroll there
  panel._content.scrollBy(100000);
  // the cells at the end are new: their piles are drawn a few at a time again
  const filledCells = () => badges(panel).filter((b) => b.text !== '0').length;
  for (let waited = 0; waited < 60000; waited += 250) {
    await h.sleep(250);
    if (filledCells() > 0 && piles(panel).length >= filledCells()) break;
  }
  h.check(S, 'the folder cells at the end get their piles too', piles(panel).length >= filledCells(), { piles: piles(panel).length, filled: filledCells() });
  const names = collect(panel._scroll, St.Label).map((l) => l.text);
  const emptyCell = collect(panel._scroll, St.Button).find((c) => collect(c, St.Label).some((l) => l.text === 'e0'));
  h.check(S, 'the empty folder e0 is on screen after scrolling to the end', !!emptyCell, names.slice(-12));
  if (emptyCell) {
    h.check(S, 'an empty folder keeps its plain folder icon', piles({ _scroll: emptyCell }).length === 0 && collect(emptyCell, St.Label).some((l) => l.name === 'd2daStackCount' && l.text === '0'));
  }
  await h.shot('stackint-piles-2-end');
  wd.stop();
  await d.park();
  dock._stackPanel?.close();
  await h.sleep(500);
  GLib.spawn_command_line_sync(`rm -rf ${GLib.shell_quote(root)}`);
}
