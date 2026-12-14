// Drag out of a stack dropdown (design section 5): hands the user's pressed
// button to a helper client that starts a real Wayland drag.
//
// Why this shape: only a Wayland client can start a drag other apps receive,
// mutter accepts it only for the press serial of the client's own surface, and
// under any modal grab (the dropdown's) no client gets pointer events. So the
// dropdown closes, the helper (apps/drag-out.js, spawned and warmed at enable)
// maps a transparent window under the pointer, and a virtual pointer presses a
// spare button while the user still holds button 1. That press is a legitimate
// serial; the drag then follows the user's real button. Re-pressing button 1
// itself does not work: mutter's seat drops a repeated press of a held button.
//
// The dropdown gives the gesture's result to `start({uris, close})`; `close`
// closes that dropdown and releases its grabs. Everything the user sees on
// failure is one notification; nothing is injected when the button is already
// up.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { encodeDrag, parseEvent } from './dragOutProtocol.js';
import { HelperProcess } from './helperProcess.js';

const HELPER = 'apps/drag-out.js';
// 160 px or larger: a smaller window failed the first handoff of a cold helper
const WINDOW_PX = 160;
// tried in turn; button 1 is the user's and 4-7 are scroll
const SPARE_BUTTONS = [9, 8];
// mutter re-picks the pointer focus when the window maps: 17-19 ms warm, 300 ms
// for the very first map of a cold helper
const ENTER_TIMEOUT_MS = 800;
// popModal to the drag's first Meta.Dnd event is about 21 ms on a quiet machine
const DRAG_START_TIMEOUT_MS = 250;
const WARM_TIMEOUT_MS = 3000;
// a drag the helper began that mutter has not run yet: a loaded machine
const LATE_START_TIMEOUT_MS = 1500;
// the release of the spare button follows the drag's end by this long, as the
// runs that proved the handoff did
const RELEASE_DELAY_MS = 100;
// a drag whose end signals both got lost is ended once its button is up
const WATCH_MS = 500;

const MSG_FAILED = 'Could not start the drag';
const MSG_UNAVAILABLE = 'Drag out is unavailable';

const buttonHeld = () =>
  (global.get_pointer()[2] & Clutter.ModifierType.BUTTON1_MASK) !== 0;

export class StackDragOut {
  constructor(extension) {
    this._helper = new HelperProcess(extension, HELPER, {
      name: 'drag-out',
      parse: parseEvent,
      onEvent: (event) => this._onHelperEvent(event),
      onExit: () => this._onHelperExit(),
    });
    this._ready = false; // the helper reads commands and is warmed up
    this._window = null;
    this._rect = [0, 0, WINDOW_PX, WINDOW_PX];
    this._layer = null;
    this._device = null;
    this._waiters = [];
    this._gen = 0; // counts helper exits: work started before one is void
    this._prepared = false;
    this._begun = false; // the helper called Gdk.Drag.begin for this attempt
    this._busy = false; // a handoff or a drag is in flight
    this._pressed = null; // the spare button currently down
    this._dragging = false;
    this._endId = 0;
    this._watchId = 0;
  }

  enable() {
    global.display.connectObject(
      'window-created',
      (_d, window) => this._onWindowCreated(window),
      this
    );
    global.backend.get_dnd().connectObject(
      'dnd-enter',
      () => this._deliver({ type: 'dndEnter' }),
      'dnd-leave',
      () => {
        this._deliver({ type: 'dndLeave' });
        this._onDragEnd();
      },
      this
    );
    this._layer = new Clutter.Actor({
      name: 'd2daDragOutLayer',
      visible: false,
    });
    this._layer.add_constraint(
      new Clutter.BindConstraint({
        source: global.stage,
        coordinate: Clutter.BindCoordinate.ALL,
      })
    );
    // a window actor must not die with its parent while mutter still manages
    // the window: give it back to the window group first
    this._layer.connect('destroy', (layer) => {
      layer.get_children().forEach((actor) => {
        layer.remove_child(actor);
        global.window_group.add_child(actor);
      });
    });
    Main.layoutManager.uiGroup.add_child(this._layer);
  }

  // Spawns the helper; called when a stack dropdown opens, so that nothing
  // runs for a user who never opens one. Harmless to call again.
  prepare() {
    if (this._prepared) return;
    this._prepared = true;
    this._helper.start();
  }

