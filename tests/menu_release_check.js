// gjs -m tests/menu_release_check.js - a destroyed dock menu that holds a submenu must not stay reachable from the
// Shell's process-wide signal tracker (hyperdock#107). Exits 1 on failure.
//
// Why: GNOME Shell 50.1's PopupMenuBase.addMenuItem() registers every submenu with
// `submenu.connectObject('active-changed', ..., parentMenu)`, and nothing removes that entry when the menus are
// destroyed. signalTracker's Map keeps the submenu, its _parent menu and the menu's sourceActor, which for the dock's
// item menus is the DockItemContainer and through it the whole destroyed Dock: a dock that had such a menu stayed
// alive, with its icons, after disable(). tests/shell_menu_tracking_model.js models that tracking, so the leak is
// reproduced here without a Shell; a nested-shell run (ubuntu-tweaks scripts/nested-hot-reload.sh) measures the real
// Shell.
import { createChecker, importWithStubs, REPO_ROOT } from './harness.js';
import {
  PopupMenuManager,
  PopupSubMenuMenuItem,
  resetTracking,
  trackedEmitters,
} from './shell_menu_tracking_model.js';

const { check, finish } = createChecker();

// the Shell's popupMenu.js and signalTracker.js, as modelled in tests/shell_menu_tracking_model.js
const popupMenu = `export * from 'file://${REPO_ROOT}/tests/shell_menu_tracking_model.js';`;
const gettext = 'export const gettext = (s) => s;';
// namespace imports (`import * as Main`) only see the names a stub exports
const main = `const hub = { connectObject() {}, disconnectObject() {}, add_child() {} };
export const xdndHandler = hub;
export const uiGroup = hub;`;
const dnd = 'export const addDragMonitor = () => {}; export const removeDragMonitor = () => {};';

// ---- the dock's background menu ("Position on Screen" is a submenu) -----------------------------------------
{
  const { module } = await importWithStubs('interactions.js', {
    real: ['./menuRelease.js'],
    stubs: {
      'resource:///org/gnome/shell/ui/popupMenu.js': popupMenu,
      'resource:///org/gnome/shell/extensions/extension.js': gettext,
      'resource:///org/gnome/shell/ui/main.js': main,
      'resource:///org/gnome/shell/ui/dnd.js': dnd,
      // distinct sides: the menu is rebuilt only when the arrow side changes
      'gi://St': `export default {
        Side: { BOTTOM: 'bottom', LEFT: 'left', RIGHT: 'right', TOP: 'top' },
        Widget: class { destroy() {} },
      };`,
    },
  });
  const extension = { dock_location: 0, _settings: {} };

  resetTracking();
  const interactions = new module.DockInteractions({ extension });
  check(trackedEmitters().length > 0, 'a live background menu with a submenu is known to the tracker');
  interactions.destroy();
  check(
    trackedEmitters().length === 0,
    `destroying the dock's interactions leaves nothing tracked (${trackedEmitters().length} left)`
  );

  // moving the dock to another edge rebuilds the menu around a new arrow side
  resetTracking();
  const moved = new module.DockInteractions({ extension });
  const oldSubMenu = moved._dockItems.find((item) => item.menu)?.menu;
  check(oldSubMenu !== undefined, 'the background menu has a submenu to rebuild');
  extension.dock_location = 1;
  moved._ensureMenu();
  check(!trackedEmitters().includes(oldSubMenu), 'the submenu of a rebuilt background menu is not left tracked');
  moved.destroy();
  check(trackedEmitters().length === 0, 'destroying the rebuilt menu leaves nothing tracked');
}

// ---- a dock item's menu (a stack adds the "Sort by" / "Display as" submenus) ----------------------------------
{
  const dashClass = (name) =>
    `export const ${name} = GObject.registerClass(class ${name} extends GObject.Object {});`;
  const { module } = await importWithStubs('dockItems.js', {
    real: ['./menuRelease.js'],
    stubs: {
      'resource:///org/gnome/shell/ui/popupMenu.js': popupMenu,
      'resource:///org/gnome/shell/ui/dash.js': `import GObject from 'gi://GObject';
        ${dashClass('Dash')}
        ${dashClass('DashIcon')}
        ${dashClass('DashItemContainer')}`,
      // the overlay and background classes extend St.Widget: any GObject class stands in for it
      'gi://St': `import GObject from 'gi://GObject';
        const Widget = GObject.registerClass(class StubWidget extends GObject.Object {});
        export default { Widget, Side: { TOP: 0, RIGHT: 1, BOTTOM: 2, LEFT: 3 } };`,
    },
  });

  resetTracking();
  const manager = new PopupMenuManager();
  const menu = new module.DockItemMenu({}, 0, { desktopApp: {} });
  manager.addMenu(menu);
  menu.addMenuItem(new PopupSubMenuMenuItem('Sort by'));
  menu.addMenuItem(new PopupSubMenuMenuItem('Display as'));
  check(trackedEmitters().length > 0, 'a live item menu with submenus is known to the tracker');
  menu.destroy();
  check(
    trackedEmitters().length === 0,
    `destroying a dock item's menu leaves nothing tracked (${trackedEmitters().length} left)`
  );

  // a menu without submenus has nothing to release and destroying it twice stays quiet
  resetTracking();
  const plain = new module.DockItemMenu({}, 0, { desktopApp: {} });
  plain.destroy();
  plain.destroy();
  check(trackedEmitters().length === 0, 'a menu without submenus leaves nothing tracked');
}

finish();
