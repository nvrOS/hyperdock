// gjs -m tests/stack_nav_check.js - the folder levels of a Grid dropdown
// (pure logic, no GNOME Shell): entering a sub-folder, going back, the root,
// path normalisation, titles and leaving a folder that was deleted. Exits 1 on
// failure.
import { createChecker } from './harness.js';
import {
  back,
  backTo,
  countLabel,
  createNav,
  current,
  depth,
  enter,
  isBackPress,
  isFolder,
  isRoot,
  normalizePath,
  survive,
} from '../stackNav.js';

const { check, finish } = createChecker();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- normalizePath --------------------------------------------------------------
{
  check(normalizePath('/home/u/Projects') === '/home/u/Projects', 'a clean path is kept');
  check(normalizePath('/home/u/Projects/') === '/home/u/Projects', 'a trailing slash goes');
  check(normalizePath('/home//u///Projects') === '/home/u/Projects', 'repeated slashes are squeezed');
  check(normalizePath('/home/u/./Projects') === '/home/u/Projects', '"." segments go');
  check(normalizePath('/home/u/x/../Projects') === '/home/u/Projects', '".." segments are resolved');
  check(normalizePath('/../..') === '/', '".." above the root stays at the root');
  check(normalizePath('/') === '/', 'the root stays');
  check(normalizePath('//') === '/', 'only slashes is the root');
  check(normalizePath('') === null, 'an empty path is not a path');
  check(normalizePath('relative/dir') === null, 'a relative path is not a path');
  check(normalizePath(null) === null && normalizePath(undefined) === null, 'null and undefined are not paths');
  check(normalizePath(42) === null, 'a number is not a path');
  check(normalizePath('/home/Фото/отпуск 2026') === '/home/Фото/отпуск 2026', 'unicode and spaces are kept');
  check(normalizePath('/a/b.c/') === '/a/b.c', 'a dot inside a name is kept');
  check(normalizePath('/a/..hidden') === '/a/..hidden', 'a name starting with dots is not ".."');
}

// ---- isFolder -------------------------------------------------------------------
{
  check(isFolder({ isDir: true }), 'isDir marks a folder');
  check(isFolder({ type: 'inode/directory' }), 'the directory content type marks a folder');
  check(!isFolder({ type: 'image/png' }), 'a picture is not a folder');
  check(!isFolder({}) && !isFolder(null) && !isFolder(undefined), 'nothing is not a folder');
  check(!isFolder({ isDir: false, type: 'text/plain' }), 'a plain file is not a folder');
}

// ---- createNav, current, root ----------------------------------------------------
{
  const nav = createNav({ path: '/home/u/Downloads/', title: 'Downloads' });
  check(same(current(nav), { path: '/home/u/Downloads', title: 'Downloads' }), 'the root level is the stack, path normalised');
  check(isRoot(nav) && depth(nav) === 0, 'a new nav is at the root');
  check(Object.isFrozen(nav) && Object.isFrozen(nav.stack), 'the nav is immutable');
  const untitled = createNav({ path: '/home/u/Pictures/Screenshots' });
  check(current(untitled).title === 'Screenshots', 'a root without a title is called by its folder name');
  check(createNav({ path: 'Downloads' }) === null && createNav({}) === null && createNav(null) === null, 'a root that is no absolute path has no nav');
  const fsRoot = createNav({ path: '/' });
  check(current(fsRoot).title === '/', 'the file system root is called "/"');
}

// ---- enter ----------------------------------------------------------------------------
{
  const root = createNav({ path: '/home/u/Downloads', title: 'Downloads' });
  const a = enter(root, { path: '/home/u/Downloads/Invoices', name: 'Invoices' });
  check(!isRoot(a) && depth(a) === 1, 'entering a folder leaves the root');
  check(same(current(a), { path: '/home/u/Downloads/Invoices', title: 'Invoices' }), 'the title is the folder name');
  check(isRoot(root) && depth(root) === 0, 'entering does not change the old nav');
  const b = enter(a, { path: '/home/u/Downloads/Invoices/2026/', title: 'Year 2026' });
  check(depth(b) === 2 && current(b).title === 'Year 2026', 'an explicit title is kept');
  check(current(b).path === '/home/u/Downloads/Invoices/2026', 'the entered path is normalised');
  check(
    same(b.stack.map((l) => l.title), ['Downloads', 'Invoices', 'Year 2026']),
    'the levels run from the root to the folder you are in'
  );
  check(enter(b, { path: '/home/u/Downloads/Invoices/2026' }) === b, 'entering the current folder changes nothing');
  check(enter(b, { path: '/home/u/Downloads/Invoices/2026/../2026/' }) === b, 'the same folder spelled another way changes nothing');
  const looped = enter(b, { path: '/home/u/Downloads/Invoices' });
  check(depth(looped) === 1 && current(looped).title === 'Invoices', 'entering a path already on the way jumps back to it');
  check(same(backTo(b, 0).stack.map((l) => l.title), ['Downloads']), 'backTo the root');
  check(depth(backTo(b, 1)) === 1, 'backTo a middle level cuts what is above it');
  check(backTo(b, 2) === b && backTo(b, -1) === b && backTo(b, 1.5) === b, 'backTo the current level or nowhere changes nothing');
  const toRoot = enter(b, { path: '/home/u/Downloads' });
  check(isRoot(toRoot), 'entering the root folder again is the root');
  check(enter(root, { path: '' }) === root, 'an entry without a path is ignored');
  check(enter(root, { path: 'Invoices' }) === root, 'a relative path is ignored');
  check(enter(root, null) === root && enter(root, undefined) === root, 'no entry is ignored');
  check(
    current(enter(root, { path: '/home/u/Downloads/Фото' })).title === 'Фото',
    'the name of a folder in another script is the title'
  );
  check(
    current(enter(root, { path: '/home/u/Downloads/x', name: '', title: '' })).title === 'x',
    'empty titles fall back to the folder name'
  );
}

