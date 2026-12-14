// gjs -m tests/stack_file_ops_check.js - the Gio file operations of the stack dropdown
// (trash and undo byte for byte, keep-both on collisions, move, copy, rename, new
// folder, permanent delete, failures, paste), run for real against a temporary folder.
// The Trash is a private one: HOME and XDG_DATA_HOME point into the temporary folder
// and the private Trash directory is read directly (GVfs would show the user's own
// Trash). Set D2DA_CHECK_GVFS=1 and start the check under `dbus-run-session` with a
// private HOME and XDG_DATA_HOME to run the same checks through GVfs `trash:///`.
// Exits 1 on failure.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { createChecker } from './harness.js';

const { check, finish } = createChecker();

const viaGvfs = GLib.getenv('D2DA_CHECK_GVFS') === '1';
const root = GLib.dir_make_tmp('d2da-fileops-XXXXXX');
// GIO trashes into the home Trash only for a file on the home directory's device.
// GLib caches both directories at first use and GVfs lives in another process, so
// the GVfs variant takes the launcher's private ones; the default sets its own
// before anything asks.
if (!viaGvfs) {
  GLib.mkdir_with_parents(`${root}/home`, 0o755);
  GLib.setenv('HOME', `${root}/home`, true);
  GLib.setenv('XDG_DATA_HOME', `${root}/share`, true);
}
// refuse to trash anything unless the Trash in use is a private one (this must
// never touch the user's own Trash)
const privateData = viaGvfs
  ? GLib.get_user_data_dir().startsWith(`${GLib.get_tmp_dir()}/`)
  : GLib.get_user_data_dir() === `${root}/share` && GLib.get_home_dir() === `${root}/home`;
if (!privateData) {
  print(`FAIL the data dir is ${GLib.get_user_data_dir()} and home ${GLib.get_home_dir()}, not private ones: nothing was run`);
  imports.system.exit(1);
}

const { StackFileOps, listLocalTrash } = await import('../stackFileOps.js');
// GVfs cannot be redirected after gjs started (it already talks to the real session
// bus, so `trash:///` would be the user's own Trash): the default checks list the
// private Trash directory instead
const trashLister = GLib.getenv('D2DA_CHECK_GVFS') === '1' ? undefined : listLocalTrash;

const enc = new TextEncoder();
const write = (path, text) => {
  GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
  GLib.file_set_contents(path, typeof text === 'string' ? enc.encode(text) : text);
};
const read = (path) => GLib.file_get_contents(path)[1];
const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const exists = (path) => GLib.file_test(path, GLib.FileTest.EXISTS);
const names = (dir) => {
  const out = [];
  const en = Gio.File.new_for_path(dir).enumerate_children('standard::name', 0, null);
  for (let i = en.next_file(null); i; i = en.next_file(null)) out.push(i.get_name());
  return out.sort();
};
function removeTree(path) {
  const file = Gio.File.new_for_path(path);
  const type = file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
  if (type === Gio.FileType.DIRECTORY) {
    GLib.chmod(path, 0o755);
    names(path).forEach((name) => removeTree(`${path}/${name}`));
  }
  file.delete(null);
}
// a repeatable binary blob: every byte value, so a text-only copy would corrupt it
const blob = (seed) => Uint8Array.from({ length: 5000 }, (_, i) => (i * 31 + seed) % 256);

function fakes() {
  const toasts = [];
  const asked = [];
  const state = { answer: true };
  const clip = { cleared: 0, payload: null, read: async () => clip.payload, clearClipboard: () => clip.cleared++ };
  const toast = {
    show: (text, options = {}) => toasts.push({ text, ...options }),
  };
  const dialogs = {
    confirmDelete: async (list, options) => {
      asked.push({ names: list, ...options });
      return state.answer;
    },
  };
  return { ops: new StackFileOps({ toast, dialogs, clipboard: clip, trashLister }), toasts, asked, state, clip };
}
const last = (toasts) => toasts[toasts.length - 1];

const dir = `${root}/work`;
write(`${dir}/.keep`, '');

