// gjs -m tests/stack_context_menu_check.js - the decisions of the stack
// dropdown's context menu that need no GNOME Shell: which apps Open With
// lists and in what order, which wallpaper keys are set, the text Copy Path
// puts on the clipboard, the file URIs handed to the file manager, what the
// menu is built from, and the keys that open it. Exits 1 on failure.
import { createChecker, importWithStubs } from './harness.js';

const { check, finish } = createChecker();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const { module } = await importWithStubs('stackContextMenu.js');
const {
  copyPathText,
  fileUris,
  itemMenuContext,
  menuKeyPress,
  orderOpenWith,
  stackContextFor,
  wallpaperKeys,
} = module;

// ---- Open With order ---------------------------------------------------------

const app = (id, name, show = true) => ({ id, name, show });
const apps = [
  app('gimp.desktop', 'GNU Image Manipulation Program'),
  app('org.gnome.eog.desktop', 'Image Viewer'),
  app('firefox.desktop', 'Firefox'),
  app('hidden.desktop', 'Aardvark', false),
  app('org.gnome.eog.desktop', 'Image Viewer'),
];
check(
  same(orderOpenWith(apps, 'org.gnome.eog.desktop').map((a) => a.id), ['org.gnome.eog.desktop', 'firefox.desktop', 'gimp.desktop']),
  'the default app comes first, the others by name, hidden apps and repeats dropped'
);
check(
  same(orderOpenWith(apps, null).map((a) => a.id), ['firefox.desktop', 'gimp.desktop', 'org.gnome.eog.desktop']),
  'without a default the apps are sorted by name'
);
check(
  same(orderOpenWith(apps, 'hidden.desktop').map((a) => a.id)[0], 'firefox.desktop'),
  'a default that is hidden is not listed'
);
check(same(orderOpenWith([], 'x.desktop'), []), 'no apps, no entries');
check(
  same(orderOpenWith([app('b.desktop', 'zeta'), app('a.desktop', 'Alpha'), app('c.desktop', 'beta')], null).map((a) => a.name), ['Alpha', 'beta', 'zeta']),
  'the sort ignores case'
);
check(same(orderOpenWith([app('a.desktop', 'A')], null)[0], { id: 'a.desktop', name: 'A' }), 'an entry is { id, name } only');

// ---- wallpaper keys ----------------------------------------------------------

check(
  same(wallpaperKeys(['picture-uri', 'picture-uri-dark', 'primary-color']), ['picture-uri', 'picture-uri-dark']),
  'both the light and the dark wallpaper are set when the schema has both'
);
check(same(wallpaperKeys(['picture-uri', 'picture-options']), ['picture-uri']), 'an older schema without the dark key sets the one');
check(same(wallpaperKeys(['picture-uri-dark']), ['picture-uri-dark']), 'a schema with only the dark key sets it');
check(same(wallpaperKeys(['primary-color']), []), 'a schema with neither sets nothing');

// ---- Copy Path, file URIs ----------------------------------------------------

check(copyPathText([{ path: '/a/b.png' }]) === '/a/b.png', 'one path is the text, no trailing newline');
check(copyPathText([{ path: '/a/b c.png' }, { path: '/d/e.txt' }]) === '/a/b c.png\n/d/e.txt', 'paths are newline separated, spaces kept');
check(copyPathText([{ path: '/a' }, { name: 'app' }, { path: '' }, { path: '/b' }]) === '/a\n/b', 'items without a path are left out');
check(copyPathText([]) === '', 'nothing selected, no text');
check(
  same(fileUris([{ path: '/a/b c#d.png' }, { name: 'app' }]), ['file:///a/b%20c%23d.png']),
  'file URIs are escaped and skip items without a path'
);

// ---- the model's context -----------------------------------------------------

const png = { name: 'shot.png', path: '/p/shot.png', type: 'image/png' };
const dir = { name: 'docs', path: '/p/docs', type: 'inode/directory' };
const txt = { name: 'a.txt', path: '/p/a.txt', type: 'text/plain' };
const folderStack = { path: '/p' };
const ctx = (items, extra = {}) => itemMenuContext({ items, stack: folderStack, stackContext: stackContextFor(folderStack), clipboardHasFiles: false, openWith: [], ...extra });

check(ctx([png]).isImage === true && ctx([png]).count === 1, 'one image is an image');
check(ctx([png, png]).isImage === false, 'two images are not the wallpaper candidates');
check(ctx([txt]).isImage === false, 'a text file is no image');
check(ctx([dir]).kind === 'folder' && ctx([txt]).kind === 'file', 'a directory is a folder, anything else a file');
check(same(ctx([png]).stack, { kind: 'folder', writable: false }), 'the stack part is the controller\'s stack context');
check(same(stackContextFor({ isRecents: true }), { kind: 'recents', writable: false }), 'Recents is the recents stack');
check(same(stackContextFor({ path: null }), { kind: 'recents', writable: false }), 'a stack without a folder is the recents stack');
check(stackContextFor(folderStack).writable === false, 'nothing is writable until the file operations plug in');
check(ctx([png], { openWith: [{ id: 'a.desktop', name: 'A' }] }).openWith.length === 1, 'the apps pass through');
check(ctx([png]).count === 1 && ctx([png, txt]).count === 2, 'count is the number of items');

// ---- the keys that open the menu ---------------------------------------------

const press = (key, mods = {}) => ({ key, ctrl: false, shift: false, alt: false, super: false, ...mods });
check(menuKeyPress(press('Menu')) === true, 'the Menu key opens the menu');
check(menuKeyPress(press('F10', { shift: true })) === true, 'Shift+F10 opens the menu');
check(menuKeyPress(press('F10')) === false, 'F10 alone does not');
check(menuKeyPress(press('F10', { shift: true, ctrl: true })) === false, 'Ctrl+Shift+F10 does not');
check(menuKeyPress(press('Menu', { ctrl: true })) === false, 'Ctrl+Menu does not');
check(menuKeyPress(press('a')) === false, 'other keys do not');

finish();
