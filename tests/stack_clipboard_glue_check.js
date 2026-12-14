// gjs -m tests/stack_clipboard_glue_check.js - the clipboard glue (copy, cut, paste
// read, cut tracking) driven with a fake St.Clipboard and Meta.Selection that behave
// like the Shell's (set_content raises owner-changed synchronously). The real
// St.Clipboard and Meta.Selection are covered by the nested probe
// (stackFileOpsScenarios.js). Exits 1 on failure.
import GLib from 'gi://GLib';
import { createChecker, importWithStubs } from './harness.js';

const { check, finish } = createChecker();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const CLIPBOARD = 1;
const PRIMARY = 0;
const decode = (bytes) => new TextDecoder().decode(bytes.get_data());

const { module } = await importWithStubs('stackClipboardGlue.js', {
  real: ['./stackClipboard.js', './stackFileOpsRules.js', './uniqueName.js'],
});
const { StackClipboardGlue } = module;

// a clipboard and selection pair: what is owned, by whom, and who hears about it
function fakeShell() {
  const handlers = new Map();
  let nextId = 1;
  const owned = { content: new Map(), text: null };
  const selection = {
    connect: (name, fn) => {
      handlers.set(nextId, fn);
      return nextId++;
    },
    disconnect: (id) => handlers.delete(id),
    get_mimetypes: () => [...owned.content.keys()],
    announce: (type) => handlers.forEach((fn) => fn(selection, type, {})),
    handlerCount: () => handlers.size,
  };
  const clipboard = {
    silent: false,
    set_content(type, mime, bytes) {
      owned.content = new Map([[mime, bytes]]);
      owned.text = null;
      selection.announce(type);
    },
    set_text(type, text) {
      owned.content = new Map();
      owned.text = text;
      selection.announce(type);
    },
    get_content(type, mime, callback) {
      if (this.silent) return;
      callback(this, owned.content.get(mime) ?? null);
    },
    get_text(type, callback) {
      if (this.silent) return;
      callback(this, owned.text);
    },
  };
  // another application takes the clipboard
  const external = (mime, text, type = CLIPBOARD) => {
    owned.content = new Map([[mime, GLib.Bytes.new(new TextEncoder().encode(text))]]);
    owned.text = mime === 'text/plain' ? text : null;
    selection.announce(type);
  };
  return { clipboard, selection, owned, external };
}

function make() {
  const shell = fakeShell();
  const glue = new StackClipboardGlue({
    clipboard: shell.clipboard,
    selection: shell.selection,
    clipboardType: CLIPBOARD,
    selectionType: CLIPBOARD,
    readTimeoutMs: 100,
  });
  return { ...shell, glue };
}

// ---- copy ----
{
  const { glue, owned } = make();
  const events = [];
  glue.connect('cut-changed', (uris) => events.push(uris.length));
  check(glue.copy(['/tmp/a b.png', 'file:///tmp/c']) === true, 'copy() accepts paths and URIs');
  check(decode(owned.content.get('x-special/gnome-copied-files')) === 'copy\nfile:///tmp/a%20b.png\nfile:///tmp/c', 'The clipboard holds exactly "copy" and the file URIs as x-special/gnome-copied-files');
  check(glue.cutUris().length === 0 && events.length === 0, 'A copy is not a cut');
  check(glue.copy([]) === false && glue.cut([]) === false, 'An empty list puts nothing on the clipboard');
  check(glue.hasFiles() === true, 'hasFiles() sees the offered format');
}

// ---- cut and its dimming ----
{
  const { glue, owned, external } = make();
  const events = [];
  glue.connect('cut-changed', (uris) => events.push(uris));
  check(glue.cut(['/tmp/a b.png', '/tmp/c']) === true, 'cut() works');
  check(decode(owned.content.get('x-special/gnome-copied-files')) === 'cut\nfile:///tmp/a%20b.png\nfile:///tmp/c', 'The clipboard holds exactly "cut" and the file URIs');
  check(glue.isCut('/tmp/a b.png') && glue.isCut('file:///tmp/c') && !glue.isCut('/tmp/other'), 'The cut items are known by path or URI');
  check(events.length === 1 && same(events[0], ['file:///tmp/a%20b.png', 'file:///tmp/c']), 'The cut raises cut-changed once, with the URIs (our own set_content did not clear it)');
  external('text/plain', 'copied elsewhere', PRIMARY);
  check(glue.isCut('/tmp/c') && events.length === 1, 'A change of the primary selection is not the clipboard');
  external('text/plain', 'copied elsewhere');
  check(!glue.isCut('/tmp/c') && glue.cutUris().length === 0 && events.length === 2 && events[1].length === 0, 'Another owner of the clipboard ends the dimming');
  glue.copy(['/tmp/c']);
  check(events.length === 2, 'A copy after that changes nothing for the dimming');
  glue.cut(['/tmp/x']);
  glue.copy(['/tmp/x']);
  check(glue.cutUris().length === 0, 'Copying after a cut forgets the cut');
}

