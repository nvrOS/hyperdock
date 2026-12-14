'use strict';

// Dock items for the `dock-links` setting: web pages (kind url: the default
// browser's icon with a badge holding the host's first letter, so no network
// is needed) and documents (kind file: thumbnail or type icon). dock.js calls
// syncDockLinks from its extra-icons pass; stackDock.roleOf files the items
// under the role `link`, which stands after the stacks and before the Trash.
// dockLinkEntries.js decides which entries render and how an edit changes the
// setting; this file only turns them into items and writes the setting back.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {
  editUrlEntry,
  hostBadge,
  insertFile,
  insertUrl,
  labelOf,
  linkEntries,
  removeEntry,
} from './dockLinkEntries.js';
import { LinkMeta } from './webLinkFetch.js';
import { openLinkDialog } from './webLinkDialog.js';
import { linkKey } from './webLinks.js';

const SETTING = 'dock-links';
const ICON_DISC_BACKGROUND = '#f2f2f2';
// the badge's share of the icon, and of the badge for the letter
const BADGE_SIZE = 0.38;
const BADGE_FONT = 0.62;
const BADGE_ICON = 0.72;
const FILE_ICON_ATTRIBUTES = 'standard::icon,thumbnail::path';
const DIALOG_ERRORS = {
  'invalid-url': 'This is not a web address (http or https).',
  duplicate: 'Another link already points to this page.',
  missing: 'This link no longer exists.',
};

function invalidate(dock) {
  dock._icons = null;
  dock._needsLayout = true;
}

function releaseDropdown(dock, item) {
  if (dock._list?._target === item || dock._stackPanel?._target === item) {
    dock._destroyList();
  }
}

// ---- the setting -------------------------------------------------------

// The setting as the next edit must build on: a write that is still waiting
// for the idle callback counts, or two edits in one main-loop turn (a drop of
// several links) would each start from the old array and the second would
// erase the first.
function readSetting(extension) {
  if (extension._dockLinksPending) return extension._dockLinksPending;
  try {
    const raw = JSON.parse(extension._settings.get_string(SETTING));
    return Array.isArray(raw) ? raw : null;
  } catch {
    return null;
  }
}

// Writes an edit's result. A setting that cannot be read is never rewritten
// (the user's JSON survives); the write happens after the current callback
// finished, since it rebuilds the items.
function writeSetting(extension, next, current) {
  if (next === current) return;
  const scheduled = !!extension._dockLinksPending;
  extension._dockLinksPending = next;
  if (scheduled) return;
  GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
    const pending = extension._dockLinksPending;
    extension._dockLinksPending = null;
    if (pending) extension._settings?.set_string(SETTING, JSON.stringify(pending));
    return GLib.SOURCE_REMOVE;
  });
}

// Remembers which item should bounce once it exists (a link just added).
function expectBounce(dock, key) {
  dock._linkBounceKeys = dock._linkBounceKeys ?? new Set();
  dock._linkBounceKeys.add(key);
}

// Adds a web link at rendered position `index` of the links. -> the entry's
// key (new or already there; its item bounces), or null when refused.
export function addLink(dock, link, index) {
  const raw = readSetting(dock.extension);
  if (raw === null) return null;
  const result = insertUrl(raw, link, index);
  if (result.key === null) return null;
  writeSetting(dock.extension, result.raw, raw);
  expectBounce(dock, result.key);
  if (!result.added) bounceExisting(dock, result.key);
  return result.key;
}

// Adds an absolute local file path; same result as addLink.
export function addFile(dock, path, index) {
  const raw = readSetting(dock.extension);
  if (raw === null) return null;
  const result = insertFile(raw, path, index);
  if (result.key === null) return null;
  writeSetting(dock.extension, result.raw, raw);
  expectBounce(dock, result.key);
  if (!result.added) bounceExisting(dock, result.key);
  return result.key;
}

function bounceExisting(dock, key) {
  const link = dock._linkItems?.get(key);
  if (!link) return;
  dock._linkBounceKeys?.delete(key);
  dock._maybeBounce(link.item);
}

