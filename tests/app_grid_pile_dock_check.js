// gjs -m tests/app_grid_pile_dock_check.js - when two launcher ids are the same
// app (pure logic, no GNOME Shell). Cases come from the leaks found on a real
// dock: snap `pkg_app` ids, reverse-DNS ids, user launchers next to system ones.
// Exits 1 on failure.
import { assert, createSuite } from './mini_test.js';
import { appKeys, dockKeys, groupSameApps, sameApp } from '../appGridPileDock.js';

const { test, run } = createSuite();

const same = (a, b) => sameApp(appKeys(a.id, a.wmClass), appKeys(b.id, b.wmClass));

test('snap and flatpak "package_app" ids match the plain id', () => {
  assert.ok(same({ id: 'firefox_firefox.desktop' }, { id: 'firefox.desktop' }));
  assert.ok(same({ id: 'thunderbird_thunderbird.desktop' }, { id: 'thunderbird.desktop' }));
  assert.ok(same({ id: 'telegram-desktop_telegram-desktop.desktop' }, { id: 'telegram-desktop.desktop' }));
});

test('other underscores do not make ids the same app', () => {
  assert.ok(!same({ id: 'first-package_app.desktop' }, { id: 'second-package_app.desktop' }));
  assert.ok(!same({ id: 'com.example.photo_editor.desktop' }, { id: 'org.other.video_editor.desktop' }));
});

test('a reverse-DNS id matches its program name', () => {
  assert.ok(same({ id: 'org.mozilla.firefox.desktop' }, { id: 'firefox.desktop' }));
  assert.ok(same({ id: 'org.mozilla.firefox.desktop' }, { id: 'firefox_firefox.desktop' }));
});

test('a short reverse-DNS program name still matches', () => {
  assert.ok(same({ id: 'org.videolan.VLC.desktop' }, { id: 'vlc_vlc.desktop' }));
});

test('two reverse-DNS apps with one program name stay two apps', () => {
  assert.ok(!same({ id: 'org.gnome.Calculator.desktop' }, { id: 'org.example.Calculator.desktop' }));
});

test('ids differing only in case or the suffix match', () => {
  assert.ok(same({ id: 'Firefox.desktop' }, { id: 'firefox' }));
});

test('the same window class matches launchers with unrelated ids', () => {
  assert.ok(same({ id: 'a.desktop', wmClass: 'Google-chrome' }, { id: 'b.desktop', wmClass: 'google-chrome' }));
});

test('a window class never matches a program name', () => {
  assert.ok(!same({ id: 'org.vendora.Editor.desktop', wmClass: 'VendorAEditor' }, { id: 'org.vendorb.Editor.desktop', wmClass: 'Editor' }));
});

test('the real Telegram: a pinned user launcher and the snap id share the window class', () => {
  assert.ok(
    same(
      { id: 'org.telegram.desktop._edf924d6e93bafeaef1538c01df45ce4.desktop', wmClass: 'TelegramDesktop' },
      { id: 'telegram-desktop_telegram-desktop.desktop', wmClass: 'TelegramDesktop' }
    )
  );
});

test('different apps do not match', () => {
  assert.ok(!same({ id: 'google-chrome.desktop', wmClass: 'Google-chrome' }, { id: 'chrome-hifjf-Default.desktop', wmClass: 'crx_hifjf' }));
  assert.ok(!same({ id: 'org.gnome.Nautilus.desktop' }, { id: 'org.gnome.Settings.desktop' }));
  assert.ok(!same({ id: 'org.telegram.desktop.desktop' }, { id: 'org.gnome.desktop.desktop' }), 'generic last parts say nothing');
  assert.ok(!same({ id: 'vlc_vlc.desktop' }, { id: 'vlc-record.desktop' }));
});

test('a distinct editor.desktop is not the dock\'s org.acme.Editor when their window classes differ', () => {
  const acme = { id: 'org.acme.Editor.desktop', wmClass: 'AcmeEditor' };
  assert.ok(!same(acme, { id: 'editor.desktop', wmClass: 'plain-editor' }));
  assert.ok(!same({ id: 'editor.desktop', wmClass: 'plain-editor' }, acme), 'either way round');
  // nothing declared to tell them apart: the short name still joins (vlc.desktop, firefox.desktop)
  assert.ok(same(acme, { id: 'editor.desktop' }));
  assert.ok(same({ id: 'org.mozilla.firefox.desktop', wmClass: 'firefox' }, { id: 'firefox.desktop', wmClass: 'Firefox' }));
});

test('empty and missing ids have no keys; dockKeys lists the keys of each entry', () => {
  assert.deepEqual(appKeys(''), []);
  assert.deepEqual(appKeys(null), []);
  const keys = dockKeys([{ id: 'org.mozilla.firefox.desktop' }, { id: 'y_y.desktop', wmClass: 'Z' }, { id: '' }]);
  assert.equal(keys.length, 2, 'an entry without an id has no keys');
  for (const key of ['a:firefox']) assert.ok(keys[0].includes(key), key);
  for (const key of ['i:y', 'w:z', 'i:y_y']) assert.ok(keys[1].includes(key), key);
});

test('groupSameApps closes the match: a launcher that meets only another launcher of the app is that app', () => {
  // dock: the native id; the snap id meets it; the custom launcher meets only the snap (its window class)
  const native = appKeys('telegram-desktop.desktop');
  const snap = appKeys('telegram-desktop_telegram-desktop.desktop', 'telegram-desktop_telegram-desktop');
  const custom = appKeys('my-telegram.desktop', 'telegram-desktop_telegram-desktop');
  assert.ok(!sameApp(native, custom), 'no direct match');
  const unrelated = appKeys('org.gnome.Nautilus.desktop');
  for (const order of [[native, snap, custom, unrelated], [custom, snap, native, unrelated], [custom, unrelated, native, snap]]) {
    const groups = groupSameApps(order);
    const at = (keys) => groups[order.indexOf(keys)];
    assert.equal(at(custom), at(native));
    assert.equal(at(snap), at(native));
    assert.ok(at(unrelated) !== at(native), "unrelated stays apart");
  }
});

test('two reverse-DNS apps with one program name stay apart through a plain launcher of that name', () => {
  const apps = [
    appKeys('org.gnome.Calculator.desktop'),
    appKeys('org.example.Calculator.desktop'),
    appKeys('calculator.desktop'),
  ];
  for (const order of [[0, 1, 2], [2, 0, 1], [1, 2, 0]]) {
    const g = groupSameApps(order.map((n) => apps[n]));
    const of = (n) => g[order.indexOf(n)];
    assert.ok(of(0) !== of(1), `the two reverse-DNS apps are one group (order ${order})`);
  }
});

run();
