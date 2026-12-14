// gjs -m tests/stack_navigator_check.js - walking into and out of the
// sub-folders of a stack with the real folder listing (temp dir, no GNOME
// Shell). Exits 1 on failure.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { createChecker } from './harness.js';
import { listFolder } from '../stackFolder.js';
import { ENTERED, NOT_ENTERED, StackNavigator, SUPERSEDED, UNREADABLE } from '../stackNavigator.js';

const { check, finish } = createChecker();

const base = GLib.dir_make_tmp('d2da-navigator-XXXXXX');
const at = (...parts) => GLib.build_filenamev([base, ...parts]);
const dir = (...parts) => Gio.File.new_for_path(at(...parts)).make_directory_with_parents(null);
const touch = (...parts) =>
  Gio.File.new_for_path(at(...parts)).replace_contents(new Uint8Array(1), null, false, Gio.FileCreateFlags.NONE, null);
const names = (nav) => nav.files.map((f) => f.name).join();
const sleep = (ms) => new Promise((resolve) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)));

dir('Projects', 'alpha', 'deep');
dir('Projects', 'beta');
touch('Projects', 'readme.txt');
touch('Projects', 'alpha', 'a.txt');
touch('Projects', 'alpha', 'deep', 'd.txt');

let listings = 0;
const listLevel = (path, cancellable) => {
  listings++;
  return listFolder(path, { sort: 'name', cancellable, iconOf: (n) => n[0] });
};
const rootListing = await listFolder(at('Projects'), { sort: 'name', iconOf: (n) => n[0] });
const make = () =>
  new StackNavigator({
    root: { path: at('Projects'), title: 'Projects', files: rootListing.files },
    listLevel,
  });
const folder = (nav, name) => nav.files.find((f) => f.name === name);

{
  const nav = make();
  check(nav.isRoot && nav.title === 'Projects' && nav.path === at('Projects'), 'it starts at the stack\'s own folder');
  check(names(nav) === 'alpha,beta,readme.txt', `the root's files are the stack's (${names(nav)})`);
  check(!nav.canGoBack, 'there is no back at the root');
  check((await nav.back()) === false, 'back at the root does nothing');

  check((await nav.enter(folder(nav, 'readme.txt'))) === NOT_ENTERED && nav.isRoot, 'a file is not entered');
  check((await nav.enter(null)) === NOT_ENTERED, 'nothing is not entered');
  check((await nav.enter(folder(nav, 'alpha'))) === ENTERED, 'a sub-folder is entered');
  check(nav.title === 'alpha' && nav.path === at('Projects', 'alpha') && !nav.isRoot, 'the title is the folder name');
  check(names(nav) === 'a.txt,deep', `the files are the sub-folder's (${names(nav)})`);
  check(nav.canGoBack && nav.depth === 1, 'back is possible inside');

  check((await nav.enter(folder(nav, 'deep'))) === ENTERED && names(nav) === 'd.txt' && nav.depth === 2, 'two levels deep');
  const before = listings;
  check(nav.back() === true && nav.title === 'alpha' && names(nav) === 'a.txt,deep', 'back returns to the level above with its files');
  check(listings === before, 'back needs no new listing');
  check(nav.back() === true && nav.isRoot && nav.title === 'Projects' && names(nav) === 'alpha,beta,readme.txt', 'back to the root restores its title and files');
  check(nav.back() === false, 'and there is nowhere further');
  nav.destroy();
}

// a symlink that leads back up is a step back to that level, not a new one
{
  const nav = make();
  await nav.enter(folder(nav, 'alpha'));
  Gio.File.new_for_path(at('Projects', 'alpha', 'up')).make_symbolic_link(at('Projects'), null);
  nav.destroy();
  const fresh = make();
  await fresh.enter(folder(fresh, 'alpha'));
  const up = fresh.files.find((f) => f.name === 'up');
  check(up !== undefined && (await fresh.enter(up)) === ENTERED && fresh.isRoot && fresh.title === 'Projects', 'a symlink to an ancestor jumps back to that level');
  check(fresh.depth === 0 && names(fresh) === 'alpha,beta,readme.txt', 'the level it jumped to shows its own files');
  fresh.destroy();
  Gio.File.new_for_path(at('Projects', 'alpha', 'up')).delete(null);
}

// entering a folder that cannot be read leaves the level as it is
{
  const nav = make();
  const gone = { ...folder(nav, 'beta'), path: at('Projects', 'vanished'), type: 'inode/directory' };
  check((await nav.enter(gone)) === UNREADABLE && nav.isRoot && nav.title === 'Projects', 'a folder that is gone is reported unreadable, the level stays');
  nav.destroy();
}

// a click while a listing is running: the last enter wins
{
  const nav = make();
  const first = nav.enter(folder(nav, 'alpha'));
  const second = nav.enter(folder(nav, 'beta'));
  const results = await Promise.all([first, second]);
  check(results[1] === ENTERED && nav.title === 'beta', `the last of two quick enters wins (${nav.title})`);
  check(results[0] === SUPERSEDED, 'the one it replaced reports that it did not take effect');
  nav.destroy();
}

// Back while a folder is still being entered: the enter must not land afterwards
{
  const nav = make();
  await nav.enter(folder(nav, 'alpha'));
  const pending = nav.enter(folder(nav, 'deep'));
  check(nav.back() === true && nav.isRoot, 'back works while a folder is being entered');
  check((await pending) === SUPERSEDED && nav.isRoot && nav.title === 'Projects', 'the enter that was running does not take effect after back');
  nav.destroy();
}

// destroy: a listing that finishes afterwards changes nothing
{
  const nav = make();
  const pending = nav.enter(folder(nav, 'alpha'));
  nav.destroy();
  check((await pending) === SUPERSEDED && nav.isRoot, 'an enter that finishes after destroy does not take effect');
  await sleep(50);
}

GLib.spawn_command_line_sync(`rm -rf ${GLib.shell_quote(base)}`);
finish();