// ---- back --------------------------------------------------------------------------------
{
  const root = createNav({ path: '/r', title: 'R' });
  const a = enter(root, { path: '/r/a' });
  const b = enter(a, { path: '/r/a/b' });
  const c = back(b);
  check(depth(c) === 1 && current(c).path === '/r/a', 'back goes up one level');
  check(same(current(back(c)), { path: '/r', title: 'R' }), 'back from the first level returns to the root with its title');
  check(depth(b) === 2, 'back does not change the old nav');
  const once = back(root);
  check(once === root, 'back at the root returns the same nav');
  check(back(back(back(root))) === root, 'repeated back at the root stays at the root');
  check(isRoot(back(back(back(b)))), 'more back than levels ends at the root');
  const twice = back(enter(back(b), { path: '/r/a/z' }));
  check(current(twice).path === '/r/a', 'entering after back builds on the level that was reached');
}

// ---- survive: a folder that is gone -----------------------------------------------------------
{
  const root = createNav({ path: '/r', title: 'R' });
  const deep = enter(enter(enter(root, { path: '/r/a' }), { path: '/r/a/b' }), { path: '/r/a/b/c' });
  const gone = (...paths) => (path) => !paths.includes(path);
  check(survive(deep, () => true) === deep, 'when every folder exists nothing changes');
  check(current(survive(deep, gone('/r/a/b/c'))).path === '/r/a/b', 'a deleted current folder leaves to its parent');
  check(current(survive(deep, gone('/r/a/b', '/r/a/b/c'))).path === '/r/a', 'a deleted parent takes the levels under it');
  check(current(survive(deep, gone('/r/a/b'))).path === '/r/a', 'a gone middle level cuts everything below it');
  check(isRoot(survive(deep, gone('/r/a'))), 'a deleted first level leaves to the root');
  check(isRoot(survive(deep, () => false)), 'with nothing existing the nav is at the root, never empty');
  check(depth(deep) === 3, 'survive does not change the old nav');
  check(isRoot(survive(root, () => false)), 'the root itself stays even if it is gone (the stack handles that)');
  const checked = [];
  survive(deep, (path) => (checked.push(path), true));
  check(same(checked, ['/r/a', '/r/a/b', '/r/a/b/c']), 'levels are asked from the root down, the root is not asked');
}

// ---- countLabel: the badge of a folder cell ------------------------------------------------------
{
  check(countLabel(0) === '0', 'an empty folder says 0');
  check(countLabel(7) === '7' && countLabel(99) === '99', 'small counts are written out');
  check(countLabel(100) === '99+' && countLabel(5000) === '99+', 'a big count is capped so the badge stays small');
  check(countLabel(null) === '' && countLabel(undefined) === '', 'a count not known yet has no badge');
  check(countLabel(-1) === '' && countLabel(NaN) === '', 'nonsense has no badge');
  check(countLabel(2.5) === '', 'a fraction is not a count');
}

// ---- isBackPress: the keys that leave a folder level -------------------------------------------------
{
  const press = (key, mods = {}) => ({ key, keycode: 0, ctrl: false, shift: false, alt: false, super: false, text: '', ...mods });
  check(isBackPress(press('BackSpace')), 'Backspace goes back');
  check(isBackPress(press('Left', { alt: true })), 'Alt+Left goes back');
  check(isBackPress(press('KP_Left', { alt: true })), 'Alt+keypad Left goes back');
  check(!isBackPress(press('Left')), 'plain Left moves the selection, it does not go back');
  check(!isBackPress(press('BackSpace', { ctrl: true })), 'Ctrl+Backspace is Move to Trash, not back');
  check(!isBackPress(press('BackSpace', { shift: true })), 'Shift+Backspace is not back');
  check(!isBackPress(press('BackSpace', { alt: true })), 'Alt+Backspace is not back');
  check(!isBackPress(press('BackSpace', { super: true })), 'Super+Backspace belongs to the Shell');
  check(!isBackPress(press('Left', { alt: true, shift: true })), 'Alt+Shift+Left is not back (layout switch on some setups)');
  check(!isBackPress(press('Left', { alt: true, ctrl: true })), 'Ctrl+Alt+Left is not back (workspace switch)');
  check(!isBackPress(press('Left', { alt: true, super: true })), 'Super+Alt+Left belongs to the Shell');
  check(!isBackPress(press('Right', { alt: true })), 'Alt+Right is not back');
  check(!isBackPress(press('Delete')), 'Delete is not back');
  check(!isBackPress(null) && !isBackPress(undefined), 'no press is not back');
}

finish();
