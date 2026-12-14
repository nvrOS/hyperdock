'use strict';

// Drops from other apps onto the dock, as a nested-shell scenario
// (stackint-dropin; D2DA_PROBE=1, driven by tools/stacks-shell.sh with
// D2DA_STACKS_SCENARIO=stackint-dropin). A GTK4 client (apps/drop-source.js)
// plays Files and the browsers: a window of rows, each a drag source offering
// the payloads of one kind of drag. A virtual pointer presses on a row, drags
// it onto a dock item and lets go, so the whole path runs for real: Meta.Dnd,
// the drop helper, the classification and the file operation. The checks look
// at the files on disk, at what the source client was told, at the stub
// launchers and at a stub web server that must never be asked for anything.
// `h` carries probeScenarios.js's helpers: check, say, sleep, shot,
// closeOverview. D2DA_DROPIN_ONLY=<step,step> runs some steps only.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Fav from 'resource:///org/gnome/shell/ui/appFavorites.js';

const S = 'stackint-dropin';
// Gdk.DragAction
const COPY = 1;
const DRAG_BEGIN_MS = 4000;
// where the source window stands: well clear of the dock
const SOURCE_AT = [40, 60];

const now = () => GLib.get_monotonic_time();
const pause = (ms) =>
  new Promise((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    });
  });
const enc = new TextEncoder();
const dec = new TextDecoder();

// ---- files -------------------------------------------------------------------

function put(path, text) {
  GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
  GLib.file_set_contents(path, text);
}

function read(path) {
  try {
    return dec.decode(GLib.file_get_contents(path)[1]);
  } catch {
    return null;
  }
}

const exists = (path) => GLib.file_test(path, GLib.FileTest.EXISTS);

function names(dir) {
  const out = [];
  try {
    const children = Gio.File.new_for_path(dir).enumerate_children('standard::name', 0, null);
    for (let info = children.next_file(null); info; info = children.next_file(null)) {
      out.push(info.get_name());
    }
  } catch {
    // no such folder: nothing in it
  }
  return out.sort();
}

const uriOf = (path) => Gio.File.new_for_path(path).get_uri();

// ---- the payloads of a drag, as real sources offer them -----------------------

function utf16le(text) {
  const bytes = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    bytes[2 * i] = unit & 255;
    bytes[2 * i + 1] = unit >> 8;
  }
  return bytes;
}

const b64 = (bytes) => GLib.base64_encode(bytes);

// The eight rows of the design document's matrix plus one for a file that is
// already in the destination folder, a page offering a file URI and a batch of
// two. `f`: { file, folder, desktop, inFolder, batch, image: paths; url, title }.
export function payloadRows(f) {
  const text = (mime, value) => ({ mime, text: value });
  const list = (...uris) => text('text/uri-list', uris.map((u) => `${u}\r\n`).join(''));
  const html = text('text/html', `<a href="${f.url}">${f.title}</a>`);
  return [
    { id: 'A-file', label: 'A file', offers: [list(uriOf(f.file))], files: [f.file] },
    { id: 'B-folder', label: 'B folder', offers: [list(uriOf(f.folder))], files: [f.folder] },
    { id: 'C-desktop', label: 'C .desktop file', offers: [list(uriOf(f.desktop))], files: [f.desktop] },
    { id: 'D-chrome', label: 'D Chrome link', offers: [list(f.url), text('text/plain', f.url), html] },
    {
      id: 'E-firefox',
      label: 'E Firefox link',
      offers: [
        { mime: 'text/x-moz-url', base64: b64(utf16le(`${f.url}\n${f.title}`)) },
        list(f.url),
        text('text/plain', f.url),
        html,
      ],
    },
    { id: 'F-text', label: 'F text with a URL', offers: [text('text/plain', 'see https://example.com/x for details')] },
    { id: 'G-image', label: 'G image only', offers: [{ mime: 'image/png', base64: b64(GLib.file_get_contents(f.image)[1]) }] },
    {
      id: 'H-gtkcopy',
      label: 'H file with gnome-copied-files',
      offers: [list(uriOf(f.file)), text('x-special/gnome-copied-files', `copy\n${uriOf(f.file)}`)],
    },
    { id: 'I-infolder', label: 'I file already in the folder', offers: [list(uriOf(f.inFolder))], files: [f.inFolder] },
    // a web page can offer a file: URI as its link: it must never get the authority of a file manager
    { id: 'J-webfile', label: 'J page offering a file URI', offers: [list(uriOf(f.file)), html] },
    {
      id: 'K-batch',
      label: 'K two files, one already in the folder',
      offers: [list(uriOf(f.batch), uriOf(f.inFolder))],
      files: [f.batch, f.inFolder],
    },
  ];
}

// ---- the source client -------------------------------------------------------

