// gjs -m tests/app_library_groups_check.js - the launcher screen's groups (pure
// logic, no GNOME Shell): recent / frequent / by type, duplicates between groups,
// exclusions, the category mapping and its fallbacks. Exits 1 on failure.
import { assert, createSuite } from './mini_test.js';
import {
  DEFAULT_ORDER,
  GROUPS,
  buildGroups,
  isWebAppId,
  normalizeOrder,
  typeGroupOf,
} from '../appLibraryGroups.js';
import { isHelperId } from '../appHelperId.js';

const { test, run } = createSuite();

const app = (id, extra = {}) => ({
  id,
  name: id.replace('.desktop', ''),
  categories: '',
  firstSeen: 0,
  usageScore: 0,
  isHidden: false,
  ...extra,
});
const keys = (groups) => groups.map((group) => group.key);
const idsOf = (groups, key) => groups.find((group) => group.key === key)?.apps.map((a) => a.id);
const home = (id, categories) => typeGroupOf({ id, categories });

test('recent: newest first, capped, only apps with a known first-seen time', () => {
  const apps = [
    app('old.desktop', { firstSeen: 100 }),
    app('newest.desktop', { firstSeen: 900 }),
    app('mid.desktop', { firstSeen: 500 }),
    app('unknown.desktop', { firstSeen: 0 }),
    app('nan.desktop', { firstSeen: NaN }),
  ];
  const groups = buildGroups(apps, { recentCount: 2 });
  assert.deepEqual(idsOf(groups, 'recent'), ['newest.desktop', 'mid.desktop']);
  assert.deepEqual(
    idsOf(buildGroups(apps, { recentCount: 12 }), 'recent'),
    ['newest.desktop', 'mid.desktop', 'old.desktop']
  );
});

test('recent: equal times fall back to the name, never the input order', () => {
  const apps = [
    app('b.desktop', { firstSeen: 5, name: 'Bravo' }),
    app('a.desktop', { firstSeen: 5, name: 'Alpha' }),
  ];
  assert.deepEqual(idsOf(buildGroups(apps), 'recent'), ['a.desktop', 'b.desktop']);
  assert.deepEqual(idsOf(buildGroups([...apps].reverse()), 'recent'), ['a.desktop', 'b.desktop']);
});

test('frequent: highest score first, capped, unused apps left out', () => {
  const apps = [
    app('low.desktop', { usageScore: 1 }),
    app('top.desktop', { usageScore: 90 }),
    app('never.desktop', { usageScore: 0 }),
    app('mid.desktop', { usageScore: 10 }),
  ];
  assert.deepEqual(idsOf(buildGroups(apps), 'frequent'), ['top.desktop', 'mid.desktop', 'low.desktop']);
  assert.deepEqual(idsOf(buildGroups(apps, { frequentCount: 1 }), 'frequent'), ['top.desktop']);
});

test('a count of 0 hides the group, and empty groups are not listed', () => {
  const apps = [app('a.desktop', { firstSeen: 5, usageScore: 5, categories: 'Utility;' })];
  assert.deepEqual(keys(buildGroups(apps, { recentCount: 0, frequentCount: 0 })), ['utilities']);
  assert.deepEqual(keys(buildGroups([])), []);
});

test('an app that is recent and frequent is also in its type group (duplicates allowed)', () => {
  const apps = [
    app('firefox.desktop', { categories: 'Network;WebBrowser;', firstSeen: 50, usageScore: 99 }),
  ];
  const groups = buildGroups(apps);
  assert.deepEqual(keys(groups), ['recent', 'frequent', 'internet']);
  for (const group of groups) assert.deepEqual(group.apps.map((a) => a.id), ['firefox.desktop']);
});

test('type groups hold each app once, sorted by name regardless of case', () => {
  const apps = [
    app('gimp.desktop', { name: 'gimp', categories: 'Graphics;2DGraphics;RasterGraphics;GTK;' }),
    app('blender.desktop', { name: 'Blender', categories: 'Graphics;3DGraphics;' }),
    app('term.desktop', { name: 'Terminal', categories: 'System;TerminalEmulator;Utility;' }),
  ];
  const groups = buildGroups(apps);
  assert.deepEqual(keys(groups), ['graphics', 'system']);
  assert.deepEqual(idsOf(groups, 'graphics'), ['blender.desktop', 'gimp.desktop']);
  const all = groups.flatMap((group) => group.apps.map((a) => a.id));
  assert.equal(new Set(all).size, all.length, 'no app twice across type groups');
});

