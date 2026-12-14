// Dev-only test client: a window that accepts file drags and reports what it
// received, standing in for another app (Files, a chat window) in the nested
// shell scenarios of tools/stacks-shell.sh (stackint-dragout). Never started
// outside D2DA_PROBE.
//
// stdout, one JSON object per line:
//   {"ready":true}   {"map":true}
//   {"dragEnter":{"formats":"...","actions":N}}  {"dragLeave":true}
//   {"drop":true}
//   {"dropData":{"uris":[...],"files":[...]}}   text/uri-list lines and the
//                                              Gdk.FileList of the same drop
//   {"dropError":"why"}
// stdin: "quit" ends the process.

import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

const URI_LIST = 'text/uri-list';
const ACTIONS = Gdk.DragAction.COPY | Gdk.DragAction.MOVE;

Gtk.init();

const out = new Gio.DataOutputStream({
  base_stream: new GioUnix.OutputStream({ fd: 1, close_fd: false }),
});
function send(obj) {
  out.put_string(`${JSON.stringify(obj)}\n`, null);
  out.flush(null);
}

function readUriList(drop) {
  return new Promise((resolve, reject) => {
    drop.read_async([URI_LIST], GLib.PRIORITY_DEFAULT, null, (d, res) => {
      try {
        const [stream] = d.read_finish(res);
        const mem = Gio.MemoryOutputStream.new_resizable();
        mem.splice_async(
          stream,
          Gio.OutputStreamSpliceFlags.CLOSE_SOURCE |
            Gio.OutputStreamSpliceFlags.CLOSE_TARGET,
          GLib.PRIORITY_DEFAULT,
          null,
          (o, r) => {
            try {
              o.splice_finish(r);
              const text = new TextDecoder().decode(
                o.steal_as_bytes().toArray()
              );
              resolve(text.split(/\r?\n/).filter((l) => l && l[0] !== '#'));
            } catch (e) {
              reject(e);
            }
          }
        );
      } catch (e) {
        reject(e);
      }
    });
  });
}

function readFileList(drop) {
  return new Promise((resolve, reject) => {
    drop.read_value_async(
      Gdk.FileList.$gtype,
      GLib.PRIORITY_DEFAULT,
      null,
      (d, res) => {
        try {
          resolve(
            d
              .read_value_finish(res)
              .get_files()
              .map((f) => f.get_uri())
          );
        } catch (e) {
          reject(e);
        }
      }
    );
  });
}

const win = new Gtk.Window({
  title: 'hyperdock-drag-sink',
  decorated: false,
  default_width: 300,
  default_height: 200,
});
win.set_child(new Gtk.Label({ label: 'DROP HERE' }));
win.connect('map', () => send({ map: true }));

const target = new Gtk.DropTargetAsync({
  actions: ACTIONS,
  formats: Gdk.ContentFormats.new([URI_LIST]).union(
    Gdk.ContentFormats.new_for_gtype(Gdk.FileList.$gtype)
  ),
});
const accept = (drop) => {
  drop.status(Gdk.DragAction.COPY, Gdk.DragAction.COPY);
  return Gdk.DragAction.COPY;
};
target.connect('drag-enter', (_t, drop) => {
  send({
    dragEnter: {
      formats: drop.get_formats().to_string(),
      actions: drop.get_actions(),
    },
  });
  return accept(drop);
});
target.connect('drag-motion', (_t, drop) => accept(drop));
target.connect('drag-leave', () => send({ dragLeave: true }));
target.connect('drop', (_t, drop) => {
  send({ drop: true });
  Promise.all([readUriList(drop), readFileList(drop)])
    .then(([uris, files]) => {
      drop.finish(Gdk.DragAction.COPY);
      send({ dropData: { uris, files } });
    })
    .catch((e) => {
      drop.finish(0);
      send({ dropError: e.message });
    });
  return true;
});
win.get_child().add_controller(target);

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
    readCommand();
  });
}
readCommand();
win.present();
send({ ready: true });
loop.run();
