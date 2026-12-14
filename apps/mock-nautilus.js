// Stand-in for Files' org.gnome.Nautilus.FileOperations2 for the nested-shell
// drop scenario (dropScenarios.js, never started by the extension): it owns the
// bus name, answers MoveURIs, CopyURIs and TrashURIs and appends one JSON line
// per call to the file named by D2DA_NAUT_LOG, so the scenario can see which
// route a drop took. It performs nothing itself.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const XML = `<node><interface name="org.gnome.Nautilus.FileOperations2">
<method name="CopyURIs"><arg type="as" direction="in"/><arg type="s" direction="in"/><arg type="a{sv}" direction="in"/></method>
<method name="MoveURIs"><arg type="as" direction="in"/><arg type="s" direction="in"/><arg type="a{sv}" direction="in"/></method>
<method name="TrashURIs"><arg type="as" direction="in"/><arg type="a{sv}" direction="in"/></method>
</interface></node>`;

const log = Gio.File.new_for_path(GLib.getenv('D2DA_NAUT_LOG'));
const loop = new GLib.MainLoop(null, false);
const node = Gio.DBusNodeInfo.new_for_xml(XML);

function record(entry) {
  const stream = log.append_to(Gio.FileCreateFlags.NONE, null);
  stream.write_all(new TextEncoder().encode(`${JSON.stringify(entry)}\n`), null);
  stream.close(null);
}

Gio.bus_own_name(
  Gio.BusType.SESSION,
  'org.gnome.Nautilus',
  Gio.BusNameOwnerFlags.NONE,
  (connection) => {
    connection.register_object(
      '/org/gnome/Nautilus/FileOperations2',
      node.interfaces[0],
      (_c, _sender, _path, _iface, method, params, invocation) => {
        const [uris, dest] = params.recursiveUnpack();
        record({ method, uris, dest: method === 'TrashURIs' ? null : dest });
        invocation.return_value(null);
      },
      null,
      null
    );
  },
  () => record({ owned: true }),
  () => loop.quit()
);
loop.run();
