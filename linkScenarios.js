'use strict';

// Scenario `stackint-links` of the nested smoke shell (D2DA_PROBE=1,
// D2DA_PROBE_SCENARIO=stackint-links, driven by tools/stacks-shell.sh): the
// `dock-links` setting as dock items. A virtual pointer clicks the items and
// their menus; a stub browser and stub document viewers, registered by the
// launcher as the default handlers, append what they were asked to open to
// D2DA_STACKS_OPENED. Payloads of a browser drag are classified with the
// shipped modules and added through the same function the drop action calls.
// `h` carries probeScenarios.js's helpers: check, say, sleep, shot, closeOverview.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { linkEntries } from './dockLinkEntries.js';
import { classifyPayload } from './dropClassify.js';
import { pointerFor } from './stackScenarios.js';
import { addFile, addLink } from './webLinkDock.js';

const S = 'stackint-links';
const SETTING = 'dock-links';
// a 16x16 blue PNG
const PNG = GLib.base64_decode(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGOwbvpGEmIY1TCqYfhqAACHB7MQtEO1oAAAAABJRU5ErkJggg=='
);

function collect(actor, type, out = []) {
  if (actor instanceof type) out.push(actor);
  actor.get_children().forEach((c) => collect(c, type, out));
  return out;
}

function readLog(path) {
  try {
    return new TextDecoder().decode(Gio.File.new_for_path(path).load_contents(null)[1]).trim();
  } catch {
    return '';
  }
}

function clearLog(path) {
  try {
    Gio.File.new_for_path(path).delete(null);
  } catch {
    // nothing was written yet
  }
}

const readLinks = (ext) => JSON.parse(ext._settings.get_string(SETTING));
const setLinks = (ext, value) => ext._settings.set_string(SETTING, JSON.stringify(value));

// UTF-16LE bytes of a Firefox text/x-moz-url payload
function mozUrl(text) {
  const bytes = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    bytes[i * 2] = text.charCodeAt(i) & 0xff;
    bytes[i * 2 + 1] = text.charCodeAt(i) >> 8;
  }
  return bytes;
}

// The headless shell drifts back into the overview after input: close it
// before a picture so the dock is shown on the desktop.
async function snap(h, name) {
  await h.closeOverview();
  await h.sleep(1200);
  await h.shot(name);
}

function removeDir(dir) {
  const folder = Gio.File.new_for_path(dir);
  const children = folder.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
  for (let info = children.next_file(null); info; info = children.next_file(null)) {
    folder.get_child(info.get_name()).delete(null);
  }
  folder.delete(null);
}

function writeFixture(dir, name, bytes) {
  const path = GLib.build_filenamev([dir, name]);
  GLib.file_set_contents(path, bytes);
  return path;
}

// a right button press and release on `actor`
function secondaryClick(d, h) {
  const seat = global.stage.context.get_backend().get_default_seat();
  const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
  return async (actor) => {
    for (let i = 0; i < 3; i++) await d.moveTo(...d.centreOf(actor));
    pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.PRESSED);
    await h.sleep(24);
    pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
    await h.sleep(500);
  };
}

const menuLabels = (item) =>
  item._menu
    ._getMenuItems()
    .map((entry) => entry.label?.text)
    .filter(Boolean);

function menuEntry(item, label) {
  return item._menu._getMenuItems().find((entry) => entry.label?.text === label);
}

async function waitFor(h, predicate, ms = 8000) {
  for (let waited = 0; waited < ms; waited += 250) {
    if (predicate()) return true;
    await h.sleep(250);
  }
  return predicate();
}

function itemsOf(dock) {
  return dock._extraIcons.get_children();
}

