// gjs -m tests/drag_out_check.js - drag out of a dropdown (design section 5): what a
// drag offers (dragOutPayload.js) and the line protocol between the Shell and the
// helper client (dragOutProtocol.js). Needs no GNOME Shell. Exits 1 on failure.
import Gio from 'gi://Gio';
import { createChecker } from './harness.js';
import { badgeText, dragActions, iconSourceUri } from '../dragOutPayload.js';
import { encodeDrag, encodeEvent, parseCommand, parseEvent } from '../dragOutProtocol.js';
import { fileUri } from '../stackClipboard.js';

const { check, finish } = createChecker();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const APP_DIRS = ['/usr/share/applications', '/home/u/.local/share/applications'];

// ---- what the drag may do (section 5.4)
check(dragActions(['file:///home/u/Pictures/a.png'], APP_DIRS) === 'copy-move', 'A plain file: copy and move');
check(dragActions(['file:///a', 'file:///b'], APP_DIRS) === 'copy-move', 'Several files: copy and move');
check(dragActions(['file:///usr/share/applications/calc.desktop'], APP_DIRS) === 'copy', 'A Recents app (.desktop in an applications dir): copy only');
check(dragActions(['file:///home/u/.local/share/applications/x.desktop'], APP_DIRS) === 'copy', 'A user launcher in the user applications dir: copy only');
check(dragActions(['file:///home/u/Downloads/tool.desktop'], APP_DIRS) === 'copy-move', 'A .desktop file anywhere else is an ordinary file');
check(dragActions(['file:///usr/share/applications/sub/y.png'], APP_DIRS) === 'copy-move', 'A non-launcher below an applications dir is an ordinary file');
check(dragActions(['file:///home/u/a.png', 'file:///usr/share/applications/calc.desktop'], APP_DIRS) === 'copy', 'One app in the group makes the whole drag copy only');
check(dragActions(['https://example.com/x'], APP_DIRS) === 'copy', 'A link has nothing to move: copy only');
check(dragActions(['file:///usr/share/applications/%D0%B0.desktop'], ['/usr/share/applications']) === 'copy', 'Percent-encoded names are decoded before the comparison');
check(dragActions(['file:///usr/share/applications/calc.desktop'], []) === 'copy-move', 'With no applications dirs known nothing is an app');

// ---- the drag icon source
check(iconSourceUri(['file:///a.png', 'file:///b.png']) === 'file:///a.png', 'The icon is the first item');
check(iconSourceUri([]) === null, 'No items, no icon');
const hostile = fileUri('/home/u/Скриншот 1 #2.png');

check(badgeText(1) === '' && badgeText(2) === '2' && badgeText(99) === '99' && badgeText(100) === '99+', 'Badge text: none for one, the count to 99, then 99+');
check(badgeText(0) === '', 'Badge text: none for zero');

// ---- protocol, Shell to helper
check(encodeDrag(['file:///a', 'file:///b']) === 'drag file:///a file:///b', 'drag line: the URIs');
check(encodeDrag([]) === null, 'drag line: no URIs, no line');
check(encodeDrag(['not a uri']) === null, 'drag line: a URI with a space cannot be sent, no line');
check(encodeDrag(['file:///a\nfile:///b']) === null, 'drag line: a newline in a URI cannot be sent, no line');
check(encodeDrag(['/relative/path']) === null, 'drag line: a path is not a URI');
check(same(parseCommand(encodeDrag([hostile, 'file:///c'])), { cmd: 'drag', uris: [hostile, 'file:///c'] }), 'The helper reads back exactly what the Shell wrote');
check(same(parseCommand('show'), { cmd: 'show' }) && same(parseCommand('hide'), { cmd: 'hide' }), 'show and hide parse');
for (const bad of ['', 'drag', 'drag not-a-uri', 'drag file:///a  file:///b', 'frob', 'show now', 'hide 1', 'SHOW']) {
  check(parseCommand(bad) === null, `Malformed command ignored: ${JSON.stringify(bad)}`);
}

// ---- protocol, helper to Shell
check(same(parseEvent('{"ready":true}'), { type: 'ready' }), 'ready');
check(same(parseEvent('{"enter":true}'), { type: 'enter' }), 'enter');
check(same(parseEvent('{"pressed":{"button":9}}'), { type: 'pressed', button: 9 }), 'pressed with a button');
check(same(parseEvent('{"dragBegin":true}'), { type: 'dragBegin' }), 'dragBegin');
check(same(parseEvent('{"dragEnd":{"action":2}}'), { type: 'dragEnd', action: 2 }), 'dragEnd with a move action');
check(same(parseEvent('{"dragEnd":{"action":0}}'), { type: 'dragEnd', action: 0 }), 'dragEnd refused');
check(same(parseEvent('{"mapped":true}'), { type: 'mapped' }) && same(parseEvent('{"hidden":true}'), { type: 'hidden' }), 'mapped and hidden');
check(same(parseEvent('{"dragFailed":"no surface"}'), { type: 'dragFailed', message: 'no surface' }), 'dragFailed with a message');
for (const bad of ['', 'garbage', '[]', '{}', '{"pressed":{}}', '{"dragEnd":{"action":7}}', '{"dragEnd":{}}', '{"ready":false}', 'null']) {
  check(parseEvent(bad) === null, `Malformed event ignored: ${JSON.stringify(bad)}`);
}
check(same(parseEvent(encodeEvent({ dragEnd: { action: 1 } })), { type: 'dragEnd', action: 1 }), 'encodeEvent round-trips');

finish();