test('hidden entries, the dock helper launchers and repeated ids never show', () => {
  const apps = [
    app('shown.desktop', { categories: 'Utility;', firstSeen: 9, usageScore: 9 }),
    app('hidden.desktop', { categories: 'Utility;', firstSeen: 99, usageScore: 99, isHidden: true }),
    app('trash-hyperdock.desktop', { categories: 'Utility;', firstSeen: 98, usageScore: 98 }),
    app('shown.desktop', { categories: 'Utility;', firstSeen: 97, usageScore: 97 }),
    { id: '', name: 'No id' },
    null,
  ];
  const groups = buildGroups(apps);
  for (const group of groups) assert.deepEqual(group.apps.map((a) => a.id), ['shown.desktop'], group.key);
  assert.ok(isHelperId('x-hyperdock.desktop'));
  assert.ok(!isHelperId('x.desktop'));
});

test('groups come in the default order, titles are the headings', () => {
  assert.deepEqual(DEFAULT_ORDER.slice(0, 3), ['recent', 'frequent', 'internet']);
  assert.equal(DEFAULT_ORDER.at(-1), 'other');
  assert.equal(new Set(DEFAULT_ORDER).size, GROUPS.length);
  assert.equal(GROUPS.find((group) => group.key === 'recent').title, 'Recently Installed');
  assert.equal(GROUPS.find((group) => group.key === 'frequent').title, 'Most Used');
});

test('a stored order picks, orders and filters the groups', () => {
  const apps = [
    app('a.desktop', { categories: 'Game;', usageScore: 1 }),
    app('b.desktop', { categories: 'Office;' }),
    app('c.desktop', { categories: 'Network;' }),
  ];
  assert.deepEqual(keys(buildGroups(apps, { order: ['games', 'frequent', 'office'] })), ['games', 'frequent', 'office']);
  assert.deepEqual(normalizeOrder(['media', 'bogus', 'media', 'recent']), ['media', 'recent']);
  assert.deepEqual(normalizeOrder([]), DEFAULT_ORDER);
  assert.deepEqual(normalizeOrder(['nope']), DEFAULT_ORDER);
  assert.deepEqual(normalizeOrder(undefined), DEFAULT_ORDER);
});

test('a stored order never takes names Object has: they are ignored, all-bad means the default', () => {
  for (const bad of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.deepEqual(normalizeOrder([bad]), DEFAULT_ORDER, bad);
    assert.deepEqual(normalizeOrder([bad, 'media']), ['media'], bad);
  }
  const apps = [app('a.desktop', { categories: 'Office;', usageScore: 1 })];
  const groups = buildGroups(apps, { order: ['toString', 'constructor'] });
  assert.deepEqual(keys(groups), ['frequent', 'office']);
  assert.ok(groups.every((group) => Array.isArray(group.apps)));
});

test('main freedesktop categories map to their groups', () => {
  const table = {
    Network: 'internet', WebBrowser: 'internet', Email: 'internet', InstantMessaging: 'internet',
    Development: 'development', IDE: 'development', Debugger: 'development',
    Graphics: 'graphics', '3DGraphics': 'graphics', RasterGraphics: 'graphics', Photography: 'graphics',
    Office: 'office', WordProcessor: 'office', Spreadsheet: 'office', Calendar: 'office',
    AudioVideo: 'media', Audio: 'media', Video: 'media', Player: 'media',
    Game: 'games', ActionGame: 'games', Emulator: 'games',
    Education: 'education', Science: 'education', Math: 'education',
    System: 'system', Settings: 'system', TerminalEmulator: 'system', FileManager: 'system',
    Utility: 'utilities', Archiving: 'utilities', TextEditor: 'utilities', Calculator: 'utilities',
  };
  for (const [category, group] of Object.entries(table)) {
    assert.equal(home('x.desktop', `${category};`), group, category);
  }
});