// ---- opening -----------------------------------------------------------

function openUri(uri) {
  Gio.AppInfo.launch_default_for_uri_async(
    uri,
    global.create_app_launch_context(0, -1),
    null,
    (_source, res) => {
      try {
        Gio.AppInfo.launch_default_for_uri_finish(res);
      } catch (e) {
        console.warn('d2da: dock link open', uri, e.message);
      }
    }
  );
}

// The file manager selects the file when it speaks FileManager1, else the
// folder opens.
function showInFiles(path) {
  const uri = GLib.filename_to_uri(path, null);
  Gio.DBus.session.call(
    'org.freedesktop.FileManager1',
    '/org/freedesktop/FileManager1',
    'org.freedesktop.FileManager1',
    'ShowItems',
    new GLib.Variant('(ass)', [[uri], '']),
    null,
    Gio.DBusCallFlags.NONE,
    -1,
    null,
    (connection, res) => {
      try {
        connection.call_finish(res);
      } catch {
        openUri(GLib.filename_to_uri(GLib.path_get_dirname(path), null));
      }
    }
  );
}

// ---- icons -------------------------------------------------------------

function browserGicon() {
  return (
    Gio.AppInfo.get_default_for_uri_scheme('https')?.get_icon() ??
    new Gio.ThemedIcon({ name: 'web-browser' })
  );
}

// A theme without the icon of this file type (a PDF icon, say) would show the
// missing-icon glyph; the generic document stands in.
function withGenericFallback(gicon) {
  const names = gicon?.get_names?.() ?? [];
  return new Gio.ThemedIcon({ names: [...names, 'text-x-generic'] });
}

// Thumbnail when the file manager made one, else the file type's icon.
function queryFileGicon(path, onIcon) {
  Gio.File.new_for_path(path).query_info_async(
    FILE_ICON_ATTRIBUTES,
    Gio.FileQueryInfoFlags.NONE,
    GLib.PRIORITY_DEFAULT,
    null,
    (file, res) => {
      try {
        const info = file.query_info_finish(res);
        const thumb = info.get_attribute_byte_string('thumbnail::path');
        if (thumb) {
          onIcon(new Gio.FileIcon({ file: Gio.File.new_for_path(thumb) }));
        } else {
          onIcon(withGenericFallback(info.get_icon()));
        }
      } catch (e) {
        console.warn('d2da: dock link file icon', path, e.message);
      }
    }
  );
}

// ---- opt-in fetch ------------------------------------------------------

// What was fetched for `url`, or null; starts the fetch the first time. With
// the setting off nothing is created and nothing is asked.
function fetchedMeta(dock, url) {
  const extension = dock.extension;
  if (!extension.dock_links_fetch_titles) return null;
  extension._linkMeta ??= new LinkMeta((fetched) => {
    extension.docks?.forEach((other) =>
      other._linkItems?.forEach((link) => {
        if (link.entry.kind === 'url' && linkKey(link.entry.url) === linkKey(fetched)) {
          link.applyFetched();
        }
      })
    );
  });
  const known = extension._linkMeta.lookup(url);
  if (known === null) extension._linkMeta.request(url);
  return known;
}

// ---- the item ----------------------------------------------------------

// A DockItemContainer wants an app-like object; a link has no windows, so the
// dock draws no dots or badges for it and cycles nothing.
function linkApp(link) {
  return {
    get_id: () => null,
    get_name: () => link.label,
    get_icon: () => new Gio.ThemedIcon({ name: link.entry.kind === 'url' ? 'web-browser' : 'text-x-generic' }),
    can_open_new_window: () => false,
    create_icon_texture: () => null,
    activate: () => {},
    connectObject: () => {},
    disconnectObject: () => {},
  };
}

