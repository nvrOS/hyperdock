'use strict';

// The context menus of a stack dropdown (Grid and List): the item menu on a
// right click of a cell (and on the Menu key or Shift+F10 at the focus item)
// and the background menu on the empty popover. The entries come from
// stackMenuModel.js; this file turns them into a real PopupMenu and runs what
// they name.
//
// The menu is a PopupMenu.PopupMenu anchored at the click point, put on the
// dropdown's layer (Main.uiGroup, above the backdrop) and opened through a
// PopupMenuManager, whose grab nests on the dropdown's modal grab: Esc and a
// click outside close the menu and leave the dropdown open. The controller is
// in mode 'menu' while it is open, so the dropdown's own keys and hover stand
// still.
//
// Which entries work is decided here: a command the controller has no handler
// for (Copy, Cut, Paste, Rename, Move to Trash, New Folder, Undo before the
// file-operation slices register them) stays in the menu, disabled, and never
// pretends to run.
//
// Seam for Super: Shell menus take their grab with the POPUP action mode, so
// the layout shortcut (Super+Space) works while the menu is open. A tap of
// Super (the overlay key) is let through only by `attachMenu`, which the panel
// sets to popoverInput.js's attachMenuToOverlayKey once that module is in main.

import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import { backgroundMenu, itemMenu } from './stackMenuModel.js';

// ---- decisions that need no Shell -------------------------------------------

// The apps Open With lists: `apps` are { id, name, show } (an AppInfo's id,
// display name and should_show). The default app first, the rest by name
// without regard to case; hidden apps and repeats are dropped.
export function orderOpenWith(apps, defaultId) {
  const seen = new Set();
  const shown = apps.filter((app) => {
    if (!app.show || seen.has(app.id)) return false;
    seen.add(app.id);
    return true;
  });
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  const first = shown.filter((app) => app.id === defaultId);
  const rest = shown.filter((app) => app.id !== defaultId).sort(byName);
  return [...first, ...rest].map(({ id, name }) => ({ id, name }));
}

const WALLPAPER_KEYS = ['picture-uri', 'picture-uri-dark'];

// The keys of org.gnome.desktop.background that Set as Wallpaper writes: the
// light and the dark picture, each only where the schema has it.
export function wallpaperKeys(schemaKeys) {
  return WALLPAPER_KEYS.filter((key) => schemaKeys.includes(key));
}

// the text Copy Path puts on the clipboard: the paths, one per line
export function copyPathText(items) {
  return items
    .map((item) => item.path)
    .filter((path) => typeof path === 'string' && path !== '')
    .join('\n');
}

// the file URIs handed to the file manager (items without a path, such as a
// recent app, have none)
export function fileUris(items) {
  return items
    .map((item) => item.path)
    .filter((path) => typeof path === 'string' && path !== '')
    .map((path) => GLib.filename_to_uri(path, null));
}

// What the controller and the menu both take as the stack's kind. Nothing is
// writable until the file-operation slices say so.
export function stackContextFor(stack) {
  return { kind: stack.isRecents || !stack.path ? 'recents' : 'folder', writable: false };
}

const isFolder = (item) => (item.type ?? '').includes('directory');
const isImage = (item) => (item.type ?? '').startsWith('image/');

// ctx of stackMenuModel.itemMenu for the chosen `items`
export function itemMenuContext({ items, stackContext, clipboardHasFiles, openWith }) {
  return {
    kind: items.length === 1 && isFolder(items[0]) ? 'folder' : 'file',
    count: items.length,
    isImage: items.length === 1 && isImage(items[0]),
    stack: stackContext,
    clipboardHasFiles: !!clipboardHasFiles,
    openWith,
    inTrash: false,
  };
}

// The Menu key, or Shift+F10 (`press` as of stackHotkeys.commandFor)
export function menuKeyPress(press) {
  if (press.ctrl || press.alt || press.super) return false;
  if (press.key === 'Menu') return !press.shift;
  return press.key === 'F10' && press.shift === true;
}

// ---- the apps and the file manager ------------------------------------------