class DropSource {
  constructor(extPath, dir) {
    this.dir = dir;
    this.events = [];
    this.waiters = [];
    this.rects = new Map();
    const launcher = new Gio.SubprocessLauncher({
      flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE,
    });
    const gjs = GLib.find_program_in_path('gjs') ?? '/usr/bin/gjs';
    this.client = Meta.WaylandClient.new_subprocess(global.context, launcher, [
      gjs,
      '-m',
      `${extPath}/apps/drop-source.js`,
    ]);
    this.proc = this.client.get_subprocess();
    this.stdin = this.proc.get_stdin_pipe();
    this.window = null;
    this._read(new Gio.DataInputStream({ base_stream: this.proc.get_stdout_pipe() }));
    global.display.connectObject('window-created', (_d, w) => this._onWindow(w), this);
  }

  _read(stream) {
    stream.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
      let line;
      try {
        [line] = s.read_line_finish_utf8(res);
      } catch {
        return;
      }
      if (line === null) return;
      try {
        this._push({ ...JSON.parse(line), t: now() });
      } catch (e) {
        console.error('d2da: drop source output', line, e);
      }
      this._read(s);
    });
  }

  _push(event) {
    this.events.push(event);
    this.waiters = this.waiters.filter((w) => {
      if (!w.pred(event)) return true;
      w.resolve(event);
      return false;
    });
  }

  _onWindow(window) {
    if (!this.client.owns_window(window)) return;
    this.window = window;
    const [x, y] = SOURCE_AT;
    window.move_frame(false, x, y);
    window.connectObject('shown', () => window.move_frame(false, x, y), this);
  }

  // the first event after `mark` (an index into `events`) that satisfies
  // `pred`, or null after `ms`
  when(pred, ms, mark = 0) {
    const old = this.events.slice(mark).find(pred);
    if (old) return Promise.resolve(old);
    return new Promise((resolve) => {
      const waiter = { pred, resolve };
      this.waiters.push(waiter);
      GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        if (this.waiters.includes(waiter)) {
          this.waiters = this.waiters.filter((x) => x !== waiter);
          resolve(null);
        }
        return GLib.SOURCE_REMOVE;
      });
    });
  }

  // builds the rows and waits for their rectangles
  async rows(rows) {
    const path = `${this.dir}/rows.json`;
    put(path, JSON.stringify(rows));
    const mark = this.events.length;
    this.stdin.write_all(enc.encode(`rows ${path}\n`), null);
    const ready = await this.when((e) => e.ready, 15000, mark);
    if (!ready) throw new Error('the drop source did not build its rows');
    this.rects = new Map(ready.rects.map((r) => [r.id, r]));
    // the window may have been placed after it mapped
    for (let i = 0; i < 20 && !this.window; i++) await pause(100);
  }

  rowCentre(id) {
    const r = this.rects.get(id);
    const frame = this.window.get_frame_rect();
    return [frame.x + r.x + r.w / 2, frame.y + r.y + r.h / 2];
  }

  stop() {
    try {
      this.stdin.write_all(enc.encode('quit\n'), null);
    } catch {
      // already gone
    }
    this.window?.disconnectObject(this);
    global.display.disconnectObject(this);
    this.proc.force_exit();
  }
}

// ---- the virtual pointer and keyboard ----------------------------------------

function inputFor(dock, h) {
  const seat = global.stage.context.get_backend().get_default_seat();
  const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
  const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
  const warp = async (x, y) => {
    pointer.notify_absolute_motion(now(), x, y);
    dock.animate?.(16);
    await h.sleep(24);
  };
  return {
    warp,
    press: () => pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED),
    release: () => pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED),
    key: (symbol, down) =>
      keyboard.notify_keyval(now(), symbol, down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED),
    // the dock magnifies under the pointer: chase the item while it settles
    async hover(aim, frames = 14) {
      for (let i = 0; i < frames; i++) await warp(...aim());
    },
    // a straight run in small steps, as a hand moves
    async glide([x0, y0], [x1, y1], steps = 10) {
      for (let i = 1; i <= steps; i++) await warp(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps);
    },
  };
}

// ---- the stub web server: it must never be asked for anything ------------------

const STUB_SERVER = `
import http.server, sys
log, port_file = sys.argv[1], sys.argv[2]
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        open(log, 'a').write('GET ' + self.path + '\\n')
        self.send_response(404)
        self.end_headers()
    do_HEAD = do_GET
    def log_message(self, *args):
        pass
server = http.server.HTTPServer(('127.0.0.1', 0), Handler)
open(port_file, 'w').write(str(server.server_address[1]))
server.serve_forever()
`;

async function startWebStub(dir, h) {
  const log = `${dir}/web-requests.log`;
  const portFile = `${dir}/web-port`;
  put(log, '');
  const proc = Gio.Subprocess.new(['python3', '-c', STUB_SERVER, log, portFile], Gio.SubprocessFlags.NONE);
  for (let i = 0; i < 50 && !exists(portFile); i++) await h.sleep(100);
  return { proc, port: read(portFile), requests: () => read(log).trim() };
}