test('the more specific kind wins when categories disagree', () => {
  assert.equal(home('code.desktop', 'Utility;TextEditor;Development;IDE;'), 'development');
  assert.equal(home('gedit.desktop', 'GNOME;GTK;Utility;TextEditor;'), 'utilities');
  assert.equal(home('term.desktop', 'System;TerminalEmulator;Utility;'), 'system');
  assert.equal(home('vlc.desktop', 'AudioVideo;Player;Video;'), 'media');
  assert.equal(home('steam.desktop', 'Network;FileTransfer;Game;'), 'games');
  assert.equal(home('thunderbird.desktop', 'Network;Email;News;'), 'internet');
  assert.equal(home('evolution.desktop', 'Office;Email;Calendar;ContactManagement;'), 'office');
  assert.equal(home('nautilus.desktop', 'GNOME;GTK;Core;FileManager;'), 'system');
  assert.equal(home('calc.desktop', 'GNOME;GTK;Utility;Calculator;'), 'utilities');
});

test('order inside Categories= does not matter', () => {
  assert.equal(home('a.desktop', 'Utility;Development;'), home('a.desktop', 'Development;Utility;'));
  assert.equal(home('a.desktop', ['Utility', 'Network']), 'internet');
});

test('unknown, vendor and empty categories fall back to Other', () => {
  assert.equal(home('x.desktop', ''), 'other');
  assert.equal(home('x.desktop', null), 'other');
  assert.equal(home('x.desktop', undefined), 'other');
  assert.equal(home('x.desktop', 'GNOME;GTK;Qt;KDE;X-Vendor-Thing;'), 'other');
  assert.equal(home('x.desktop', ';;  ;'), 'other');
  assert.equal(home('x.desktop', 'X-GNOME-Settings-Panel;'), 'system');
});

test('Chrome app and PWA launchers with no category go to Internet', () => {
  const chromeApp = `chrome-${'a'.repeat(32)}-Default.desktop`;
  const braveApp = `brave-${'bcdefghijklmnop'.repeat(2)}ab-Profile 1.desktop`;
  const flatpakChrome = `com.google.Chrome.flextop.chrome-${'p'.repeat(32)}-Default.desktop`;
  for (const id of [chromeApp, braveApp, flatpakChrome, 'FFPWA-01ABCDEFGHJKMNPQRSTVWXYZ01.desktop']) {
    assert.ok(isWebAppId(id), id);
    assert.equal(home(id, ''), 'internet', id);
    assert.equal(home(id, null), 'internet', id);
  }
  // an explicit category still wins over the web-app fallback
  assert.equal(home(chromeApp, 'Office;'), 'office');
  // not web apps
  for (const id of ['google-chrome.desktop', 'chrome-short-Default.desktop', 'chromium_chromium.desktop']) {
    assert.ok(!isWebAppId(id), id);
    assert.equal(home(id, ''), 'other', id);
  }
});

test('Flatpak and Snap launchers are grouped by their Categories like any other', () => {
  assert.equal(home('org.mozilla.firefox.desktop', 'Network;WebBrowser;'), 'internet');
  assert.equal(home('org.videolan.VLC.desktop', 'AudioVideo;Player;Recorder;'), 'media');
  assert.equal(home('org.gnome.Calculator.desktop', 'GNOME;GTK;Utility;Calculator;'), 'utilities');
  assert.equal(home('firefox_firefox.desktop', 'GNOME;GTK;Network;WebBrowser;'), 'internet');
  assert.equal(home('code_code.desktop', 'Utility;TextEditor;Development;IDE;'), 'development');
  assert.equal(home('snap-store_snap-store.desktop', ''), 'other');
  assert.equal(home('org.example.Mystery.desktop', ''), 'other');
});

test('every mapped group is one the screen can show', () => {
  const known = new Set(GROUPS.map((group) => group.key));
  for (const category of ['Game', 'Development', 'Graphics', 'AudioVideo', 'Office', 'Network', 'Education', 'System', 'Utility']) {
    assert.ok(known.has(home('x.desktop', category)), category);
  }
});

run();
