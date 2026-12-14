// Test client for the nested-shell scenarios (dropScenarios.js, never started
// by the extension itself): a window of labelled rows, each a drag source that
// offers the payloads its row describes, so a scenario can drag "a file from
// Files", "a link from Firefox", "text" and the like onto the dock with a
// virtual pointer. It stands in for real Files and browsers, which the nested
// shell does not have.
//
// Protocol, one line per message:
//   stdin   "rows <path>"  read the rows (JSON) from the file and build them
//           "quit"         exit
//   rows file  [{ id, label, offers: [{ mime, text? | base64? }],
//                 files?: [<absolute path>] }]
//           `offers` become one content provider each; `files` is a
//           Gdk.FileList, as GTK offers it for files dragged out of Files
//   stdout  {"ready":true,"rects":[{id,x,y,w,h}]}  rows built, rectangles in
//           window coordinates
//           {"ev":"begin","id":..}  a drag started
//           {"ev":"end","id":..,"action":<Gdk.DragAction>}  the drop was taken
//           {"ev":"cancel","id":..,"reason":<Gdk.DragCancelReason>}  it was not
// EOF on stdin ends the process.

import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

Gtk.init();

const ROW_HEIGHT = 36;
const WIDTH = 300;
// the rectangles are read once the rows have been laid out
const LAYOUT_MS = 500;

const out = new Gio.DataOutputStream({
  base_stream: new GioUnix.OutputStream({ fd: 1, close_fd: false }),
});
function send(message) {
  out.put_string(`${JSON.stringify(message)}\n`, null);
  out.flush(null);
}

const css = new Gtk.CssProvider();
css.load_from_string(
  '.row { background: #3465a4; color: white; border: 1px solid white; padding: 2px; }'
);
Gtk.StyleContext.add_provider_for_display(
  Gdk.Display.get_default(),
  css,
  Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
);

const window = new Gtk.Window({
  title: 'd2da-drop-source',
  decorated: false,
  default_width: WIDTH,
  default_height: ROW_HEIGHT,
});
window.connect('close-request', () => true);

function providerFor(row) {
  const providers = row.offers.map(({ mime, text, base64 }) =>
    Gdk.ContentProvider.new_for_bytes(
      mime,
      new GLib.Bytes(base64 ? GLib.base64_decode(base64) : new TextEncoder().encode(text))
    )
  );
  if (row.files?.length) {
    const value = new GObject.Value();
    value.init(Gdk.FileList.$gtype);
    value.set_boxed(Gdk.FileList.new_from_list(row.files.map((p) => Gio.File.new_for_path(p))));
    providers.push(Gdk.ContentProvider.new_for_value(value));
  }
  return Gdk.ContentProvider.new_union(providers);
}

function buildRow(row, widgets) {
  const label = new Gtk.Label({
    label: row.label,
    css_classes: ['row'],
    height_request: ROW_HEIGHT - 4,
    hexpand: true,
  });
  const source = new Gtk.DragSource({
    actions: Gdk.DragAction.COPY | Gdk.DragAction.MOVE | Gdk.DragAction.LINK,
  });
  source.connect('prepare', () => providerFor(row));
  source.connect('drag-begin', () => send({ ev: 'begin', id: row.id }));
  source.connect('drag-end', (_s, drag) =>
    send({ ev: 'end', id: row.id, action: drag.get_selected_action() })
  );
  source.connect('drag-cancel', (_s, _drag, reason) => {
    send({ ev: 'cancel', id: row.id, reason });
    return false;
  });
  label.add_controller(source);
  widgets.push([row.id, label]);
  return label;
}

function loadRows(path) {
  const [, bytes] = GLib.file_get_contents(path);
  const rows = JSON.parse(new TextDecoder().decode(bytes));
  const widgets = [];
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 4 });
  rows.forEach((row) => box.append(buildRow(row, widgets)));
  window.set_child(box);
  window.set_default_size(WIDTH, rows.length * ROW_HEIGHT);
  window.present();
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, LAYOUT_MS, () => {
    const rects = widgets.map(([id, widget]) => {
      const [, rect] = widget.compute_bounds(window);
      return { id, x: rect.get_x(), y: rect.get_y(), w: rect.get_width(), h: rect.get_height() };
    });
    send({ ready: true, rects });
    return GLib.SOURCE_REMOVE;
  });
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
    if (line === null || line.trim() === 'quit') {
      loop.quit();
      return;
    }
    const [command, arg] = line.trim().split(' ');
    if (command === 'rows') loadRows(arg);
    readCommand();
  });
}
readCommand();
loop.run();