// ---- the scenario ---------------------------------------------------------------

function itemByTitle(dock, title) {
  return [...(dock._folderIcons?.values() ?? [])].find((i) => i._folderStack?.title === title);
}

const centreOf = (item) => {
  const actor = item._renderer ?? item;
  const [x, y] = actor.get_transformed_position();
  const [w, ht] = actor.get_transformed_size();
  return [x + w / 2, y + ht / 2];
};

const rectOf = (item) => {
  const actor = item._renderer ?? item;
  const [x, y] = actor.get_transformed_position();
  const [w, ht] = actor.get_transformed_size();
  return { x, y, w, h: ht };
};

// just beyond the right end of an item: the gap between it and the next one
const gapAfter = (item) => () => {
  const r = rectOf(item);
  return [r.x + r.w + 2, r.y + r.h / 2];
};

// the stacks of the dock in the order they stand
const stackTitles = (dock) =>
  dock._extraIcons
    .get_children()
    .filter((c) => c._folderStack && !c._folderStack.isDownloads && c._folderStack.path)
    .map((c) => c._folderStack.title);

function pidCount(pattern) {
  const [, out] = GLib.spawn_command_line_sync(`pgrep -fc ${GLib.shell_quote(pattern)}`);
  return parseInt(dec.decode(out)) || 0;
}

export async function dropinScenario(ext, h) {
  const dock = ext.docks?.[0];
  if (!dock) return h.check(S, 'a dock exists', false);
  const work = GLib.getenv('D2DA_STACKS_WORK');
  const opened = GLib.getenv('D2DA_STACKS_OPENED');
  const only = (GLib.getenv('D2DA_DROPIN_ONLY') ?? '').split(',').filter(Boolean);
  const dir = `${work}/dropin`;
  const downloads = `${work}/Downloads`;
  const screenshots = `${work}/Pictures/Screenshots`;
  const documents = `${work}/Documents`;

  new Gio.Settings({ schema_id: 'org.gnome.shell' }).set_strv('favorite-apps', [
    'd2da-drop-viewer.desktop',
    'd2da-visual-terminal.desktop',
  ]);
  await h.closeOverview();
  await h.sleep(3000);

  // fixtures: what a source offers and where its files are
  const fixture = {
    file: `${documents}/Fresh.txt`,
    folder: `${documents}/Project Folder`,
    desktop: `${documents}/Sample.desktop`,
    inFolder: `${downloads}/report-00.pdf`,
    batch: `${documents}/Batch.txt`,
    image: `${screenshots}/Screenshot from 2026-10-30 10-00-00.png`,
    title: 'Example Page',
    url: '',
  };
  put(fixture.file, 'fresh file\n');
  put(fixture.batch, 'batch file\n');
  put(`${fixture.folder}/inside.txt`, 'inside\n');
  put(`${fixture.folder}/deep/leaf.txt`, 'leaf\n');
  put(fixture.desktop, '[Desktop Entry]\nType=Application\nName=Sample\nExec=true\n');
  const web = await startWebStub(dir, h);
  fixture.url = `http://127.0.0.1:${web.port}/page.png?d2da=1`;

  const source = new DropSource(ext.path, dir);
  const io = inputFor(dock, h);
  const ctx = { ext, dock, h, source, io, work, opened, fixture, web, downloads, screenshots, documents };

  try {
    // a pointer left in the top-left corner opens the overview (hot corner)
    await io.warp(global.stage.width / 2, global.stage.height / 2);
    await h.sleep(500);
    await h.closeOverview();
    await h.sleep(1000);
    await source.rows(payloadRows(fixture));
    const steps = {
      defaults: () => defaultsStep(ctx),
      stack: () => stackStep(ctx),
      refused: () => refusedStep(ctx),
      trash: () => trashStep(ctx),
      app: () => appStep(ctx),
      nautilus: () => nautilusStep(ctx),
      folder: () => folderStep(ctx),
      favorite: () => favoriteStep(ctx),
    };
    for (const [name, step] of Object.entries(steps)) {
      if (!only.length || only.includes(name)) await step();
    }
    h.check(S, 'the stub web server was asked for nothing in the whole run', web.requests() === '', { requests: web.requests() });
  } finally {
    source.stop();
    web.proc.force_exit();
  }
}

