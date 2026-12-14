'use strict';

// The launcher screen (docs/LAUNCHER_SCREEN.md): groups of apps (recently
// installed, most used, by kind) in columns, shown over one monitor, under the
// dock and the top bar. This class owns when it is open: the one public API is
// toggle() / open() / close(), what the dock's apps icon, the Super key and
// Super+A call (launcherKeys.js), and what a dock popover that grabs input can
// call to close or open it (ticket hyperdock#36).
//
// It is a plain actor in uiGroup, not a page of the Overview: the Overview's
// app grid is wired deep into ControlsManager and its state machine, which a
// shell update changes; an actor and the public pushModal() are stable. The
// input grab is on the whole stage, as the Overview's own, so the dock below
// the screen stays clickable and a tile can be dragged onto it.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { normalizeOrder } from './appLibraryGroups.js';
import * as Compat from './compat.js';
import { LauncherCatalog } from './launcherCatalog.js';
import { allowTilePinning, restorePinning } from './launcherDrag.js';
import { LauncherKeys } from './launcherKeys.js';
import { LauncherView } from './launcherView.js';

const FADE_IN_MS = 140;
const FADE_OUT_MS = 90;
const SETTLE = 0.97; // the content grows from this scale
// build the widgets (and load the icons) once, soon after the shell is up, so
// the first opening is not the slow one
const WARM_UP_SECONDS = 4;
const OFFSTAGE = -100000;

export class LauncherScreen {
  constructor(extension) {
    this.extension = extension;
    // a change of the parental controls rebuilds an open screen, so a tile of an
    // app that is no longer allowed cannot be launched
    this.catalog = new LauncherCatalog(extension.firstSeen, () => this._onInstalledChanged());
    // measured on every opening: ms from open() to the first painted frame
    this.stats = { opens: 0, openMs: null, paintMs: null };
    this._keys = new LauncherKeys(this);
    this._view = null;
    this._grab = null;
    this._open = false;
    this._warmId = 0;
    this._interface = null;
  }

  // ---- settings -----------------------------------------------------------

  get enabled() {
    return !!this.extension.launcher_screen;
  }

  // whether a Super tap and Super+A belong to the screen right now
  takesSuper() {
    return this.enabled && !!this.extension.launcher_screen_on_super;
  }

  options() {
    const e = this.extension;
    return {
      recentCount: e.launcher_screen_recent,
      frequentCount: e.launcher_screen_frequent,
      order: normalizeOrder(e.launcher_screen_groups),
      columns: e.launcher_screen_columns,
      iconSize: e.launcher_screen_icon_size,
    };
  }

