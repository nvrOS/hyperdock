'use strict';

// The file that remembers when each app was first seen installed
// ($XDG_DATA_HOME/hyperdock/app-first-seen.json) and the launcher file's own time
// it is seeded from. The rules are pure (appFirstSeen.js); this is the part that
// touches the disk. The extension makes one holder (createFirstSeenHolder) and hands
// it to the apps icon's pile (appGridPile.js) and the launcher screen
// (launcherCatalog.js), so the icon and the screen agree on what is new.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { parseFirstSeen, serializeFirstSeen } from './appFirstSeen.js';
import { FirstSeenHolder } from './appFirstSeenHolder.js';

// The launcher file's own time: its inode change time (a package manager writes
// it when it unpacks the file, an upgrade too) or the modification time.
export function launcherTime(path) {
  try {
    const info = Gio.File.new_for_path(path).query_info(
      'time::changed,time::modified',
      Gio.FileQueryInfoFlags.NONE,
      null
    );
    return Math.max(
      info.get_attribute_uint64('time::changed'),
      info.get_attribute_uint64('time::modified')
    );
  } catch {
    return 0;
  }
}

const FIRST_SEEN_FILE = GLib.build_filenamev([
  GLib.get_user_data_dir(),
  'hyperdock',
  'app-first-seen.json',
]);

function loadFirstSeen() {
  try {
    const [, bytes] = GLib.file_get_contents(FIRST_SEEN_FILE);
    return parseFirstSeen(new TextDecoder().decode(bytes));
  } catch {
    return parseFirstSeen('');
  }
}

function saveFirstSeen(state) {
  try {
    GLib.mkdir_with_parents(GLib.path_get_dirname(FIRST_SEEN_FILE), 0o755);
    GLib.file_set_contents(FIRST_SEEN_FILE, serializeFirstSeen(state));
  } catch (e) {
    console.error('d2da: app first seen', e);
  }
}

export function createFirstSeenHolder() {
  return new FirstSeenHolder({
    load: loadFirstSeen,
    save: saveFirstSeen,
    now: () => Math.floor(GLib.get_real_time() / 1e6),
  });
}