try {
  // ---- trash, then undo: byte for byte ----
  {
    const { ops, toasts } = fakes();
    const original = blob(1);
    write(`${dir}/a.bin`, original);
    const gone = await ops.trash([`${dir}/a.bin`]);
    check(gone.length === 1 && gone[0] === `${dir}/a.bin`, 'trash resolves to the trashed path');
    check(!exists(`${dir}/a.bin`), 'The file is gone from its folder');
    check(ops.canUndo(), 'The trash is logged');
    check(
      last(toasts).text === 'Moved 1 item to Trash' && last(toasts).actionLabel === 'Undo' && !last(toasts).error,
      'The toast says Moved 1 item to Trash with an Undo button'
    );
    check(await ops.undo() === true, 'undo() resolves true');
    check(exists(`${dir}/a.bin`) && sameBytes(read(`${dir}/a.bin`), original), 'Undo restores the file byte for byte');
    check(last(toasts).actionLabel === 'Redo', 'After an undo the toast offers Redo');
    check(ops.canRedo() && !ops.canUndo(), 'The log moved the entry to redo');
    check(await ops.redo() === true && !exists(`${dir}/a.bin`), 'Redo trashes it again');
    check(await ops.undo() === true && sameBytes(read(`${dir}/a.bin`), original), 'and a second undo restores it again');
    await ops.trash([`${dir}/a.bin`]);
    ops.log.clear();
  }

  // ---- collision on restore keeps both ----
  {
    const { ops } = fakes();
    const old = blob(2);
    write(`${dir}/c.bin`, old);
    await ops.trash([`${dir}/c.bin`]);
    write(`${dir}/c.bin`, 'newer file');
    check(await ops.undo() === true, 'Undo with the name taken succeeds');
    check(sameBytes(read(`${dir}/c 2.bin`), old), 'The restored file has its bytes');
    check(names(dir).includes('c 2.bin'), 'The restored file is "c 2.bin"');
    check(new TextDecoder().decode(read(`${dir}/c.bin`)) === 'newer file', 'The file that took the name is untouched');
    check(await ops.redo() === true && !exists(`${dir}/c 2.bin`), 'Redo trashes the file that was restored as "c 2.bin"');
    check(await ops.undo() === true && names(dir).includes('c 2.bin'), 'and undoing that redo restores the same name');
  }

  // ---- two trashed files with one original path come back as what they were ----
  {
    const { ops } = fakes();
    write(`${dir}/x.txt`, 'first');
    await ops.trash([`${dir}/x.txt`]);
    write(`${dir}/x.txt`, 'second');
    await ops.trash([`${dir}/x.txt`]);
    await ops.undo();
    check(new TextDecoder().decode(read(`${dir}/x.txt`)) === 'second', 'The newest trashed x.txt comes back first');
    await ops.undo();
    check(new TextDecoder().decode(read(`${dir}/x 2.txt`)) === 'first', 'and the older one keeps its own content as "x 2.txt"');
    ops.log.clear();
  }

  // ---- a folder and several items in one entry ----
  {
    const { ops, toasts } = fakes();
    write(`${dir}/d/inner/f.txt`, 'inside');
    write(`${dir}/s1.txt`, '1');
    const gone = await ops.trash([`${dir}/d`, `${dir}/s1.txt`]);
    check(gone.length === 2 && !exists(`${dir}/d`), 'A folder and a file are trashed together');
    check(last(toasts).text === 'Moved 2 items to Trash', 'One toast for the batch');
    await ops.undo();
    check(new TextDecoder().decode(read(`${dir}/d/inner/f.txt`)) === 'inside' && exists(`${dir}/s1.txt`), 'One undo restores both, the folder with its content');
    ops.log.clear();
  }

  // ---- move and copy: keep both, never overwrite ----
  {
    const { ops, toasts } = fakes();
    write(`${dir}/m/a.png`, 'target');
    write(`${dir}/src/a.png`, 'moving');
    write(`${dir}/src/b.png`, 'plain');
    const landed = await ops.move([`${dir}/src/a.png`, `${dir}/src/b.png`], `${dir}/m`);
    check(landed.length === 2 && landed[0] === `${dir}/m/a 2.png` && landed[1] === `${dir}/m/b.png`, 'Move returns the real destinations (a collision becomes "a 2.png")');
    check(new TextDecoder().decode(read(`${dir}/m/a.png`)) === 'target', 'The file that was there is not overwritten');
    check(last(toasts).text === 'Moved 2 items', 'Move toast text');
    check(await ops.undo() === true && exists(`${dir}/src/a.png`) && exists(`${dir}/src/b.png`) && !exists(`${dir}/m/a 2.png`), 'Undo moves both back');
    check(await ops.redo() === true && exists(`${dir}/m/a 2.png`), 'Redo moves them again');

    const sameFolder = await ops.move([`${dir}/m/b.png`], `${dir}/m`);
    check(sameFolder.length === 0 && exists(`${dir}/m/b.png`), 'A move into the folder the item is in changes nothing');

    write(`${dir}/m/tree/sub/leaf.txt`, 'leaf');
    const dup = await ops.copy([`${dir}/m/b.png`], `${dir}/m`);
    check(dup[0] === `${dir}/m/b copy.png`, 'A copy into its own folder is "b copy.png"');
    const copied = await ops.copy([`${dir}/m/tree`], `${dir}/src`);
    check(copied[0] === `${dir}/src/tree` && new TextDecoder().decode(read(`${dir}/src/tree/sub/leaf.txt`)) === 'leaf', 'A folder is copied with its content');
    const again = await ops.copy([`${dir}/m/tree`], `${dir}/src`);
    check(again[0] === `${dir}/src/tree 2`, 'Copying it again keeps both ("tree 2")');
    check(await ops.undo() === true && !exists(`${dir}/src/tree 2`) && exists(`${dir}/src/tree`), 'Undo of a copy trashes only the copy');
    ops.log.clear();
  }

  // ---- rename ----
  {
    const { ops, toasts } = fakes();
    write(`${dir}/r/old.txt`, 'r');
    write(`${dir}/r/taken.txt`, 't');
    check(await ops.rename(`${dir}/r/old.txt`, 'new.txt') === `${dir}/r/new.txt` && exists(`${dir}/r/new.txt`), 'Rename returns the new path');
    check(last(toasts).text === 'Renamed "old.txt" to "new.txt"' && last(toasts).actionLabel === 'Undo', 'Rename toast');
    check(await ops.undo() === true && exists(`${dir}/r/old.txt`) && !exists(`${dir}/r/new.txt`), 'Undo renames back');
    const kept = await ops.rename(`${dir}/r/old.txt`, 'taken.txt');
    check(kept === `${dir}/r/taken 2.txt` && new TextDecoder().decode(read(`${dir}/r/taken.txt`)) === 't', 'A taken name keeps both (" 2")');
    check(last(toasts).text.includes('both are kept'), 'and the toast says so');
    ops.log.clear();
    const countBefore = toasts.length;
    check(await ops.rename(`${dir}/r/taken 2.txt`, 'a/b') === null && last(toasts).error === true && names(`${dir}/r`).includes('taken 2.txt'), 'A name with a slash is refused with an error toast and nothing changes');
    check(await ops.rename(`${dir}/r/taken 2.txt`, 'taken 2.txt') === null && toasts.length === countBefore + 1, 'The same name is a no-op without a toast');
    check(!ops.canUndo(), 'Refused renames are not logged');
  }

  // ---- new folder ----
  {
    const { ops } = fakes();
    GLib.mkdir_with_parents(`${dir}/n`, 0o755);
    const one = await ops.newFolder(`${dir}/n`);
    const two = await ops.newFolder(`${dir}/n`);
    check(one === `${dir}/n/untitled folder` && two === `${dir}/n/untitled folder 2`, 'New folders are "untitled folder", "untitled folder 2"');
    check(await ops.undo() === true && !exists(two) && exists(one), 'Undo of a new folder trashes it');
    ops.log.clear();
  }

  // ---- permanent delete: asks first, not undoable ----
  {
    const { ops, asked, state } = fakes();
    write(`${dir}/p/gone.txt`, 'bye');
    write(`${dir}/p/tree/x.txt`, 'x');
    state.answer = false;
    const declined = await ops.deletePermanently([`${dir}/p/gone.txt`]);
    check(declined.length === 0 && exists(`${dir}/p/gone.txt`), 'Declining the confirmation deletes nothing');
    check(asked.length === 1 && asked[0].names[0] === 'gone.txt' && !asked[0].noTrash, 'The dialog was asked with the file name');
    state.answer = true;
    const done = await ops.deletePermanently([`${dir}/p/gone.txt`, `${dir}/p/tree`]);
    check(done.length === 2 && !exists(`${dir}/p/gone.txt`) && !exists(`${dir}/p/tree`), 'Confirming deletes a file and a folder with its content');
    check(!ops.canUndo() && !ops.canRedo(), 'A permanent delete is not logged');
    check(await ops.undo() === false, 'so there is nothing to undo');
  }

  // ---- failures: an error toast and nothing else changes ----
  {
    const { ops, toasts } = fakes();
    write(`${dir}/ro/keep.txt`, 'keep');
    write(`${dir}/f/here.txt`, 'here');
    GLib.chmod(`${dir}/ro`, 0o555);
    const snapshot = JSON.stringify([names(`${dir}/ro`), names(`${dir}/f`)]);
    const missing = await ops.trash([`${dir}/f/ghost.txt`]);
    check(missing.length === 0 && last(toasts).error === true && last(toasts).text.startsWith('Could not move "ghost.txt" to the Trash'), 'Trashing a missing file shows an error toast');
    const denied = await ops.move([`${dir}/f/here.txt`], `${dir}/ro`);
    check(denied.length === 0 && exists(`${dir}/f/here.txt`) && last(toasts).error === true && last(toasts).text.startsWith('Could not move "here.txt"'), 'A move into a read-only folder fails with an error toast');
    check(JSON.stringify([names(`${dir}/ro`), names(`${dir}/f`)]) === snapshot, 'No file appeared or vanished');
    check(!ops.canUndo(), 'and nothing was logged');
    const mixed = await ops.trash([`${dir}/f/ghost.txt`, `${dir}/f/here.txt`]);
    check(mixed.length === 1 && !exists(`${dir}/f/here.txt`) && ops.canUndo() && last(toasts).error === true, 'In a batch the item that worked stays done and undoable, the failure is reported');
    GLib.chmod(`${dir}/ro`, 0o755);
    ops.log.clear();
  }

  // ---- a folder into itself is refused ----
  {
    const { ops, toasts } = fakes();
    write(`${dir}/self/inner/f.txt`, 'f');
    const refused = await ops.move([`${dir}/self`], `${dir}/self/inner`);
    check(refused.length === 0 && exists(`${dir}/self/inner/f.txt`) && last(toasts).error === true, 'A folder cannot be moved into itself');
  }

  // ---- paste ----
  {
    const { ops, clip } = fakes();
    write(`${dir}/pa/a.txt`, 'from clipboard');
    write(`${dir}/pb/a.txt`, 'already there');
    clip.payload = { cut: false, uris: [`file://${dir}/pa/a.txt`] };
    const copied = await ops.paste(`${dir}/pb`);
    check(copied[0] === `${dir}/pb/a 2.txt` && exists(`${dir}/pa/a.txt`) && clip.cleared === 0, 'A copy paste copies, keeps both and leaves the clipboard');
    clip.payload = { cut: true, uris: [`file://${dir}/pa/a.txt`] };
    const moved = await ops.paste(`${dir}/pb`);
    check(moved[0] === `${dir}/pb/a 3.txt` && !exists(`${dir}/pa/a.txt`) && clip.cleared === 1, 'A cut paste moves and clears the clipboard');
    check(await ops.undo() === true && exists(`${dir}/pa/a.txt`), 'and the paste can be undone');
    clip.payload = null;
    check((await ops.paste(`${dir}/pb`)).length === 0, 'An empty clipboard pastes nothing');
    ops.log.clear();
  }

  // ---- record, notify, empty log ----
  {
    const { ops, toasts } = fakes();
    check(await ops.undo() === false && last(toasts).text === 'Nothing to undo' && last(toasts).actionLabel === undefined, 'Undo on an empty log says so without an Undo button');
    write(`${dir}/rec/was.txt`, 'w');
    GLib.mkdir_with_parents(`${dir}/rec2`, 0o755);
    GLib.rename(`${dir}/rec/was.txt`, `${dir}/rec2/was.txt`);
    ops.record({ op: 'move', items: [{ from: `${dir}/rec/was.txt`, to: `${dir}/rec2/was.txt` }] }, 'Moved was.txt to rec2');
    check(last(toasts).text === 'Moved was.txt to rec2' && last(toasts).actionLabel === 'Undo', 'record() shows its own text with Undo');
    check(await ops.undo() === true && exists(`${dir}/rec/was.txt`), 'and the recorded move can be undone');
    ops.notify('Not a writable folder');
    check(last(toasts).text === 'Not a writable folder' && last(toasts).actionLabel === undefined, 'notify() is a plain toast');
    ops.record({ op: 'move', items: [] });
    check(!ops.canUndo(), 'record() ignores an entry without items');
  }
} finally {
  removeTree(root);
}

finish();