  // enable, or a setting changed
  setup() {
    if (!this._warmId && this.enabled) {
      this._warmId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT_IDLE, WARM_UP_SECONDS, () => {
        this._warmId = 0;
        this._warmUp();
        return GLib.SOURCE_REMOVE;
      });
    }
    Shell.AppSystem.get_default().disconnectObject(this);
    Shell.AppSystem.get_default().connectObject(
      'installed-changed',
      () => this._onInstalledChanged(),
      this
    );
    this._keys.install();
    allowTilePinning();
    if (this._open) this._view.rebuild();
    if (!this.enabled) this.close();
  }

  _onInstalledChanged() {
    this.catalog.invalidate();
    if (this._open) this._view.rebuild();
  }

  // ---- the API -----------------------------------------------------------

  get isOpen() {
    return this._open;
  }

  // what the dock's apps icon calls: true when the screen took the request,
  // false when the caller should open the stock app grid
  routeApps(monitorIndex) {
    if (!this.enabled) return false;
    const wasOpen = this._open;
    this.toggle(monitorIndex);
    // false when nothing opened (no Overview in this session, no keyboard grab): the stock grid then does
    return wasOpen || this._open;
  }

  toggle(monitorIndex) {
    if (this._open) this.close();
    else this.open(monitorIndex);
  }

  open(monitorIndex = global.display.get_current_monitor()) {
    if (this._open || !this.enabled || !Main.sessionMode.hasOverview) return;
    const started = GLib.get_monotonic_time();
    if (Main.overview.visible) Main.overview.hide();
    const view = this._ensureView();
    view.present(this._geometry(monitorIndex));
    const grab = Main.pushModal(global.stage, { actionMode: Shell.ActionMode.OVERVIEW });
    // another grab holds the input: the search entry and Escape would be dead, so do not open
    if (!grab || grab.is_revoked()) {
      if (grab) Main.popModal(grab);
      return;
    }
    this._open = true;
    this._grab = grab;
    view.focusSearch();
    this._hideAppsLabels();
    this._watchShell();
    this._fadeIn(view);
    this._measure(started);
  }

  close() {
    if (!this._open) return;
    this._open = false;
    global.display.disconnectObject(this);
    Main.overview.disconnectObject(this);
    Main.sessionMode.disconnectObject(this);
    Main.layoutManager.disconnectObject(this);
    const grab = this._grab;
    this._grab = null;
    this._view.closeMenus();
    if (grab) Main.popModal(grab);
    // inert at once: the fade takes a moment and a click or a release in it must not launch
    this._view.setInteractive(false);
    this._fadeOut(this._view);
  }

  // ---- tiles ------------------------------------------------------------

  // a tile was clicked or Enter was pressed on it
  activate(tile, button) {
    if (!this._open) return;
    const event = Clutter.get_current_event();
    const withCtrl = event && (event.get_state() & Clutter.ModifierType.CONTROL_MASK) !== 0;
    const newWindow = (withCtrl || button === Clutter.BUTTON_MIDDLE) && tile.app.can_open_new_window();
    const app = tile.app;
    this.close();
    if (newWindow) app.open_new_window(-1);
    else app.activate();
  }

  // ---- view -------------------------------------------------------------

  _ensureView() {
    if (this._view) return this._view;
    this._view = new LauncherView({
      catalog: this.catalog,
      options: () => this.options(),
      activate: (tile, button) => this.activate(tile, button),
      close: () => this.close(),
    });
    Main.uiGroup.insert_child_below(this._view, Main.layoutManager.panelBox);
    return this._view;
  }

  _warmUp() {
    if (this._open || !this.enabled) return;
    const view = this._ensureView();
    view.present(this._geometry(Main.layoutManager.primaryIndex));
    // laid out and painted once, far off the stage where no pointer can pick a
    // tile (opacity and `reactive` of the view do not stop its children): the
    // allocation loads the icons
    view.translation_x = OFFSTAGE;
    view.opacity = 0;
    view.visible = true;
    GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, 400, () => {
      if (!this._open && this._view) this._view.visible = false;
      return GLib.SOURCE_REMOVE;
    });
  }

  // the monitor, its work area and the docks over it, in stage pixels
  _geometry(monitorIndex) {
    const monitor = Main.layoutManager.monitors[monitorIndex] ?? Main.layoutManager.primaryMonitor;
    const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
    return {
      monitor: { x: monitor.x, y: monitor.y, w: monitor.width, h: monitor.height },
      work: { x: area.x, y: area.y, w: area.width, h: area.height },
      docks: this._dockRects(monitor.index),
      scale: St.ThemeContext.get_for_stage(global.stage).scale_factor,
      light: this._isLight(),
    };
  }

  // the apps icon's "Show Apps" tooltip stays up while the pointer rests on the
  // icon that opened the screen
  _hideAppsLabels() {
    (this.extension.docks ?? []).forEach((dock) =>
      Compat.getDashShowAppsIcon(dock.dash)?.hideLabel?.()
    );
  }

  // what the docks on this monitor cover right now (a hidden dock covers nothing)
  _dockRects(monitorIndex) {
    return (this.extension.docks ?? [])
      .filter((dock) => dock._monitorIndex === monitorIndex && dock.visible && dock._background)
      .map((dock) => {
        const [x, y] = dock._background.get_transformed_position();
        const [w, h] = dock._background.get_transformed_size();
        return { x, y, w, h, side: dock._position };
      });
  }

  // the system's colour scheme: dark only when asked for
  _isLight() {
    this._interface ??= new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
    return this._interface.get_string('color-scheme') !== 'prefer-dark';
  }

  // closes when the shell moves on: a window takes focus (an app started, the
  // dock activated one), the Overview opens, the session locks
  _watchShell() {
    global.display.connectObject(
      'notify::focus-window',
      () => {
        if (global.display.focus_window) this.close();
      },
      this
    );
    Main.overview.connectObject('showing', () => this.close(), this);
    Main.sessionMode.connectObject('updated', () => this.close(), this);
    // the monitor it was opened on may be gone
    Main.layoutManager.connectObject('monitors-changed', () => this.close(), this);
  }

  _fadeIn(view) {
    view.remove_all_transitions();
    view.translation_x = 0;
    view.reactive = true;
    view.setInteractive(true);
    view.opacity = 0;
    view.set_pivot_point(0.5, 0.5);
    view.set_scale(SETTLE, SETTLE);
    view.visible = true;
    view.ease({
      opacity: 255,
      scale_x: 1,
      scale_y: 1,
      duration: FADE_IN_MS,
      mode: Clutter.AnimationMode.EASE_OUT_QUAD,
    });
  }

  _fadeOut(view) {
    view.remove_all_transitions();
    view.ease({
      opacity: 0,
      duration: FADE_OUT_MS,
      mode: Clutter.AnimationMode.EASE_IN_QUAD,
      onComplete: () => {
        if (!this._open) view.visible = false;
      },
    });
  }

  // milliseconds until the first frame with the screen was painted
  _measure(started) {
    this.stats.opens++;
    this.stats.openMs = (GLib.get_monotonic_time() - started) / 1000;
    this.stats.paintMs = null;
    const id = global.stage.connect('after-paint', () => {
      global.stage.disconnect(id);
      this.stats.paintMs = (GLib.get_monotonic_time() - started) / 1000;
    });
  }

  destroy() {
    if (this._warmId) GLib.source_remove(this._warmId);
    this._warmId = 0;
    this.close();
    this._keys.restore();
    restorePinning();
    Shell.AppSystem.get_default().disconnectObject(this);
    this.catalog.destroy();
    this._view?.destroy();
    this._view = null;
    this._interface = null;
    this.extension = null;
  }
}