async function rendering(ext, dock, h, dir) {
  const pdf = writeFixture(dir, 'notes.pdf', '%PDF-1.4\n%%EOF\n');
  const png = writeFixture(dir, 'photo.png', PNG);
  setLinks(ext, [
    { kind: 'url', url: 'https://example.com/a', title: 'Example Domain' },
    { kind: 'file', path: pdf },
    'a string the dock does not understand',
    { kind: 'url', url: 'javascript:alert(1)' },
    { kind: 'file', path: png, title: 'Holiday' },
    { kind: 'url', url: 'https://www.mozilla.org/en-US/' },
  ]);
  const four = await waitFor(h, () => dock._linkItems?.size === 4);
  h.check(S, 'the four valid entries render, the invalid ones do not', four, { count: dock._linkItems?.size });
  await h.sleep(1500);

  const roles = itemsOf(dock).map((c) => c._clusterRole ?? 'other');
  const firstLink = roles.indexOf('link');
  const lastLink = roles.lastIndexOf('link');
  h.check(S, 'the links stand after the stacks', roles.slice(0, firstLink).includes('stack') || roles.slice(0, firstLink).includes('downloads'), { roles });
  h.check(S, 'the links are one run before the Trash', roles.slice(firstLink, lastLink + 1).every((r) => r === 'link') && roles.indexOf('trash') > lastLink, { roles });

  const keys = linkEntries(readLinks(ext)).map((e) => e.key);
  const order = itemsOf(dock)
    .filter((c) => c._dockLink)
    .map((c) => c._dockLink.entry.key);
  h.check(S, 'the links follow the order of the setting', JSON.stringify(order) === JSON.stringify(keys), { order });
  const labels = itemsOf(dock)
    .filter((c) => c._dockLink)
    .map((c) => c._dockLink.label);
  h.check(S, 'a link shows its title, a file its name, an untitled page its host', JSON.stringify(labels) === JSON.stringify(['Example Domain', 'notes.pdf', 'Holiday', 'mozilla.org']), { labels });
  const letters = itemsOf(dock)
    .filter((c) => c._dockLink?.badge)
    .map((c) => c._dockLink.badge._letter.text);
  h.check(S, 'web links carry the first letter of their host', JSON.stringify(letters) === JSON.stringify(['E', 'M']), { letters });
  const files = itemsOf(dock).filter((c) => c._dockLink?.entry.kind === 'file');
  const icons = files.map((c) => c.child?._stackGicon?.to_string?.() ?? null);
  h.check(S, 'file links show the icon of their file type', icons.every((i) => i !== null), { icons });
  h.check(S, 'file links carry no host badge', files.length === 2 && files.every((c) => !c._dockLink.badge));
  await snap(h, 'links-1-rendered');
}

async function opening(dock, h, d, log) {
  const [web, pdf, png] = itemsOf(dock).filter((c) => c._dockLink);
  clearLog(log);
  await d.clickOn(web._renderer ?? web);
  await waitFor(h, () => readLog(log) !== '');
  h.check(S, 'clicking a web link opens its URL in the default browser', readLog(log).includes('https://example.com/a'), { opened: readLog(log) });
  await d.park();

  clearLog(log);
  await h.sleep(1100);
  await d.clickOn(pdf._renderer ?? pdf);
  await waitFor(h, () => readLog(log) !== '');
  h.check(S, 'clicking a PDF link opens the file in its default app', /notes\.pdf/.test(readLog(log)), { opened: readLog(log) });
  await d.park();

  clearLog(log);
  await h.sleep(1100);
  await d.clickOn(png._renderer ?? png);
  await waitFor(h, () => readLog(log) !== '');
  h.check(S, 'clicking a PNG link opens the picture in its default app', /photo\.png/.test(readLog(log)), { opened: readLog(log) });
  await d.park();
}

async function menus(ext, dock, h, d) {
  const rightClick = secondaryClick(d, h);
  const [web, pdf] = itemsOf(dock).filter((c) => c._dockLink);

  await rightClick(web._renderer ?? web);
  h.check(S, 'the menu of a web link: Open, Edit, Copy Link, Remove from Dock', JSON.stringify(menuLabels(web)) === JSON.stringify(['Open', 'Edit\u2026', 'Copy Link', 'Remove from Dock']), { labels: menuLabels(web) });
  await snap(h, 'links-2-menu');
  menuEntry(web, 'Copy Link').activate(Clutter.get_current_event());
  const copied = await new Promise((resolve) =>
    St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => resolve(text))
  );
  h.check(S, 'Copy Link puts the address on the clipboard', copied === 'https://example.com/a', { copied });
  web._menu.close();
  await d.park();

  await rightClick(pdf._renderer ?? pdf);
  h.check(S, 'the menu of a file link: Open, Show in Files, Remove from Dock', JSON.stringify(menuLabels(pdf)) === JSON.stringify(['Open', 'Show in Files', 'Remove from Dock']), { labels: menuLabels(pdf) });
  pdf._menu.close();
  await d.park();
}