// The host-letter badge, laid over the item's renderer like the minimized
// tiles' emblem (animator calls sync every frame).
class HostBadge {
  constructor(dock, url) {
    this._size = 0;
    this.actor = new St.Widget({ name: 'd2daLinkBadge' });
    this._disc = new St.Bin({ x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER });
    this._letter = new St.Label({ y_align: Clutter.ActorAlign.CENTER });
    this._favicon = new St.Icon({ icon_size: 1 });
    this._disc.set_child(this._letter);
    this._iconPath = null;
    this.actor.add_child(this._disc);
    this.setUrl(url);
    dock.renderArea.add_child(this.actor);
  }

  setUrl(url) {
    const badge = hostBadge(url);
    this._badge = badge;
    this._letter.text = badge.letter;
    this._size = 0;
  }

  // The page's own icon (opt-in fetch) instead of the letter; null goes back.
  setIcon(path) {
    if (path === this._iconPath) return;
    this._iconPath = path;
    if (path === null) {
      this._disc.set_child(this._letter);
    } else {
      this._favicon.gicon = new Gio.FileIcon({ file: Gio.File.new_for_path(path) });
      this._disc.set_child(this._favicon);
    }
    this._size = 0;
  }

  _layout(size) {
    this._size = size;
    this.actor.set_size(size, size);
    const disc = Math.round(size * BADGE_SIZE);
    const { background, foreground } = this._badge;
    this._disc.set_size(disc, disc);
    this._disc.set_position(size - disc, size - disc);
    const fill = this._iconPath === null ? background : ICON_DISC_BACKGROUND;
    this._disc.style = `background-color: ${fill}; border-radius: ${disc}px;`;
    this._favicon.icon_size = Math.max(1, Math.round(disc * BADGE_ICON));
    this._letter.style = `color: ${foreground}; font-weight: bold; font-size: ${Math.round(disc * BADGE_FONT)}px;`;
  }

  // follows the item's renderer: position, magnification, bounce
  sync(icon) {
    const renderer = icon._renderer;
    if (!this.actor || !renderer) return;
    if (renderer.width !== this._size) this._layout(renderer.width);
    this.actor.set_position(renderer.x, renderer.y);
    this.actor.set_scale(renderer.scale_x, renderer.scale_y);
    this.actor.opacity = renderer.opacity;
    this.actor.visible = renderer.visible;
  }
}

class DockLink {
  constructor(dock, entry) {
    this.dock = dock;
    this.entry = entry;
    this.label = labelOf(entry);
    this.item = dock.createItem(linkApp(this), `_dockLink:${entry.key}`);
    this.item._dockLink = this;
    this.badge = null;
    this._destroyed = false;
    this.item._onClick = () => this.open();
    this.item.connect('destroy', () => {
      this._destroyed = true;
    });
    this._applyEntry();
  }

