'use strict';

// What a dropdown needs to know about the sub-folders it shows without
// entering them: how many items each holds (the badge of a folder cell,
// stackNav.countLabel) and which are the newest (the pile of the cell,
// stackFolderPile.js).
//
// Peeking is asynchronous and cheap by design: only the names, hidden flags,
// types and dates are asked for, a folder is read until COUNT_CAP visible
// entries are seen (at most PEEK_ENTRIES entries of any kind), at most LIMIT
// folders are read at once, and a folder is read once per peeker however many
// cells ask (stackJobQueue.js). A dropdown with a hundred sub-folders
// therefore never queues a hundred directory reads at the same time, and the
// reads that finish after the dropdown closed are dropped.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { StackJobQueue } from './stackJobQueue.js';
import { COUNT_SHOWN } from './stackNav.js';
import { PILE_MAX } from './stackModel.js';

Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async');

// the largest count reported: one past what the badge writes out, so that
// "99+" is known (stackNav.countLabel)
export const COUNT_CAP = COUNT_SHOWN + 1;
// the most entries (hidden ones too) one folder is read for. In a folder of
// more entries than this the newest items are the newest of those read, in
// directory order: a pile that is a little off in a folder of thousands beats
// reading all of it. The count stops at COUNT_CAP visible entries, which is
// what the badge needs, so hidden entries only matter in a folder that is
// mostly hidden files
const PEEK_ENTRIES = 5000;
// the items of a pile
export const NEWEST_MAX = PILE_MAX;
// entries per next_files_async round trip
const CHUNK = 64;
const LIMIT = 3;
// fast-content-type goes by the name only: an empty or unreadable file still has a type
const ATTRIBUTES = [
  Gio.FILE_ATTRIBUTE_STANDARD_NAME,
  Gio.FILE_ATTRIBUTE_STANDARD_IS_HIDDEN,
  Gio.FILE_ATTRIBUTE_STANDARD_FAST_CONTENT_TYPE,
  Gio.FILE_ATTRIBUTE_TIME_MODIFIED,
].join(',');

// `newest` with `entry` in it when it is among the NEWEST_MAX newest
function withNewest(newest, entry) {
  if (newest.length === NEWEST_MAX && entry.modified <= newest[NEWEST_MAX - 1].modified) return newest;
  return [...newest, entry].sort((a, b) => b.modified - a.modified).slice(0, NEWEST_MAX);
}

export class FolderPeeker {
  constructor() {
    this._jobs = new StackJobQueue({
      limit: LIMIT,
      label: 'stack folder peek',
      run: (path, args, cancellable) => this._read(path, cancellable),
    });
  }

  get limit() {
    return this._jobs.limit;
  }

  // the most reads that ever ran together (what the check looks at)
  get peakRunning() {
    return this._jobs.peakRunning;
  }

  // Calls `done({ count, newest })` for the folder `path`: the visible entries
  // (at most COUNT_CAP) and the newest of them as `{ path, name, type,
  // modified }`, newest first; or `done(null)` when the folder cannot be read.
  // A folder read before answers at once. Returns the function that withdraws
  // the question (a folder nobody waits for that is not being read is skipped).
  peek(path, done) {
    return this._jobs.ask(path, null, done);
  }

  // null for a folder that cannot be read (gone, a file, no permission, an I/O
  // error half way); rejects only when the peeker is destroyed
  async _read(path, cancellable) {
    let enumerator;
    try {
      enumerator = await Gio.File.new_for_path(path).enumerate_children_async(
        ATTRIBUTES,
        Gio.FileQueryInfoFlags.NONE,
        GLib.PRIORITY_LOW,
        cancellable
      );
    } catch (error) {
      if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) throw error;
      return null;
    }
    let seen = 0;
    let count = 0;
    let newest = [];
    try {
      while (count < COUNT_CAP && seen < PEEK_ENTRIES) {
        const infos = await enumerator.next_files_async(CHUNK, GLib.PRIORITY_LOW, cancellable);
        if (infos.length === 0) break;
        for (const info of infos) {
          seen++;
          if (info.get_is_hidden()) continue;
          count++;
          const name = info.get_name();
          newest = withNewest(newest, {
            path: GLib.build_filenamev([path, name]),
            name,
            type: info.get_attribute_string(Gio.FILE_ATTRIBUTE_STANDARD_FAST_CONTENT_TYPE),
            modified: info.get_attribute_uint64(Gio.FILE_ATTRIBUTE_TIME_MODIFIED),
          });
        }
      }
    } catch (error) {
      if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) throw error;
      return null;
    } finally {
      enumerator.close_async(GLib.PRIORITY_LOW, null).catch(() => {});
    }
    return { count: Math.min(count, COUNT_CAP), newest };
  }

  // Drops every pending question; nothing is delivered afterwards.
  destroy() {
    this._jobs.destroy();
  }
}
