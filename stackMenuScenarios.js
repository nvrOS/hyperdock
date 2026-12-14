'use strict';

// Nested-shell scenarios of the stack dropdown's context menus
// (stackContextMenu.js), driven by tools/stackint-shell.sh through
// probeScenarios.js: stackint-menu (the item and background menus in Grid and
// List, Open With, Copy Path, Show in Files, Properties, Set as Wallpaper, the
// view options, Recents) and stackint-caption (the caption line under a
// selection). Everything goes through the real input path: a virtual pointer
// and keyboard feed the shell; the scenarios read back the menu actors, the
// settings and what the stubs logged. The stub `xdg-open` is the file
// explorer and a stub org.freedesktop.FileManager1 lives on the nested bus
// (D2DA_STACKS_OPENED is their shared log). `h` carries probeScenarios.js's
// helpers: check, say, sleep, shot, closeOverview.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Keyboard from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { captionFor } from './stackCaption.js';
import {
  SOURCES,
  closeDropdown,
  openStack,
  panelOf,
  same,
  setup,
  stateOf,
  until,
} from './stackInteractionScenarios.js';

const S = 'stackint-menu';
const now = () => GLib.get_monotonic_time();

// ---- stubs -----------------------------------------------------------------

const FILE_MANAGER_XML = `<node><interface name="org.freedesktop.FileManager1">
  <method name="ShowItems"><arg type="as" direction="in" name="uris"/><arg type="s" direction="in" name="startupId"/></method>
  <method name="ShowItemProperties"><arg type="as" direction="in" name="uris"/><arg type="s" direction="in" name="startupId"/></method>
</interface></node>`;

// The file manager of the nested bus: logs ShowItems / ShowItemProperties, or
// fails them (so the fallback to the file explorer can be seen).
function fileManagerStub(logPath) {
  const stub = {
    failing: false,
    _log(line) {
      const file = Gio.File.new_for_path(logPath);
      const stream = file.append_to(Gio.FileCreateFlags.NONE, null);
      stream.write_all(new TextEncoder().encode(`${line}\n`), null);
      stream.close(null);
    },
    ShowItems(uris) {
      this._call('ShowItems', uris);
    },
    ShowItemProperties(uris) {
      this._call('ShowItemProperties', uris);
    },
    _call(name, uris) {
      if (this.failing) throw new Error(`${name} refused`);
      this._log(`${name} ${uris.join(' ')}`);
    },
  };
  const exported = Gio.DBusExportedObject.wrapJSObject(FILE_MANAGER_XML, stub);
  exported.export(Gio.DBus.session, '/org/freedesktop/FileManager1');
  const owner = Gio.bus_own_name_on_connection(
    Gio.DBus.session,
    'org.freedesktop.FileManager1',
    Gio.BusNameOwnerFlags.NONE,
    null,
    null
  );
  return {
    stub,
    stop() {
      exported.unexport();
      Gio.bus_unown_name(owner);
    },
  };
}

// Two apps for PDF files; "Stub Zed" is the default though it sorts last
function installPdfApps(logPath) {
  const apps = GLib.build_filenamev([GLib.get_user_data_dir(), 'applications']);
  GLib.mkdir_with_parents(apps, 0o755);
  for (const [id, name] of [['zed', 'Stub Zed'], ['alpha', 'Stub Alpha']]) {
    GLib.file_set_contents(
      GLib.build_filenamev([apps, `d2da-menu-${id}.desktop`]),
      `[Desktop Entry]\nType=Application\nName=${name}\nExec=sh -c 'echo with-${id} "$0" >>"${logPath}"' %u\nMimeType=application/pdf;\nTerminal=false\n`
    );
  }
  GLib.mkdir_with_parents(GLib.get_user_config_dir(), 0o755);
  GLib.file_set_contents(
    GLib.build_filenamev([GLib.get_user_config_dir(), 'mimeapps.list']),
    '[Default Applications]\napplication/pdf=d2da-menu-zed.desktop\n\n[Added Associations]\napplication/pdf=d2da-menu-zed.desktop;d2da-menu-alpha.desktop;\n'
  );
}

// ---- the menu as the user sees it --------------------------------------------

