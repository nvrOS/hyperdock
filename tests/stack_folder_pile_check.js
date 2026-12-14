// gjs -m tests/stack_folder_pile_check.js - the pile pictures of sub-folder
// cells: apps/stack-pile.js run for real, a few at a time (no GNOME Shell).
// Exits 1 on failure.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { createChecker } from './harness.js';
import { FolderPiles } from '../stackFolderPile.js';

const { check, finish } = createChecker();
const ROOT = GLib.path_get_dirname(GLib.path_get_dirname(import.meta.url.replace(/^file:\/\//, '')));
const dir = GLib.dir_make_tmp('d2da-folder-pile-XXXXXX');
const at = (name) => GLib.build_filenamev([dir, name]);
GLib.file_set_contents(at('a.txt'), 'hello\n');
GLib.file_set_contents(at('b.zip'), 'PK\x03\x04');
const newest = [
  { path: at('a.txt'), name: 'a.txt', type: 'text/plain', modified: 3 },
  { path: at('b.zip'), name: 'b.zip', type: 'application/zip', modified: 2 },
  { path: at('missing.png'), name: 'missing.png', type: 'image/png', modified: 1 },
];
const ask = (piles, path, items) => new Promise((resolve) => piles.request(path, items, resolve));
const isPng = (icon) => {
  const bytes = icon?.get_bytes?.().toArray();
  return !!bytes && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
};

{
  const piles = new FolderPiles(ROOT);
  const icon = await ask(piles, '/folder/one', newest);
  check(icon instanceof Gio.BytesIcon && isPng(icon), 'three items are drawn as a PNG icon');
  const again = await ask(piles, '/folder/one', newest);
  check(again === icon, 'the same folder asked again gets the same picture');
  let none = 'untouched';
  piles.request('/folder/empty', [], (g) => (none = g));
  check(none === 'untouched', 'a folder with nothing in it is not drawn');
  const single = await ask(piles, '/folder/single', newest.slice(0, 1));
  check(isPng(single), 'one item is a pile of one');
  piles.destroy();
}

// ten folders: all drawn, never more than two renderers at a time
{
  const piles = new FolderPiles(ROOT);
  const icons = await Promise.all(Array.from({ length: 10 }, (_, i) => ask(piles, `/folder/${i}`, newest)));
  check(icons.every(isPng), 'ten folders all get a picture');
  check(piles.peakRunning <= piles.limit, `at most ${piles.limit} renderers ran together (peak ${piles.peakRunning})`);
  piles.destroy();
}

// destroy: nothing is delivered afterwards
{
  const piles = new FolderPiles(ROOT);
  let delivered = 0;
  for (let i = 0; i < 6; i++) piles.request(`/folder/${i}`, newest, () => delivered++);
  piles.destroy();
  await new Promise((resolve) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 800, () => (resolve(), GLib.SOURCE_REMOVE)));
  check(delivered === 0, `a destroyed set delivers nothing (${delivered})`);
}

// destroy kills the renderers that run, and a question withdrawn before its
// picture started is never drawn
{
  const renderers = () => {
    const [, out] = GLib.spawn_command_line_sync(`pgrep -fc ${GLib.shell_quote(`${ROOT}/apps/stack-pile.js`)}`);
    return parseInt(new TextDecoder().decode(out).trim() || '0', 10);
  };
  const piles = new FolderPiles(ROOT);
  for (let i = 0; i < 6; i++) piles.request(`/kill/${i}`, newest, () => {});
  piles.destroy();
  await new Promise((resolve) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => (resolve(), GLib.SOURCE_REMOVE)));
  check(renderers() === 0, `no renderer is left after destroy (${renderers()})`);

  const queue = new FolderPiles(ROOT);
  const answered = [];
  const withdraws = Array.from({ length: 6 }, (_, i) => queue.request(`/w/${i}`, newest, () => answered.push(i)));
  withdraws.slice(2, 5).forEach((withdraw) => withdraw());
  await new Promise((resolve) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 6000, () => (resolve(), GLib.SOURCE_REMOVE)));
  check([...answered].sort().join() === '0,1,5', `only the questions still asked are drawn (${answered.join()})`);
  queue.destroy();
}

GLib.spawn_command_line_sync(`rm -rf ${GLib.shell_quote(dir)}`);
finish();
