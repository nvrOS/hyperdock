'use strict';

// The message pill of the stack file operations: `Moved 3 items to Trash  [Undo]`
// a little above the dock, gone after a few seconds (it stays while the pointer is
// on it), red for an error, with a thin progress bar for an operation that runs
// long. One pill at a time: a new message replaces the old one. The position is
// decided by stackFileOpsRules.toastPlacement; this file only builds and animates
// the actors. It is styled inline because the extension's stylesheet is not
// touched by this feature.
//
// A modal dropdown holds the pointer grab, so the Undo button of a toast shown
// while one is open answers only after it closes; Ctrl+Z works anywhere.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { TOAST_NOTICE_MS, TOAST_UNDO_MS, toastPlacement } from './stackFileOpsRules.js';

const FADE_MS = 160;
const PROGRESS_WIDTH = 160;
const PILL_STYLE = (error) =>
  `background-color: ${error ? 'rgba(150, 40, 40, 0.96)' : 'rgba(32, 32, 34, 0.94)'};` +
  'color: white; border-radius: 22px; padding: 8px 10px 8px 18px; spacing: 14px;' +
  'box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);';
const BUTTON_STYLE = (hover) =>
  `background-color: rgba(255, 255, 255, ${hover ? 0.3 : 0.16}); color: white;` +
  'border-radius: 16px; padding: 4px 14px; font-weight: bold;';

export class StackToast {
  #extension;
  #actor = null;
  #timer = 0;
  // every pill not yet destroyed (a fading one is no longer #actor)
  #live = new Set();
  // an operation that finishes after the extension was disabled must not draw
  #destroyed = false;

  // `extension` supplies the docks (extension.docks) the pill stands above.
  constructor(extension) {
    this.#extension = extension;
  }

  // Shows `text`; `actionLabel` adds a button that runs `onAction`.
  show(text, { actionLabel = null, onAction = null, error = false, timeoutMs = null } = {}) {
    if (this.#destroyed || Main.sessionMode.isLocked) return;
    const row = this.#build(error);
    row.add_child(this.#label(text));
    if (actionLabel) row.add_child(this.#button(actionLabel, onAction));
    this.#present(row, timeoutMs ?? (actionLabel ? TOAST_UNDO_MS : TOAST_NOTICE_MS));
  }

  // A pill with a progress bar that stays until the handle is closed.
  progress(text) {
    if (this.#destroyed || Main.sessionMode.isLocked) return { setFraction() {}, close() {} };
    const row = this.#build(false);
    row.add_child(this.#label(text));
    const track = new St.Widget({
      style: `width: ${PROGRESS_WIDTH}px; height: 4px; border-radius: 2px; background-color: rgba(255, 255, 255, 0.25);`,
      y_align: Clutter.ActorAlign.CENTER,
    });
    const fill = new St.Widget({
      style: 'width: 0px; height: 4px; border-radius: 2px; background-color: white;',
    });
    track.add_child(fill);
    row.add_child(track);
    this.#present(row, 0);
    const actor = row;
    return {
      setFraction: (fraction) => {
        if (this.#actor !== actor) return;
        const clamped = Math.min(1, Math.max(0, fraction));
        fill.style = `width: ${Math.round(clamped * PROGRESS_WIDTH)}px; height: 4px; border-radius: 2px; background-color: white;`;
      },
      close: () => {
        if (this.#actor === actor) this.hide();
      },
    };
  }

  hide() {
    this.#stopTimer();
    const actor = this.#actor;
    this.#actor = null;
    if (!actor) return;
    actor.ease({
      opacity: 0,
      duration: FADE_MS,
      mode: Clutter.AnimationMode.EASE_OUT_QUAD,
      onComplete: () => this.#discard(actor),
    });
  }

  destroy() {
    this.#destroyed = true;
    this.#stopTimer();
    this.#actor = null;
    [...this.#live].forEach((actor) => this.#discard(actor));
  }

  // The pill, if one is showing (for probes).
  get actor() {
    return this.#actor;
  }

  #build(error) {
    return new St.BoxLayout({
      name: 'd2daStackToast',
      style: PILL_STYLE(error),
      reactive: true,
      track_hover: true,
      opacity: 0,
    });
  }

  #label(text) {
    return new St.Label({
      text,
      y_align: Clutter.ActorAlign.CENTER,
      style: 'color: white; font-size: 11pt;',
    });
  }

  #button(label, onAction) {
    const button = new St.Button({
      label,
      reactive: true,
      can_focus: false,
      track_hover: true,
      y_align: Clutter.ActorAlign.CENTER,
      style: BUTTON_STYLE(false),
    });
    button.connect('notify::hover', () => {
      button.style = BUTTON_STYLE(button.hover);
    });
    button.connect('clicked', () => {
      this.hide();
      Promise.resolve(onAction?.()).catch((e) => console.error('hyperdock: toast action', e));
    });
    return button;
  }

  #present(actor, timeoutMs) {
    this.#stopTimer();
    const previous = this.#actor;
    this.#actor = actor;
    this.#live.add(actor);
    if (previous) this.#discard(previous);
    Main.layoutManager.addTopChrome(actor);
    // the stack dropdown is added to the same group later; the pill stays on top
    // of it but below the screen shield, so it never covers the lock screen
    Main.uiGroup.set_child_above_sibling(actor, null);
    const shield = Main.layoutManager.screenShieldGroup;
    if (shield && shield.get_parent() === Main.uiGroup) {
      Main.uiGroup.set_child_below_sibling(actor, shield);
    }
    this.#place(actor);
    actor.ease({ opacity: 255, duration: FADE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
    if (timeoutMs > 0) {
      actor.connect('notify::hover', () => {
        if (this.#actor !== actor) return;
        if (actor.hover) this.#stopTimer();
        else this.#startTimer(TOAST_NOTICE_MS);
      });
      this.#startTimer(timeoutMs);
    }
  }

  #place(actor) {
    const { monitor, dock, location } = this.#anchor();
    const [, , width, height] = actor.get_preferred_size();
    const { x, y } = toastPlacement({ monitor, dock, location, size: { width, height } });
    actor.set_position(x, y);
  }

  // The first dock's monitor, dash rectangle and edge; the primary monitor with
  // no dock when there is none.
  #anchor() {
    const dock = this.#extension?.docks?.[0];
    const monitor = dock?._monitor ?? Main.layoutManager.primaryMonitor;
    let rect = null;
    if (dock?.dash) {
      const [x, y] = dock.dash.get_transformed_position();
      const [width, height] = dock.dash.get_transformed_size();
      rect = { x, y, width, height };
    }
    return {
      monitor: { x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height },
      dock: rect,
      location: dock?._position ?? 'bottom',
    };
  }

  #startTimer(ms) {
    this.#stopTimer();
    this.#timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      this.#timer = 0;
      this.hide();
      return GLib.SOURCE_REMOVE;
    });
  }

  #stopTimer() {
    if (this.#timer !== 0) GLib.source_remove(this.#timer);
    this.#timer = 0;
  }

  #discard(actor) {
    if (!this.#live.delete(actor)) return;
    actor.remove_all_transitions();
    Main.layoutManager.removeChrome(actor);
    actor.destroy();
  }
}
