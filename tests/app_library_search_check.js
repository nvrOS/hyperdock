// gjs -m tests/app_library_search_check.js - type-to-search on the launcher
// screen (pure logic, no GNOME Shell). Exits 1 on failure.
import { assert, createSuite } from './mini_test.js';
import { searchApps } from '../appLibrarySearch.js';

const { test, run } = createSuite();

const app = (id, name, extra = {}) => ({ id, name, isHidden: false, ...extra });
const apps = [
  app('firefox.desktop', 'Firefox'),
  app('files.desktop', 'Files'),
  app('studio.desktop', 'Android Studio'),
  app('stud.desktop', 'Studio Tools'),
  app('hidden.desktop', 'Firefox Helper', { isHidden: true }),
  app('dock-hyperdock.desktop', 'Firefox Dock'),
];
const ids = (list) => list.map((a) => a.id);

test('the Shell ranking comes first, in its order', () => {
  const found = searchApps(apps, 'fi', ['files.desktop', 'firefox.desktop']);
  assert.deepEqual(ids(found), ['files.desktop', 'firefox.desktop']);
});

test('names that start with, then contain, the text follow the ranking', () => {
  assert.deepEqual(ids(searchApps(apps, 'stud', [])), ['stud.desktop', 'studio.desktop']);
  assert.deepEqual(ids(searchApps(apps, 'stud', ['studio.desktop'])), ['studio.desktop', 'stud.desktop']);
  assert.deepEqual(ids(searchApps(apps, 'dio', [])), ['studio.desktop', 'stud.desktop']);
});

test('case does not matter, each app is listed once', () => {
  assert.deepEqual(ids(searchApps(apps, 'FIREFOX', ['firefox.desktop', 'firefox.desktop'])), ['firefox.desktop']);
});

test('hidden entries, dock helper launchers and unknown ids never show', () => {
  const found = searchApps(apps, 'firefox', ['hidden.desktop', 'dock-hyperdock.desktop', 'ghost.desktop']);
  assert.deepEqual(ids(found), ['firefox.desktop']);
});

test('a blank query finds nothing', () => {
  assert.deepEqual(searchApps(apps, '', ['firefox.desktop']), []);
  assert.deepEqual(searchApps(apps, '   ', ['firefox.desktop']), []);
  assert.deepEqual(searchApps(apps, null, ['firefox.desktop']), []);
});

run();
