// What GIO knows about the files of a drop: the facts dropClassify.js and
// stackTransfer.js decide from (a folder or not, an image or a launcher, which
// file system, which names the destination already holds).
//
// Accessed via: fileDrops.js while a drag hovers (the kinds behind the cursor)
// and when it is dropped; dropActions.js for the transfer.
//
// Assumptions: a URI that is not file: is never queried. GIO would ask the
// network for an http: URI, and a drop must cause no request.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { classifyFile } from './dropClassify.js';

const ATTRIBUTES = 'standard::type,standard::content-type,id::filesystem';
const FILE_SCHEME = 'file:';

function queryInfo(file, follow) {
  return new Promise((resolve) => {
    file.query_info_async(
      ATTRIBUTES,
      follow ? Gio.FileQueryInfoFlags.NONE : Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
      GLib.PRIORITY_DEFAULT,
      null,
      (f, res) => {
        try {
          resolve(f.query_info_finish(res));
        } catch {
          // gone or unreadable: the transfer reports its own error
          resolve(null);
        }
      }
    );
  });
}

// -> { uri, path, realPath, parent, isDir, contentType, isLocal, fsId, kind }
//    path, realPath and parent are null for a URI that is not a local file;
//    kind is a classifyFile result. realPath and parent have every symlink
//    resolved, so one folder has one name however a drop reached it. `follow`
//    asks about what a symlink points to (a destination folder: its file
//    system is the target's, not the link's); a dropped file is the link itself.
export async function inspectFile(file, { follow = false } = {}) {
  const uri = file.get_uri();
  if (!uri.startsWith(FILE_SCHEME) || !file.is_native()) {
    return {
      uri,
      path: null,
      realPath: null,
      parent: null,
      isDir: false,
      contentType: null,
      isLocal: false,
      fsId: null,
      kind: 'remote',
    };
  }
  const info = await queryInfo(file, follow);
  const isDir = info?.get_file_type() === Gio.FileType.DIRECTORY;
  const contentType = info?.get_content_type() ?? null;
  const path = file.get_path();
  const parent = file.get_parent()?.get_path() ?? null;
  return {
    uri,
    path,
    realPath: realPath(path),
    parent: parent === null ? null : realPath(parent),
    isDir,
    contentType,
    isLocal: true,
    fsId: info?.get_attribute_string('id::filesystem') ?? null,
    kind: classifyFile(uri, { isDir, contentType, isLocal: true }),
  };
}

export const inspectUris = (uris) =>
  Promise.all(uris.map((uri) => inspectFile(Gio.File.new_for_uri(uri))));

// the names of what `dir` holds, as a Set
export function childNames(dir) {
  return new Promise((resolve) => {
    dir.enumerate_children_async(
      'standard::name',
      Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
      GLib.PRIORITY_DEFAULT,
      null,
      (d, res) => {
        const names = new Set();
        let children;
        try {
          children = d.enumerate_children_finish(res);
        } catch {
          resolve(names);
          return;
        }
        const next = () =>
          children.next_files_async(64, GLib.PRIORITY_DEFAULT, null, (c, r) => {
            let infos;
            try {
              infos = c.next_files_finish(r);
            } catch {
              infos = [];
            }
            infos.forEach((info) => names.add(info.get_name()));
            if (infos.length > 0) {
              next();
              return;
            }
            children.close_async(GLib.PRIORITY_DEFAULT, null, () => {});
            resolve(names);
          });
        next();
      }
    );
  });
}

const MAX_LINK_DEPTH = 40;

// A path with every symlink resolved, as realpath(3) gives it, so one folder
// has one name however it was reached. A path that cannot be resolved (a link
// loop, a missing part) is returned as it was given.
export function realPath(path, depth = 0) {
  let resolved = '/';
  for (const part of GLib.canonicalize_filename(path, '/').split('/').filter(Boolean)) {
    resolved = GLib.build_filenamev([resolved, part]);
    let target;
    try {
      target = GLib.file_read_link(resolved);
    } catch {
      continue; // not a link
    }
    if (depth >= MAX_LINK_DEPTH) return path;
    resolved = realPath(GLib.canonicalize_filename(target, GLib.path_get_dirname(resolved)), depth + 1);
  }
  return resolved;
}