// One drag: press on the row, pull it off, bring it onto `aim()`, let go.
// `during` runs while the drag hovers; the source client's verdict comes back:
// { ev: 'end', action } when the drop was taken, { ev: 'cancel' } when not.
async function drag(ctx, rowId, aim, { ctrl = false, during = null } = {}) {
  const { source, io, h } = ctx;
  const mark = source.events.length;
  const from = source.rowCentre(rowId);
  // the pointer must have entered the source's surface before the press
  await io.warp(...from);
  await h.sleep(300);
  await io.warp(from[0] + 1, from[1]);
  await h.sleep(150);
  io.press();
  await h.sleep(80);
  await io.glide(from, [from[0] + 60, from[1] + 4], 8);
  const began = await source.when((e) => e.ev === 'begin' && e.id === rowId, DRAG_BEGIN_MS, mark);
  if (!began) {
    io.release();
    await h.shot('dropin-drag-failed');
    const frame = source.window?.get_frame_rect();
    h.say({
      scenario: S,
      dragFailed: rowId,
      from,
      frame: frame && [frame.x, frame.y, frame.width, frame.height],
      events: source.events.slice(mark).map(({ t: _t, ...rest }) => rest),
    });
    throw new Error(`the drag of ${rowId} did not start`);
  }
  await io.glide([from[0] + 60, from[1] + 4], aim(), 14);
  await io.hover(aim);
  if (ctrl) io.key(Clutter.KEY_Control_L, true);
  await h.sleep(250);
  const seen = during ? await during() : null;
  io.release();
  const verdict = await source.when((e) => (e.ev === 'end' || e.ev === 'cancel') && e.id === rowId, 5000, mark);
  // the transfer runs after the helper read the drop
  await h.sleep(1200);
  if (ctrl) io.key(Clutter.KEY_Control_L, false);
  await io.glide(aim(), [global.stage.width / 2, global.stage.height / 3], 6);
  return { verdict, seen };
}

// what the dock shows while a drag hovers
function hoverState(ext) {
  const drops = ext._fileDrops;
  const ring = drops?._feedback?._ring;
  return {
    target: drops?._target?.kind ?? null,
    ring: !!ring?.visible,
    label: drops?._feedback?._label?.text ?? null,
    marker: !!drops?._feedback?._marker?._line?.visible,
  };
}

// ---- steps -----------------------------------------------------------------------

async function defaultsStep({ ext, h }) {
  h.check(S, 'file-drops is on after a fresh install', ext._settings.get_boolean('file-drops') === true);
  h.check(S, 'the drop helper process exists', !!ext._fileDrops?._proc);
  const count = pidCount(`${ext.path}/apps/file-drops.js`);
  h.check(S, 'the drop helper process started exactly once', count === 1, { count });
}

