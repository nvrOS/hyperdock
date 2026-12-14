'use strict';

// Nested-shell proof of the stack file operations (D2DA_PROBE_SCENARIO=fileops):
// drives the real extension.stackFileOps, stackToast, stackClipboard and
// stackDialogs against a temporary folder and the nested shell's own (private)
// Trash, and reads the toast and the dialog back off the stage.
//
//   trash + undo      the bytes come back; a taken name keeps both (" 2")
//   clipboard         copy and cut put exactly "copy" / "cut" + valid file URIs on
//                     the clipboard; Meta.Selection returns the same text; another
//                     owner of the clipboard ends the cut dimming
//   paste             collision keep-both, a cut paste clears the clipboard
//   permanent delete  asks first (Cancel keeps the file), is not undoable
//   failure           an error toast, nothing else changes
//
// Screenshots: fileops-toast-undo, fileops-confirm-delete, fileops-toast-error.
// The scenario refuses to run unless HOME and the data dir are inside the temp
// tree (a nested shell with private HOME/XDG): it must never trash into a real
// Trash.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import { COPIED_FILES_MIME, buildCopiedFiles, fileUri } from './stackClipboard.js';

const S = 'fileops';
const enc = new TextEncoder();
const dec = new TextDecoder();

const blob = (seed) => Uint8Array.from({ length: 6000 }, (_, i) => (i * 37 + seed) % 256);
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const exists = (path) => GLib.file_test(path, GLib.FileTest.EXISTS);
const readBytes = (path) => GLib.file_get_contents(path)[1];
const readText = (path) => dec.decode(readBytes(path));
const write = (path, data) => {
  GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
  GLib.file_set_contents(path, typeof data === 'string' ? enc.encode(data) : data);
};
const names = (dir) => {
  const out = [];
  const en = Gio.File.new_for_path(dir).enumerate_children('standard::name', 0, null);
  for (let i = en.next_file(null); i; i = en.next_file(null)) out.push(i.get_name());
  return out.sort();
};

// the probe's own temp tree (it may hold a folder the probe made read-only)
function removeTree(path) {
  const file = Gio.File.new_for_path(path);
  if (file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.DIRECTORY) {
    GLib.chmod(path, 0o755);
    names(path).forEach((name) => removeTree(`${path}/${name}`));
  }
  file.delete(null);
}

function collect(actor, type, out = []) {
  if (actor instanceof type) out.push(actor);
  actor.get_children().forEach((child) => collect(child, type, out));
  return out;
}

async function waitFor(h, condition, ms = 8000) {
  for (let waited = 0; waited < ms; waited += 100) {
    if (condition()) return true;
    await h.sleep(100);
  }
  return condition();
}

// what Meta.Selection hands another client for `mime` on the clipboard
function selectionText(mime) {
  const selection = global.display.get_selection();
  const stream = Gio.MemoryOutputStream.new_resizable();
  return new Promise((resolve, reject) => {
    selection.transfer_async(Meta.SelectionType.SELECTION_CLIPBOARD, mime, -1, stream, null, (source, result) => {
      try {
        source.transfer_finish(result);
        stream.close(null);
        resolve(dec.decode(stream.steal_as_bytes().get_data()));
      } catch (e) {
        reject(e);
      }
    });
  });
}

// original paths of what trash:/// holds (GVfs), through the same private session bus
function trashListing() {
  const out = [];
  try {
    const en = Gio.File.new_for_uri('trash:///').enumerate_children('trash::orig-path', 0, null);
    for (let i = en.next_file(null); i; i = en.next_file(null)) {
      out.push(i.get_attribute_byte_string('trash::orig-path'));
    }
  } catch (e) {
    console.error('d2da: fileops probe could not list trash:///', e);
  }
  return out;
}

const toastText = (toast) =>
  toast.actor ? collect(toast.actor, St.Label).map((l) => l.get_text()).join(' | ') : null;
const toastButton = (toast) => (toast.actor ? collect(toast.actor, St.Button)[0] ?? null : null);