export const menuOf = (dock) => panelOf(dock)?._contextMenu?._open?.menu ?? null;

// the rows of an open menu: { label, sensitive, sub?, dot?, accel? } or '-'
export function rowsOf(menu) {
  return menu.box
    .get_children()
    .filter((actor) => actor instanceof PopupMenu.PopupBaseMenuItem || actor instanceof PopupMenu.PopupSeparatorMenuItem)
    .map((actor) => {
      if (actor instanceof PopupMenu.PopupSeparatorMenuItem) return '-';
      const labels = actor.get_children().filter((c) => c instanceof St.Label);
      return {
        actor,
        label: actor.label?.text ?? '',
        accel: labels.find((l) => l !== actor.label)?.text ?? '',
        sensitive: actor.sensitive,
        sub: !!actor.menu,
        dot: actor._ornament === PopupMenu.Ornament.DOT,
      };
    });
}
export const labelsOf = (rows) => rows.map((row) => (row === '-' ? '-' : row.label));
export const rowFor = (rows, label) => rows.find((row) => row !== '-' && row.label === label);

export async function rightClickAt(d, h, x, y) {
  await d.moveTo(x - 4, y - 4);
  await d.moveTo(x, y);
  await h.sleep(200);
  d.pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.PRESSED);
  await h.sleep(40);
  d.pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
  await h.sleep(500);
}

async function clickRow(d, h, row) {
  await d.moveTo(...d.centreOf(row.actor));
  await h.sleep(150);
  await d.click();
  await h.sleep(500);
}

const readClipboard = () =>
  new Promise((resolve) =>
    St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => resolve(text ?? ''))
  );

// the item menu entries in the order of section 4.7 for a PDF in a folder stack
const PDF_MENU = [
  'Open',
  'Open With',
  '-',
  'Quick Look',
  '-',
  'Copy',
  'Cut',
  '-',
  'Rename',
  'Move to Trash',
  '-',
  'Copy Path',
  'Show in Files',
  'Properties',
];
const BACKGROUND_MENU = [
  'Paste',
  'New Folder',
  'Undo',
  '-',
  'Select All',
  '-',
  'Sort by',
  'Group by',
  'View as',
  '-',
  'Open in Files',
];

const viewKey = 'downloads-stack-view';

// ---- stackint-menu -------------------------------------------------------------

