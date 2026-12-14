// Teardown for popup menus that hold submenus.
//
// GNOME Shell 50.1's PopupMenuBase.addMenuItem() registers a PopupSubMenuMenuItem's submenu with
//   subMenuItem.menu.connectObject('active-changed', ..., this)
// where `this` is the parent menu. A tracked object that is a plain JS object (a menu has no 'destroy'
// signal) is only untracked by an explicit disconnectObject(), which nothing calls, so the Shell's
// process-wide signal tracker keeps the submenu in its Map for good. The submenu's _parent is the parent
// menu and the parent's sourceActor is the dock item, so a destroyed menu keeps the item, its Dock and
// every icon alive (hyperdock#107).

// Call before menu.destroy(): the items are still there to be found.
export function releaseSubMenus(menu) {
  for (const item of menu._getMenuItems()) {
    item.menu?.disconnectObject(menu);
  }
}
