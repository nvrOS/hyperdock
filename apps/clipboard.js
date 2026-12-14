// Clipboard helper for Hyperdock: owns the Wayland clipboard with the files
// copied or cut in a stack dropdown, offered in every format apps look for.
//
// Why a client: the Shell can put exactly one mimetype on the clipboard (see
// clipboardProtocol.js), so Files would paste a dock copy but a browser upload
// field or a chat app, which read text/uri-list, would not. This process sets
// one Gdk.ContentProvider union of x-special/gnome-copied-files (Files: copy
// or cut), text/uri-list and text/plain at once.
//
// Protocol (clipboardProtocol.js), one line per message:
//   stdin   "copy <id> <uri>..." / "cut <id> <uri>..."   own the clipboard
//           "cancel"                           drop a copy not made yet
//   stdout  {"ready":true}  {"focused":id}  {"owned":id}  {"failed":"why"}
// EOF on stdin ends the process; the clipboard content goes with it, as it
// does when the owner of a Wayland selection exits.

import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

import { clipboardTexts, parseCommand } from '../clipboardProtocol.js';
import { encodeEvent } from '../dragOutProtocol.js';
import { COPIED_FILES_MIME } from '../stackClipboard.js';

Gtk.init();

const css = new Gtk.CssProvider();
css.load_from_string(`
  window.d2d-clipboard, window.d2d-clipboard * {
    background: none; box-shadow: none; outline: none; border: none;
  }
`);
Gtk.StyleContext.add_provider_for_display(
  Gdk.Display.get_default(),
  css,
  Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
);

const stdout = new Gio.DataOutputStream({
  base_stream: new GioUnix.OutputStream({ fd: 1, close_fd: false }),
});
function send(event) {
  stdout.put_string(`${encodeEvent(event)}\n`, null);
  stdout.flush(null);
}

const clipboard = Gdk.Display.get_default().get_clipboard();
let win = null;
let pending = null; // { id, uris, cut } waiting for the window to be focused
let keyWaitId = 0;
let watched = null; // the surface that has the focus handler
// how long the focused window waits for the Shell's key before copying anyway
const KEY_WAIT_MS = 400;

function bytes(text) {
  return new GLib.Bytes(new TextEncoder().encode(text));
}

function stringProvider(text) {
  const value = new GObject.Value();
  value.init(GObject.TYPE_STRING);
  value.set_string(text);
  return Gdk.ContentProvider.new_for_value(value);
}

function own({ id, uris, cut }) {
  const texts = clipboardTexts(uris, cut);
  const provider = Gdk.ContentProvider.new_union([
    Gdk.ContentProvider.new_for_bytes(COPIED_FILES_MIME, bytes(texts.copiedFiles)),
    Gdk.ContentProvider.new_for_bytes('text/uri-list', bytes(texts.uriList)),
    stringProvider(texts.plain),
  ]);
  if (!clipboard.set_content(provider)) {
    send({ failed: 'Gdk.Clipboard.set_content refused the content' });
    return;
  }
  send({ owned: id });
}

// What mutter requires of a selection owner, and what this window is for:
//  * wl_data_device.set_selection of an unfocused client is cancelled, so the
//    copy waits for this transparent one-pixel window to be focused;
//  * a selection is refused when its serial is not newer than the one that
//    owns the clipboard now (another app, or an earlier copy of this helper).
//    GDK sends the serial of the last key or pointer event this client got,
//    and a window that only gained focus has none, so the Shell sends one key
//    to the focused window and the copy happens on that key press.
// When the key never comes the copy is made anyway after a moment: it works
// whenever no other client owns the clipboard.
function ensureWindow() {
  if (win) return win;
  win = new Gtk.Window({
    title: 'hyperdock-clipboard',
    decorated: false,
    resizable: false,
    default_width: 1,
    default_height: 1,
    css_classes: ['d2d-clipboard'],
  });
  // GTK commits no buffer for an empty render tree and mutter never maps a
  // surface without one; painting transparent pixels gives it a buffer
  const area = new Gtk.DrawingArea({ hexpand: true, vexpand: true });
  area.set_draw_func((_a, cr) => {
    cr.setSourceRGBA(0, 0, 0, 0);
    cr.paint();
    cr.$dispose();
  });
  win.set_child(area);
  const keys = new Gtk.EventControllerKey();
  keys.connect('key-pressed', () => {
    finish();
    return true;
  });
  win.add_controller(keys);
  // not `is-active`: it stays false for a window this small, the toplevel
  // state does carry FOCUSED. Hiding and showing the window may or may not
  // give it a new surface, so each surface gets the handler once.
  win.connect('map', () => {
    const surface = win.get_surface();
    if (surface === watched) return;
    watched = surface;
    surface.connect('notify::state', (surface) => {
      if (!(surface.get_state() & Gdk.ToplevelState.FOCUSED) || !pending) return;
      send({ focused: pending.id });
      if (keyWaitId) GLib.source_remove(keyWaitId);
      keyWaitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, KEY_WAIT_MS, () => {
        keyWaitId = 0;
        finish();
        return GLib.SOURCE_REMOVE;
      });
    });
  });
  win.connect('close-request', () => true);
  return win;
}

// a copy the Shell gave up on must not happen later, when the window gets focus
function cancel() {
  if (keyWaitId) GLib.source_remove(keyWaitId);
  keyWaitId = 0;
  pending = null;
  win?.set_visible(false);
}

function finish() {
  if (keyWaitId) GLib.source_remove(keyWaitId);
  keyWaitId = 0;
  if (!pending) return;
  own(pending);
  pending = null;
  win.set_visible(false);
}

const loop = new GLib.MainLoop(null, false);
const stdin = new Gio.DataInputStream({
  base_stream: new GioUnix.InputStream({ fd: 0, close_fd: false }),
});

function readCommand() {
  stdin.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
    let line = null;
    try {
      [line] = s.read_line_finish_utf8(res);
    } catch {
      // treated as EOF
    }
    if (line === null) {
      loop.quit();
      return;
    }
    const command = parseCommand(line);
    if (command?.cmd === 'set') {
      pending = { id: command.id, uris: command.uris, cut: command.cut };
      ensureWindow().present();
    } else if (command?.cmd === 'cancel') {
      cancel();
    }
    readCommand();
  });
}
readCommand();
send({ ready: true });
loop.run();