// The apps for the item's type as { id, name, show } with the default's id
function appsFor(item) {
  const mime = item.type;
  if (!mime) return { apps: [], defaultId: null, infos: new Map() };
  const infos = new Map();
  const apps = Gio.AppInfo.get_all_for_type(mime).map((info) => {
    const id = info.get_id() ?? info.get_name();
    infos.set(id, info);
    return { id, name: info.get_display_name() ?? info.get_name(), show: info.should_show() };
  });
  const fallback = Gio.AppInfo.get_default_for_type(mime, false);
  return { apps, defaultId: fallback?.get_id() ?? null, infos };
}

const FILE_MANAGER = {
  name: 'org.freedesktop.FileManager1',
  path: '/org/freedesktop/FileManager1',
  iface: 'org.freedesktop.FileManager1',
};

function callFileManager(method, uris) {
  return new Promise((resolve, reject) => {
    Gio.DBus.session.call(
      FILE_MANAGER.name,
      FILE_MANAGER.path,
      FILE_MANAGER.iface,
      method,
      new GLib.Variant('(ass)', [uris, '']),
      null,
      Gio.DBusCallFlags.NONE,
      -1,
      null,
      (connection, result) => {
        try {
          connection.call_finish(result);
          resolve();
        } catch (error) {
          reject(error);
        }
      }
    );
  });
}

const pointerPoint = () => global.get_pointer().slice(0, 2);

// ---- the menu ---------------------------------------------------------------

// the ids this class runs itself, so they work without a controller handler
const OWN = new Set([
  'wallpaper',
  'copyPath',
  'showInFiles',
  'properties',
  'clearRecents',
  'removeFromRecents',
  'sort',
  'group',
  'view',
  'openWith',
]);

const radioOff = () => PopupMenu.Ornament.NO_DOT ?? PopupMenu.Ornament.NONE;

export class StackContextMenu {
  // panel        the dropdown (St.Widget): close(), grab_key_focus(), 'destroy'
  // interaction  its StackInteraction (selection, mode, commands)
  // stack        the stack record (path, sort, group, view, isRecents)
  // stackContext function: { kind, writable }, the same one the controller uses
  // extension    the Extension (file_explorer(), clearRecentApps(), _settings)
  // saveOption   (field, value) persists a Sort by / Group by / View as choice
  // openFolder   opens the stack's folder in the file manager (and closes the panel)
  // clipboardHasFiles / canUndo   functions, false until file operations land
  // attachMenu   (menu) hook for the overlay key, see the header
  constructor({
    panel,
    interaction,
    stack,
    stackContext,
    extension,
    saveOption,
    openFolder,
    clipboardHasFiles = () => false,
    canUndo = () => false,
    attachMenu = null,
  }) {
    this._panel = panel;
    this._interaction = interaction;
    this._stack = stack;
    this._stackContext = stackContext;
    this._extension = extension;
    this._saveOption = saveOption;
    this._openFolder = openFolder;
    this._clipboardHasFiles = clipboardHasFiles;
    this._canUndo = canUndo;
    this._attachMenu = attachMenu;
    this._open = null;
    this._registerCommands();
    panel.connect('destroy', () => this.destroy());
  }

  get isOpen() {
    return !!this._open;
  }

  destroy() {
    this._dismiss();
  }

  // ---- opening ----------------------------------------------------------------

  // the item menu for cell `number`, at `point` ([x, y], the pointer by default)
  openForItem(number, point = pointerPoint(), { byKeyboard = false } = {}) {
    const items = this._interaction.selectedItems();
    if (!items.length || !this._interaction._items[number]) return false;
    const single = items.length === 1 ? appsFor(items[0]) : null;
    const ordered = single ? orderOpenWith(single.apps, single.defaultId) : [];
    const entries = itemMenu(
      itemMenuContext({
        items,
        stackContext: this._stackContext(),
        clipboardHasFiles: this._clipboardHasFiles(),
        openWith: ordered,
      })
    );
    return this._show(entries, point, { items, infos: single?.infos ?? new Map(), byKeyboard });
  }