  disable() {
    global.display.disconnectObject(this);
    global.backend.get_dnd().disconnectObject(this);
    this._finish();
    this._helper.stop();
    this._prepared = false;
    this._onHelperExit();
    this._layer?.destroy();
    this._layer = null;
    this._device = null;
  }

  //---------------------
  // the handoff
  //---------------------

  // Called by the dropdown's drag gesture: `uris` are the dragged items,
  // `close()` closes the dropdown.
  async start({ uris, close }) {
    const line = encodeDrag(uris);
    if (this._busy || !line || !buttonHeld()) return;
    if (!this._ready) {
      this.prepare();
      this._notify(MSG_UNAVAILABLE);
      return;
    }
    this._busy = true;
    const gen = this._gen;
    try {
      close();
      const started = await this._handoff(line, gen);
      if (gen !== this._gen) return;
      if (!started) this._notify(MSG_FAILED);
    } catch (e) {
      console.error('d2da: drag out', e);
      if (gen !== this._gen) return;
      this._notify(MSG_FAILED);
    }
    if (!this._dragging) this._finish();
  }

  // true once mutter runs the drag; false when it did not start (the caller
  // says so), and true when the button went up first and nothing was injected.
  // `gen` is the helper generation the handoff began with: a handoff whose
  // helper went away stops without touching anything.
  async _handoff(line, gen) {
    Main.layoutManager.uiGroup.set_child_above_sibling(this._layer, null);
    this._layer.show();
    for (const button of SPARE_BUTTONS) {
      const [x, y] = global.get_pointer();
      this._rect = [x - WINDOW_PX / 2, y - WINDOW_PX / 2, WINDOW_PX, WINDOW_PX];
      this._begun = false;
      this._send(line);
      this._send('show');
      const entered = await this._when('enter', ENTER_TIMEOUT_MS);
      if (gen !== this._gen) return false;
      if (!entered) {
        console.warn('d2da: drag out: the helper window never got the pointer');
        return false;
      }
      // the user let go while the window mapped: nothing to hand over
      if (!buttonHeld()) return true;
      // a spare button pressed outside the window would reach the app below
      // (buttons 8 and 9 are Back and Forward in most of them)
      if (!this._pointerInRect()) {
        console.warn('d2da: drag out: the pointer left the helper window');
        return false;
      }
      this._press(button);
      let event = await this._when(
        ['dndEnter', 'dragFailed'],
        DRAG_START_TIMEOUT_MS
      );
      // the helper began the drag but mutter is slow to run it: wait on, a
      // retry would tear down a drag that is about to start
      if (!event && this._begun && gen === this._gen) {
        event = await this._when(
          ['dndEnter', 'dragFailed', 'dragEnd'],
          LATE_START_TIMEOUT_MS
        );
      }
      if (gen !== this._gen) return false;
      if (event?.type === 'dndEnter') {
        this._dragging = true;
        this._watch();
        return true;
      }
      console.warn(
        `d2da: drag out: button ${button} did not start the drag` +
          (event?.message ? `: ${event.message}` : '')
      );
      this._release();
      // the next attempt gets a new window: the helper throws this one away
      this._send('hide');
      await this._when('hidden', ENTER_TIMEOUT_MS);
      if (gen !== this._gen) return false;
    }
    return false;
  }

  _pointerInRect() {
    const [x, y] = global.get_pointer();
    const [rx, ry, w, h] = this._rect;
    return x >= rx && y >= ry && x < rx + w && y < ry + h;
  }

  _press(button) {
    this._device ??= global.stage.context
      .get_backend()
      .get_default_seat()
      .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    this._pressed = button;
    this._device.notify_button(
      GLib.get_monotonic_time(),
      button,
      Clutter.ButtonState.PRESSED
    );
  }

  // an unreleased spare button would keep mutter's count for it at one and
  // swallow later real presses of it
  _release() {
    if (this._pressed === null) return;
    this._device.notify_button(
      GLib.get_monotonic_time(),
      this._pressed,
      Clutter.ButtonState.RELEASED
    );
    this._pressed = null;
  }

  // helper dragEnd and Meta.Dnd leave both end a drag; the first wins
  _onDragEnd() {
    if (!this._dragging || this._endId) return;
    this._unwatch();
    this._endId = GLib.timeout_add(
      GLib.PRIORITY_DEFAULT,
      RELEASE_DELAY_MS,
      () => {
        this._endId = 0;
        this._dragging = false;
        this._finish();
        return GLib.SOURCE_REMOVE;
      }
    );
  }

