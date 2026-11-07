// Dev-only test client: a focused window that reads the clipboard the way
// another app would, for the nested shell scenario stackint-clipboard
// (tools/stacks-shell.sh). Never started outside D2DA_PROBE.
//
// stdin   "formats"        report the mimetypes the clipboard offers
//         "read <mime>"    read that mimetype as text
//         "set <text>"     own the clipboard with this text, as another app
//                          the user copied in would
//         "quit"
// stdout  {"ready":true} {"map":true} {"active":true|false}
//         {"formats":"..."} {"read":{"mime":"...","text":"..."}}
//         {"readError":"why"}

import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

Gtk.init();

const out = new Gio.DataOutputStream({
  base_stream: new GioUnix.OutputStream({ fd: 1, close_fd: false }),
});
function send(obj) {
  out.put_string(`${JSON.stringify(obj)}\n`, null);
  out.flush(null);
}

const clipboard = Gdk.Display.get_default().get_clipboard();
const win = new Gtk.Window({ title: 'hyperdock-clipboard-reader', decorated: false, default_width: 300, default_height: 200 });
win.set_child(new Gtk.Label({ label: 'CLIPBOARD READER' }));
win.connect('map', () => send({ map: true }));
win.connect('notify::is-active', () => send({ active: win.is_active }));

function readText(mime) {
  clipboard.read_async([mime], GLib.PRIORITY_DEFAULT, null, (c, res) => {
    try {
      const [stream] = c.read_finish(res);
      const mem = Gio.MemoryOutputStream.new_resizable();
      mem.splice_async(
        stream,
        Gio.OutputStreamSpliceFlags.CLOSE_SOURCE | Gio.OutputStreamSpliceFlags.CLOSE_TARGET,
        GLib.PRIORITY_DEFAULT,
        null,
        (o, r) => {
          try {
            o.splice_finish(r);
            send({ read: { mime, text: new TextDecoder().decode(o.steal_as_bytes().toArray()) } });
          } catch (e) {
            send({ readError: e.message });
          }
        }
      );
    } catch (e) {
      send({ readError: e.message });
    }
  });
}

function setText(text) {
  const value = new GObject.Value();
  value.init(GObject.TYPE_STRING);
  value.set_string(text);
  clipboard.set_content(Gdk.ContentProvider.new_for_value(value));
}

const loop = new GLib.MainLoop(null, false);
const stdin = new Gio.DataInputStream({ base_stream: new GioUnix.InputStream({ fd: 0, close_fd: false }) });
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
    const [cmd, ...rest] = line.trim().split(' ');
    const arg = rest.join(' ');
    if (cmd === 'quit') {
      loop.quit();
      return;
    }
    if (cmd === 'formats') send({ formats: clipboard.get_formats().to_string() });
    else if (cmd === 'read' && arg) readText(arg);
    else if (cmd === 'set' && arg) setText(arg);
    readCommand();
  });
}
readCommand();
win.present();
send({ ready: true });
loop.run();