  // the background menu at `point`
  openForBackground(point = pointerPoint()) {
    const stack = this._stack;
    const entries = backgroundMenu({
      stack: {
        ...this._stackContext(),
        view: stack.view,
        sort: stack.sort,
        group: stack.group,
      },
      clipboardHasFiles: this._clipboardHasFiles(),
      canUndo: this._canUndo(),
    });
    return this._show(entries, point, { items: [], infos: new Map(), byKeyboard: false });
  }

  // the Menu key or Shift+F10: the item menu at the focused item, the
  // background menu when nothing is focused
  openAtFocus() {
    const focus = this._interaction.selection.focus;
    const cell = focus >= 0 ? this._interaction._cells()?.cellActor(focus) : null;
    if (cell) {
      if (!this._interaction.selection.selected.includes(focus)) {
        this._interaction.setSelection({ focus, anchor: focus, selected: [focus] });
      }
      const [x, y] = cell.get_transformed_position();
      const [w, h] = cell.get_transformed_size();
      return this.openForItem(focus, [x + w / 2, y + h / 2], { byKeyboard: true });
    }
    const [x, y] = this._panel._popover.get_transformed_position();
    const [w, h] = this._panel._popover.get_transformed_size();
    return this.openForBackground([x + w / 2, y + h / 2]);
  }

  _registerCommands() {
    const on = (name, fn) => this._interaction.registerCommand(name, fn);
    on('contextMenu', ({ number, event }) => {
      const [x, y] = event?.get_coords?.() ?? pointerPoint();
      this.openForItem(number, [x, y]);
    });
    on('copyPath', () => this._copyPath(this._interaction.selectedItems()));
    on('showInFiles', () => this._showInFiles(this._interaction.selectedItems()));
    on('properties', () => this._properties(this._interaction.selectedItems()));
    on('removeFromRecents', () => this._removeFromRecents(this._interaction.selectedItems()));
  }

  // ---- building ---------------------------------------------------------------

  _show(entries, [x, y], { items, infos, byKeyboard }) {
    this._dismiss();
    if (this._panel._closed) return false;
    const anchor = new St.Widget({ width: 1, height: 1, x, y, reactive: false });
    Main.uiGroup.add_child(anchor);
    const menu = new PopupMenu.PopupMenu(anchor, 0.0, St.Side.TOP);
    menu.actor.add_style_class_name('d2da-stack-context-menu');
    Main.uiGroup.add_child(menu.actor);
    const manager = new PopupMenu.PopupMenuManager(anchor);
    manager.addMenu(menu);
    this._attachMenu?.(menu);
    const state = { menu, manager, anchor, items, infos, chosen: null, closed: false };
    this._fill(menu, entries, state);
    menu.connect('open-state-changed', (_menu, open) => {
      if (!open) this._closed(state);
    });
    this._open = state;
    this._interaction.setMode('menu');
    menu.open(BoxPointer.PopupAnimation.FULL);
    if (byKeyboard) menu.firstMenuItem?.actor.grab_key_focus();
    return true;
  }

  _fill(menu, entries, state) {
    for (const entry of entries) {
      if (entry === '-') {
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
      } else if (entry.children) {
        const sub = new PopupMenu.PopupSubMenuMenuItem(entry.label);
        for (const child of entry.children) {
          const item = new PopupMenu.PopupMenuItem(child.label);
          item.setOrnament(child.checked ? PopupMenu.Ornament.DOT : radioOff());
          this._onChoose(item, child.id, state);
          sub.menu.addMenuItem(item);
        }
        menu.addMenuItem(sub);
      } else {
        const item = new PopupMenu.PopupMenuItem(entry.label);
        if (entry.accel) {
          item.add_child(
            new St.Label({
              text: entry.accel,
              x_expand: true,
              x_align: Clutter.ActorAlign.END,
              y_align: Clutter.ActorAlign.CENTER,
              style: 'padding-left: 24px;',
              opacity: 140,
            })
          );
        }
        if (!(entry.enabled && this._works(entry.id))) item.setSensitive(false);
        this._onChoose(item, entry.id, state);
        menu.addMenuItem(item);
      }
    }
  }

  // Does this entry do anything right now? The model says whether the command
  // fits the context; whether something is there to run it is decided here.
  _works(id) {
    if (id === 'quickLook') return this._interaction.hasPreview;
    if (OWN.has(id)) return true;
    return this._interaction.hasCommand(id);
  }