  _finish() {
    this._release();
    this._unwatch();
    if (this._endId) {
      GLib.source_remove(this._endId);
      this._endId = 0;
    }
    this._dragging = false;
    this._send('hide');
    this._layer?.hide();
    this._busy = false;
  }

  _watch() {
    let up = 0;
    this._watchId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, WATCH_MS, () => {
      up = buttonHeld() ? 0 : up + 1;
      if (up < 2) return GLib.SOURCE_CONTINUE;
      this._watchId = 0;
      this._onDragEnd();
      return GLib.SOURCE_REMOVE;
    });
  }

  _unwatch() {
    if (!this._watchId) return;
    GLib.source_remove(this._watchId);
    this._watchId = 0;
  }

  _notify(text) {
    Main.notify('Hyperdock', text);
  }

  //---------------------
  // events from the helper
  //---------------------

  // a promise of the first event of one of `types`, or null after `ms`
  _when(types, ms) {
    const wanted = [].concat(types);
    return new Promise((resolve) => {
      const waiter = {
        wanted,
        resolve,
        timer: GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
          this._waiters = this._waiters.filter((w) => w !== waiter);
          resolve(null);
          return GLib.SOURCE_REMOVE;
        }),
      };
      this._waiters.push(waiter);
    });
  }

  _deliver(event) {
    const hit = this._waiters.filter((w) => w.wanted.includes(event.type));
    this._waiters = this._waiters.filter((w) => !hit.includes(w));
    hit.forEach((w) => {
      GLib.source_remove(w.timer);
      w.resolve(event);
    });
  }

  _onHelperEvent(event) {
    if (event.type === 'ready') this._warm();
    else if (event.type === 'dragEnd') this._onDragEnd();
    else if (event.type === 'dragBegin') this._begun = true;
    this._deliver(event);
  }

  // The first drag after the helper starts failed reproducibly when the helper
  // had never mapped a window: one show and hide beforehand removes that. The
  // dropdown that asks for the helper holds the grab, so no click reaches the
  // window while it is mapped here.
  async _warm() {
    const gen = this._gen;
    const monitor = Main.layoutManager.primaryMonitor;
    this._rect = [
      monitor.x + (monitor.width - WINDOW_PX) / 2,
      monitor.y + (monitor.height - WINDOW_PX) / 2,
      WINDOW_PX,
      WINDOW_PX,
    ];
    this._layer?.show();
    this._send('show');
    if (!(await this._when('mapped', WARM_TIMEOUT_MS)) && gen === this._gen) {
      console.warn('d2da: drag out: the helper window did not map to warm up');
    }
    if (gen !== this._gen) return;
    this._send('hide');
    await this._when('hidden', WARM_TIMEOUT_MS);
    if (gen !== this._gen) return;
    this._layer?.hide();
    this._ready = true;
  }

  _onHelperExit() {
    this._ready = false;
    this._gen++;
    this._flushWaiters();
    this._window?.disconnectObject(this);
    this._window = null;
    this._finish();
  }

  // a handoff or warm-up waiting for the helper that just went must not be
  // moved on by the next one's events
  _flushWaiters() {
    const waiters = this._waiters;
    this._waiters = [];
    waiters.forEach((w) => {
      GLib.source_remove(w.timer);
      w.resolve(null);
    });
  }

  _send(line) {
    this._helper.send(line);
  }

  //---------------------
  // the helper's window
  //---------------------

  _onWindowCreated(window) {
    if (!this._helper.ownsWindow(window)) return;
    window.set_type(Meta.WindowType.DOCK);
    window.hide_from_window_list();
    window.stick();
    this._window = window;
    // a size set before the first map sticks, the position does not: mutter
    // places a new window when it is shown, so move it again then
    const place = () => {
      window.move_resize_frame(false, ...this._rect.map(Math.round));
      const actor = window.get_compositor_private();
      const parent = actor?.get_parent();
      if (this._layer && parent && parent !== this._layer) {
        parent.remove_child(actor);
        this._layer.add_child(actor);
      }
    };
    window.connectObject(
      'shown',
      place,
      'unmanaged',
      () => {
        window.disconnectObject(this);
        if (this._window === window) this._window = null;
      },
      this
    );
    place();
  }
}
