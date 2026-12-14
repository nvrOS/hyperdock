'use strict';

// How the Super key, Super+A and the Overview's Show Apps button reach the
// launcher screen (docs/LAUNCHER_SCREEN.md, "Entry points"). The Shell wires
// them inside Overview's ControlsManager (overviewControls.js):
//   * the Super tap is the display's `overlay-key` signal, connected with the
//     ControlsManager as owner;
//   * Super+A is the `toggle-application-view` keybinding, bound to
//     ControlsManager._toggleAppsPage;
//   * Show Apps is the dash button; `checked` is how every other path (Overview.
//     showApps()) asks for the app grid.
// install() takes the first two over; each handler runs the stock behaviour when
// the setting says the screen is off, so a setting change needs no rewiring.
// restore() puts the stock handlers back. When the ControlsManager is not what
// this expects (a shell update renamed it) install() does nothing and the stock
// Overview keeps working, only without the launcher screen on Super.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Overview from 'resource:///org/gnome/shell/ui/overview.js';

const KEYBINDINGS_SCHEMA = 'org.gnome.shell.keybindings';
const APPS_KEYBINDING = 'toggle-application-view';
const MODES = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;

// The Overview's ControlsManager, when this shell has the parts we rely on.
function controlsOf() {
  const controls = Main.overview?._overview?.controls;
  const usable =
    controls &&
    typeof controls._toggleAppsPage === 'function' &&
    controls.dash?.showAppsButton;
  return usable ? controls : null;
}

// With Sticky Keys on, a Super tap latches the modifier and opens nothing: the
// Shell's handler returns first, and so must ours.
function stickyKeysOn(controls) {
  return !!controls._a11ySettings?.get_boolean('stickykeys-enable');
}

// The Shell's own Super handler (overviewControls.js, 50.1): the Overview, or a
// step up from the window picker to the app grid on a quick second tap.
function stockOverlayKey(controls) {
  if (stickyKeysOn(controls)) return;
  const stateAdjustment = controls._stateAdjustment;
  if (!stateAdjustment || typeof controls._shiftState !== 'function') {
    Main.overview.toggle();
    return;
  }
  const { initialState, finalState, transitioning } = stateAdjustment.getStateTransitionParams();
  const time = GLib.get_monotonic_time() / 1000;
  const timeDiff = time - (controls._lastOverlayKeyTime ?? 0);
  controls._lastOverlayKeyTime = time;
  const shouldShift = St.Settings.get().enable_animations
    ? transitioning && finalState > initialState
    : Main.overview.visible && timeDiff < Overview.ANIMATION_TIME;
  if (shouldShift) controls._shiftState(Meta.MotionDirection.UP);
  else Main.overview.toggle();
}

export class LauncherKeys {
  // screen: the LauncherScreen; handlers ask screen.takesSuper() each time
  constructor(screen) {
    this._screen = screen;
    this._controls = null;
    this._keybindings = null;
  }

  get installed() {
    return !!this._controls;
  }

  install() {
    if (this._controls) return true;
    const controls = controlsOf();
    if (!controls) {
      console.warn('d2da: launcher screen: Overview controls not found, Super stays stock');
      return false;
    }
    this._controls = controls;
    this._takeOverlayKey(controls);
    this._takeAppsKeybinding(controls);
    controls.dash.showAppsButton.connectObject(
      'notify::checked',
      () => this._onShowApps(controls),
      this
    );
    return true;
  }

  restore() {
    const controls = this._controls;
    if (!controls) return;
    this._controls = null;
    global.display.disconnectObject(this);
    controls.dash.showAppsButton.disconnectObject(this);
    Main.wm.removeKeybinding(APPS_KEYBINDING);
    this._bindAppsKeybinding(() => controls._toggleAppsPage());
    global.display.connectObject('overlay-key', () => stockOverlayKey(controls), controls);
  }

  _takeOverlayKey(controls) {
    global.display.disconnectObject(controls);
    global.display.connectObject(
      'overlay-key',
      () => {
        if (stickyKeysOn(controls)) return;
        if (this._screen.takesSuper()) this._screen.toggle();
        else stockOverlayKey(controls);
      },
      this
    );
  }

  _takeAppsKeybinding(controls) {
    Main.wm.removeKeybinding(APPS_KEYBINDING);
    this._bindAppsKeybinding(() => {
      if (this._screen.takesSuper()) this._screen.toggle();
      else controls._toggleAppsPage();
    });
  }

  _bindAppsKeybinding(handler) {
    this._keybindings ??= new Gio.Settings({ schema_id: KEYBINDINGS_SCHEMA });
    Main.wm.addKeybinding(
      APPS_KEYBINDING,
      this._keybindings,
      Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
      MODES,
      handler
    );
  }

  // the app grid was asked for inside the Overview (the Show Apps button, or
  // Overview.showApps() from some other code): the screen replaces it
  _onShowApps(controls) {
    if (!controls.dash.showAppsButton.checked || !this._screen.takesSuper()) return;
    if (!Main.overview.visible) return;
    controls.dash.showAppsButton.checked = false;
    Main.overview.hide();
    this._screen.open();
  }
}