  // The dock item menu opens "Open Window" for an app; a link has its own.
  _buildMenu() {
    const menu = this.item._menu;
    if (!menu) return;
    menu.removeAll();
    menu._newWindowItem = null;
    const { entry } = this;
    menu.addAction('Open', () => this.open());
    if (entry.kind === 'url') {
      menu.addAction('Edit\u2026', () => this.edit());
      menu.addAction('Copy Link', () =>
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, entry.url)
      );
    } else {
      menu.addAction('Show in Files', () => showInFiles(entry.path));
    }
    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    menu.addAction('Remove from Dock', () => this.remove());
  }

  // (Re)applies the entry: label, icon, badge, menu.
  _applyEntry() {
    const { entry, dock, item } = this;
    this.label = labelOf(entry);
    this._buildMenu();
    if (entry.kind === 'url') {
      this._setGicon(browserGicon());
      if (this.badge) this.badge.setUrl(entry.url);
      else this._attachBadge();
      this.applyFetched();
    } else {
      item.setLabelText(this.label);
      queryFileGicon(entry.path, (gicon) => this._setGicon(gicon));
    }
    dock.extension.animate?.();
  }

  // The fetched title and icon of a link the user gave no title (only with
  // dock-links-fetch-titles on); asks for them when they are not known yet.
  applyFetched() {
    const { entry, dock } = this;
    const meta = entry.title === '' ? fetchedMeta(dock, entry.url) : null;
    this.label = labelOf(entry, meta?.title ?? '');
    this.item?.setLabelText(this.label);
    this.badge?.setIcon(meta?.iconPath ?? null);
    dock.extension.animate?.();
  }

  _attachBadge() {
    this.badge = new HostBadge(this.dock, this.entry.url);
    this.item._image = this.badge.actor;
    this.item._linkBadge = this.badge;
  }

  _setGicon(gicon) {
    if (this._destroyed) return;
    this.item.child?.setStackGicon(gicon);
    this.dock.extension.animate?.();
  }

  update(entry) {
    this.entry = entry;
    this._applyEntry();
  }

  open() {
    const { entry, dock, item } = this;
    openUri(
      entry.kind === 'url' ? entry.url : GLib.filename_to_uri(entry.path, null)
    );
    dock._maybeBounce(item);
  }

  edit() {
    const key = this.entry.key;
    openLinkDialog({ title: this.entry.title, url: this.entry.url }, (fields) => {
      const extension = this.dock.extension;
      const raw = readSetting(extension);
      if (raw === null) return DIALOG_ERRORS.missing;
      const result = editUrlEntry(raw, key, fields);
      if (result.error !== null) return DIALOG_ERRORS[result.error];
      writeSetting(extension, result.raw, raw);
      return null;
    });
  }

  remove() {
    const extension = this.dock.extension;
    const raw = readSetting(extension);
    if (raw === null) return;
    writeSetting(extension, removeEntry(raw, this.entry.key), raw);
  }

  destroy() {
    const { item, badge } = this;
    this.item = null;
    this.badge = null;
    if (!item) return;
    item._dockLink = null;
    item._linkBadge = null;
    // the item's destroy runs dock._cleanupIcon, which destroys its _image:
    // detach the badge first so it is destroyed exactly once, here
    if (badge && item._image === badge.actor) item._image = null;
    // an item destroyed by a click on it must not be re-picked mid-disposal
    const icon = item.child?._iconActor;
    if (icon) icon.reactive = false;
    item.destroy();
    badge?.actor.destroy();
  }
}

// Builds, updates and removes the link items to match the setting, and keeps
// them in the order of the setting (the group order of stackDock then puts the
// run after the stacks).
export function syncDockLinks(dock) {
  const { extension } = dock;
  const raw = extension.dock_links;
  const fetch = !!extension.dock_links_fetch_titles;
  if (dock._dockLinksFetch !== fetch) {
    dock._dockLinksFetch = fetch;
    if (!fetch) {
      extension._linkMeta?.destroy();
      extension._linkMeta = null;
    }
    dock._linkItems?.forEach((link) => link.applyFetched());
  }
  if (dock._dockLinksRaw === raw && dock._linkItems) return;
  dock._dockLinksRaw = raw;
  dock._linkItems = dock._linkItems ?? new Map();
  const entries = linkEntries(raw);
  const wanted = new Map(entries.map((entry) => [entry.key, entry]));

  dock._linkItems.forEach((link, key) => {
    if (wanted.has(key)) return;
    releaseDropdown(dock, link.item);
    link.destroy();
    dock._linkItems.delete(key);
    invalidate(dock);
  });
  entries.forEach((entry) => {
    const link = dock._linkItems.get(entry.key);
    if (link) {
      if (link.entry.title !== entry.title || link.entry.url !== entry.url) {
        link.update(entry);
      }
      return;
    }
    dock._linkItems.set(entry.key, new DockLink(dock, entry));
    invalidate(dock);
  });
  orderLinkItems(dock, entries);
  dock._linkBounceKeys?.forEach((key) => {
    if (dock._linkItems.has(key)) bounceExisting(dock, key);
  });
}

// Moves the link items to the end of the box in setting order when they are
// not already; orderExtraIcons then restores the groups around them.
function orderLinkItems(dock, entries) {
  const box = dock._extraIcons;
  const items = entries.map((entry) => dock._linkItems.get(entry.key).item);
  const current = box.get_children().filter((child) => child._dockLink);
  if (items.every((item, i) => item === current[i])) return;
  items.forEach((item) => box.set_child_above_sibling(item, null));
  invalidate(dock);
}
