// Drag-out helper for Hyperdock: the Wayland client that starts the drag when
// a file is dragged out of a stack dropdown (design section 5).
//
// Why a client: only a Wayland client can start a drag other apps receive
// (wl_data_device.start_drag), and mutter accepts it only for the serial of a
// button press the client's own surface got. The Shell (stackDragOut.js) maps
// this window under the pointer while the user holds button 1 and presses a
// spare button from a virtual device; the press is what this process turns
// into Gdk.Drag.begin. The drag then follows the user's real button.
//
// Protocol (dragOutProtocol.js), one line per message:
//   stdin   "drag <uri>..."  arm the payload for the next press
//           "show" / "hide"  map / unmap the window (a running drag survives)
//   stdout  {"ready":true} {"mapped":true} {"hidden":true} {"enter":true}
//           {"pressed":{"button":N}} {"dragBegin":true}
//           {"dragEnd":{"action":0|1|2}} {"dragFailed":"why"}
// EOF on stdin ends the process, so it never outlives the extension.
//
// The drag offers text/uri-list and, when every item is a file, a Gdk.FileList
// (GTK, Qt and Electron apps read one or the other). The icon is the first
// item's thumbnail or type icon with a count badge for several items.
// D2DA_DRAGOUT_ICON_DUMP=<file.png> also saves the composed icon, which is how
// tests see it: a nested shell's screenshots do not include a client's drag
// icon.

import Cairo from 'cairo';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Gsk from 'gi://Gsk';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import { badgeText, dragActions, iconSourceUri, isAppEntry, pathOfFileUri } from '../dragOutPayload.js';
import { encodeEvent, parseCommand } from '../dragOutProtocol.js';
import { toUriList } from '../stackClipboard.js';

const URI_LIST = 'text/uri-list';
// mutter starts a drag from a 160 px or larger surface reliably after a cold
// start (design 5.2)
const WINDOW_PX = 160;
const ICON_PX = 64;
const GHOST_OFFSET_PX = 5;
const BADGE_PX = 22;
const BADGE_FONT = 'Bold 11';
const BADGE_RGBA = '#e5342f';
const FALLBACK_ICON = 'text-x-generic';
const LINK_ICON = 'text-html';

Gtk.init();