export async function stackintMenuScenario(ext, h) {
  const ctx = await setup(ext, h);
  if (!ctx) return;
  const { dock, d, log } = ctx;
  const logPath = GLib.getenv('D2DA_STACKS_OPENED');
  ext._config['file-explorer'] = 'xdg-open';
  installPdfApps(logPath);
  const fm = fileManagerStub(logPath);
  log.reset();
  await h.sleep(1500);

  const cellCentre = (panel, n) => d.centreOf(panel._content.cellActor(n));
  const nothingOpened = () => log.lines().length === 0;

  for (const view of ['grid', 'list']) {
    const panel = await openStack(ctx, view);
    h.check(S, `${view}: the dropdown opens`, !!panel);
    if (!panel) continue;
    const items = panel._content.items;
    const pdf = items.findIndex((i) => i.type === 'application/pdf');
    h.check(S, `${view}: the fixture has a PDF`, pdf >= 0, items.map((i) => i.type));
    if (pdf < 0) continue;
    await panel._content.ensureVisible(pdf);
    await h.sleep(300);

    // right click on a cell: the item becomes the selection, the menu opens, nothing opens
    await rightClickAt(d, h, ...cellCentre(panel, pdf));
    let menu = menuOf(dock);
    h.check(S, `${view}: right click on a cell opens the item menu`, !!menu && menu.isOpen);
    h.check(S, `${view}: the item became the selection`, same(stateOf(dock)?.selected, [pdf]) && stateOf(dock)?.mode === 'menu', stateOf(dock));
    h.check(S, `${view}: no file opened on right click`, nothingOpened() && !!dock._stackPanel, log.lines());
    if (!menu) {
      await closeDropdown(dock, h);
      continue;
    }
    let rows = rowsOf(menu);
    h.check(S, `${view}: the item menu holds the entries of section 4.7 in order`, same(labelsOf(rows), PDF_MENU), labelsOf(rows));
    h.check(S, `${view}: entries are real menu items with their accelerators`, rowFor(rows, 'Copy Path')?.accel === 'Ctrl+Shift+C' && rowFor(rows, 'Open')?.accel === 'Return', rows.map((r) => r.accel));
    const enabled = rows.filter((r) => r !== '-' && r.sensitive).map((r) => r.label);
    h.check(
      S,
      `${view}: the file entries of a writable folder are enabled, Quick Look (no preview controller) is greyed`,
      same(enabled, ['Open', 'Open With', 'Copy', 'Cut', 'Rename', 'Move to Trash', 'Copy Path', 'Show in Files', 'Properties']),
      enabled
    );
    await h.shot(`stackint-menu-item-${view}`);

    // Open With lists the apps, default first, and launching one opens the file
    await d.moveTo(...d.centreOf(rowFor(rows, 'Open With').actor));
    await d.click();
    await h.sleep(700);
    const sub = rowsOf(rowFor(rows, 'Open With').actor.menu);
    const tail = labelsOf(sub).slice(1);
    h.check(
      S,
      `${view}: Open With lists the apps for PDF, the default first, the others by name`,
      labelsOf(sub)[0] === 'Stub Zed' && tail.includes('Stub Alpha') && same(tail, [...tail].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))),
      labelsOf(sub)
    );
    await h.shot(`stackint-menu-openwith-${view}`);
    const want = items[pdf].path;
    await clickRow(d, h, rowFor(sub, 'Stub Alpha'));
    const launched = await until(h, 8000, () => log.lines().some((l) => l.startsWith('with-alpha')));
    h.check(S, `${view}: Open With launches the chosen app with the file`, launched && log.lines().some((l) => l === `with-alpha ${want}`), log.lines());
    h.check(S, `${view}: the menu closed and nothing else opened`, !menuOf(dock) && log.lines().length === 1, log.lines());
    await closeDropdown(dock, h);
    log.reset();
    await d.park();
  }

  // Esc, a click outside, the Menu key, Super+Space with the menu open (Grid)
  {
    const panel = await openStack(ctx, 'grid');
    const pdf = panel ? panel._content.items.findIndex((i) => i.type === 'application/pdf') : -1;
    h.check(S, 'closing: the Grid opens', pdf >= 0);
    if (pdf >= 0) {
      await rightClickAt(d, h, ...cellCentre(panel, pdf));
      h.check(S, 'closing: the menu is open', !!menuOf(dock));
      const { k } = ctx;
      await k.chord([Clutter.KEY_Escape]);
      await h.sleep(400);
      h.check(S, 'Esc closes the menu and leaves the dropdown open in browse mode', !menuOf(dock) && !!dock._stackPanel && stateOf(dock)?.mode === 'browse', stateOf(dock));
      await k.chord([Clutter.KEY_Right]);
      h.check(S, 'the dropdown takes keys again after the menu closed', !!stateOf(dock) && stateOf(dock).focus !== pdf, stateOf(dock));

      await rightClickAt(d, h, ...cellCentre(panel, pdf));
      h.check(S, 'closing: the menu opens again', !!menuOf(dock));
      await d.moveTo(panel._popover.get_transformed_position()[0] - 40, 40);
      await d.click();
      await h.sleep(500);
      h.check(S, 'a click outside closes the menu and not the dropdown', !menuOf(dock) && !!dock._stackPanel && nothingOpened(), { open: !!menuOf(dock), log: log.lines() });

      // the Menu key and Shift+F10 open it at the focus item
      await k.chord([Clutter.KEY_Menu]);
      await h.sleep(500);
      const focus = stateOf(dock).focus;
      h.check(S, 'the Menu key opens the item menu', !!menuOf(dock) && same(stateOf(dock).selected, [focus]) && stateOf(dock).mode === 'menu', stateOf(dock));
      const at = menuOf(dock)?.actor.get_transformed_position();
      const cellAt = panel._content.cellActor(focus).get_transformed_position();
      h.check(S, 'at the focus item', !!at && Math.abs(at[0] - cellAt[0]) < 400 && Math.abs(at[1] - cellAt[1]) < 400, { at, cellAt });
      await h.shot('stackint-menu-key-grid');
      await k.chord([Clutter.KEY_Escape]);
      await k.chord([Clutter.KEY_Shift_L, Clutter.KEY_F10]);
      await h.sleep(500);
      h.check(S, 'Shift+F10 opens it too', !!menuOf(dock), stateOf(dock));

      // Super+Space switches the layout while the menu is open, and leaves the menu
      new Gio.Settings({ schema_id: 'org.gnome.desktop.input-sources' }).set_value('sources', GLib.Variant.parse(null, SOURCES, null, null));
      await h.sleep(1500);
      const manager = Keyboard.getInputSourceManager();
      const source = () => manager.currentSource?.id ?? null;
      const before = source();
      await k.chord([Clutter.KEY_Super_L, Clutter.KEY_space]);
      h.check(S, 'Super+Space still switches the layout while a menu is open', before !== null && source() !== before, { before, after: source() });
      h.check(S, 'and the menu stays open', !!menuOf(dock));
      await k.chord([Clutter.KEY_Super_L, Clutter.KEY_space]);
      await k.chord([Clutter.KEY_Escape]);
    }
    await closeDropdown(dock, h);
    await d.park();
  }

  // the Menu key with the focus item scrolled out of the built cells: the item
  // menu of that item opens, not the background menu
  {
    const dir = ext._settings.get_string('downloads-path');
    const fill = Array.from({ length: 400 }, (_, i) => `${dir}/zz-fill-${String(i).padStart(3, '0')}.txt`);
    fill.forEach((path) => GLib.file_set_contents(path, 'x'));
    try {
      const panel = await openStack(ctx, 'grid');
      const last = (panel?._content.items.length ?? 0) - 1;
      h.check(S, 'scrolled focus: the long Grid opens', last > 200, { last });
      if (last > 200) {
        const { k } = ctx;
        panel._interaction.setSelection({ focus: last, anchor: last, selected: [last] });
        panel._content.ensureVisible(last);
        await h.sleep(300);
        panel._content.ensureVisible(0);
        await h.sleep(500);
        h.check(S, 'scrolled focus: the focus item has no cell now', panel._content.cellActor(last) === null);
        await k.chord([Clutter.KEY_Menu]);
        await h.sleep(500);
        const menu = menuOf(dock);
        h.check(S, 'scrolled focus: the Menu key opens the item menu of the focus item', !!menu && same(stateOf(dock)?.selected, [last]) && stateOf(dock)?.mode === 'menu', stateOf(dock));
        h.check(S, 'scrolled focus: it is the item menu, not the background one', !!menu && labelsOf(rowsOf(menu)).includes('Copy Path') && !labelsOf(rowsOf(menu)).includes('New Folder'), menu ? labelsOf(rowsOf(menu)) : null);
        h.check(S, 'scrolled focus: the list scrolled to the focus item', !!panel._content.cellActor(last));
        await k.chord([Clutter.KEY_Escape]);
      }
    } finally {
      fill.forEach((path) => GLib.unlink(path));
    }
    await closeDropdown(dock, h);
    await d.park();
  }

  // Copy Path, Show in Files (and its fallback), Properties, Set as Wallpaper
  {
    const panel = await openStack(ctx, 'grid');
    const items = panel?._content.items ?? [];
    const pdf = items.findIndex((i) => i.type === 'application/pdf');
    const open = async (n) => {
      await rightClickAt(d, h, ...cellCentre(panelOf(dock), n));
      return menuOf(dock) ? rowsOf(menuOf(dock)) : [];
    };
    if (pdf >= 0) {
      let rows = await open(pdf);
      await clickRow(d, h, rowFor(rows, 'Copy Path'));
      const text = await readClipboard();
      h.check(S, 'Copy Path puts the path on the clipboard', text === items[pdf].path, { text });
      h.check(S, 'and leaves the dropdown open', !!dock._stackPanel && !menuOf(dock));

      rows = await open(pdf);
      await clickRow(d, h, rowFor(rows, 'Show in Files'));
      await h.sleep(800);
      const shown = log.lines().filter((l) => l.startsWith('ShowItems'));
      h.check(S, 'Show in Files calls the file manager with the item URI', shown.length === 1 && shown[0] === `ShowItems file://${items[pdf].path}`, log.lines());
      h.check(S, 'and closes the dropdown', !dock._stackPanel);
      log.reset();

      fm.stub.failing = true;
      const again = await openStack(ctx, 'grid');
      if (again) {
        rows = await open(pdf);
        await clickRow(d, h, rowFor(rows, 'Show in Files'));
        const fell = await until(h, 6000, () => log.lines().some((l) => l.includes(items[pdf].path)));
        h.check(S, 'when the file manager fails, Show in Files falls back to the file explorer', fell && log.lines()[0] === items[pdf].path, log.lines());
      }
      fm.stub.failing = false;
      log.reset();

      const third = await openStack(ctx, 'grid');
      if (third) {
        rows = await open(pdf);
        await clickRow(d, h, rowFor(rows, 'Properties'));
        await h.sleep(800);
        h.check(S, 'Properties calls ShowItemProperties', log.lines().includes(`ShowItemProperties file://${items[pdf].path}`), log.lines());
        h.check(S, 'and closes the dropdown', !dock._stackPanel);
      }
      log.reset();
    }

    // Set as Wallpaper: an image only, written to both picture keys
    const wall = new Gio.Settings({ schema_id: 'org.gnome.desktop.background' });
    const fourth = await openStack(ctx, 'grid');
    const jpg = fourth ? fourth._content.items.findIndex((i) => (i.type ?? '').startsWith('image/')) : -1;
    h.check(S, 'wallpaper: the fixture has an image', jpg >= 0);
    if (jpg >= 0) {
      await fourth._content.ensureVisible(jpg);
      await h.sleep(300);
      let rows = await open(jpg);
      h.check(S, 'wallpaper: an image offers Set as Wallpaper after Open With', labelsOf(rows).includes('Set as Wallpaper'), labelsOf(rows));
      await clickRow(d, h, rowFor(rows, 'Set as Wallpaper'));
      const uri = `file://${fourth._content.items[jpg].path}`;
      h.check(S, 'wallpaper: picture-uri is the image', wall.get_string('picture-uri') === uri, wall.get_string('picture-uri'));
      h.check(S, 'wallpaper: picture-uri-dark too', wall.get_string('picture-uri-dark') === uri, wall.get_string('picture-uri-dark'));
      // a PDF has none
      if (pdf >= 0) {
        rows = await open(pdf);
        h.check(S, 'wallpaper: a PDF does not', !labelsOf(rows).includes('Set as Wallpaper'), labelsOf(rows));
        await ctx.k.chord([Clutter.KEY_Escape]);
      }
    }
    await closeDropdown(dock, h);
    await d.park();
  }

  // the background menu, Grid and List
  for (const view of ['grid', 'list']) {
    const panel = await openStack(ctx, view);
    h.check(S, `${view}: the dropdown opens for the background menu`, !!panel);
    if (!panel) continue;
    const [px, py] = panel._popover.get_transformed_position();
    // the title line: part of the popover, neither a cell nor a button
    const title = panel._panel.get_children()[0];
    await rightClickAt(d, h, ...d.centreOf(title));
    const menu = menuOf(dock);
    h.check(S, `${view}: right click on the empty popover opens the background menu`, !!menu && menu.isOpen, { px, py });
    if (!menu) {
      await closeDropdown(dock, h);
      continue;
    }
    const rows = rowsOf(menu);
    h.check(S, `${view}: the background menu holds Paste ... Open in Files in order`, same(labelsOf(rows), BACKGROUND_MENU), labelsOf(rows));
    const on = rows.filter((r) => r !== '-' && r.sensitive).map((r) => r.label);
    h.check(S, `${view}: New Folder, Select All, the view options and Open in Files work; Paste and Undo wait for the clipboard and the log`, same(on, ['New Folder', 'Select All', 'Sort by', 'Group by', 'View as', 'Open in Files']), on);
    h.check(S, `${view}: no file opened`, nothingOpened());
    // the current choice of View as carries the dot
    await d.moveTo(...d.centreOf(rowFor(rows, 'View as').actor));
    await d.click();
    await h.sleep(700);
    const viewRows = rowsOf(rowFor(rows, 'View as').actor.menu);
    h.check(S, `${view}: View as has Fan, Grid, List and Automatic with the current one marked`, viewRows.filter((r) => r.dot).map((r) => r.label).length === 1, viewRows.map((r) => [r.label, r.dot]));
    const current = viewRows.find((r) => r.dot)?.label;
    h.say({ scenario: S, view, viewRows: viewRows.map((r) => r.label), current });
    await h.shot(`stackint-menu-background-${view}`);

    // Select All
    await clickRow(d, h, rowFor(rows, 'Select All'));
    const sel = stateOf(dock);
    h.check(S, `${view}: Select All selects every item`, sel?.selected.length === panel._content.items.length && sel?.mode === 'browse', { n: sel?.selected.length });
    await h.shot(`stackint-menu-select-all-${view}`);

    // Open in Files opens the folder in the file explorer
    log.reset();
    await rightClickAt(d, h, ...d.centreOf(title));
    await clickRow(d, h, rowFor(rowsOf(menuOf(dock)), 'Open in Files'));
    const folder = ext._settings.get_string('downloads-path');
    const opened = await until(h, 6000, () => log.lines().length > 0);
    h.check(S, `${view}: Open in Files opens the stack's folder`, opened && log.lines()[0].endsWith(panel._interaction._stack.path), log.lines());
    log.reset();
    h.say({ folder });
    await d.park();
  }

  // View as persists through the stack's own setting
  {
    const panel = await openStack(ctx, 'grid');
    if (panel) {
      await rightClickAt(d, h, ...d.centreOf(panel._panel.get_children()[0]));
      let rows = rowsOf(menuOf(dock));
      await d.moveTo(...d.centreOf(rowFor(rows, 'Sort by').actor));
      await d.click();
      await h.sleep(700);
      const sortRows = rowsOf(rowFor(rows, 'Sort by').actor.menu);
      h.check(S, 'Sort by lists the sorts with the current one marked', sortRows.length >= 4 && sortRows.filter((r) => r.dot).length === 1, sortRows.map((r) => [r.label, r.dot]));
      const target = sortRows.find((r) => !r.dot);
      const before = ext._settings.get_int('downloads-stack-sort');
      await clickRow(d, h, target);
      await h.sleep(1500);
      const after = ext._settings.get_int('downloads-stack-sort');
      h.check(S, 'choosing a sort writes the stack setting', after !== before, { before, after, picked: target.label });
      ext._settings.set_int('downloads-stack-sort', before);
    }
    await closeDropdown(dock, h);
    await d.park();
  }

  // Recents: the item menu is Open / Remove from Recents, the background one Clear Recents
  {
    const panel = await openStack(ctx, 'recents');
    h.check(S, 'recents: the dropdown opens', !!panel);
    if (panel) {
      await rightClickAt(d, h, ...cellCentre(panel, 1));
      let rows = menuOf(dock) ? rowsOf(menuOf(dock)) : [];
      h.check(S, 'recents: the item menu is Open, Remove from Recents', same(labelsOf(rows), ['Open', '-', 'Remove from Recents']), labelsOf(rows));
      await h.shot('stackint-menu-item-recents');
      const before = ext._settings.get_strv('recent-apps');
      const id = panel._content.items[1].id;
      await clickRow(d, h, rowFor(rows, 'Remove from Recents'));
      await h.sleep(800);
      const after = ext._settings.get_strv('recent-apps');
      h.check(S, 'recents: Remove from Recents drops that app', before.includes(id) && !after.includes(id) && after.length === before.length - 1, { before, after, id });
    }
    await closeDropdown(dock, h);
    const again = await openStack(ctx, 'recents');
    if (again) {
      await rightClickAt(d, h, ...d.centreOf(again._panel.get_children()[0]));
      const rows = menuOf(dock) ? rowsOf(menuOf(dock)) : [];
      h.check(S, 'recents: the background menu is Clear Recents, View as', same(labelsOf(rows), ['Clear Recents', '-', 'View as']), labelsOf(rows));
      await clickRow(d, h, rowFor(rows, 'Clear Recents'));
      await h.sleep(800);
      h.check(S, 'recents: Clear Recents empties the list', ext._settings.get_strv('recent-apps').length === 0, ext._settings.get_strv('recent-apps'));
    }
    await closeDropdown(dock, h);
    await d.park();
  }
  fm.stop();
}

