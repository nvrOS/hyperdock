// gjs -m tests/clipboard_helper_check.js - the multi-format clipboard helper
// (design 9 and ticket #70): what it offers for a copy or a cut
// (clipboardProtocol.js) and the line protocol between the Shell
// (stackClipboardHelper.js) and the helper client (apps/clipboard.js). Needs no
// GNOME Shell. Exits 1 on failure.
import { createChecker } from './harness.js';
import { clipboardTexts, encodeSet, parseCommand, parseEvent } from '../clipboardProtocol.js';
import { encodeEvent } from '../dragOutProtocol.js';
import { parseCopiedFiles, parseUriList } from '../stackClipboard.js';

const { check, finish } = createChecker();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- what is offered
const files = ['file:///home/u/a%20b.png', 'file:///home/u/%D0%A4.txt'];
const copy = clipboardTexts(files, false);
check(copy.copiedFiles === 'copy\nfile:///home/u/a%20b.png\nfile:///home/u/%D0%A4.txt', 'x-special/gnome-copied-files: copy, then one URI per line, no trailing newline');
check(clipboardTexts(files, true).copiedFiles.startsWith('cut\n'), 'A cut says cut');
check(copy.uriList === 'file:///home/u/a%20b.png\r\nfile:///home/u/%D0%A4.txt\r\n', 'text/uri-list: CRLF after every URI');
check(copy.plain === '/home/u/a b.png\n/home/u/Ф.txt', 'text/plain: the paths, decoded, no trailing newline');
check(same(parseCopiedFiles(copy.copiedFiles), { cut: false, uris: files }), 'The Nautilus payload parses back');
check(same(parseUriList(copy.uriList), files), 'The uri-list parses back');
check(clipboardTexts(['https://example.com/a b'.replace(' ', '%20')], false).plain === 'https://example.com/a%20b', 'text/plain: a link stays its URI');
check(clipboardTexts(['file:///home/u/x%0Arm%20-rf%20~%0A'], false).plain === 'file:///home/u/x%0Arm%20-rf%20~%0A', 'text/plain: a path with a newline stays its URI');
check(clipboardTexts([], false) === null, 'Nothing to offer for no items');

// ---- protocol, Shell to helper
check(encodeSet(['file:///a', 'file:///b'], false) === 'copy file:///a file:///b', 'copy line');
check(encodeSet(['file:///a'], true) === 'cut file:///a', 'cut line');
check(encodeSet([], false) === null, 'no URIs, no line');
check(encodeSet(['a b'], false) === null, 'a URI with a space cannot be sent, no line');
check(same(parseCommand('copy file:///a file:///b'), { cmd: 'set', cut: false, uris: ['file:///a', 'file:///b'] }), 'copy parses');
check(same(parseCommand('cut file:///a'), { cmd: 'set', cut: true, uris: ['file:///a'] }), 'cut parses');
check(same(parseCommand('cancel'), { cmd: 'cancel' }), 'cancel parses');
for (const bad of ['', 'copy', 'copy nope', 'cut', 'cancel now', 'clear', 'paste file:///a', 'COPY file:///a']) {
  check(parseCommand(bad) === null, `Malformed command ignored: ${JSON.stringify(bad)}`);
}

// ---- protocol, helper to Shell
check(same(parseEvent('{"ready":true}'), { type: 'ready' }), 'ready');
check(same(parseEvent('{"focused":true}'), { type: 'focused' }), 'focused');
check(same(parseEvent('{"owned":true}'), { type: 'owned' }), 'owned');
check(same(parseEvent('{"failed":"no display"}'), { type: 'failed', message: 'no display' }), 'failed with a message');
for (const bad of ['', 'x', '[]', '{}', '{"owned":false}', '{"failed":1}', 'null']) {
  check(parseEvent(bad) === null, `Malformed event ignored: ${JSON.stringify(bad)}`);
}
check(same(parseEvent(encodeEvent({ owned: true })), { type: 'owned' }), 'encodeEvent round-trips');

finish();