async function trashAndUndo(ops, toast, dir, h) {
  const original = blob(3);
  write(`${dir}/shot.bin`, original);
  const log = () => ops.canUndo();
  await ops.trash([`${dir}/shot.bin`]);
  h.check(S, 'trash: the file left its folder and the trash is logged', !exists(`${dir}/shot.bin`) && log());
  const listed = trashListing().some((entry) => entry === `${dir}/shot.bin`);
  h.check(S, 'trash: the file is in trash:/// with its original path', listed);
  await h.sleep(600);
  h.check(S, 'trash: the toast says "Moved 1 item to Trash" with an Undo button', toastText(toast)?.startsWith('Moved 1 item to Trash') && toastButton(toast)?.get_label() === 'Undo', toastText(toast));
  await h.shot('fileops-toast-undo');

  toastButton(toast).emit('clicked', 1);
  const back = await waitFor(h, () => exists(`${dir}/shot.bin`));
  h.check(S, 'trash then the toast Undo button: the file is back byte for byte', back && same(readBytes(`${dir}/shot.bin`), original));
  await h.sleep(300);

  const older = blob(9);
  write(`${dir}/twin.bin`, older);
  await ops.trash([`${dir}/twin.bin`]);
  write(`${dir}/twin.bin`, 'a new file took the name');
  const ok = await ops.undo();
  h.check(S, 'trash then undo with the name taken: both are kept', ok && readText(`${dir}/twin.bin`) === 'a new file took the name' && exists(`${dir}/twin 2.bin`) && same(readBytes(`${dir}/twin 2.bin`), older), JSON.stringify({ ok, files: names(dir), toast: toastText(toast) }));
  ops.log.clear();
}

async function clipboardChecks(ops, clip, dir, h) {
  write(`${dir}/clip/one two.txt`, 'one');
  write(`${dir}/clip/Скриншот 100%.png`, 'two');
  const paths = [`${dir}/clip/one two.txt`, `${dir}/clip/Скриншот 100%.png`];
  const uris = paths.map(fileUri);
  const events = [];
  const id = clip.connect('cut-changed', (cut) => events.push(cut.length));

  h.check(S, 'copy() accepts the items', clip.copy(paths) === true);
  const copied = await selectionText(COPIED_FILES_MIME);
  h.check(S, 'copy: Meta.Selection returns exactly "copy" + the file URIs', copied === buildCopiedFiles(uris, false) && copied.split('\n')[0] === 'copy', JSON.stringify(copied));
  h.check(S, 'copy: every line is a valid URI of an existing file', copied.split('\n').slice(1).every((uri, i) => Gio.File.new_for_uri(uri).get_path() === paths[i] && exists(paths[i])));

  clip.cut(paths);
  const cut = await selectionText(COPIED_FILES_MIME);
  h.check(S, 'cut: Meta.Selection returns exactly "cut" + the file URIs', cut === buildCopiedFiles(uris, true) && cut.split('\n')[0] === 'cut', JSON.stringify(cut));
  h.check(S, 'cut: the items are marked cut and nothing was deleted', clip.cutUris().length === 2 && clip.isCut(paths[0]) && paths.every(exists));
  h.check(S, 'cut: our own clipboard write did not clear the cut', events.filter((n) => n === 0).length === 0);

  St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, 'some other app copied this');
  const cleared = await waitFor(h, () => clip.cutUris().length === 0, 3000);
  h.check(S, 'another owner of the clipboard ends the cut marking (cut-changed fired)', cleared && events.includes(0));

  // paste: a copy into a folder that holds the same name, then a cut
  write(`${dir}/clip-dest/one two.txt`, 'already here');
  clip.copy([paths[0]]);
  const pasted = await ops.paste(`${dir}/clip-dest`);
  h.check(S, 'paste of a copy keeps both and leaves the source', pasted[0] === `${dir}/clip-dest/one two 2.txt` && readText(`${dir}/clip-dest/one two.txt`) === 'already here' && exists(paths[0]), JSON.stringify(pasted));
  clip.cut([paths[1]]);
  const moved = await ops.paste(`${dir}/clip-dest`);
  const after = await selectionText('text/plain;charset=utf-8').catch(() => '');
  h.check(S, 'paste of a cut moves the file and empties the clipboard', moved.length === 1 && !exists(paths[1]) && exists(`${dir}/clip-dest/Скриншот 100%.png`) && clip.cutUris().length === 0 && after === '', JSON.stringify({ moved, after }));
  clip.disconnect(id);
  ops.log.clear();
}