const css = new Gtk.CssProvider();
css.load_from_string(`
  window.d2d-drag-out, window.d2d-drag-out * {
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

const appDirs = GLib.get_system_data_dirs()
  .concat(GLib.get_user_data_dir())
  .map((dir) => GLib.build_filenamev([dir, 'applications']));

let armed = null; // { provider, icon, actions }
let drag = null;
let win = null;
// the window that started a drag stays mapped, so it is thrown away afterwards
let spent = false;

//---------------------
// payload and icon
//---------------------

function contentFor(uris) {
  const providers = [
    Gdk.ContentProvider.new_for_bytes(
      URI_LIST,
      new GLib.Bytes(new TextEncoder().encode(toUriList(uris)))
    ),
  ];
  if (uris.every((uri) => uri.startsWith('file:///'))) {
    const files = new GObject.Value();
    files.init(Gdk.FileList.$gtype);
    files.set_boxed(
      Gdk.FileList.new_from_array(uris.map((u) => Gio.File.new_for_uri(u)))
    );
    providers.push(Gdk.ContentProvider.new_for_value(files));
  }
  return Gdk.ContentProvider.new_union(providers);
}

// the first item's picture: its freedesktop thumbnail, else its type icon; an
// application entry shows the app's own icon. Only local files are asked
// anything: a link's URI would reach the network through gvfs.
function itemPaintable(uri) {
  const local = uri.startsWith('file:///');
  let info = null;
  if (local) {
    try {
      info = Gio.File.new_for_uri(uri).query_info(
        'thumbnail::path,standard::icon',
        Gio.FileQueryInfoFlags.NONE,
        null
      );
    } catch {
      // an unreadable item gets the generic icon
    }
  }
  const thumb = info?.get_attribute_byte_string('thumbnail::path');
  if (thumb) {
    try {
      return Gdk.Texture.new_from_filename(thumb);
    } catch {
      // a thumbnail that does not decode falls back to the type icon
    }
  }
  let gicon = info?.get_icon();
  if (local && isAppEntry(uri, appDirs)) {
    gicon = Gio.DesktopAppInfo.new_from_filename(pathOfFileUri(uri))?.get_icon() ?? gicon;
  }
  gicon ??= Gio.ThemedIcon.new(local ? FALLBACK_ICON : LINK_ICON);
  return Gtk.IconTheme.get_for_display(Gdk.Display.get_default()).lookup_by_gicon(
    gicon,
    ICON_PX,
    1,
    Gtk.TextDirection.NONE,
    0
  );
}

function rect(x, y, w, h) {
  return new Graphene.Rect().init(x, y, w, h);
}

function point(x, y) {
  return new Graphene.Point().init(x, y);
}

// The icon: the item's picture, with two sheets peeking out behind it for
// several items and the count in a red pill at the top right.
function composeIcon(paintable, count) {
  const stacked = count > 1;
  // a single item is just its picture; the sheets and the badge need room
  const top = stacked ? BADGE_PX / 2 : 0;
  const size = ICON_PX + (stacked ? 2 * GHOST_OFFSET_PX + BADGE_PX / 2 : 0);
  const snapshot = new Gtk.Snapshot();
  const draw = (x, y, opacity) => {
    snapshot.save();
    snapshot.translate(point(x, y));
    snapshot.push_opacity(opacity);
    paintable.snapshot(snapshot, ICON_PX, ICON_PX);
    snapshot.pop();
    snapshot.restore();
  };
  if (stacked) {
    draw(2 * GHOST_OFFSET_PX, top + 2 * GHOST_OFFSET_PX, 0.4);
    draw(GHOST_OFFSET_PX, top + GHOST_OFFSET_PX, 0.7);
  }
  draw(0, top, 1);
  if (stacked) {
    const layout = new Gtk.Label().create_pango_layout(badgeText(count));
    layout.set_font_description(Pango.FontDescription.from_string(BADGE_FONT));
    const [textW, textH] = layout.get_pixel_size();
    const pillW = Math.max(BADGE_PX, textW + 10);
    const pillX = size - pillW;
    const pill = new Gsk.RoundedRect().init_from_rect(
      rect(pillX, 0, pillW, BADGE_PX),
      BADGE_PX / 2
    );
    const red = new Gdk.RGBA();
    red.parse(BADGE_RGBA);
    const white = new Gdk.RGBA({ red: 1, green: 1, blue: 1, alpha: 1 });
    snapshot.push_rounded_clip(pill);
    snapshot.append_color(red, rect(pillX, 0, pillW, BADGE_PX));
    snapshot.pop();
    snapshot.save();
    snapshot.translate(
      point(pillX + (pillW - textW) / 2, (BADGE_PX - textH) / 2)
    );
    snapshot.append_layout(layout, white);
    snapshot.restore();
  }
  const renderer = new Gsk.CairoRenderer();
  renderer.realize_for_display(Gdk.Display.get_default());
  const texture = renderer.render_texture(
    snapshot.to_node(),
    rect(0, 0, size, size)
  );
  renderer.unrealize();
  // the pointer sits at the middle of the item's picture
  return { texture, hotX: ICON_PX / 2, hotY: top + ICON_PX / 2 };
}

function arm(uris) {
  // a retry arms again: the attempt that mutter ignored is dropped without a
  // word to the Shell, which already knows it failed
  if (drag) {
    const stale = drag;
    drag = null;
    stale.drop_done(false);
  }
  const paintable = itemPaintable(iconSourceUri(uris));
  const icon = composeIcon(paintable, uris.length);
  const dump = GLib.getenv('D2DA_DRAGOUT_ICON_DUMP');
  if (dump) icon.texture.save_to_png(dump);
  armed = {
    provider: contentFor(uris),
    icon,
    actions:
      dragActions(uris, appDirs) === 'copy'
        ? Gdk.DragAction.COPY
        : Gdk.DragAction.COPY | Gdk.DragAction.MOVE,
  };
}

//---------------------
// the window and the drag
//---------------------

function actionCode(action) {
  if (action & Gdk.DragAction.MOVE) return 2;
  if (action & Gdk.DragAction.COPY) return 1;
  return 0;
}

function beginDrag(gesture, x, y) {
  const { provider, icon, actions } = armed;
  armed = null;
  let begun;
  try {
    begun = Gdk.Drag.begin(
      win.get_surface(),
      gesture.get_current_event().get_device(),
      provider,
      actions,
      x,
      y
    );
  } catch (e) {
    send({ dragFailed: e.message });
    return;
  }
  if (!begun) {
    send({ dragFailed: 'Gdk.Drag.begin returned no drag' });
    return;
  }
  drag = begun;
  Gtk.DragIcon.set_from_paintable(drag, icon.texture, icon.hotX, icon.hotY);
  begun.connect('dnd-finished', () => {
    if (drag !== begun) return;
    send({ dragEnd: { action: actionCode(begun.get_selected_action()) } });
    drag = null;
  });
  begun.connect('cancel', (_d, reason) => {
    if (drag !== begun) return;
    // reason ERROR also fires early in drags that still complete (seen in the
    // nested shell); only a user's or a no-target cancel ends the drag here
    if (
      reason === Gdk.DragCancelReason.USER_CANCELLED ||
      reason === Gdk.DragCancelReason.NO_TARGET
    ) {
      send({ dragEnd: { action: 0 } });
      drag = null;
    }
  });
  // The origin surface has to outlive the drag: when the drop is refused or
  // cancelled mutter animates the drag icon back to it and asserts without it.
  // An empty input region lets the pointer through to what is below instead.
  win.get_surface().set_input_region(new Cairo.Region());
  spent = true;
  send({ dragBegin: true });
}

function createWindow() {
  const window = new Gtk.Window({
    title: 'hyperdock-drag-out',
    decorated: false,
    resizable: false,
    default_width: WINDOW_PX,
    default_height: WINDOW_PX,
    css_classes: ['d2d-drag-out'],
  });
  // GTK commits no buffer for an empty render tree and mutter never maps a
  // surface without one; painting transparent pixels gives it a buffer
  const area = new Gtk.DrawingArea({ hexpand: true, vexpand: true });
  area.set_draw_func((_a, cr) => {
    cr.setSourceRGBA(0, 0, 0, 0);
    cr.paint();
    cr.$dispose();
  });
  window.set_child(area);
  const motion = new Gtk.EventControllerMotion();
  motion.connect('enter', () => send({ enter: true }));
  window.add_controller(motion);
  const click = new Gtk.GestureClick({ button: 0 });
  click.connect('pressed', (gesture, _n, x, y) => {
    const button = gesture.get_current_button();
    send({ pressed: { button } });
    // button 1 is the user's own, held down; the press that starts the drag
    // is the Shell's spare button
    if (button !== Gdk.BUTTON_PRIMARY && armed && !drag) {
      beginDrag(gesture, x, y);
    }
  });
  window.add_controller(click);
  window.connect('map', () => send({ mapped: true }));
  window.connect('unmap', () => send({ hidden: true }));
  window.connect('close-request', () => true);
  return window;
}

function show() {
  if (spent) {
    win.destroy();
    win = null;
    spent = false;
  }
  win ??= createWindow();
  win.present();
}

// a window that started a drag is thrown away with it: its surface was made
// input-transparent, and a hide only comes after the drag ended
function hide() {
  if (!win) return;
  if (spent) {
    win.destroy();
    win = null;
    spent = false;
  } else {
    win.set_visible(false);
  }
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
    if (command?.cmd === 'drag') {
      try {
        arm(command.uris);
      } catch (e) {
        armed = null;
        send({ dragFailed: e.message });
      }
    } else if (command?.cmd === 'show') {
      show();
    } else if (command?.cmd === 'hide') {
      hide();
    }
    readCommand();
  });
}
readCommand();
send({ ready: true });
loop.run();
