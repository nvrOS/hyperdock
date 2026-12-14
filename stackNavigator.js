'use strict';

// stackNavigator.js - the folder levels of one open Grid dropdown and the
// files of each (docs/STACKS.md, "Folders inside a Grid dropdown").
//
// stackNav.js (pure) keeps the path stack; this keeps next to it the listing
// of every level that is open, so going back is instant and shows what the
// level showed, and does the asynchronous part: listing a sub-folder when it is
// entered. The panel owns the actors; after `enter` says ENTERED or `back` says
// true, it rebuilds its content from `files`, `title` and `path`.
//
// Only one change is in flight: a newer `enter` cancels the work of an older
// one and the older reports SUPERSEDED, so two quick clicks end in the second
// folder whichever listing finishes first.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { back, backTo, createNav, current, depth, enter, isFolder, isRoot } from './stackNav.js';

Gio._promisify(Gio.File.prototype, 'query_info_async');

// "device:inode" of the folder at `path` with symlinks followed, null when it
// cannot be read. Asynchronous: a folder on a share that stopped answering
// must not freeze the shell. Rejects when `cancellable` is cancelled.
async function folderId(path, cancellable) {
  try {
    const info = await Gio.File.new_for_path(path).query_info_async(
      'unix::device,unix::inode',
      Gio.FileQueryInfoFlags.NONE,
      GLib.PRIORITY_DEFAULT,
      cancellable
    );
    return `${info.get_attribute_uint32('unix::device')}:${info.get_attribute_uint64('unix::inode')}`;
  } catch (error) {
    if (!(error instanceof GLib.Error)) throw error;
    if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) throw error;
    return null;
  }
}

// What `enter` resolves to.
export const ENTERED = 'entered';
// `item` is not a folder, or is the folder the level already shows
export const NOT_ENTERED = 'not-entered';
// the folder could not be read; the level stays as it is
export const UNREADABLE = 'unreadable';
// a newer change took over while this one was still being read
export const SUPERSEDED = 'superseded';

export class StackNavigator {
  // root: { path, title, files } the stack's own folder and its listing;
  // listLevel(path, cancellable): Promise<{ files }> as stackFolder.listFolder
  // answers, rejecting with a GLib.Error when the folder cannot be read; throws
  // when the root's path is not absolute
  constructor({ root, listLevel }) {
    this._listLevel = listLevel;
    this._nav = createNav(root);
    if (this._nav === null) throw new Error(`StackNavigator needs an absolute folder path, got ${root?.path}`);
    this._listings = [{ files: root.files }];
    this._pending = null;
    // the file-system identity of each level (see _loopLevel), filled on demand
    this._ids = [];
  }

  get isRoot() {
    return isRoot(this._nav);
  }

  get canGoBack() {
    return !isRoot(this._nav);
  }

  get depth() {
    return depth(this._nav);
  }

  get title() {
    return current(this._nav).title;
  }

  get path() {
    return current(this._nav).path;
  }

  get files() {
    return this._listings[this._listings.length - 1].files;
  }

  // Goes into the sub-folder `item`. Resolves ENTERED when the level changed;
  // NOT_ENTERED when `item` is not a folder or is where the level already is;
  // UNREADABLE when its listing failed (the caller can open it elsewhere);
  // SUPERSEDED when a newer change took over.
  async enter(item) {
    if (!isFolder(item)) return NOT_ENTERED;
    const next = enter(this._nav, item);
    if (next === this._nav) return NOT_ENTERED;
    // a folder already on the way, however it was reached (a symlink back up),
    // is a step back, not a new level
    this._cancelPending();
    const cancellable = new Gio.Cancellable();
    this._pending = cancellable;
    let loop;
    try {
      loop = await this._loopLevel(item.path, cancellable);
    } catch (error) {
      if (!(error instanceof GLib.Error)) throw error;
      return SUPERSEDED;
    } finally {
      if (this._pending === cancellable) this._pending = null;
    }
    if (cancellable.is_cancelled()) return SUPERSEDED;
    if (loop === this._nav.stack.length - 1) return NOT_ENTERED;
    if (loop >= 0) return this._settle(backTo(this._nav, loop), null) ? ENTERED : SUPERSEDED;
    const listing = await this._list(current(next).path);
    if (listing === SUPERSEDED || listing === UNREADABLE) return listing;
    return this._settle(next, listing) ? ENTERED : SUPERSEDED;
  }

  // The index of the open level that is the very folder at `path` (same device
  // and inode, so a symlink to an ancestor counts), or -1. Rejects when
  // `cancellable` is cancelled.
  async _loopLevel(path, cancellable) {
    const id = await folderId(path, cancellable);
    if (id === null) return -1;
    for (let i = 0; i < this._nav.stack.length; i++) {
      if (this._ids[i] === undefined) {
        const levelId = await folderId(this._nav.stack[i].path, cancellable);
        if (cancellable.is_cancelled()) return -1;
        this._ids[i] = levelId;
      }
      if (this._ids[i] === id) return i;
    }
    return -1;
  }

  // One level up from the cached listing of that level; false at the root.
  back() {
    if (isRoot(this._nav)) return false;
    this._cancelPending();
    return this._settle(back(this._nav), null);
  }

  // Cancels what is running; nothing a listing delivers later takes effect.
  destroy() {
    this._cancelPending();
    this._destroyed = true;
  }

  _cancelPending() {
    this._pending?.cancel();
    this._pending = null;
  }

  // The listing of `path`; SUPERSEDED when it was replaced, UNREADABLE when
  // it cannot be read.
  async _list(path) {
    this._cancelPending();
    const cancellable = new Gio.Cancellable();
    this._pending = cancellable;
    try {
      const listing = await this._listLevel(path, cancellable);
      return cancellable.is_cancelled() ? SUPERSEDED : listing;
    } catch (error) {
      if (!(error instanceof GLib.Error)) throw error;
      return cancellable.is_cancelled() ? SUPERSEDED : UNREADABLE;
    } finally {
      if (this._pending === cancellable) this._pending = null;
    }
  }

  // Takes `next` as the nav; `listing` is the new top level's (null when the
  // level was listed already). A cancelled listing does not take effect.
  _settle(next, listing) {
    if (this._destroyed) return false;
    this._nav = next;
    this._listings.length = depth(next) + 1;
    this._ids.length = Math.min(this._ids.length, depth(next) + 1);
    if (listing) this._listings[this._listings.length - 1] = listing;
    return true;
  }
}
