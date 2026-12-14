'use strict';

// Scenario `stackint-clipboard` for the nested smoke shell (D2DA_PROBE=1, run
// by tools/stacks-shell.sh; ticket #70). The clipboard helper (apps/clipboard.js,
// owned by stackClipboardHelper.js) is asked to copy and cut files while a
// second Wayland client (apps/clipboard-reader.js, a focused window) reads the
// clipboard the way Files, a browser or a chat app would. Cases: the helper
// alone, after the Shell's own single-format copy (the order the stack code
// uses), and taking the clipboard over from another app. Also proven: the
// helper shows only a one-pixel transparent window, and only for the copy.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { clipboardTexts } from './clipboardProtocol.js';
import { TestClient } from './scenarioClient.js';
import { COPIED_FILES_MIME } from './stackClipboard.js';

const S = 'stackint-clipboard';
const READER_RECT = [830, 40, 300, 200];
const PLAIN_MIME = 'text/plain;charset=utf-8';

async function until(h, test, timeoutMs) {
  for (let waited = 0; waited < timeoutMs; waited += 50) {
    if (test()) return true;
    await h.sleep(50);
  }
  return test();
}

// asks the reader and waits for its answer
async function ask(h, reader, line, type) {
  const mark = reader.mark();
  reader.send(line);
  await until(h, () => reader.since(mark).some((e) => e[type] !== undefined || e.readError), 3000);
  return reader.since(mark).find((e) => e[type] !== undefined || e.readError);
}

// the reader sees a new owner once it has the keyboard focus again
async function formatsOf(h, reader, wanted) {
  let formats = '';
  for (let i = 0; i < 40; i++) {
    formats = (await ask(h, reader, 'formats', 'formats'))?.formats ?? '';
    if (!wanted || formats.includes(wanted)) break;
    await h.sleep(100);
  }
  return formats;
}

async function textOf(h, reader, mime) {
  const answer = await ask(h, reader, `read ${mime}`, 'read');
  return answer?.read?.text ?? `ERROR ${answer?.readError}`;
}

// what the compositor itself offers, whoever owns the clipboard
const shellMimetypes = () => St.Clipboard.get_default().get_mimetypes(St.ClipboardType.CLIPBOARD);

async function proveOffered(h, reader, label, uris, cut) {
  const want = clipboardTexts(uris, cut);
  await until(h, () => shellMimetypes().includes('text/uri-list'), 4000);
  const offered = shellMimetypes();
  h.check(S, `${label}: the compositor offers ${COPIED_FILES_MIME}, text/uri-list and text/plain`, offered.includes(COPIED_FILES_MIME) && offered.includes('text/uri-list') && offered.some((m) => m.startsWith('text/plain')), { offered });
  const formats = await formatsOf(h, reader, 'text/uri-list');
  h.check(S, `${label}: the reader is offered ${COPIED_FILES_MIME}, text/uri-list and text/plain`, formats.includes(COPIED_FILES_MIME) && formats.includes('text/uri-list') && formats.includes('text/plain'), { formats });
  h.check(S, `${label}: ${COPIED_FILES_MIME} says ${cut ? 'cut' : 'copy'} and lists the files`, (await textOf(h, reader, COPIED_FILES_MIME)) === want.copiedFiles);
  h.check(S, `${label}: text/uri-list lists the files`, (await textOf(h, reader, 'text/uri-list')) === want.uriList);
  h.check(S, `${label}: text/plain is the paths`, (await textOf(h, reader, PLAIN_MIME)) === want.plain);
}

