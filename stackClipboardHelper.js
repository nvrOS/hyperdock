// Puts the files copied or cut in a stack dropdown on the clipboard in every
// format apps look for, through the clipboard helper client (apps/clipboard.js,
// protocol in clipboardProtocol.js). The Shell alone can offer one mimetype
// (St.Clipboard, Meta.SelectionSourceMemory); the helper owns a union of
// x-special/gnome-copied-files, text/uri-list and text/plain.
//
// The helper owns the selection for as long as it runs and nothing else
// took the clipboard. It cannot tell the Shell when another app did (only the
// focused client is told); the owner of the copy and cut state watches
// Meta.Selection `owner-changed` for that.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import { HelperProcess } from './helperProcess.js';
import { encodeSet, parseEvent } from './clipboardProtocol.js';
import { COPIED_FILES_MIME, buildCopiedFiles } from './stackClipboard.js';

const HELPER = 'apps/clipboard.js';
// focus has to reach the helper's window first: ~100 ms warm, slower on a busy machine
const OWNED_TIMEOUT_MS = 3000;
// bound to nothing in GNOME, so only the helper's window ever reacts to it
const SERIAL_SYM = Clutter.KEY_Launch1;
const URI_LIST_MIME = 'text/uri-list';

export class StackClipboardHelper {
  constructor(extension) {
    this._ready = false;
    this._prepared = false;
    this._waiter = null; // the copy waiting to be confirmed
    this._seq = 0; // ids the requests: the helper's events repeat it
    this._last = null; // { uris, cut } of the last copy the helper made
    this._helperOwns = false; // the helper said it set the clipboard
    this._compositorOwner = false; // and some owner appeared on the compositor
    this._keyboard = null;
    this._helper = new HelperProcess(extension, HELPER, {
      name: 'clipboard',
      parse: parseEvent,
      onEvent: (event) => this._onEvent(event),
      onExit: () => {
        this._ready = false;
        this._finishWaiting(false);
        this._keepClipboard();
      },
    });
  }

  enable() {
    global.display.connectObject(
      'window-created',
      (_d, window) => this._onWindowCreated(window),
      this
    );
    global.display.get_selection().connectObject(
      'owner-changed',
      (_selection, type, owner) => {
        if (type !== Meta.SelectionType.SELECTION_CLIPBOARD || !owner) return;
        // no copy waiting: another app took the clipboard from the helper, so
        // its files are no longer ours to put back
        if (!this._waiter) this._last = null;
        this._compositorOwner = true;
        this._settle();
      },
      this
    );
  }

  // Spawns the helper; called when a stack dropdown opens, so that nothing
  // runs for a user who never copies from one. Harmless to call again.
  prepare() {
    if (this._prepared) return;
    this._prepared = true;
    this._helper.start();
  }

  disable() {
    global.display.get_selection().disconnectObject(this);
    global.display.disconnectObject(this);
    this._keepClipboard();
    this._helper.stop();
    this._prepared = false;
    this._ready = false;
    this._finishWaiting(false);
    this._keyboard = null;
  }

  // The helper owns the clipboard: when it goes (the extension is disabled on
  // every screen lock, or the helper crashed) the files would go with it and
  // mutter would restore the paths as text only. Give the Shell's own
  // single-format copy back, which Files still pastes and which outlives us.
  _keepClipboard() {
    const last = this._last;
    this._last = null;
    if (!last) return;
    const offered = global.display
      .get_selection()
      .get_mimetypes(Meta.SelectionType.SELECTION_CLIPBOARD);
    if (!offered.includes(COPIED_FILES_MIME)) return;
    const payload = buildCopiedFiles(last.uris, last.cut);
    if (payload === null) return;
    St.Clipboard.get_default().set_content(
      St.ClipboardType.CLIPBOARD,
      COPIED_FILES_MIME,
      new GLib.Bytes(new TextEncoder().encode(payload))
    );
  }

  // Resolves true once the helper owns the clipboard *and the compositor has
  // taken it* (the helper's word alone is early: its request can still be on
  // its way, and a grab taken in the meantime would make mutter refuse it).
  // False when the helper is not up, refused, or the copy did not complete in
  // time: the caller keeps its own single-format copy then.
  set(uris, cut) {
    const id = this._seq + 1;
    const line = encodeSet(uris, cut, id);
    if (!this._ready || line === null) {
      this.prepare();
      return Promise.resolve(false);
    }
    this._seq = id;
    // a copy still waiting is superseded: it must not finish after this one
    this._finishWaiting(false);
    this._helper.send('cancel');
    this._helperOwns = false;
    this._compositorOwner = false;
    return new Promise((resolve) => {
      const waiter = {
        id,
        uris,
        cut,
        resolve,
        timer: GLib.timeout_add(GLib.PRIORITY_DEFAULT, OWNED_TIMEOUT_MS, () => {
          if (this._waiter === waiter) this._waiter = null;
          // the helper would copy later, when its window gets focus, over
          // whatever the user copied since
          this._helper.send('cancel');
          resolve(false);
          return GLib.SOURCE_REMOVE;
        }),
      };
      this._waiter = waiter;
      this._helper.send(line);
    });
  }

  // The helper's one-pixel window exists to be focused: mutter takes a
  // selection only from the client that has keyboard focus. It is out of the
  // window list and never shown for longer than the copy takes.
  _onWindowCreated(window) {
    if (!this._helper.ownsWindow(window)) return;
    window.hide_from_window_list();
    window.stick();
    // GTK destroys the toplevel when the helper hides it: every copy brings a
    // new window, so a handler left on a dead one would keep it alive
    window.connectObject(
      'shown',
      () => window.focus(global.get_current_time()),
      'unmanaged',
      () => window.disconnectObject(this),
      this
    );
  }

  // The focused helper window needs one key event for a fresh input serial
  // (see apps/clipboard.js). A key nothing is bound to, sent while only this
  // window has the keyboard.
  _pressKey() {
    this._keyboard ??= global.stage.context
      .get_backend()
      .get_default_seat()
      .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    for (const state of [Clutter.KeyState.PRESSED, Clutter.KeyState.RELEASED]) {
      this._keyboard.notify_keyval(GLib.get_monotonic_time(), SERIAL_SYM, state);
    }
  }

  // Any new owner is not enough: another app's copy, or mutter's clipboard
  // manager restoring text, also fires owner-changed. The compositor must
  // offer the helper's formats.
  _settle() {
    if (!this._waiter || !this._helperOwns || !this._compositorOwner) return;
    const offered = global.display
      .get_selection()
      .get_mimetypes(Meta.SelectionType.SELECTION_CLIPBOARD);
    if (offered.includes(COPIED_FILES_MIME) && offered.includes(URI_LIST_MIME)) {
      this._last = { uris: this._waiter.uris, cut: this._waiter.cut };
      this._finishWaiting(true);
    }
  }

  _finishWaiting(owned) {
    const waiter = this._waiter;
    this._waiter = null;
    if (!waiter) return;
    GLib.source_remove(waiter.timer);
    waiter.resolve(owned);
  }

  _onEvent(event) {
    // an answer to an earlier copy says nothing about the current one
    if (event.id !== undefined && event.id !== this._waiter?.id) return;
    switch (event.type) {
      case 'ready':
        this._ready = true;
        break;
      case 'focused':
        // a key only while a copy waits for it: a late focus must not press
        this._pressKey();
        break;
      case 'owned':
        this._helperOwns = true;
        this._settle();
        break;
      case 'failed':
        console.warn(`d2da: clipboard helper: ${event.message}`);
        this._finishWaiting(false);
        break;
    }
  }
}
