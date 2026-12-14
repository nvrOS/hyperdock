// File drops onto the dock (setting file-drops): a file dragged from Files or
// any other client onto the Trash moves it to the trash, onto an app opens it
// with that app, onto a folder stack or a mounted volume moves or copies it
// there, as in the macOS Dock.
//
// On Wayland a client drag delivers its drop and data only to a Wayland
// surface; Shell actors get hover positions but never the drop. So a helper
// client (apps/file-drops.js) maps a transparent window over each dock while
// a drag is in progress. Its window actor is moved into a layer above the
// docks, so Mutter picks its surface as the drop target wherever the dock
// is; it paints nothing, so the dock looks unchanged. Meta.Dnd positions drive
// the usual magnification, and the item under the pointer that takes what the
// drag offers also gets a ring and a label naming the action
// (dropFeedback.js); one that refuses gets the refuse cursor from the helper.
// Outside drags the helper has no window mapped, so it can never
// steal a click or block direct scanout; the layer is hidden then as well,
// so a window the helper maps late or unmaps slowly stays out of input.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { classifyPayload, dropActionFor } from './dropClassify.js';
import { ACTIONS } from './dropActions.js';
import { DropFeedback } from './dropFeedback.js';
import { inspectFile, inspectUris } from './dropFiles.js';
import { BROWSER_MARKERS, offerAction, offerKinds } from './dropOffer.js';
import { actionLabel, planTransfer } from './stackTransfer.js';
import { baseMime } from './webLinks.js';
import { dropSlot } from './dropSlot.js';

const HELPER = 'apps/file-drops.js';
// the dock reacts this far around its strut (dock.js _isWithinDash)
const HOVER_MARGIN = 20;
// a helper that dies within this time of its start counts as a crash
const CRASH_WINDOW_US = 30 * GLib.USEC_PER_SEC;
const MAX_CRASHES = 5;
const RESTART_BASE_MS = 1000;
// how often the label of a hovered target follows the modifier keys
const FEEDBACK_MS = 100;
// a drag held over a stack this long opens the stack's dropdown
const SPRING_MS = 600;
// the dropdown's open animation (stackPanel OPEN_MS) plus a margin
const SPRING_SETTLE_MS = 300;
// Every drag end must take the drop window away, even when Meta.Dnd's leave
// never comes. A pointer drag ends with the release of its button: once the
// button is seen up on two ticks, Mutter has long delivered the drop. A
// touch drag holds no button and may rest on its target before the drop,
// so only Meta.Dnd's leave or its drop ends it.
const WATCH_MS = 250;
const BUTTONS =
  Clutter.ModifierType.BUTTON1_MASK |
  Clutter.ModifierType.BUTTON2_MASK |
  Clutter.ModifierType.BUTTON3_MASK |
  Clutter.ModifierType.BUTTON4_MASK |
  Clutter.ModifierType.BUTTON5_MASK;
const SHIFT = Clutter.ModifierType.SHIFT_MASK;
const CONTROL = Clutter.ModifierType.CONTROL_MASK;
const ALT = Clutter.ModifierType.MOD1_MASK;
const MARKER_THICKNESS = 3;
const MARKER_EDGE_GAP = 4;

// classifyPayload kinds under the names dropActionFor knows them by
const PAYLOAD_KINDS = {
  url: 'url',
  'text-url': 'text-url',
  text: 'text',
  image: 'image-data',
  none: 'none',
};