export async function clipboardScenario(ext, h) {
  await h.closeOverview();
  await h.sleep(2000);
  ext.clipboardHelper.prepare();
  const ready = await until(h, () => ext.clipboardHelper?._ready, 20000);
  h.check(S, 'the clipboard helper was spawned on first use', ready);
  if (!ready) return;

  const downloads = ext._settings.get_string('downloads-path');
  const uris = ['report-00.pdf', 'photo-01.jpg'].map((name) => Gio.File.new_for_path(`${downloads}/${name}`).get_uri());
  const reader = new TestClient(`${ext.path}/apps/clipboard-reader.js`, READER_RECT);
  try {
    h.check(S, 'the reader window is up and focused', await until(h, () => reader.window && global.display.focus_window === reader.window, 15000), { focus: global.display.focus_window?.title });
    await h.sleep(500);

    // sample the helper's window while it exists: one transparent pixel, out of
    // the window list, and a screenshot of the stage in the middle of the copy
    const seen = [];
    const sampler = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
      for (const actor of global.get_window_actors()) {
        const window = actor.meta_window;
        if (!ext.clipboardHelper._helper.ownsWindow(window)) continue;
        const frame = window.get_frame_rect();
        seen.push({ width: frame.width, height: frame.height, skipTaskbar: window.is_skip_taskbar(), visible: actor.visible });
      }
      return GLib.SOURCE_CONTINUE;
    });
    const copied = ext.clipboardHelper.set(uris, false);
    await h.sleep(120);
    await h.shot('stackint-clipboard-during-copy');
    h.check(S, 'helper alone: the helper reports that it owns the clipboard', await copied);
    GLib.source_remove(sampler);
    h.check(S, 'the helper\'s window exists only for the copy and is one pixel, out of the window list', seen.length > 0 && seen.every((w) => w.width <= 1 && w.height <= 1 && w.skipTaskbar), { samples: seen.length, first: seen[0] });
    await proveOffered(h, reader, 'helper alone', uris, false);

    St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, COPIED_FILES_MIME, new GLib.Bytes(new TextEncoder().encode(`copy\n${uris[0]}`)));
    await h.sleep(800);
    h.check(S, 'the Shell\'s own copy offers only one format', !(await formatsOf(h, reader)).includes('text/uri-list'));
    h.check(S, 'after the Shell\'s own copy: the helper reports that it owns the clipboard', await ext.clipboardHelper.set(uris, false));
    await proveOffered(h, reader, 'after the Shell\'s own copy', uris, false);

    // a copy needs a fresh input serial of the copying app: a key press does it
    await until(h, () => global.display.focus_window === reader.window, 4000);
    const keyboard = global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED);
    await h.sleep(300);
    reader.send('set copied elsewhere');
    await h.sleep(800);
    h.check(S, 'another app can take the clipboard', await until(h, () => !shellMimetypes().includes(COPIED_FILES_MIME) && shellMimetypes().some((m) => m.startsWith('text/plain')), 3000), { offered: shellMimetypes() });
    h.check(S, 'taking over from another app (cut): the helper reports that it owns the clipboard', await ext.clipboardHelper.set(uris, true));
    await proveOffered(h, reader, 'taking over from another app (cut)', uris, true);

    // the real case: the dropdown holds a modal grab, and under it no client gets
    // a key. The copy lets go of the grab for the moment the helper needs the
    // keyboard and takes it back right after (the app underneath has no focus
    // under the dropdown either way, so nothing visibly changes).
    const backdrop = new St.Widget({ reactive: true, x: 0, y: 0, width: global.stage.width, height: global.stage.height });
    Main.uiGroup.add_child(backdrop);
    let grab = Main.pushModal(backdrop);
    await h.sleep(500);
    Main.popModal(grab);
    const owned = await ext.clipboardHelper.set(uris, false);
    grab = Main.pushModal(backdrop);
    h.check(S, 'under a modal grab: the helper reports that it owns the clipboard', owned);
    h.check(S, 'the dropdown\'s grab is back after the copy', Main.modalCount === 1);
    await h.sleep(500);
    Main.popModal(grab);
    backdrop.destroy();
    await h.sleep(1000);
    await proveOffered(h, reader, 'under a modal grab', uris, false);
    h.check(S, 'afterwards the reader has the focus back', await until(h, () => global.display.focus_window === reader.window, 4000), { focus: global.display.focus_window?.title });

    const windows = global.get_window_actors().filter((a) => ext.clipboardHelper._helper.ownsWindow(a.meta_window));
    h.check(S, 'the helper window is gone again after the copies', !windows.some((a) => a.meta_window.get_frame_rect().width > 0 && a.visible), { windows: windows.length });
  } finally {
    reader.stop();
  }
}