  // An activated entry runs once the menu is closed: the command may close the
  // dropdown, which must not happen under the menu's grab.
  _onChoose(item, id, state) {
    item.connect('activate', () => {
      state.chosen = id;
    });
  }

  _closed(state) {
    if (state.closed) return;
    state.closed = true;
    if (this._open === state) this._open = null;
    const panelUp = !this._panel._closed;
    if (panelUp) {
      this._interaction.setMode('browse');
      this._panel.grab_key_focus();
    }
    const id = state.chosen;
    // the menu and its anchor go once the close animation is over
    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      state.manager.removeMenu(state.menu);
      state.menu.destroy();
      state.anchor.destroy();
      return GLib.SOURCE_REMOVE;
    });
    if (id && panelUp) this._run(id, state);
  }

  _dismiss() {
    const state = this._open;
    if (!state) return;
    state.chosen = null;
    state.menu.close(BoxPointer.PopupAnimation.NONE);
    this._closed(state);
  }

  // ---- running ------------------------------------------------------------------

  _run(id, { items, infos }) {
    const [head, value] = id.split(':');
    if (value !== undefined) {
      if (head === 'openWith') return this._openWith(infos.get(value), items);
      if (head === 'sort' || head === 'group' || head === 'view') return this._saveOption(head, value);
      return;
    }
    switch (id) {
      case 'wallpaper':
        return this._setWallpaper(items[0]);
      case 'copyPath':
        return this._copyPath(items);
      case 'showInFiles':
        return items.length ? this._showInFiles(items) : this._openFolder();
      case 'properties':
        return this._properties(items);
      case 'clearRecents':
        this._panel.close();
        return this._extension.clearRecentApps();
      case 'removeFromRecents':
        return this._removeFromRecents(items);
      default:
        this._interaction.runCommand(id);
    }
  }

  _openWith(info, items) {
    if (!info || !items.length) return;
    const uris = fileUris(items);
    this._panel.close();
    try {
      info.launch_uris(uris, global.create_app_launch_context(0, -1));
    } catch (error) {
      console.log(`hyperdock: Open With ${info.get_id()} failed: ${error.message}`);
    }
  }

  _setWallpaper(item) {
    if (!item?.path) return;
    const settings = new Gio.Settings({ schema_id: 'org.gnome.desktop.background' });
    const uri = GLib.filename_to_uri(item.path, null);
    for (const key of wallpaperKeys(settings.settings_schema.list_keys())) settings.set_string(key, uri);
    Gio.Settings.sync();
  }

  _copyPath(items) {
    const text = copyPathText(items);
    if (!text) return false;
    St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
  }

  _showInFiles(items) {
    const uris = fileUris(items);
    if (!uris.length) return false;
    this._panel.close();
    callFileManager('ShowItems', uris).catch((error) => {
      console.log(`hyperdock: ShowItems failed (${error.message}), using the file explorer`);
      const explorer = this._extension.file_explorer();
      GLib.spawn_command_line_async(`${explorer} ${GLib.shell_quote(items[0].path)}`);
    });
  }

  _properties(items) {
    const uris = fileUris(items);
    if (!uris.length) return false;
    this._panel.close();
    callFileManager('ShowItemProperties', uris).catch((error) => {
      console.log(`hyperdock: ShowItemProperties failed (${error.message}), showing the item in Files`);
      const explorer = this._extension.file_explorer();
      GLib.spawn_command_line_async(`${explorer} ${GLib.shell_quote(items[0].path)}`);
    });
  }

  // Recents holds apps; the ids are what the recent-apps setting keeps
  _removeFromRecents(items) {
    const settings = this._extension._settings;
    const gone = new Set(items.map((item) => item.id).filter(Boolean));
    if (!settings || !gone.size) return false;
    this._panel.close();
    settings.set_strv(
      'recent-apps',
      settings.get_strv('recent-apps').filter((id) => !gone.has(id))
    );
    this._extension.services?.refreshRecentsStack();
    this._extension.appGridPile?.scheduleRefresh();
  }
}