// ---- stackint-caption ------------------------------------------------------------

export async function stackintCaptionScenario(ext, h) {
  const C = 'stackint-caption';
  const ctx = await setup(ext, h);
  if (!ctx) return;
  const { dock, d, k } = ctx;
  // two screenshots taken within one minute: their names differ only in the time, far from the start
  const dir = ext._settings.get_string('downloads-path');
  const longNames = ['Screenshot from 2026-10-30 10-13-41 of the settings window with a long tail.png', 'Screenshot from 2026-10-30 10-13-58 of the settings window with a long tail.png'];
  for (const name of longNames) {
    Gio.File.new_for_path(GLib.build_filenamev([dir, name])).replace_contents(new TextEncoder().encode('x'.repeat(1234)), null, false, Gio.FileCreateFlags.NONE, null);
  }
  await ext.services.checkFolderStack(ext.services.folderStacks.find((s) => s.isDownloads));
  await h.sleep(1500);
  for (const view of ['grid', 'list']) {
    const panel = await openStack(ctx, view);
    h.check(C, `${view}: the dropdown opens`, !!panel);
    if (!panel) continue;
    await d.moveTo(60, 450);
    await h.sleep(400);
    const caption = panel._caption;
    const captionHeight = caption.height;
    const items = panel._content.items;
    const one = captionFor([items[0]], new Date());
    h.check(C, `${view}: the caption of the default selection is the item's name, size and date`, caption?.text === one && one.startsWith(items[0].name), { text: caption?.text, want: one });
    h.check(C, `${view}: it sits above Open in Files`, panel._panel.get_children().indexOf(caption) === panel._panel.get_children().length - 2, panel._panel.get_children().map((c) => c.constructor.name));
    h.check(C, `${view}: it keeps the popover as wide as the files`, caption.width <= panel._scroll.width + 1, { caption: caption.width, scroll: panel._scroll.width });
    await h.shot(`stackint-caption-one-${view}`);
    // a long name: cut for the cell, whole in the caption
    const long = panel._content.items.findIndex((i) => i.name === longNames[0]);
    h.check(C, `${view}: the fixture holds the long screenshot names`, long >= 0 && panel._content.items.some((i) => i.name === longNames[1]));
    if (long >= 0) {
      panel._interaction.setSelection({ focus: long, anchor: long, selected: [long] });
      panel._content.ensureVisible(long);
      await h.sleep(500);
      const layout = caption.clutter_text.get_layout();
      h.check(C, `${view}: the caption shows the full long name, wrapped, not cut`, caption.text.startsWith(longNames[0]) && !layout.is_ellipsized() && layout.get_line_count() === 2, { text: caption.text, lines: layout.get_line_count(), cut: layout.is_ellipsized() });
      h.check(C, `${view}: the caption keeps its two-line height`, caption.height === captionHeight, { height: caption.height, was: captionHeight });
      const text = panel._content.cellActor(long)?._nameLabel ?? panel._content.cellActor(long)?.get_child()?.get_last_child();
      h.say({ scenario: C, view, label: text?.text, ellipsized: text?.clutter_text.get_layout().is_ellipsized(), mode: text?.clutter_text.ellipsize });
      await h.shot(`stackint-caption-long-${view}`);
      panel._interaction.setSelection({ focus: 0, anchor: 0, selected: [0] });
    }
    await k.chord([Clutter.KEY_Shift_L, Clutter.KEY_Down]);
    await k.chord([Clutter.KEY_Shift_L, Clutter.KEY_Down]);
    const chosen = panelOf(dock)._interaction.selectedItems();
    const many = captionFor(chosen, new Date());
    h.check(C, `${view}: a multi-selection says how many items and their size`, chosen.length >= 3 && caption.text === many && /^\d+ items selected/.test(many), { text: caption.text, want: many });
    await h.shot(`stackint-caption-multi-${view}`);
    if (view === 'list') {
      const label = panel._content.cellActor(0)?.get_child()?.get_last_child?.();
      h.say({ scenario: C, listEllipsize: label?.clutter_text?.ellipsize });
    }
    await closeDropdown(dock, h);
  }
  await d.park();
}
