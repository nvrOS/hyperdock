// A model of the two GNOME Shell 50.1 pieces behind hyperdock#107, for tests/menu_release_check.js. It is NOT
// the Shell: it is the part of misc/signalTracker.js and ui/popupMenu.js that decides what a destroyed menu leaves
// behind, kept close enough to the real code to reproduce the leak and to show a fix actually removes it.
//
// signalTracker.js: `emitter.connectObject(signal, fn, ..., tracked)` records the handler ids under a tracker that
// lives in a process-wide Map keyed by the EMITTER. A tracker goes away when the tracked object is untracked, and a
// tracked object is untracked on its own when it is a GObject that emits 'destroy' (actors, menu items) or when
// someone calls `emitter.disconnectObject(tracked)`. A tracked plain object (a menu, an EventEmitter) has no
// 'destroy' signal, so only the explicit call removes the tracker, and until then the Map keeps the emitter alive.
//
// popupMenu.js (PopupMenuBase.addMenuItem, 50.1 lines 887-892): for a PopupSubMenuMenuItem the parent menu does
//   menuItem.menu.connectObject('active-changed', handler, this)   // emitter: the submenu, tracked: the parent menu
// and nothing ever calls menuItem.menu.disconnectObject(parent). The destroyed submenu therefore stays in the Map,
// and through its _parent and sourceActor so does everything the menu's source actor references.

const trackers = new Map(); // SignalManager._signalTrackers

export const trackedEmitters = () => [...trackers.keys()];

export const resetTracking = () => trackers.clear();

class SignalTracker {
  constructor(owner) {
    this._owner = owner;
    this._map = new Map();
    if (owner.hasDestroySignal) owner.connect('destroy', () => this.clear());
  }

  track(obj, ...ids) {
    let data = this._map.get(obj);
    if (!data) {
      data = { ownerSignals: [], destroyId: 0 };
      this._map.set(obj, data);
    }
    if (obj.hasDestroySignal && !data.destroyId) {
      data.destroyId = obj.connect('destroy', () => this.untrack(obj));
    }
    data.ownerSignals.push(...ids);
  }

  untrack(obj) {
    const data = this._map.get(obj);
    if (!data) return;
    this._map.delete(obj);
    data.ownerSignals.forEach((id) => this._owner.disconnect(id));
    if (data.destroyId) obj.disconnect(data.destroyId);
    if (this._map.size === 0) trackers.delete(this._owner);
  }

  clear() {
    [...this._map.keys()].forEach((obj) => this.untrack(obj));
  }
}

class Emitter {
  constructor() {
    this._handlers = new Map();
    this._nextId = 1;
  }

  connect(signal, handler) {
    const id = this._nextId++;
    this._handlers.set(id, { signal, handler });
    return id;
  }

  disconnect(id) {
    this._handlers.delete(id);
  }

  emit(signal, ...args) {
    [...this._handlers.values()]
      .filter((h) => h.signal === signal)
      .forEach((h) => h.handler(this, ...args));
  }

  // (signal, handler)* then the tracked object, as in signalTracker.connectObject
  connectObject(...args) {
    const ids = [];
    while (args.length > 1) {
      const [signal, handler, ...rest] = args;
      ids.push(this.connect(signal, handler));
      args = rest;
    }
    let tracker = trackers.get(this);
    if (!tracker) {
      tracker = new SignalTracker(this);
      trackers.set(this, tracker);
    }
    tracker.track(args[0], ...ids);
  }

  disconnectObject(obj) {
    trackers.get(this)?.untrack(obj);
  }
}

// a GObject with a 'destroy' signal: an actor or a menu item
class Destroyable extends Emitter {
  get hasDestroySignal() {
    return true;
  }

  destroy() {
    this.emit('destroy');
  }

  add_style_class_name() {}
  hide() {}
}

class MenuItem extends Destroyable {
  constructor(label = '') {
    super();
    this.label = { text: label };
    this._parent = null;
  }

  _setParent(parent) {
    this._parent = parent;
  }

  setOrnament() {}
}

export class PopupSeparatorMenuItem extends MenuItem {}
export class PopupMenuItem extends MenuItem {}

class PopupMenuBase extends Emitter {
  constructor(sourceActor) {
    super();
    this.sourceActor = sourceActor;
    this._parent = null;
    this._items = [];
    this.actor = new Destroyable();
  }

  _setParent(parent) {
    this._parent = parent;
  }

  addAction(title, callback) {
    const item = new PopupMenuItem(title);
    item.connect('activate', callback);
    this.addMenuItem(item);
    return item;
  }

  // the items the menu holds (private in the Shell; the dock already reads it in windowsView.js)
  _getMenuItems() {
    return [...this._items];
  }

  addMenuItem(menuItem) {
    if (menuItem instanceof PopupSubMenuMenuItem) {
      menuItem.menu.connectObject('active-changed', () => {}, this);
      this.connectObject('menu-closed', () => {}, menuItem);
    } else {
      menuItem.connectObject('activate', () => {}, this);
    }
    menuItem._setParent(this);
    this._items.push(menuItem);
  }

  destroy() {
    this._items.splice(0).forEach((item) => item.destroy());
    this.actor.destroy();
    this.emit('destroy');
  }
}

class PopupSubMenu extends PopupMenuBase {}

export class PopupSubMenuMenuItem extends MenuItem {
  constructor(title) {
    super(title);
    this.menu = new PopupSubMenu(this);
    this.connect('destroy', () => this.menu.destroy());
  }

  _setParent(parent) {
    super._setParent(parent);
    this.menu._setParent(parent);
  }
}

export class PopupMenu extends PopupMenuBase {}

// popupMenu.js PopupMenuManager.addMenu / removeMenu
export class PopupMenuManager {
  constructor() {
    this._menus = [];
  }

  addMenu(menu) {
    menu.connectObject('open-state-changed', () => {}, 'destroy', () => this.removeMenu(menu), this);
    this._menus.push(menu);
  }

  removeMenu(menu) {
    const position = this._menus.indexOf(menu);
    if (position === -1) return;
    menu.disconnectObject(this);
    this._menus.splice(position, 1);
  }
}
