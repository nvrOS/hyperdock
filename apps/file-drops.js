// File-drop helper for Hyperdock: transparent GTK4 windows that the extension
// lays over its docks while a file drag is in progress.
//
// Why a separate client: on Wayland a drag that starts in a client (Files, a
// browser) delivers its drop and its data only to a Wayland surface. GNOME
// Shell actors see hover positions (XdndHandler) but never the drop, so the
// dock itself cannot receive a file list. The extension starts this process
// through Meta.WaylandClient, which lets it type, stack and place the
// windows; this process only accepts the drop and reports the URIs.
//
// Protocol, one line per message:
//   stdin   "show <n> <drag>"  map n drop windows (one per dock) for drag
//                         id <drag>
//           "hide"        unmap them once any drop in flight is delivered
//           "target 0|1"  whether the pointer is over a dock item that takes
//                         what the drag offers; decides the drag cursor (the
//                         refuse cursor when 0) and whether a drop is
//                         accepted. The helper never reads a drop the Shell
//                         refused, so text and web links on a stack or the
//                         Trash are never even read.
//   stdout  {"ready":true}  once commands are read; the Shell sends no "show"
//           before it
//           {"enter":{"drag":<drag>,"formats":["text/uri-list",...],
//            "fileList":<bool>}}  the mimetypes a drag offers (fileList: a
//           Gdk.FileList, which sandboxed apps offer instead of a uri-list),
//           sent when it enters a drop window, so the Shell can pick the
//           cursor before any drop
//           {"peek":{"drag":<drag>,"uris":[...]}}  a text/uri-list read ahead
//           (Wayland allows it): files from a file manager or a link from
//           Chrome, so a target can be refused early
//           {"accepted":<drag>}  a drop of that drag was taken; its "drop"
//           line follows once the data is read, so the Shell keeps where
//           the drag ended however many drags begin meanwhile
//           {"drop":{"drag":<drag>,"uris":[...],"formats":[...],
//            "payloads":{"<mime>":"<base64>"}}}  the drag id is the one
//           shown when the drop entered, so the Shell can route a drop read
//           after the next drag began; uris is the file/URI list (empty when
//           none or reading failed); payloads holds the raw bytes of the
//           other text/image formats, only for a drop that is not a plain list
//           of file: URIs (PAYLOAD_MIMES, each with a size cap)
//           {"leave":<drag>}  the drag left a drop window without dropping
//           (moved off the dock, or ended or was cancelled over it)
// EOF on stdin ends the process, so it never outlives the extension.

import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {parseUriList} from '../stackClipboard.js';

const URI_LIST = 'text/uri-list';
const MOZ_URL = 'text/x-moz-url';
// A uri-list is read for files and links alike; this many bytes are plenty
const URI_LIST_CAP = 16 * 1024 * 1024;
// Read for a drop that carries no local files (a link, text, an image), in
// this order; `offered` is every spelling the source may use, the first it
// offers wins, and no read ever goes beyond `cap` bytes
const PAYLOAD_MIMES = [
  {key: MOZ_URL, offered: [MOZ_URL], cap: 64 * 1024},
  {key: 'text/html', offered: ['text/html'], cap: 256 * 1024},
  {
    key: 'text/plain',
    offered: ['text/plain;charset=utf-8', 'text/plain'],
    cap: 256 * 1024,
  },
  {key: 'image/png', offered: ['image/png'], cap: 16 * 1024 * 1024},
];
// the extension runs the trash / open / move itself: COPY keeps the source
// from deleting its file after the drop
const ACTION = Gdk.DragAction.COPY;
// "hide" is sent when the Shell sees the drag end, which can be before this
// process has read the Wayland drop event; unmapping then would lose it
const HIDE_GRACE_MS = 400;

Gtk.init();

const css = new Gtk.CssProvider();
// Adwaita outlines a widget under a drag (:drop(active)); the dock's own
// magnification and label are the feedback, so nothing is drawn here
const CSS = `
  window.d2d-file-drops, window.d2d-file-drops * {
    background: none; box-shadow: none; outline: none; border: none;
  }
  window.d2d-file-drops *:drop(active) { box-shadow: none; outline: none; }
`;
css.load_from_string(CSS);
Gtk.StyleContext.add_provider_for_display(
  Gdk.Display.get_default(),
  css,
  Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
);