// The payloads of a drop as classifyPayload takes them. The helper reads the
// text and image formats only for a drop that is not a plain list of files, so
// the browser markers it did not read are added empty: they still say that a
// web page, which controls every payload, made the drag.
function payloadsOf({ uris, formats, payloads }) {
  const out = {};
  const marked = (formats ?? []).some((mime) => BROWSER_MARKERS.includes(baseMime(mime)));
  // A page controls every payload: file URIs next to a browser marker are
  // never a list of files to act on (classifyPayload lists them first).
  if (uris.length > 0 && !(marked && uris.every((uri) => /^file:\/\//i.test(uri)))) {
    out['text/uri-list'] = uris.join('\r\n');
  }
  Object.entries(payloads ?? {}).forEach(([mime, base64]) => {
    out[mime] = GLib.base64_decode(base64);
  });
  (formats ?? []).forEach((mime) => {
    if (BROWSER_MARKERS.includes(baseMime(mime))) out[mime] ??= '';
  });
  return out;
}

// the middle half of an item that takes the drag is "onto" it, the rest of it
// and the gaps are between items (STACK_INTERACTIONS.md 6.4)
const ONTO_SHARE = 0.5;
// the pointer is already known to be over the dock's drop rectangle, so the
// empty ends of the dock count as between items, however far they reach
const ANYWHERE = 1e6;

const isImplemented = (action) => Object.hasOwn(ACTIONS, action);
const sameSpot = (a, b) =>
  a?.kind === b?.kind &&
  a?.item === b?.item &&
  a?.index === b?.index &&
  a?.marker?.x === b?.marker?.x &&
  a?.marker?.y === b?.marker?.y;

// The line that marks a gap between items: centred in the gap (a little
// outside the first or last item at the ends), as long as the dock is thick.
function markerRect(slots, index, vertical) {
  const start = (s) => (vertical ? s.y : s.x);
  const end = (s) => (vertical ? s.y + s.h : s.x + s.w);
  const before = slots[index - 1];
  const after = slots[index];
  let at;
  if (before && after) at = (end(before) + start(after)) / 2;
  else if (before) at = end(before) + MARKER_EDGE_GAP;
  else at = start(after) - MARKER_EDGE_GAP;
  const crossStart = Math.min(...slots.map((s) => (vertical ? s.x : s.y)));
  const crossEnd = Math.max(...slots.map((s) => (vertical ? s.x + s.w : s.y + s.h)));
  const long = Math.round(crossEnd - crossStart);
  const cross = Math.round(crossStart);
  const near = Math.round(at - MARKER_THICKNESS / 2);
  return vertical
    ? { x: cross, y: near, w: long, h: MARKER_THICKNESS }
    : { x: near, y: cross, w: MARKER_THICKNESS, h: long };
}

function spawnClient(argv) {
  const launcher = new Gio.SubprocessLauncher({
    flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE,
  });
  const client = Meta.WaylandClient.new_subprocess(
    global.context,
    launcher,
    argv
  );
  return [client, client.get_subprocess()];
}

function makeDockWindow(window) {
  window.set_type(Meta.WindowType.DOCK);
  window.hide_from_window_list();
  window.stick();
}

export class FileDrops {
  constructor(extension) {
    this.extension = extension;
    this._client = null;
    this._proc = null;
    this._stdin = null;
    this._cancellable = null;
    this._crashes = 0;
    this._restartId = 0;
    this._windows = [];
    this._targets = []; // [{dock, rect}] for the current drag
    this._activeDock = null;
    this._target = null;
    this._spot = null; // the place on the dock under the pointer
    this._pointer = null; // where Meta.Dnd saw it last
    this._drag = 0; // id of the current or last drag, echoed by the helper
    this._dragTargets = new Map(); // drag id -> { target it ended on, modifiers then }
    // drag ids whose drop the helper took and is still reading
    this._acceptedDrags = new Set();
    this._dropDelivered = false;
    this._layer = null;
    this._ready = false; // the helper reads commands
    this._dragActive = false; // drop windows are up for drag this._drag
    this._pointerDrag = false; // its button was held when it began
    this._watchId = 0;
    this._offer = null; // what the drag in flight offers (dropOffer.js)
    this._fsIds = new Map(); // folder uri -> its file system id, for the drag in flight
    this._feedback = null;
    this._feedbackId = 0;
    // spring loading: the stack armed or open, its dropdown, the dropdown's rectangle
    this._springArmed = null;
    this._springItem = null;
    this._springDock = null;
    this._springPanel = null;
    this._springRect = null;
    this._springId = 0;
  }

  enable() {
    const dnd = global.backend.get_dnd();
    dnd.connectObject(
      'dnd-enter',
      () => this._onDragBegin(),
      'dnd-position-change',
      (_dnd, x, y) => this._onDragMotion(x, y),
      'dnd-leave',
      () => this._onDragEnd(),
      this
    );
    // the same end as dnd-leave in current Shells; whichever comes first
    Main.xdndHandler.connectObject('drag-end', () => this._onDragEnd(), this);
    global.display.connectObject(
      'window-created',
      (_d, w) => this._onWindowCreated(w),
      this
    );
    // the dock re-creates reactive icon actors while it magnifies, so the
    // drop surface goes above the docks rather than the docks stepping aside
    this._layer = new Clutter.Actor({
      name: 'd2daFileDropLayer',
      visible: false,
    });
    this._layer.add_constraint(
      new Clutter.BindConstraint({
        source: global.stage,
        coordinate: Clutter.BindCoordinate.ALL,
      })
    );
    // A window actor must not die with the layer while Mutter still manages
    // its window (Mutter keeps using the freed actor and the shell crashes).
    // The layer goes on disable, while the helper exits asynchronously, and
    // with uiGroup at shutdown, which the Shell tears down without disabling
    // extensions. Destroy handlers run before the children are destroyed.
    this._layer.connect('destroy', (layer) => {
      // nor may a drag the Shell exits in end on it later
      this._unwatchDrag();
      this._dragActive = false;
      layer.get_children().forEach((actor) => {
        layer.remove_child(actor);
        global.window_group.add_child(actor);
      });
    });
    Main.layoutManager.uiGroup.add_child(this._layer);
    this._feedback = new DropFeedback(this._layer);
    this._spawn();
  }

  disable() {
    global.backend.get_dnd().disconnectObject(this);
    Main.xdndHandler.disconnectObject(this);
    global.display.disconnectObject(this);
    if (this._restartId) {
      GLib.source_remove(this._restartId);
      this._restartId = 0;
    }
    this._onDragEnd();
    this._kill();
    this._stopFeedbackTimer();
    this._feedback?.destroy();
    this._feedback = null;
    this._layer?.destroy();
    this._layer = null;
    this._dragTargets.clear();
    this._dropDelivered = false;
  }

  //---------------------
  // helper process
  //---------------------

  _spawn() {
    const path = `${this.extension.path}/${HELPER}`;
    const gjs = GLib.find_program_in_path('gjs') ?? '/usr/bin/gjs';
    let client, proc;
    try {
      [client, proc] = spawnClient([gjs, '-m', path]);
    } catch (e) {
      console.error('d2da: file-drops helper', e);
      return;
    }
    this._client = client;
    this._proc = proc;
    this._startedAt = GLib.get_monotonic_time();
    this._stdin = proc.get_stdin_pipe();
    this._cancellable = new Gio.Cancellable();
    this._readLines(
      new Gio.DataInputStream({ base_stream: proc.get_stdout_pipe() }),
      this._cancellable
    );
    proc.wait_async(this._cancellable, (p, res) => {
      try {
        p.wait_finish(res);
      } catch {
        return; // cancelled: disabled or killed on purpose
      }
      if (this._proc !== p) return;
      this._onHelperExit();
    });
  }

  _kill() {
    this._cancellable?.cancel();
    this._cancellable = null;
    // EOF on stdin ends the helper; SIGTERM covers a wedged one
    try {
      this._stdin?.close(null);
    } catch {
      // already closed
    }
    this._proc?.send_signal(15);
    this._stdin = null;
    this._proc = null;
    this._client = null;
    this._ready = false;
    this._windows.forEach((w) => w.disconnectObject(this));
    this._windows = [];
    this._targets = [];
    // a helper that is gone reports none of the drops it was reading
    this._acceptedDrags.clear();
  }

  _onHelperExit() {
    const quick =
      GLib.get_monotonic_time() - this._startedAt < CRASH_WINDOW_US;
    this._crashes = quick ? this._crashes + 1 : 1;
    this._kill();
    this._onDragEnd();
    if (this._crashes > MAX_CRASHES) {
      console.error('d2da: file-drops helper keeps exiting; giving up');
      return;
    }
    const delay = RESTART_BASE_MS * 2 ** (this._crashes - 1);
    console.warn(`d2da: file-drops helper exited; restarting in ${delay} ms`);
    this._restartId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
      this._restartId = 0;
      this._spawn();
      return GLib.SOURCE_REMOVE;
    });
  }

  _send(line) {
    if (!this._stdin) return;
    try {
      this._stdin.write_all(new TextEncoder().encode(`${line}\n`), null);
    } catch (e) {
      console.error('d2da: file-drops helper write', e);
    }
  }

  _readLines(stream, cancellable) {
    stream.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (s, res) => {
      let line;
      try {
        [line] = s.read_line_finish_utf8(res);
      } catch {
        return; // cancelled
      }
      if (line === null) return; // helper exited; wait_async restarts it
      try {
        const msg = JSON.parse(line);
        if (msg.ready) this._onHelperReady();
        if (msg.accepted !== undefined) this._acceptedDrags.add(msg.accepted);
        if (msg.enter) this._onHelperEnter(msg.enter);
        if (msg.peek) {
          this._onHelperPeek(msg.peek).catch((e) => {
            console.error('d2da: file-drops peek', e);
          });
        }
        if (msg.drop) this._onDrop(msg.drop);
        if (msg.leave !== undefined) this._onHelperLeave(msg.leave);
      } catch (e) {
        console.error('d2da: file-drops helper message', e);
      }
      this._readLines(stream, cancellable);
    });
  }

  //---------------------
  // drag tracking
  //---------------------

  _dropRect(dock) {
    const [x, y] = dock.struts.get_transformed_position();
    const [w, h] = dock.struts.get_transformed_size();
    const [dx, dy] = dock.dash.get_transformed_position();
    const [dw, dh] = dock.dash.get_transformed_size();
    // the strut spans the monitor edge; keep to the icons plus one icon of
    // magnification spread on each end so drops beside the dock still reach
    // the windows there
    const vertical = dock.isVertical();
    const spread = vertical ? dw : dh;
    let r = vertical
      ? [x, dy - spread, w, dh + 2 * spread]
      : [dx - spread, y, dw + 2 * spread, h];
    r = [
      r[0] - HOVER_MARGIN,
      r[1] - HOVER_MARGIN,
      r[2] + 2 * HOVER_MARGIN,
      r[3] + 2 * HOVER_MARGIN,
    ];
    const m = dock.getMonitor();
    const x0 = Math.max(r[0], m.x);
    const y0 = Math.max(r[1], m.y);
    const x1 = Math.min(r[0] + r[2], m.x + m.width);
    const y1 = Math.min(r[1] + r[3], m.y + m.height);
    return [x0, y0, x1 - x0, y1 - y0].map(Math.round);
  }

  _onDragBegin() {
    // a drag that began without the last one's leave
    this._onDragEnd();
    if (!this._proc) return;
    this._drag++;
    this._dropDelivered = false;
    this._target = null;
    this._spot = null;
    this._offer = null;
    this._fsIds.clear();
    this._activeDock = null;
    this._targets = (this.extension.docks ?? [])
      .filter((d) => d.visible && d.dash && !d.getMonitor()?.inFullscreen)
      .map((dock) => ({ dock, rect: this._dropRect(dock), window: null }));
    if (!this._targets.length) return;
    this._dragActive = true;
    this._pointerDrag = this._buttonHeld();
    this._watchDrag();
    // above whatever chrome was added since
    Main.layoutManager.uiGroup.set_child_above_sibling(this._layer, null);
    this._layer.show();
    // a helper still starting up gets them once it reports ready, and none
    // if the drag is over by then
    if (this._ready) this._showDropWindows();
  }

  _showDropWindows() {
    this._send(`target ${this._target ? 1 : 0}`);
    this._send(`show ${this._targets.length} ${this._drag}`);
  }

  _onHelperReady() {
    this._ready = true;
    if (this._dragActive) this._showDropWindows();
  }

  _onWindowCreated(window) {
    if (!this._client?.owns_window(window)) return;
    makeDockWindow(window);
    this._windows.push(window);
    const t = this._targets.find((t) => !t.window);
    if (t) t.window = window;
    // a size set before the first map sticks, the position does not: Mutter
    // places a new window when it is shown, so move it again then. Mutter
    // restacks window actors within whatever parent they have, so in the
    // layer the actor stays above the docks.
    const place = () => {
      const target = this._targets.find((t) => t.window === window);
      if (target) window.move_resize_frame(false, ...target.rect);
      const actor = window.get_compositor_private();
      const parent = actor?.get_parent();
      if (parent && parent !== this._layer) {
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
        this._windows = this._windows.filter((w) => w !== window);
        this._targets.forEach((t) => {
          if (t.window === window) t.window = null;
        });
      },
      this
    );
    place();
  }

  // Meta.Dnd emits a position per pointer motion: this does what the dock's
  // own motion handler does (keep the animator running), reads the item the
  // animator found under the pointer, and only builds a target and messages
  // the helper when that item changes.
  _onDragMotion(x, y) {
    if (!this._dragActive) return;
    let dock = null;
    for (let i = 0; i < this._targets.length; i++) {
      if (!this._targets[i].dock) continue; // the dropdown's window is no dock
      const r = this._targets[i].rect;
      if (x >= r[0] && y >= r[1] && x < r[0] + r[2] && y < r[1] + r[3]) {
        dock = this._targets[i].dock;
        break;
      }
    }
    if (this._activeDock && this._activeDock !== dock) {
      this._leaveDock(this._activeDock);
    }
    this._activeDock = dock;
    if (dock) {
      // no pointer events reach the autohide dwell during a drag; reveal
      // the dock like the Dock does for a drag to the screen edge
      dock.autohider?.holdForDrag(this, true);
      dock._beginAnimation();
    }
    this._pointer = [x, y];
    this._updateTarget();
  }

  _leaveDock(dock) {
    dock._debounceEndAnimation();
    dock.autohider?.holdForDrag(this, false);
  }

  // the drag left a drop window: off the dock it goes on, but a pointer drag
  // whose button is up was cancelled or ended over the dock
  _onHelperLeave(drag) {
    if (drag === this._drag && this._pointerDrag && !this._buttonHeld()) {
      this._onDragEnd();
    }
  }

  // The mimetypes a drag offers are known once it entered a drop window.
  _onHelperEnter({ drag, formats, fileList }) {
    if (drag !== this._drag || !this._dragActive) return;
    this._offer = { drag, mimes: formats, fileList, uris: null, fileKinds: null, infos: [] };
    this._rejudge();
  }

  // A text/uri-list read ahead (Wayland allows it): the files themselves are
  // looked at, so a stack refuses a link and the Trash refuses what is no
  // file before anything is dropped.
  async _onHelperPeek({ drag, uris }) {
    const offer = this._offer;
    if (!offer || offer.drag !== drag) return;
    offer.uris = uris;
    this._rejudge();
    if (!uris.every((uri) => uri.startsWith('file:'))) return;
    const infos = await inspectUris(uris);
    if (this._offer !== offer) return;
    offer.infos = infos;
    offer.fileKinds = infos.map((info) => info.kind);
    this._rejudge();
  }

  _onDragEnd() {
    if (!this._dragActive) return;
    this._dragActive = false;
    this._unwatchDrag();
    // input goes back to the dock now, however late the helper unmaps
    this._layer.hide();
    // the drop data usually arrives later from the helper, possibly after
    // the next drag began; keep what this drag landed on under its id,
    // unless _onDrop already took this drag's drop
    this._updateTarget();
    if (!this._dropDelivered && this._target) {
      // the modifiers are the user's at the drop, not at the end of the data read
      this._dragTargets.set(this._drag, { target: this._target, mods: this._modifiers() });
    }
    // a drag whose drop never came (cancelled, refused) must not pile up;
    // one the helper accepted is kept until its drop line, however late
    for (const id of this._dragTargets.keys()) {
      if (id < this._drag - 4 && !this._acceptedDrags.has(id)) {
        this._dragTargets.delete(id);
      }
    }
    this._closeSpring();
    this._send('hide');
    if (this._activeDock) this._leaveDock(this._activeDock);
    this._activeDock = null;
    this._targets = [];
    this._target = null;
    this._spot = null;
    this._offer = null;
    this._feedback.clear();
  }

  _buttonHeld() {
    const [, , mods] = global.get_pointer();
    return (mods & BUTTONS) !== 0;
  }

  // A timer, and only while a pointer drag is live. Not a Clutter event
  // filter for the release: a Shell that exits mid-drag runs it during its
  // teardown, which aborted the Shell in testing.
  _watchDrag() {
    this._unwatchDrag();
    if (!this._pointerDrag) return;
    let upTicks = 0;
    this._watchId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, WATCH_MS, () => {
      upTicks = this._buttonHeld() ? 0 : upTicks + 1;
      if (upTicks < 2) return GLib.SOURCE_CONTINUE;
      this._watchId = 0;
      this._onDragEnd();
      return GLib.SOURCE_REMOVE;
    });
  }

  _unwatchDrag() {
    if (this._watchId) GLib.source_remove(this._watchId);
    this._watchId = 0;
  }

  // what the drag offers, judged again after the helper reported more of it
  _rejudge() {
    this._spot = null;
    this._updateTarget();
  }

  _updateTarget() {
    const dock = this._activeDock ?? this._springDock;
    const spot = this._springSpot() ?? (this._activeDock ? this._spotOn(this._activeDock) : null);
    if (!sameSpot(spot, this._spot)) {
      this._spot = spot;
      const prev = this._target;
      this._target = spot ? this._targetAt(dock, spot) : null;
      if (this._target?.kind === 'stack') this._learnFileSystem(this._target);
      if (!!prev !== !!this._target) {
        this._send(`target ${this._target ? 1 : 0}`);
      }
    }
    this._showFeedback();
    this._updateSpring(this._target);
  }

  //---------------------
  // spring loading
  //---------------------

  // A folder stack the drag has hovered for SPRING_MS opens its folder with
  // no modal grab, so that a file can be dropped on its dropdown; the
  // dropdown stays while the pointer is on the stack or on it.
  _updateSpring(target) {
    const over = target?.kind === 'stack' ? target.item : null;
    if (this._springPanel) {
      if (over === this._springItem) return;
      // the dropdown has no drop window until it settled: the pointer is
      // on its way to it, not away from it
      if (!this._springRect) return;
      this._closeSpring();
    }
    if (over === this._springArmed) return;
    this._disarmSpring();
    if (over?._openSpring && this.extension.spring_loading) {
      this._springArmed = over;
      this._springId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SPRING_MS, () => {
        this._springId = 0;
        this._openSpring(over, target.dock);
        return GLib.SOURCE_REMOVE;
      });
    }
  }

  _openSpring(item, dock) {
    const panel = item._openSpring();
    if (!panel) return;
    this._springPanel = panel;
    this._springItem = item;
    this._springDock = dock;
    // the dropdown grows into place first; its drop window covers the final size
    this._springId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SPRING_SETTLE_MS, () => {
      this._springId = 0;
      this._coverSpring(panel);
      return GLib.SOURCE_REMOVE;
    });
  }

  // a drop window over the dropdown, above it: a drop reaches a client surface only
  _coverSpring(panel) {
    if (this._springPanel !== panel || panel._closed || !this._dragActive) return;
    const [x, y] = panel._popover.get_transformed_position();
    const [w, h] = panel._popover.get_transformed_size();
    this._springRect = [x, y, w, h].map(Math.round);
    this._targets.push({ dock: null, rect: this._springRect, window: null });
    Main.layoutManager.uiGroup.set_child_above_sibling(this._layer, null);
    this._showDropWindows();
  }

  // where the pointer is on the open dropdown: onto its stack's folder
  _springSpot() {
    const r = this._springRect;
    if (!r || !this._pointer) return null;
    const [x, y] = this._pointer;
    const inside = x >= r[0] && y >= r[1] && x < r[0] + r[2] && y < r[1] + r[3];
    return inside ? { kind: 'spring' } : null;
  }

  _disarmSpring() {
    if (this._springId) GLib.source_remove(this._springId);
    this._springId = 0;
    this._springArmed = null;
  }

  _closeSpring() {
    this._disarmSpring();
    const panel = this._springPanel;
    if (!panel) return;
    this._springPanel = null;
    this._springItem = null;
    this._springDock = null;
    this._springRect = null;
    panel.close();
    this._targets = this._targets.filter((t) => t.dock);
    if (this._dragActive) this._showDropWindows();
  }

  _kinds() {
    const offer = this._offer;
    return offer ? offerKinds(offer, offer.fileKinds) : ['file'];
  }

  // The dock's items as the pointer meets them: their drawn (magnified)
  // rectangles in dock order, and whether each takes what the drag offers.
  _slotsOf(dock) {
    const slots = (dock._icons ?? [])
      .filter((item) => item.visible && item._renderer?.visible)
      .map((item) => {
        const [x, y] = item._renderer.get_transformed_position();
        const [w, h] = item._renderer.get_transformed_size();
        return { item, x, y, w, h, accepts: this._acceptingTarget(dock, item) !== null };
      });
    const along = dock.isVertical() ? 'y' : 'x';
    return slots.sort((a, b) => a[along] - b[along]);
  }

  // Where the pointer is on the dock: onto an item that takes the drag, or
  // between items (also the dock's empty ends) with the items before the gap.
  _spotOn(dock) {
    if (!this._pointer) return null;
    const slots = this._slotsOf(dock);
    const [x, y] = this._pointer;
    // a drag with no between-items action (a plain file) takes the whole width
    // of an icon that accepts it, not only its middle
    const ontoShare =
      offerAction(this._kinds(), 'dock', isImplemented) === 'refuse' ? 1 : ONTO_SHARE;
    const hit = dropSlot(slots, x, y, dock.isVertical(), { ontoShare, margin: ANYWHERE });
    if (hit.kind === 'onto') return { kind: 'onto', item: slots[hit.index].item };
    if (hit.kind !== 'between') return null;
    return {
      kind: 'between',
      index: hit.index,
      before: slots.slice(0, hit.index).map((s) => s.item),
      marker: markerRect(slots, hit.index, dock.isVertical()),
    };
  }

  _targetAt(dock, spot) {
    if (spot.kind === 'spring') return this._acceptingTarget(dock, this._springItem);
    if (spot.kind === 'onto') return this._acceptingTarget(dock, spot.item);
    if (offerAction(this._kinds(), 'dock', isImplemented) === 'refuse') return null;
    return { kind: 'dock', dock, item: null, index: spot.index, before: spot.before, marker: spot.marker };
  }

  // the target an item is for what the drag offers, or null when it takes none
  _acceptingTarget(dock, item) {
    const target = this._targetFor(dock, item);
    if (!target) return null;
    if (offerAction(this._kinds(), target.kind, isImplemented) === 'refuse') return null;
    // a launcher with %f only cannot be handed a web link or a remote location
    const wantsUris = this._kinds().some((kind) => kind === 'url' || kind === 'remote');
    if (target.kind === 'app' && wantsUris && !target.info.supports_uris()) {
      return null;
    }
    return target;
  }

  // whether a drop moves or copies depends on the folder's file system
  _learnFileSystem(target) {
    const key = target.dir.get_uri();
    if (this._fsIds.has(key)) {
      target.destFsId = this._fsIds.get(key);
      return;
    }
    inspectFile(target.dir, { follow: true }).then((info) => {
      this._fsIds.set(key, info.fsId);
      target.destFsId = info.fsId;
      if (this._target === target) this._showFeedback();
    });
  }

  // the dock item as a place to drop: what it is, or null when it is none
  _targetFor(dock, item) {
    if (item === dock._trashIcon) return { item, dock, kind: 'trash' };
    if (item._folderStack) {
      // Recents lists apps, not a folder: nothing to drop files into
      const { path, title } = item._folderStack;
      return path
        ? { item, dock, kind: 'stack', dir: Gio.File.new_for_path(path), title }
        : null;
    }
    if (item._mountType) {
      const mount = this.extension.services?._mounts?.[item._mountId];
      const dir = mount?.get_root();
      return dir
        ? { item, dock, kind: 'stack', dir, title: mount.get_name() }
        : null;
    }
    const app = item._appwell?.app;
    if (!item.custom_icon && app instanceof Shell.App) {
      const info = app.get_app_info();
      if (info?.supports_uris() || info?.supports_files()) {
        return { item, dock, kind: 'app', app, info };
      }
    }
    return null;
  }

  //---------------------
  // feedback
  //---------------------

  _showFeedback() {
    const target = this._target;
    if (!target) {
      this._feedback.clear();
      this._stopFeedbackTimer();
      return;
    }
    if (target.kind === 'dock') {
      this._feedback.showMarker(target.marker);
      return;
    }
    this._feedback.show(target.item, this._labelFor(target));
    // Ctrl or Shift change the action without any pointer motion
    if (!this._feedbackId) {
      this._feedbackId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FEEDBACK_MS, () => {
        this._showFeedback();
        return this._feedbackId ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
      });
    }
  }

  _stopFeedbackTimer() {
    if (this._feedbackId) GLib.source_remove(this._feedbackId);
    this._feedbackId = 0;
  }

  _labelFor(target) {
    switch (target.kind) {
      case 'trash':
        return 'Move to Trash';
      case 'app':
        return `Open with ${target.info.get_display_name()}`;
      default:
        return actionLabel(this._previewOp(target), target.title);
    }
  }

  // 'copy' or 'move', as the transfer would decide it now
  _previewOp(target) {
    const mods = this._modifiers();
    // before the sources are known nothing says Move over a held Ctrl
    if (mods.copy) return 'copy';
    const sources = this._offer?.infos ?? [];
    const plan = planTransfer(sources, { path: null, fsId: target.destFsId ?? null }, mods);
    return plan.copies.length > 0 && plan.moves.length === 0 ? 'copy' : 'move';
  }

  //---------------------
  // drop actions
  //---------------------

  _onDrop(msg) {
    const { drag } = msg;
    this._acceptedDrags.delete(drag);
    // The helper's drop line and Meta.Dnd's dnd-leave travel unrelated
    // channels in no fixed order: a drop reported while its drag is still
    // live lands on what the pointer is over now; a later one on what that
    // drag ended on, even if another drag has begun since.
    let target;
    let mods;
    if (drag === this._drag && this._dragActive) {
      this._updateTarget();
      target = this._target;
      mods = this._modifiers();
      this._dropDelivered = true;
      // a drop ends the drag, whenever dnd-leave follows
      this._onDragEnd();
    } else {
      ({ target, mods } = this._dragTargets.get(drag) ?? {});
      this._dragTargets.delete(drag);
    }
    if (!target) return;
    this._perform(target, msg, mods).catch((e) => {
      console.error('d2da: file-drops', target.kind, e);
    });
  }

  _modifiers() {
    const [, , mods] = global.get_pointer();
    return {
      copy: (mods & (CONTROL | ALT)) !== 0,
      move: (mods & SHIFT) !== 0,
    };
  }

  // What was dropped is classified from the data itself (never from what the
  // drag offered while it hovered), each file or payload gets the action the
  // table of dropClassify.js names for it at `target`, and the actions run
  // one after the other.
  async _perform(target, msg, mods) {
    const payloads = payloadsOf(msg);
    const classified = classifyPayload(payloads);
    // a list of locations that are no files and no web links (smb:, sftp:,
    // trash:) is files that live elsewhere, unless a page made the drag
    const marked = (msg.formats ?? []).some((mime) => BROWSER_MARKERS.includes(baseMime(mime)));
    const places =
      classified.kind !== 'files' &&
      !marked &&
      msg.uris.length > 0 &&
      !msg.uris.some((uri) => /^https?:/i.test(uri));
    const jobs = new Map();
    const add = (action, files) => {
      if (action === 'refuse') return;
      const drop = jobs.get(action) ?? {
        files: [],
        links: classified.links,
        text: classified.text,
        image: classified.kind === 'image' ? (payloads['image/png'] ?? null) : null,
      };
      drop.files.push(...files);
      jobs.set(action, drop);
    };
    if (classified.kind === 'files' || places) {
      (await inspectUris(places ? msg.uris : classified.uris)).forEach((file) =>
        add(dropActionFor(file.kind, target.kind), [file])
      );
    } else {
      add(dropActionFor(PAYLOAD_KINDS[classified.kind], target.kind), []);
    }
    for (const [action, drop] of jobs) {
      const run = ACTIONS[action];
      if (!run) continue;
      await run({ extension: this.extension, mods, target, drop });
    }
  }
}
