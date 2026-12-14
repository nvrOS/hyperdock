'use strict';

// Lets the Shell's Dash (which is the dock's list of apps) take a launcher
// screen tile as a dragged app: Dash decides in the static
// Dash.getAppFromSource() and, in GNOME 50, accepts only an app grid's own
// AppIcon, so a tile of ours would show "no drop" over the dock. While the
// extension is on, the function also answers for our tiles; the pin, the
// placeholder and the reordering are then the Dash's own.
//
// Another extension may wrap the same function after us: our wrapper keeps its
// own copy of what it wrapped (so it still works when it stays in the chain) and
// restore() puts the old function back only when ours is still the installed one.

import * as Dash from 'resource:///org/gnome/shell/ui/dash.js';
import { LauncherTile } from './launcherTile.js';

let installed = null;

export function allowTilePinning() {
  const dash = Dash.Dash;
  if (installed || typeof dash?.getAppFromSource !== 'function') return;
  const previous = dash.getAppFromSource;
  const wrapper = (source) =>
    source instanceof LauncherTile ? source.app : previous.call(dash, source);
  installed = { wrapper, previous };
  dash.getAppFromSource = wrapper;
}

export function restorePinning() {
  if (!installed) return;
  const { wrapper, previous } = installed;
  installed = null;
  // someone wrapped us: their wrapper calls ours, which keeps working and now
  // only passes through
  if (Dash.Dash.getAppFromSource === wrapper) Dash.Dash.getAppFromSource = previous;
}