const stdout = new Gio.DataOutputStream({
  base_stream: new GioUnix.OutputStream({fd: 1, close_fd: false}),
});
function send(obj) {
  stdout.put_string(`${JSON.stringify(obj)}\n`, null);
  stdout.flush(null);
}

let overTarget = false;
let currentDrop = null;
let currentDrag = 0;
const dragOf = new WeakMap(); // Gdk.Drop -> drag id when it entered
let pendingReads = 0;
let hideId = 0;
const windows = [];

function status(drop) {
  const action = overTarget ? ACTION : 0;
  drop.status(action, action);
  return action;
}

const CHUNK = 64 * 1024;

// The bytes of the first of `mimes` the source offers, never more than `cap`
// of them: a stream longer than that is abandoned, not buffered.
function readMime(drop, mimes, cap) {
  return new Promise((resolve, reject) => {
    drop.read_async(mimes, GLib.PRIORITY_DEFAULT, null, (d, res) => {
      let stream;
      try {
        [stream] = d.read_finish(res);
      } catch (e) {
        reject(e);
        return;
      }
      const chunks = [];
      let total = 0;
      const finish = (error) => {
        stream.close_async(GLib.PRIORITY_DEFAULT, null, () => {});
        if (error) {
          reject(error);
          return;
        }
        const bytes = new Uint8Array(total);
        let at = 0;
        chunks.forEach((chunk) => {
          bytes.set(chunk, at);
          at += chunk.length;
        });
        resolve(bytes);
      };
      const next = () => {
        stream.read_bytes_async(CHUNK, GLib.PRIORITY_DEFAULT, null, (s, r) => {
          let bytes;
          try {
            bytes = s.read_bytes_finish(r);
          } catch (e) {
            finish(e);
            return;
          }
          if (bytes.get_size() === 0) {
            finish(null);
            return;
          }
          total += bytes.get_size();
          if (total > cap) {
            finish(new Error(`payload over ${cap} bytes`));
            return;
          }
          chunks.push(bytes.toArray());
          next();
        });
      };
      next();
    });
  });
}

async function readUris(drop) {
  const bytes = await readMime(drop, [URI_LIST], URI_LIST_CAP);
  return parseUriList(new TextDecoder().decode(bytes));
}

// Sandboxed sources may offer only the portal file list; GTK converts it
function readFileList(drop) {
  return new Promise((resolve, reject) => {
    drop.read_value_async(
      Gdk.FileList.$gtype,
      GLib.PRIORITY_DEFAULT,
      null,
      (d, res) => {
        try {
          const list = d.read_value_finish(res);
          resolve(list.get_files().map((f) => f.get_uri()));
        } catch (e) {
          reject(e);
        }
      }
    );
  });
}

async function deliver(drop, drag) {
  pendingReads++;
  let uris = [];
  const payloads = {};
  const formats = drop.get_formats();
  try {
    if (formats.contain_mime_type(URI_LIST)) {
      uris = await readUris(drop);
    } else if (formats.contain_gtype(Gdk.FileList.$gtype)) {
      uris = await readFileList(drop);
    }
  } catch (e) {
    printerr(`d2da file-drops: reading the uri list failed: ${e.message}`);
  }
  // local files need nothing else; links, text and images do
  if (!uris.length || uris.some((u) => !u.startsWith('file:'))) {
    for (const {key, offered, cap} of PAYLOAD_MIMES) {
      if (!offered.some((m) => formats.contain_mime_type(m))) continue;
      // an image dragged out of a page also offers its link as text: the
      // picture is only worth its bytes when nothing readable came along
      if (key === 'image/png' && (payloads['text/plain'] || uris.length)) {
        continue;
      }
      try {
        const bytes = await readMime(drop, offered, cap);
        payloads[key] = GLib.base64_encode(bytes);
      } catch (e) {
        printerr(`d2da file-drops: reading ${key} failed: ${e.message}`);
      }
    }
  }
  const got = uris.length || Object.keys(payloads).length;
  drop.finish(got ? ACTION : 0);
  // also when empty: it releases the drop the Shell holds since "accepted"
  send({drop: {drag, uris, formats: formats.get_mime_types() ?? [], payloads}});
  pendingReads--;
  if (hideId === -1) hideNow();
}

