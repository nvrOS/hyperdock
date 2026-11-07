// gjs -m tests/stack_clipboard_helper_check.js - the Shell side of the
// clipboard helper (stackClipboardHelper.js): when set() may say the copy
// worked, and what a timeout or an exit does to a copy that is still waiting.
// The helper process, Meta and the selection are stubs. Exits 1 on failure.
import GLib from 'gi://GLib';
import { createChecker, importWithStubs } from './harness.js';

const { check, finish } = createChecker();

const COPIED = 'x-special/gnome-copied-files';
const sent = [];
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
const keys = { n: 0 };

const { module } = await importWithStubs('stackClipboardHelper.js', {
  real: ['./clipboardProtocol.js'],
  stubs: {
    'gi://Clutter': 'export default { KEY_Launch1: 1, InputDeviceType: { KEYBOARD_DEVICE: 0 }, KeyState: { PRESSED: 0, RELEASED: 1 } };',
    'gi://Meta': 'export default { SelectionType: { SELECTION_CLIPBOARD: 1 } };',
    './helperProcess.js': `
      export class HelperProcess {
        constructor(_e, _s, opts) { globalThis.__hooks = opts; }
        start() { globalThis.__started = (globalThis.__started ?? 0) + 1; }
        stop() {}
        send(line) { globalThis.__sent.push(line); }
        ownsWindow() { return false; }
      }`,
    './stackClipboard.js': `export const COPIED_FILES_MIME = '${COPIED}';`,
  },
});
globalThis.__sent = sent;
const helper = new module.StackClipboardHelper({ path: '/x' });
hooks = globalThis.__hooks;
helper.enable();
const ownerChanged = () => selectionHandler(null, 1, {});

check(globalThis.__started === undefined, 'enable spawns nothing');
check((await helper.set(['file:///a'], false)) === false, 'set before the helper is up resolves false');
check(globalThis.__started === 1, 'and asks for the helper');
helper.prepare();
check(globalThis.__started === 1, 'prepare twice spawns once');
hooks.onEvent({ type: 'ready' });

// an unrelated owner (another app, mutter restoring text) is not our copy
let result = null;
helper.set(['file:///a'], false).then((r) => (result = r));
mimetypes = ['text/plain'];
ownerChanged();
hooks.onEvent({ type: 'owned' });
await new Promise((resolve) => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => (resolve(), GLib.SOURCE_REMOVE)));
check(result === null, 'a new owner that does not offer our formats does not settle the copy');
mimetypes = [COPIED, 'text/uri-list', 'text/plain'];
ownerChanged();
await new Promise((resolve) => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => (resolve(), GLib.SOURCE_REMOVE)));
check(result === true, 'the compositor offering both formats settles it true');

// a key is pressed only while a copy waits
hooks.onEvent({ type: 'focused' });
check(keys.n === 0, 'a late focus presses no key');
let second = null;
helper.set(['file:///b'], true).then((r) => (second = r));
hooks.onEvent({ type: 'focused' });
check(keys.n === 2, 'a focus while a copy waits presses the key once (press and release)');

// the helper going away fails a waiting copy
hooks.onExit();
await new Promise((resolve) => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => (resolve(), GLib.SOURCE_REMOVE)));
check(second === false, 'a helper exit fails the copy that waits');

// a timeout tells the helper to drop its pending copy
sent.length = 0;
hooks.onEvent({ type: 'ready' });
let timed = null;
helper.set(['file:///c'], false).then((r) => (timed = r));
await new Promise((resolve) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3200, () => (resolve(), GLib.SOURCE_REMOVE)));
check(timed === false, 'no completion in time resolves false');
check(sent.includes('cancel'), 'and the helper is told to cancel');

helper.disable();
finish();