// the open "Edit Link" dialog, found by its entries
function editDialog() {
  return Main.uiGroup
    .get_children()
    .find((actor) => collect(actor, St.Entry).length === 2 && collect(actor, St.Label).some((l) => l.text === 'Edit Link'));
}

async function editing(ext, dock, h, d) {
  const rightClick = secondaryClick(d, h);
  const web = itemsOf(dock).find((c) => c._dockLink?.entry.kind === 'url');
  await rightClick(web._renderer ?? web);
  menuEntry(web, 'Edit\u2026').activate(Clutter.get_current_event());
  await h.sleep(800);
  const dialog = editDialog();
  h.check(S, 'Edit opens a dialog with the title and the address', !!dialog);
  if (!dialog) return;
  const [titleEntry, urlEntry] = collect(dialog, St.Entry);
  h.check(S, 'the dialog starts with the current title and address', titleEntry.text === 'Example Domain' && urlEntry.text === 'https://example.com/a', { title: titleEntry.text, url: urlEntry.text });
  const save = collect(dialog, St.Button).find((b) => b.label === 'Save');

  urlEntry.set_text('javascript:alert(1)');
  await d.clickOn(save);
  await h.sleep(500);
  const refused = collect(dialog, St.Label).some((l) => /not a web address/.test(l.text));
  h.check(S, 'a javascript: address is refused in the dialog and the setting is unchanged', refused && readLinks(ext)[0].url === 'https://example.com/a', { entry: readLinks(ext)[0] });
  await snap(h, 'links-3-edit-refused');

  titleEntry.set_text('Example, edited');
  urlEntry.set_text('example.org/page');
  await d.clickOn(save);
  await waitFor(h, () => readLinks(ext)[0].url === 'https://example.org/page');
  h.check(S, 'saving the dialog rewrites the entry with the normalised address and the new title', readLinks(ext)[0].url === 'https://example.org/page' && readLinks(ext)[0].title === 'Example, edited', { entry: readLinks(ext)[0] });
  h.check(S, 'the dialog closed', !editDialog());
  await waitFor(h, () => itemsOf(dock).some((c) => c._dockLink?.label === 'Example, edited'));
  h.check(S, 'the dock item shows the new title', itemsOf(dock).some((c) => c._dockLink?.label === 'Example, edited'));
  h.check(S, 'entries the dock does not understand stay in the setting', readLinks(ext).includes('a string the dock does not understand') && readLinks(ext).some((e) => e.url === 'javascript:alert(1)'), { links: readLinks(ext) });
  await d.park();
}

async function removing(ext, dock, h, d) {
  const rightClick = secondaryClick(d, h);
  const before = readLinks(ext);
  const item = itemsOf(dock).find((c) => c._dockLink?.entry.kind === 'file' && c._dockLink.entry.path.endsWith('notes.pdf'));
  await rightClick(item._renderer ?? item);
  menuEntry(item, 'Remove from Dock').activate(Clutter.get_current_event());
  await waitFor(h, () => dock._linkItems.size === 3);
  const after = readLinks(ext);
  h.check(S, 'Remove from Dock removes the item and only its entry', dock._linkItems.size === 3 && after.length === before.length - 1 && !after.some((e) => e.path?.endsWith('notes.pdf')), { after });
  await d.park();
}