function createWindow() {
  const win = new Gtk.Window({
    title: 'hyperdock-file-drops',
    decorated: false,
    default_width: 64,
    default_height: 64,
    css_classes: ['d2d-file-drops'],
  });
  // GTK commits no buffer for an empty render tree and Mutter never maps a
  // surface without one; painting transparent pixels gives it a buffer
  const area = new Gtk.DrawingArea({hexpand: true, vexpand: true});
  area.set_draw_func((_a, cr) => {
    cr.setSourceRGBA(0, 0, 0, 0);
    cr.paint();
    cr.$dispose();
  });
  const target = new Gtk.DropTargetAsync({
    actions: ACTION,
    formats: Gdk.ContentFormats.new([
      URI_LIST,
      ...PAYLOAD_MIMES.flatMap((p) => p.offered),
    ]).union(Gdk.ContentFormats.new_for_gtype(Gdk.FileList.$gtype)),
  });
  target.connect('drag-enter', (_t, drop) => {
    currentDrop = drop;
    dragOf.set(drop, currentDrag);
    const drag = currentDrag;
    // the mimetypes themselves, not GTK's converted gtypes
    const mimes = drop.get_formats().get_mime_types() ?? [];
    send({
      enter: {
        drag,
        formats: mimes,
        fileList: drop.get_formats().contain_gtype(Gdk.FileList.$gtype),
      },
    });
    // a text/uri-list is files from a file manager and a link from Chrome;
    // Firefox's x-moz-url already says link
    if (mimes.includes(URI_LIST) && !mimes.includes(MOZ_URL)) {
      readUris(drop)
        .then((uris) => send({peek: {drag, uris}}))
        .catch((e) => printerr(`d2da file-drops: peek failed: ${e.message}`));
    }
    return status(drop);
  });
  target.connect('drag-motion', (_t, drop) => status(drop));
  target.connect('drag-leave', (_t, drop) => {
    if (currentDrop === drop) currentDrop = null;
    send({leave: dragOf.get(drop) ?? currentDrag});
  });
  target.connect('drop', (_t, drop) => {
    currentDrop = null;
    if (!overTarget) return false;
    const drag = dragOf.get(drop) ?? currentDrag;
    send({accepted: drag});
    deliver(drop, drag);
    return true;
  });
  area.add_controller(target);
  win.set_child(area);
  win.connect('close-request', () => true);
  return win;
}

function show(n) {
  if (hideId > 0) GLib.source_remove(hideId);
  hideId = 0;
  while (windows.length < n) windows.push(createWindow());
  while (windows.length > n) windows.pop().destroy();
  windows.forEach((w) => w.present());
}

function hideNow() {
  hideId = 0;
  overTarget = false;
  windows.forEach((w) => w.set_visible(false));
}

function hide() {
  if (hideId) return;
  hideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HIDE_GRACE_MS, () => {
    // a drop still being read hides when it is delivered
    if (pendingReads > 0) {
      hideId = -1;
    } else {
      hideNow();
    }
    return GLib.SOURCE_REMOVE;
  });
}

const loop = new GLib.MainLoop(null, false);

const stdin = new Gio.DataInputStream({
  base_stream: new GioUnix.InputStream({fd: 0, close_fd: false}),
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
    const [cmd, arg, arg2] = line.trim().split(' ');
    if (cmd === 'show') {
      currentDrag = parseInt(arg2) || 0;
      show(Math.max(1, parseInt(arg) || 1));
    } else if (cmd === 'hide') {
      hide();
    } else if (cmd === 'target') {
      overTarget = arg === '1';
      if (currentDrop) status(currentDrop);
    }
    readCommand();
  });
}
readCommand();
send({ready: true});
loop.run();