async function stackStep(ctx) {
  const { ext, dock, h, source, downloads, screenshots, fixture } = ctx;
  const item = itemByTitle(dock, 'Downloads');
  if (!item) return h.check(S, 'the Downloads stack exists', false);
  const aim = () => centreOf(item);

  // a file onto Downloads: moved (same file system), highlighted and labelled while it hovers
  let seen;
  let result = await drag(ctx, 'A-file', aim, {
    during: async () => {
      seen = hoverState(ext);
      // the label fades in after a dwell
      await h.sleep(900);
      await h.shot('dropin-stack-hover');
    },
  });
  h.check(S, 'hovering Downloads: the stack is the target', seen.target === 'stack', seen);
  h.check(S, 'hovering Downloads: the ring is shown', seen.ring, seen);
  h.check(S, 'hovering Downloads: the label says Move to Downloads', seen.label === 'Move to Downloads', seen);
  h.check(S, 'a file dropped on Downloads is moved there', exists(`${downloads}/Fresh.txt`) && !exists(fixture.file), { downloads: names(downloads).filter((n) => n.startsWith('Fresh')) });
  h.check(S, 'the source was told the drop was taken', result.verdict?.ev === 'end' && result.verdict.action === COPY, result.verdict);
  await h.shot('dropin-stack-result');

  // the same name keeps both files
  put(fixture.file, 'second fresh file\n');
  await source.rows(payloadRows(fixture));
  await drag(ctx, 'A-file', aim);
  h.check(S, 'a name that is taken keeps both: the new file is Fresh 2.txt', read(`${downloads}/Fresh 2.txt`) === 'second fresh file\n', { names: names(downloads).filter((n) => n.startsWith('Fresh')) });
  h.check(S, 'a name that is taken keeps both: the old file is untouched', read(`${downloads}/Fresh.txt`) === 'fresh file\n');

  // Ctrl copies, and the label says so
  put(fixture.file, 'copied file\n');
  await source.rows(payloadRows(fixture));
  result = await drag(ctx, 'A-file', aim, {
    ctrl: true,
    during: async () => {
      seen = hoverState(ext);
      await h.sleep(900);
      await h.shot('dropin-stack-copy-hover');
    },
  });
  h.check(S, 'Ctrl while hovering: the label says Copy to Downloads', seen.label === 'Copy to Downloads', seen);
  h.check(S, 'Ctrl copies: the file is in Downloads and still at its source', read(`${downloads}/Fresh 3.txt`) === 'copied file\n' && read(fixture.file) === 'copied file\n', { names: names(downloads).filter((n) => n.startsWith('Fresh')) });

  // a file already in the folder: nothing happens
  const before = names(downloads);
  await drag(ctx, 'I-infolder', aim);
  h.check(S, 'a file already in the folder changes nothing', JSON.stringify(names(downloads)) === JSON.stringify(before), { added: names(downloads).filter((n) => !before.includes(n)) });

  // a copy from another file system is a copy: the source stays
  const other = `/dev/shm/d2da-dropin-${GLib.get_user_name()}-${now()}`;
  put(`${other}/Elsewhere.txt`, 'from another file system\n');
  await source.rows(payloadRows({ ...fixture, file: `${other}/Elsewhere.txt` }));
  await drag(ctx, 'A-file', aim);
  h.check(S, 'from another file system: copied, the source stays', read(`${downloads}/Elsewhere.txt`) === 'from another file system\n' && exists(`${other}/Elsewhere.txt`));
  GLib.spawn_command_line_sync(`rm -rf ${GLib.shell_quote(other)}`);

  // a folder is moved whole, and copied whole with Ctrl
  await source.rows(payloadRows(fixture));
  await drag(ctx, 'B-folder', aim, { ctrl: true });
  h.check(S, 'Ctrl on a folder copies it with everything inside', read(`${downloads}/Project Folder/deep/leaf.txt`) === 'leaf\n' && read(`${downloads}/Project Folder/inside.txt`) === 'inside\n' && exists(fixture.folder), { names: names(`${downloads}/Project Folder`) });
  await drag(ctx, 'B-folder', aim);
  h.check(S, 'a folder dropped again keeps both: Project Folder 2 holds the files', read(`${downloads}/Project Folder 2/deep/leaf.txt`) === 'leaf\n' && !exists(fixture.folder), { names: names(downloads).filter((n) => n.startsWith('Project')) });

  // a batch is judged file by file: the one already there is skipped, the other moves
  const known = names(downloads);
  await drag(ctx, 'K-batch', aim);
  h.check(S, 'a batch: the new file moves, the one already in the folder is left alone', read(`${downloads}/Batch.txt`) === 'batch file\n' && !exists(fixture.batch) && names(downloads).filter((n) => !known.includes(n)).join() === 'Batch.txt', { added: names(downloads).filter((n) => !known.includes(n)) });

  // the Screenshots stack takes files too
  put(fixture.file, 'a screenshot\n');
  put(fixture.folder + '/inside.txt', 'x');
  await source.rows(payloadRows(fixture));
  const shots = itemByTitle(dock, 'Screenshots');
  if (!shots) return h.check(S, 'the Screenshots stack exists', false);
  await drag(ctx, 'A-file', () => centreOf(shots));
  h.check(S, 'a file dropped on Screenshots is moved there', read(`${screenshots}/Fresh.txt`) === 'a screenshot\n' && !exists(fixture.file));
}

async function refusedStep(ctx) {
  const { ext, dock, h, source, downloads, screenshots, fixture, web } = ctx;
  const stack = itemByTitle(dock, 'Downloads');
  const trash = dock._trashIcon;
  if (!stack || !trash) return h.check(S, 'the Downloads stack and the Trash exist', false);
  await source.rows(payloadRows(fixture));
  const before = { downloads: names(downloads), screenshots: names(screenshots), documents: names(ctx.documents) };
  for (const [title, item] of [
    ['a stack', stack],
    ['the Trash', trash],
  ]) {
    for (const row of ['D-chrome', 'E-firefox', 'F-text', 'G-image', 'J-webfile']) {
      let seen;
      const { verdict } = await drag(ctx, row, () => centreOf(item), { during: async () => (seen = hoverState(ext)) });
      h.check(S, `${row} on ${title}: refused (no target, no ring)`, seen.target === null && !seen.ring, seen);
      h.check(S, `${row} on ${title}: the source is told it was not taken`, verdict?.ev === 'cancel', verdict);
    }
  }
  h.check(S, 'refused drops left Downloads, Screenshots and the documents as they were', JSON.stringify(before) === JSON.stringify({ downloads: names(downloads), screenshots: names(screenshots), documents: names(ctx.documents) }));
  h.check(S, 'the stub web server was asked for nothing by link drops on a stack or the Trash', web.requests() === '', { requests: web.requests() });
}