// What a browser drag offers, classified by the shipped modules and added by
// the function the dock's add-link action calls.
async function browserPayloads(ext, dock, h, dir) {
  const before = () => linkEntries(readLinks(ext)).length;
  const add = (payloads, index = 0) => {
    const drop = classifyPayload(payloads);
    return { drop, key: drop.links.length ? addLink(dock, drop.links[0], index) : null };
  };

  const firefox = add({
    'text/x-moz-url': mozUrl('https://www.wikipedia.org/\nWikipedia'),
    'text/plain': 'https://www.wikipedia.org/',
  });
  await waitFor(h, () => linkEntries(readLinks(ext)).some((e) => e.title === 'Wikipedia'));
  h.check(S, 'a Firefox payload (text/x-moz-url) adds a link with its title', firefox.drop.kind === 'url' && linkEntries(readLinks(ext)).some((e) => e.url === 'https://www.wikipedia.org/' && e.title === 'Wikipedia'), { drop: firefox.drop });

  const chrome = add({
    'text/uri-list': 'https://kernel.org/\r\n',
    'text/plain': 'https://kernel.org/',
    'text/html': '<meta charset="utf-8"><a href="https://kernel.org/">The Linux Kernel Archives</a>',
  });
  await waitFor(h, () => linkEntries(readLinks(ext)).some((e) => e.url === 'https://kernel.org/'));
  h.check(S, 'a Chrome payload (uri-list, plain text, html) adds a link with the anchor text', linkEntries(readLinks(ext)).some((e) => e.url === 'https://kernel.org/' && e.title === 'The Linux Kernel Archives'), { drop: chrome.drop });

  const bare = add({ 'text/uri-list': 'https://untitled.example/page\r\n' });
  await waitFor(h, () => dock._linkItems.has(bare.key));
  const bareItem = dock._linkItems.get(bare.key);
  h.check(S, 'a payload without a title shows the host as label', bareItem?.label === 'untitled.example', { label: bareItem?.label });

  const atIndex = add({ 'text/uri-list': 'https://first.example/\r\n' }, 0);
  await waitFor(h, () => linkEntries(readLinks(ext))[0]?.url === 'https://first.example/');
  h.check(S, 'the insertion index places the link in the run', linkEntries(readLinks(ext))[0]?.url === 'https://first.example/' && atIndex.key !== null);
  await waitFor(h, () => itemsOf(dock).filter((c) => c._dockLink)[0]?._dockLink.entry.url === 'https://first.example/');
  h.check(S, 'and the item stands there', itemsOf(dock).filter((c) => c._dockLink)[0]?._dockLink.entry.url === 'https://first.example/');
  await snap(h, 'links-4-dropped');

  const count = before();
  const again = add({ 'text/x-moz-url': mozUrl('HTTPS://First.Example\nA second title') }, 3);
  await h.sleep(800);
  h.check(S, 'the same page dropped again adds nothing', before() === count && again.key === atIndex.key, { count: before() });

  const refusedPayloads = {
    'javascript: URL': { 'text/uri-list': 'javascript:alert(1)\r\n' },
    'data: URL': { 'text/x-moz-url': mozUrl('data:text/html,<script>alert(1)</script>\nx') },
    'file: URL in a browser payload': { 'text/x-moz-url': mozUrl('file:///etc/passwd\nPasswords') },
    'malformed URL': { 'text/uri-list': 'https://\r\n', 'text/plain': 'https://' },
    'backslash host': { 'text/uri-list': 'https://evil.example\\@good.example/\r\n' },
  };
  const unchanged = JSON.stringify(readLinks(ext));
  for (const [name, payloads] of Object.entries(refusedPayloads)) {
    const result = add(payloads);
    await h.sleep(300);
    h.check(S, `${name} adds nothing`, result.key === null && JSON.stringify(readLinks(ext)) === unchanged, { kind: result.drop.kind });
  }

  // a file dropped on the dock pins as a file link (the add-file action)
  const doc = writeFixture(dir, 'report.pdf', '%PDF-1.4\n%%EOF\n');
  const fileKey = addFile(dock, doc, 0);
  await waitFor(h, () => dock._linkItems.has(fileKey));
  h.check(S, 'a document pins as a file link', dock._linkItems.get(fileKey)?.label === 'report.pdf', { key: fileKey });
  h.check(S, 'a relative path is refused', addFile(dock, 'report.pdf', 0) === null);
}

export async function linksScenario(ext, h) {
  const dock = ext.docks?.[0];
  if (!dock) return h.check(S, 'a dock exists', false);
  const log = GLib.getenv('D2DA_STACKS_OPENED');
  await h.closeOverview();
  await h.sleep(3000);
  const stubBrowser = Gio.AppInfo.get_default_for_uri_scheme('https');
  h.check(S, 'the launcher registered its stub browser as the default', stubBrowser?.get_id() === 'd2da-stub-browser.desktop', { id: stubBrowser?.get_id() });
  const dir = GLib.dir_make_tmp('d2da-links-XXXXXX');
  const d = pointerFor(dock, h);
  await rendering(ext, dock, h, dir);
  await opening(dock, h, d, log);
  await menus(ext, dock, h, d);
  await editing(ext, dock, h, d);
  await removing(ext, dock, h, d);
  await browserPayloads(ext, dock, h, dir);
  removeDir(dir);
}