// ---- reading a paste ----
{
  const { glue, external, owned } = make();
  external('x-special/gnome-copied-files', 'cut\nfile:///tmp/a\nfile:///tmp/b');
  check(same(await glue.read(), { cut: true, uris: ['file:///tmp/a', 'file:///tmp/b'] }), 'read() parses the gnome-copied-files payload');
  external('text/uri-list', 'file:///tmp/a\r\nfile:///tmp/b\r\n');
  check(same(await glue.read(), { cut: false, uris: ['file:///tmp/a', 'file:///tmp/b'] }), 'read() falls back to text/uri-list');
  owned.content = new Map();
  owned.text = '/tmp/a b\n';
  check(same(await glue.read(), { cut: false, uris: ['file:///tmp/a%20b'] }), 'then to plain-text paths');
  owned.text = 'just words';
  check((await glue.read()) === null, 'ordinary text is not a paste');
  glue.copy(['/tmp/z']);
  check(same(await glue.read(), { cut: false, uris: ['file:///tmp/z'] }), 'what we copied reads back the same');
}

// ---- an owner that never answers ----
{
  const { glue, clipboard } = make();
  clipboard.silent = true;
  const started = GLib.get_monotonic_time();
  check((await glue.read()) === null, 'A clipboard owner that never answers gives null');
  const waited = (GLib.get_monotonic_time() - started) / 1000;
  // three formats, one 100 ms deadline: not three of them in a row
  check(waited < 250, `and the paste waits one deadline, not one per format (${Math.round(waited)} ms)`);
}

// ---- an empty payload ----
{
  const { glue, owned } = make();
  owned.content = new Map([['x-special/gnome-copied-files', GLib.Bytes.new(new Uint8Array(0))]]);
  let result = 'unset';
  let thrown = null;
  try {
    result = await glue.read();
  } catch (e) {
    thrown = e;
  }
  check(thrown === null && result === null, 'An empty GLib.Bytes reads as nothing to paste, without throwing');
}

// ---- clearing and destroying ----
{
  const { glue, owned, selection } = make();
  const events = [];
  glue.connect('cut-changed', (uris) => events.push(uris.length));
  glue.cut(['/tmp/a']);
  glue.clearClipboard();
  check(owned.text === '' && owned.content.size === 0 && !glue.isCut('/tmp/a') && same(events, [1, 0]), 'clearClipboard() empties the clipboard and ends the dimming once');
  check(glue.hasFiles() === false, 'hasFiles() is false afterwards');
  const id = glue.connect('cut-changed', () => events.push('late'));
  glue.disconnect(id);
  glue.cut(['/tmp/a']);
  check(!events.includes('late'), 'A disconnected listener hears nothing');
  glue.destroy();
  check(selection.handlerCount() === 0, 'destroy() disconnects from the selection');
}

// ---- clearing after a paste only while the clipboard still holds that cut ----
{
  const { glue, owned, external } = make();
  glue.cut(['/tmp/a', '/tmp/b']);
  const parsed = await glue.read();
  check((await glue.clearIfHolding(parsed)) === true && owned.text === '' && glue.cutUris().length === 0, 'The clipboard that still holds the pasted cut is emptied');

  glue.cut(['/tmp/a', '/tmp/b']);
  const stale = await glue.read();
  external('text/plain', 'copied by the user while the paste ran');
  check((await glue.clearIfHolding(stale)) === false && owned.text === 'copied by the user while the paste ran', 'Something copied meanwhile is left alone');

  glue.cut(['/tmp/a']);
  const old = await glue.read();
  glue.cut(['/tmp/other']);
  check((await glue.clearIfHolding(old)) === false && glue.isCut('/tmp/other'), 'A different cut made meanwhile is left alone');

  glue.copy(['/tmp/a']);
  const copy = await glue.read();
  check((await glue.clearIfHolding(copy)) === false, 'A copy is never cleared (only a pasted cut is)');
}

// ---- a helper process publishes the files: that is not "someone else took the clipboard" ----
{
  const { glue, external } = make();
  const events = [];
  glue.connect('cut-changed', (uris) => events.push(uris.length));
  glue.cut(['/tmp/a']);
  glue.beginHelperCopy();
  external('x-special/gnome-copied-files', 'cut\nfile:///tmp/a');
  check(glue.isCut('/tmp/a'), 'An owner change during a helper copy keeps the cut marking');
  glue.endHelperCopy({ refs: ['/tmp/a', '/tmp/b'], cut: true });
  check(glue.isCut('/tmp/b') && glue.cutUris().length === 2, 'endHelperCopy marks what the helper cut');
  external('text/plain', 'someone else');
  check(glue.cutUris().length === 0, 'After the helper copy an owner change ends the marking again');
  glue.beginHelperCopy();
  glue.beginHelperCopy();
  glue.endHelperCopy({ refs: ['/tmp/a'], cut: false });
  glue.cut(['/tmp/c']);
  external('text/plain', 'second change');
  check(glue.isCut('/tmp/c'), 'Nested helper copies stay guarded until the last one ends');
  glue.endHelperCopy();
  check(glue.cutUris().length === 0, 'A helper copy that ends as a copy clears the marking');
  glue.endHelperCopy();
  glue.beginHelperCopy();
  glue.cut(['/tmp/d']);
  external('text/plain', 'x');
  check(glue.isCut('/tmp/d'), 'An extra endHelperCopy does not leave the guard off by one');
}

finish();