async function trashStep(ctx) {
  const { dock, h, source, fixture } = ctx;
  const trash = dock._trashIcon;
  if (!trash) return h.check(S, 'the Trash exists', false);
  put(fixture.file, 'to the trash\n');
  await source.rows(payloadRows(fixture));
  let seen;
  const { verdict } = await drag(ctx, 'A-file', () => centreOf(trash), {
    during: async () => {
      seen = hoverState(ctx.ext);
      await h.sleep(900);
      await h.shot('dropin-trash-hover');
    },
  });
  h.check(S, 'hovering the Trash: it is the target, with the label Move to Trash', seen.target === 'trash' && seen.ring && seen.label === 'Move to Trash', seen);
  h.check(S, 'a file dropped on the Trash leaves its place', !exists(fixture.file) && verdict?.ev === 'end', verdict);
  const trashed = names(`${GLib.get_user_data_dir()}/Trash/files`);
  h.check(S, 'a file dropped on the Trash is in the trash', trashed.includes('Fresh.txt'), { trashed });
}

async function appStep(ctx) {
  const { dock, h, source, fixture, opened } = ctx;
  const id = 'd2da-drop-viewer.desktop';
  for (let i = 0; i < 20 && !Shell.AppSystem.get_default().lookup_app(id); i++) await h.sleep(250);
  const favorites = Fav.getAppFavorites();
  if (!favorites.getFavorites().some((a) => a.get_id() === id)) favorites.addFavorite(id);
  await h.sleep(2500);
  const icon = dock._icons?.find((i) => i._appwell?.app?.get_id() === id);
  if (!icon) return h.check(S, 'the viewer app is in the dock', false);
  put(fixture.file, 'for the viewer\n');
  await source.rows(payloadRows(fixture));
  GLib.file_set_contents(opened, '');
  let seen;
  await drag(ctx, 'A-file', () => centreOf(icon), { during: async () => (seen = hoverState(ctx.ext)) });
  h.check(S, 'hovering an app: it is the target, labelled Open with', seen.target === 'app' && /^Open with /.test(seen.label ?? ''), seen);
  h.check(S, 'a file dropped on an app opens in it', (read(opened) ?? '').includes(`viewer ${fixture.file}`), { opened: read(opened) });
  GLib.file_set_contents(opened, '');
  await drag(ctx, 'E-firefox', () => centreOf(icon));
  h.check(S, 'a web link dropped on an app opens in it', (read(opened) ?? '').includes(`viewer ${fixture.url}`), { opened: read(opened) });
  GLib.file_set_contents(opened, '');
  const { verdict } = await drag(ctx, 'F-text', () => centreOf(icon));
  h.check(S, 'text dropped on an app is refused', verdict?.ev === 'cancel' && (read(opened) ?? '') === '', { verdict, opened: read(opened) });
}

// With Files on the bus, folders and copies across file systems go to it; plain
// small drops stay with GIO. A mock owns the bus name and records its calls.
async function nautilusStep(ctx) {
  const { ext, dock, h, source, fixture, downloads, work } = ctx;
  const stack = itemByTitle(dock, 'Downloads');
  const trash = dock._trashIcon;
  if (!stack || !trash) return h.check(S, 'the Downloads stack and the Trash exist', false);
  const log = `${work}/dropin/nautilus.log`;
  put(log, '');
  const launcher = new Gio.SubprocessLauncher({ flags: Gio.SubprocessFlags.NONE });
  launcher.setenv('D2DA_NAUT_LOG', log, true);
  const gjs = GLib.find_program_in_path('gjs') ?? '/usr/bin/gjs';
  const mock = launcher.spawnv([gjs, '-m', `${ext.path}/apps/mock-nautilus.js`]);
  try {
    for (let i = 0; i < 40 && !(read(log) ?? '').includes('owned'); i++) await h.sleep(250);
    h.check(S, 'the mock Files owns its bus name', (read(log) ?? '').includes('owned'));
    const calls = () =>
      read(log)
        .split('\n')
        .filter((l) => l && !l.includes('owned'))
        .map((l) => JSON.parse(l));

    put(`${fixture.folder}/inside.txt`, 'inside\n');
    await source.rows(payloadRows(fixture));
    const before = names(downloads);
    await drag(ctx, 'B-folder', () => centreOf(stack));
    const [call] = calls();
    h.check(S, 'a folder dropped on a stack goes to Files: MoveURIs with the folder and the stack', call?.method === 'MoveURIs' && call.uris[0] === uriOf(fixture.folder) && call.dest === uriOf(downloads), call);
    h.check(S, 'Files did the work: this shell moved nothing', JSON.stringify(names(downloads)) === JSON.stringify(before) && exists(fixture.folder), { added: names(downloads).filter((n) => !before.includes(n)) });

    put(fixture.file, 'plain file\n');
    await source.rows(payloadRows(fixture));
    const count = calls().length;
    await drag(ctx, 'A-file', () => centreOf(stack));
    h.check(S, 'a small plain file stays with GIO even when Files is there', calls().length === count && exists(`${downloads}/${GLib.path_get_basename(fixture.file)}`) && !exists(fixture.file), { calls: calls() });

    put(fixture.file, 'to the trash\n');
    await source.rows(payloadRows(fixture));
    await drag(ctx, 'A-file', () => centreOf(trash));
    const last = calls().at(-1);
    h.check(S, 'a file dropped on the Trash goes to Files: TrashURIs', last?.method === 'TrashURIs' && last.uris[0] === uriOf(fixture.file), last);
  } finally {
    mock.force_exit();
  }
}