// A local page server that records every request path.
function testServer() {
  const requests = [];
  const server = new Soup.Server();
  const page = '<html><head><title>Local Test Page</title><link rel="icon" href="/icon.png"></head><body>hi</body></html>';
  server.add_handler(null, (_server, message, path) => {
    requests.push(path);
    if (path === '/page') {
      message.set_status(Soup.Status.OK, null);
      message.set_response('text/html; charset=utf-8', Soup.MemoryUse.COPY, new TextEncoder().encode(page));
    } else if (path === '/icon.png') {
      message.set_status(Soup.Status.OK, null);
      message.set_response('image/png', Soup.MemoryUse.COPY, PNG);
    } else {
      message.set_status(Soup.Status.NOT_FOUND, null);
    }
  });
  server.listen_local(0, Soup.ServerListenOptions.IPV4_ONLY);
  return { server, requests, port: server.get_uris()[0].get_port() };
}

// Scenario stackint-links-fetch: dock-links-fetch-titles off makes no request,
// on gives an untitled link the page title and icon, and never touches a link
// the user titled.
export async function linksFetchScenario(ext, h) {
  const F = 'stackint-links-fetch';
  const dock = ext.docks?.[0];
  if (!dock) return h.check(F, 'a dock exists', false);
  await h.closeOverview();
  await h.sleep(3000);
  const { server, requests, port } = testServer();
  const base = `http://127.0.0.1:${port}`;
  const item = (url) => dock._linkItems?.get(linkEntries([{ kind: 'url', url }])[0].key);

  h.check(F, 'the setting is off by default', ext._settings.get_boolean('dock-links-fetch-titles') === false);
  const key = addLink(dock, { url: `${base}/page`, title: '' }, 0);
  await waitFor(h, () => dock._linkItems?.has(key));
  await h.sleep(4000);
  h.check(F, 'with the setting off the dock made no request', requests.length === 0, { requests });
  h.check(F, 'with the setting off the label is the host', item(`${base}/page`)?.label === '127.0.0.1', { label: item(`${base}/page`)?.label });
  h.check(F, 'with the setting off no fetcher exists', !ext._linkMeta);
  await snap(h, 'links-5-fetch-off');

  ext._settings.set_boolean('dock-links-fetch-titles', true);
  await waitFor(h, () => item(`${base}/page`)?.label === 'Local Test Page', 15000);
  h.check(F, 'with the setting on an untitled link gets the page title', item(`${base}/page`)?.label === 'Local Test Page', { label: item(`${base}/page`)?.label });
  await waitFor(h, () => item(`${base}/page`)?.badge?._iconPath);
  const iconPath = item(`${base}/page`)?.badge?._iconPath;
  h.check(F, 'and its favicon, from the cache', !!iconPath && /\/hyperdock\/links\//.test(iconPath) && GLib.file_test(iconPath, GLib.FileTest.EXISTS), { iconPath });
  h.check(F, 'one request for the page and one for the icon', JSON.stringify(requests) === JSON.stringify(['/page', '/icon.png']), { requests });
  await h.sleep(1500);
  await snap(h, 'links-6-fetch-on');

  const before = requests.length;
  const titled = addLink(dock, { url: `${base}/titled`, title: 'Mine' }, 0);
  await waitFor(h, () => dock._linkItems?.has(titled));
  await h.sleep(3000);
  h.check(F, 'a link with the user\'s own title is never fetched', requests.length === before && item(`${base}/titled`)?.label === 'Mine', { requests });

  const missing = addLink(dock, { url: `${base}/missing`, title: '' }, 0);
  await waitFor(h, () => dock._linkItems?.has(missing));
  await h.sleep(4000);
  const afterMissing = requests.filter((p) => p === '/missing').length;
  h.check(F, 'a page that answers 404 keeps its host label and is asked once', item(`${base}/missing`)?.label === '127.0.0.1' && afterMissing === 1, { requests });
  await h.sleep(3000);
  h.check(F, 'and is not asked again while the dock stays up', requests.filter((p) => p === '/missing').length === 1);

  ext._settings.set_boolean('dock-links-fetch-titles', false);
  await waitFor(h, () => item(`${base}/page`)?.label === '127.0.0.1');
  h.check(F, 'switching the setting off drops the fetched title and the fetcher', item(`${base}/page`)?.label === '127.0.0.1' && !ext._linkMeta, { label: item(`${base}/page`)?.label });
  server.disconnect();
}
