// gjs -m tests/stack_clipboard_helper_check.js - the Shell side of the
// clipboard helper (stackClipboardHelper.js): when set() may say the copy
// worked, how an answer to an earlier copy is told from the current one, and
// what a timeout, a replacement or an exit does. The helper process, Meta, St
// and the selection are stubs. Exits 1 on failure.
import GLib from 'gi://GLib';
import { createChecker, importWithStubs } from './harness.js';

const { check, finish } = createChecker();

const COPIED = 'x-special/gnome-copied-files';
const sent = [];
const keys = { n: 0 };
const kept = [];
let mimetypes = [];
let hooks = null;
let selectionHandler = null;
globalThis.global = {
  display: {
    connectObject() {},
    disconnectObject() {},
    get_selection: () => ({
      connectObject: (_signal, handler) => (selectionHandler = handler),
      disconnectObject() {},
      get_mimetypes: () => mimetypes,
    }),
  },
  stage: { context: { get_backend: () => ({ get_default_seat: () => ({ create_virtual_device: () => ({ notify_keyval: () => keys.n++ }) }) }) } },
  get_current_time: () => 0,
};
globalThis.__sent = sent;
globalThis.__kept = kept;

const { module } = await importWithStubs('stackClipboardHelper.js', {
  real: ['./clipboardProtocol.js'],
  stubs: {
    'gi://Clutter': 'export default { KEY_Launch1: 1, InputDeviceType: { KEYBOARD_DEVICE: 0 }, KeyState: { PRESSED: 0, RELEASED: 1 } };',
    'gi://Meta': 'export default { SelectionType: { SELECTION_CLIPBOARD: 1 } };',
    'gi://St': 'export default { ClipboardType: { CLIPBOARD: 0 }, Clipboard: { get_default: () => ({ set_content: (type, mime, bytes) => globalThis.__kept.push({ mime, text: new TextDecoder().decode(bytes.toArray ? bytes.toArray() : bytes.get_data()) }) }) } };',
    './helperProcess.js': `
      export class HelperProcess {
        constructor(_e, _s, opts) { globalThis.__hooks = opts; }
        start() { globalThis.__started = (globalThis.__started ?? 0) + 1; }
        stop() {}
        send(line) { globalThis.__sent.push(line); }
        ownsWindow() { return false; }
      }`,
    './stackClipboard.js': `
      export const COPIED_FILES_MIME = '${COPIED}';
      export const buildCopiedFiles = (uris, cut) => (cut ? 'cut' : 'copy') + '\\n' + uris.join('\\n');`,
  },
});
const helper = new module.StackClipboardHelper({ path: '/x' });
hooks = globalThis.__hooks;
helper.enable();
const ownerChanged = () => selectionHandler(null, 1, {});
const tick = () => new Promise((resolve) => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => (resolve(), GLib.SOURCE_REMOVE)));
const idOf = (line) => Number(line.split(' ')[1]);

check(globalThis.__started === undefined, 'enable spawns nothing');
check((await helper.set(['file:///a'], false)) === false, 'set before the helper is up resolves false');
check(globalThis.__started === 1, 'and asks for the helper');
helper.prepare();
check(globalThis.__started === 1, 'prepare twice spawns once');
hooks.onEvent({ type: 'ready' });

// an unrelated owner (another app, mutter restoring text) is not our copy
let result = null;
helper.set(['file:///a'], false).then((r) => (result = r));
let id = idOf(sent.filter((l) => l.startsWith('copy')).at(-1));
mimetypes = ['text/plain'];
ownerChanged();
hooks.onEvent({ type: 'owned', id });
await tick();
check(result === null, 'a new owner that does not offer our formats does not settle the copy');
mimetypes = [COPIED, 'text/uri-list', 'text/plain'];
ownerChanged();
await tick();
check(result === true, 'the compositor offering both formats settles it true');

// an answer to the previous copy is ignored
let second = null;
helper.set(['file:///b'], true).then((r) => (second = r));
const secondId = idOf(sent.filter((l) => l.startsWith('cut')).at(-1));
check(secondId === id + 1, 'every request has the next id');
check(sent.at(-2) === 'cancel', 'a new copy cancels what the helper still has pending');
ownerChanged();
hooks.onEvent({ type: 'owned', id });
await tick();
check(second === null, 'a late owned of the earlier copy does not settle the new one');
keys.n = 0;
hooks.onEvent({ type: 'focused', id });
check(keys.n === 0, 'and a late focus of the earlier copy presses no key');
hooks.onEvent({ type: 'focused', id: secondId });
check(keys.n === 2, 'the focus of the current copy presses the key once (press and release)');
hooks.onEvent({ type: 'owned', id: secondId });
await tick();
check(second === true, 'the current copy settles on its own owned');

// a copy that is superseded while waiting resolves false
let first = null;
let replacement = null;
helper.set(['file:///c'], false).then((r) => (first = r));
helper.set(['file:///d'], false).then((r) => (replacement = r));
await tick();
check(first === false && replacement === null, 'a copy replaced while it waits resolves false');

// a failed event ends the waiting copy
hooks.onEvent({ type: 'failed', message: 'refused' });
await tick();
check(replacement === false, 'a failed event resolves the waiting copy false');

// lock or crash: the clipboard the helper owns goes back to the Shell
mimetypes = [COPIED, 'text/uri-list'];
let gone = null;
helper.set(['file:///e'], true).then((r) => (gone = r));
const goneId = idOf(sent.filter((l) => l.startsWith('cut')).at(-1));
ownerChanged();
hooks.onEvent({ type: 'owned', id: goneId });
await tick();
check(gone === true, 'setup: a cut of e settled');
kept.length = 0;
hooks.onExit();
check(kept.length === 1 && kept[0].mime === COPIED && kept[0].text === 'cut\nfile:///e', 'a helper exit puts the last copy back as a single-format copy');
kept.length = 0;
hooks.onExit();
check(kept.length === 0, 'and only once');

// another app took the clipboard: its files are not put back
hooks.onEvent({ type: 'ready' });
let taken = null;
helper.set(['file:///f'], false).then((r) => (taken = r));
const takenId = idOf(sent.filter((l) => l.startsWith('copy')).at(-1));
ownerChanged();
hooks.onEvent({ type: 'owned', id: takenId });
await tick();
check(taken === true, 'setup: a copy of f settled');
ownerChanged();
kept.length = 0;
hooks.onExit();
check(kept.length === 0, 'after another app took the clipboard nothing is put back');

// a timeout tells the helper to drop its pending copy
sent.length = 0;
hooks.onEvent({ type: 'ready' });
let timed = null;
helper.set(['file:///g'], false).then((r) => (timed = r));
await new Promise((resolve) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3200, () => (resolve(), GLib.SOURCE_REMOVE)));
check(timed === false, 'no completion in time resolves false');
check(sent.at(-1) === 'cancel', 'and the helper is told to cancel');

// a selection too large for one pipe write is not sent
sent.length = 0;
const many = Array.from({ length: 2000 }, (_, i) => `file:///home/u/file-${i}.txt`);
check((await helper.set(many, false)) === false && !sent.some((l) => l.startsWith('copy')), 'a huge selection falls back to the caller\'s own copy without a write');

helper.disable();
finish();