// A folder dropped between items becomes a stack there; the same folder again
// bounces its item; a folder dropped onto a stack goes into it instead.
async function folderStep(ctx) {
  const { ext, dock, h, source, fixture, documents, downloads } = ctx;
  const settings = ext._settings;
  const entries = () => JSON.parse(settings.get_string('folder-stacks'));
  const downloadsItem = itemByTitle(dock, 'Downloads');
  const shots = itemByTitle(dock, 'Screenshots');
  if (!downloadsItem || !shots) return h.check(S, 'the Downloads and Screenshots stacks exist', false);

  // the bounce answers only for a user who has the open-app animation on
  settings.set_boolean('open-app-animation', true);
  await h.sleep(1000);
  const bounced = [];
  const bounceIcon = dock.animator.bounceIcon;
  dock.animator.bounceIcon = function (appwell, ...rest) {
    bounced.push(appwell);
    return bounceIcon.call(this, appwell, ...rest);
  };
  try {
    const pinned = `${documents}/Pinned Folder`;
    put(`${pinned}/note.txt`, 'a note\n');
    await source.rows(payloadRows({ ...fixture, folder: pinned }));
    const count = entries().length;
    let seen;
    await drag(ctx, 'B-folder', gapAfter(downloadsItem), {
      during: async () => {
        seen = hoverState(ext);
        await h.shot('dropin-folder-gap-marker');
      },
    });
    h.check(S, 'hovering a gap with a folder: the insertion marker is shown, no ring', seen.target === 'dock' && seen.marker && !seen.ring, seen);
    await h.sleep(2500);
    const after = entries();
    h.check(S, 'a folder dropped between items is added to folder-stacks at that place', after.length === count + 1 && after[0].path === pinned, { after });
    h.check(S, 'the new entry has every field explicit: stack, automatic, date-added, no grouping', after[0].display === 'stack' && after[0].view === 'automatic' && after[0].sort === 'date-added' && after[0].group === 'none', after[0]);
    h.check(S, 'the new stack stands between Downloads and Screenshots', JSON.stringify(stackTitles(dock)) === JSON.stringify(['Pinned Folder', 'Screenshots']), { titles: stackTitles(dock) });
    h.check(S, 'the folder is still where it was (a stack shows it, nothing moved)', exists(`${pinned}/note.txt`));
    const added = itemByTitle(dock, 'Pinned Folder');
    h.check(S, 'the new stack is shown as a pile', added?._folderStack?.display === 'stack', { display: added?._folderStack?.display });
    await h.shot('dropin-folder-stack-result');

    // the same folder again: no second item, its item bounces
    bounced.length = 0;
    await source.rows(payloadRows({ ...fixture, folder: pinned }));
    await drag(ctx, 'B-folder', gapAfter(shots));
    h.check(S, 'the same folder dropped again adds nothing', entries().length === count + 1, { entries: entries() });
    h.check(S, 'the item of that folder bounces', added && bounced.includes(added.child), { bounced: bounced.length });

    // a folder dropped ON a stack goes into it
    const second = `${documents}/Second Folder`;
    put(`${second}/inside.txt`, 'second\n');
    await source.rows(payloadRows({ ...fixture, folder: second }));
    await drag(ctx, 'B-folder', () => centreOf(downloadsItem));
    h.check(S, 'a folder dropped ON a stack moves into it', read(`${downloads}/Second Folder/inside.txt`) === 'second\n' && !exists(second), { names: names(downloads).filter((n) => n.startsWith('Second')) });
    h.check(S, 'a folder dropped ON a stack is not added to folder-stacks', entries().length === count + 1, { entries: entries() });

    // text has no place between items
    const known = entries();
    const { verdict } = await drag(ctx, 'F-text', gapAfter(downloadsItem), { during: async () => (seen = hoverState(ext)) });
    h.check(S, 'text in a gap: refused, no marker', seen.target === null && !seen.marker && verdict?.ev === 'cancel', { seen, verdict });
    h.check(S, 'text in a gap changes nothing', JSON.stringify(entries()) === JSON.stringify(known));
  } finally {
    dock.animator.bounceIcon = bounceIcon;
  }
}