async function permanentDelete(ops, dialogs, dir, h) {
  write(`${dir}/del/keep-me.txt`, 'asked first');
  const logBefore = ops.canUndo();
  const pending = ops.deletePermanently([`${dir}/del/keep-me.txt`]);
  const shown = await waitFor(h, () => dialogs.current !== null);
  h.check(S, 'permanent delete opens a confirmation dialog and has not deleted yet', shown && exists(`${dir}/del/keep-me.txt`));
  await h.sleep(700);
  await h.shot('fileops-confirm-delete');
  const buttons = () => collect(dialogs.current, St.Button);
  const labels = shown ? buttons().map((b) => b.get_label()) : [];
  h.check(S, 'the dialog offers Cancel and Delete Permanently', labels.includes('Cancel') && labels.includes('Delete Permanently'), JSON.stringify(labels));
  buttons().find((b) => b.get_label() === 'Cancel')?.emit('clicked', 1);
  const declined = await pending;
  h.check(S, 'Cancel deletes nothing', declined.length === 0 && exists(`${dir}/del/keep-me.txt`));

  const second = ops.deletePermanently([`${dir}/del/keep-me.txt`]);
  await waitFor(h, () => dialogs.current !== null);
  buttons().find((b) => b.get_label() === 'Delete Permanently')?.emit('clicked', 1);
  const deleted = await second;
  h.check(S, 'Delete Permanently removes the file', deleted.length === 1 && !exists(`${dir}/del/keep-me.txt`));
  h.check(S, 'a permanent delete is not undoable', ops.canUndo() === logBefore && (await ops.undo()) === false && !exists(`${dir}/del/keep-me.txt`));
}

async function failures(ops, toast, dir, h) {
  write(`${dir}/fail/here.txt`, 'here');
  GLib.mkdir_with_parents(`${dir}/fail/readonly`, 0o755);
  GLib.chmod(`${dir}/fail/readonly`, 0o555);
  const snapshot = JSON.stringify([names(`${dir}/fail`), names(`${dir}/fail/readonly`)]);
  const logBefore = ops.canUndo();

  const trashed = await ops.trash([`${dir}/fail/ghost.txt`]);
  await h.sleep(600);
  h.check(S, 'a failed trash shows an error toast naming the file', trashed.length === 0 && toastText(toast)?.startsWith('Could not move "ghost.txt" to the Trash'), toastText(toast));
  await h.shot('fileops-toast-error');
  const moved = await ops.move([`${dir}/fail/here.txt`], `${dir}/fail/readonly`);
  h.check(S, 'a move into a read-only folder fails with an error toast', moved.length === 0 && toastText(toast)?.startsWith('Could not move "here.txt"'), toastText(toast));
  h.check(S, 'a failed operation changes nothing else (no file moved, nothing logged)', JSON.stringify([names(`${dir}/fail`), names(`${dir}/fail/readonly`)]) === snapshot && ops.canUndo() === logBefore && readText(`${dir}/fail/here.txt`) === 'here');
  GLib.chmod(`${dir}/fail/readonly`, 0o755);
}

export async function fileOpsScenario(ext, h) {
  const ops = ext.stackFileOps;
  const toast = ext.stackToast;
  const clip = ext.stackClipboard;
  const dialogs = ext.stackDialogs;
  if (!ops || !toast || !clip || !dialogs) return h.check(S, 'the stack file operations exist on the extension', false);
  const tmp = GLib.get_tmp_dir();
  const isolated = GLib.get_user_data_dir().startsWith(`${tmp}/`) && GLib.get_home_dir().startsWith(`${tmp}/`);
  if (!isolated) {
    return h.check(S, 'private HOME and data dir (refusing to touch a real Trash)', false, `${GLib.get_home_dir()} ${GLib.get_user_data_dir()}`);
  }
  await h.closeOverview();
  await h.sleep(2000);

  const dir = GLib.dir_make_tmp('d2da-fileops-probe-XXXXXX');
  try {
    await trashAndUndo(ops, toast, dir, h);
    await clipboardChecks(ops, clip, dir, h);
    await permanentDelete(ops, dialogs, dir, h);
    await failures(ops, toast, dir, h);
  } finally {
    removeTree(dir);
  }
}
