// Carries out what stackTransfer.js planned: through Files
// (org.gnome.Nautilus.FileOperations2, which brings its own progress and
// conflict dialogs) or through GIO, with the same keep-both naming.
//
// Accessed via: dropActions.js ('move-or-copy'), after the plan and the names
// were decided.
//
// Assumptions: entries carry the `name` withNames() gave them, so no overwrite
// flag is ever passed; a destination that appeared in the meantime is a failure
// the caller reports. Everything is asynchronous, a big copy must not block the
// compositor.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const NAUTILUS_BUS = 'org.gnome.Nautilus';
const NAUTILUS_PATH = '/org/gnome/Nautilus/FileOperations2';
const NAUTILUS_IFACE = 'org.gnome.Nautilus.FileOperations2';
// a copy of a link is the file it points to, a move of a link is the link
const COPY_FLAGS = Gio.FileCopyFlags.ALL_METADATA;
const MOVE_FLAGS =
  Gio.FileCopyFlags.NOFOLLOW_SYMLINKS | Gio.FileCopyFlags.ALL_METADATA;

function callAsync(connection, ...args) {
  return new Promise((resolve, reject) => {
    connection.call(...args, null, (c, res) => {
      try {
        resolve(c.call_finish(res));
      } catch (e) {
        reject(e);
      }
    });
  });
}

export async function nautilusOwned() {
  try {
    const reply = await callAsync(
      Gio.DBus.session,
      'org.freedesktop.DBus',
      '/org/freedesktop/DBus',
      'org.freedesktop.DBus',
      'NameHasOwner',
      new GLib.Variant('(s)', [NAUTILUS_BUS]),
      null,
      Gio.DBusCallFlags.NONE,
      -1
    );
    return reply.deepUnpack()[0];
  } catch {
    return false;
  }
}

function platformData() {
  return {
    'parent-handle': new GLib.Variant('s', ''),
    timestamp: new GLib.Variant('u', global.get_current_time()),
    'window-position': new GLib.Variant('s', 'center'),
  };
}

// method: 'MoveURIs' | 'CopyURIs' | 'TrashURIs'; destUri is ignored by trash
export function nautilusCall(method, uris, destUri) {
  const args =
    method === 'TrashURIs'
      ? new GLib.Variant('(asa{sv})', [uris, platformData()])
      : new GLib.Variant('(assa{sv})', [uris, destUri, platformData()]);
  return callAsync(
    Gio.DBus.session,
    NAUTILUS_BUS,
    NAUTILUS_PATH,
    NAUTILUS_IFACE,
    method,
    args,
    null,
    Gio.DBusCallFlags.NONE,
    -1
  );
}

// ---- GIO ---------------------------------------------------------------------

const promisify = (start, finish) => (file, ...args) =>
  new Promise((resolve, reject) => {
    start(file, ...args, (f, res) => {
      try {
        resolve(finish(f, res));
      } catch (e) {
        reject(e);
      }
    });
  });

const copyFile = promisify(
  (src, dst, cb) =>
    src.copy_async(dst, COPY_FLAGS, GLib.PRIORITY_DEFAULT, null, null, cb),
  (f, res) => f.copy_finish(res)
);
const moveFile = promisify(
  (src, dst, cb) =>
    src.move_async(dst, MOVE_FLAGS, GLib.PRIORITY_DEFAULT, null, null, cb),
  (f, res) => f.move_finish(res)
);
const makeDirectory = promisify(
  (dir, cb) => dir.make_directory_async(GLib.PRIORITY_DEFAULT, null, cb),
  (f, res) => f.make_directory_finish(res)
);
const deleteFile = promisify(
  (file, cb) => file.delete_async(GLib.PRIORITY_DEFAULT, null, cb),
  (f, res) => f.delete_finish(res)
);
const listChildren = promisify(
  (dir, cb) =>
    dir.enumerate_children_async(
      'standard::name,standard::type',
      Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
      GLib.PRIORITY_DEFAULT,
      null,
      cb
    ),
  (f, res) => f.enumerate_children_finish(res)
);
const nextInfos = promisify(
  (children, cb) => children.next_files_async(64, GLib.PRIORITY_DEFAULT, null, cb),
  (c, res) => c.next_files_finish(res)
);

async function childrenOf(dir) {
  const children = await listChildren(dir);
  const infos = [];
  for (let batch = await nextInfos(children); batch.length; batch = await nextInfos(children)) {
    infos.push(...batch);
  }
  children.close_async(GLib.PRIORITY_DEFAULT, null, () => {});
  return infos;
}

// GIO copies one file; a folder is copied entry by entry. `copied` collects
// the source files and folders in the order they were copied.
async function copyTree(src, dst, isDir, copied = []) {
  if (!isDir) {
    await copyFile(src, dst);
    copied.push(src);
    return copied;
  }
  await makeDirectory(dst);
  copied.push(src);
  for (const info of await childrenOf(src)) {
    const name = info.get_name();
    await copyTree(
      src.get_child(name),
      dst.get_child(name),
      info.get_file_type() === Gio.FileType.DIRECTORY,
      copied
    );
  }
  return copied;
}

// Deletes what copyTree copied, children before their folders. A file that
// appeared in the source meanwhile (a download finishing) was not copied and
// stays: its folder then cannot be deleted, which the caller reports.
async function deleteCopied(copied) {
  for (const file of copied.reverse()) await deleteFile(file);
}

async function moveTree(src, dst, isDir) {
  try {
    await moveFile(src, dst);
  } catch (e) {
    // a folder across file systems cannot be renamed, GIO says so
    if (!isDir || !e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.WOULD_RECURSE)) throw e;
    await deleteCopied(await copyTree(src, dst, true));
  }
}

// op: 'move' | 'copy'; entries: planned entries with `name`; destDir: Gio.File
// -> { items: [{ from, to }] what was done (absolute paths),
//      failures: [{ uri, message }] }
export async function transferViaGio(op, entries, destDir) {
  const items = [];
  const failures = [];
  for (const { source, name } of entries) {
    const src = Gio.File.new_for_path(source.path);
    const dst = destDir.get_child(name);
    try {
      if (op === 'move') await moveTree(src, dst, source.isDir);
      else await copyTree(src, dst, source.isDir);
      items.push({ from: source.path, to: dst.get_path() });
    } catch (e) {
      failures.push({ uri: source.uri, message: e.message });
    }
  }
  return { items, failures };
}

// Files moves or copies to its own conflict rules
export function transferViaNautilus(op, entries, destDir) {
  return nautilusCall(
    op === 'move' ? 'MoveURIs' : 'CopyURIs',
    entries.map((e) => e.source.uri),
    destDir.get_uri()
  );
}