// A launcher dropped between favourites is pinned at that place; one already
// pinned is not added again; a link dropped on an app opens in it.
async function favoriteStep(ctx) {
  const { ext, dock, h, source, fixture, opened } = ctx;
  const favorites = Fav.getAppFavorites();
  const ids = () => favorites.getFavorites().map((a) => a.get_id());
  const settingsIds = () => new Gio.Settings({ schema_id: 'org.gnome.shell' }).get_strv('favorite-apps');
  const viewer = 'd2da-drop-viewer.desktop';
  const terminal = 'd2da-visual-terminal.desktop';
  const iconOf = (id) => dock._icons?.find((i) => i._appwell?.app?.get_id() === id);
  const launcher = (name) => {
    const path = `${GLib.get_user_data_dir()}/applications/${name}`;
    put(path, `[Desktop Entry]\nType=Application\nName=${name}\nExec=true\nIcon=${GLib.get_user_data_dir()}/icons-fixture/calc.svg\n`);
    return path;
  };
  const extra = launcher('d2da-drop-extra.desktop');
  const extra2 = launcher('d2da-drop-extra2.desktop');
  for (let i = 0; i < 40 && !(Shell.AppSystem.get_default().lookup_app('d2da-drop-extra.desktop') && Shell.AppSystem.get_default().lookup_app('d2da-drop-extra2.desktop')); i++) await h.sleep(250);
  // a clean start: the two favourites the scenario began with
  new Gio.Settings({ schema_id: 'org.gnome.shell' }).set_strv('favorite-apps', [viewer, terminal]);
  await h.sleep(2500);
  const start = ids();
  if (!iconOf(viewer) || !iconOf(terminal)) return h.check(S, 'the viewer and terminal favourites are in the dock', false, start);

  ext._settings.set_boolean('open-app-animation', true);
  const bounced = [];
  const bounceIcon = dock.animator.bounceIcon;
  dock.animator.bounceIcon = function (appwell, ...rest) {
    bounced.push(appwell);
    return bounceIcon.call(this, appwell, ...rest);
  };
  try {
    // between two favourites: pinned there
    await source.rows(payloadRows({ ...fixture, desktop: extra }));
    let seen;
    await drag(ctx, 'C-desktop', () => gapAfter(iconOf(viewer))(), {
      during: async () => {
        seen = hoverState(ext);
        await h.shot('dropin-favorite-gap-marker');
      },
    });
    h.check(S, 'hovering a gap with a launcher: the insertion marker is shown', seen.target === 'dock' && seen.marker, seen);
    await h.sleep(2500);
    h.check(S, 'a launcher dropped between two favourites is pinned there', JSON.stringify(ids()) === JSON.stringify([viewer, 'd2da-drop-extra.desktop', terminal]), { ids: ids() });
    h.check(S, 'favorite-apps holds it in that order', JSON.stringify(settingsIds()) === JSON.stringify([viewer, 'd2da-drop-extra.desktop', terminal]), { settings: settingsIds() });
    h.check(S, 'the new favourite stands between the two in the dock', !!iconOf('d2da-drop-extra.desktop') && rectOf(iconOf(viewer)).x < rectOf(iconOf('d2da-drop-extra.desktop')).x && rectOf(iconOf('d2da-drop-extra.desktop')).x < rectOf(iconOf(terminal)).x);
    await h.shot('dropin-favorite-result');

    // already pinned: no second one, its icon bounces
    bounced.length = 0;
    await source.rows(payloadRows({ ...fixture, desktop: extra }));
    await drag(ctx, 'C-desktop', () => gapAfter(iconOf(terminal))());
    h.check(S, 'a favourite dropped again is not added twice', ids().filter((id) => id === 'd2da-drop-extra.desktop').length === 1 && ids().length === 3, { ids: ids() });
    h.check(S, 'its icon bounces', bounced.includes(iconOf('d2da-drop-extra.desktop')?.child), { bounced: bounced.length });

    // a second launcher dropped among the stacks is appended to the favourites
    await source.rows(payloadRows({ ...fixture, desktop: extra2 }));
    await drag(ctx, 'C-desktop', () => gapAfter(itemByTitle(dock, 'Downloads'))());
    await h.sleep(2500);
    h.check(S, 'a launcher dropped on the group side joins the end of the favourites', JSON.stringify(ids()) === JSON.stringify([viewer, 'd2da-drop-extra.desktop', terminal, 'd2da-drop-extra2.desktop']), { ids: ids() });

    // a launcher that no applications folder holds is no application: nothing is pinned
    await source.rows(payloadRows(fixture));
    const known = ids();
    await drag(ctx, 'C-desktop', () => gapAfter(iconOf(viewer))());
    await h.sleep(1500);
    h.check(S, 'a launcher outside the applications folders is not pinned', JSON.stringify(ids()) === JSON.stringify(known), { ids: ids() });

    // a web link and a plain URL on an app icon open in it
    GLib.file_set_contents(opened, '');
    await drag(ctx, 'D-chrome', () => centreOf(iconOf(viewer)));
    h.check(S, 'a URL list (Chrome) dropped on an app opens the URL in it', (read(opened) ?? '').includes(`viewer ${fixture.url}`), { opened: read(opened) });
  } finally {
    dock.animator.bounceIcon = bounceIcon;
  }
}
