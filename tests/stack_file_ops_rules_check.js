// gjs -m tests/stack_file_ops_rules_check.js - the pure decisions of the stack file
// operations: trash entry choice, names, texts, clipboard fallbacks, the cut set,
// the toast position. Exits 1 on failure.
import { createChecker } from './harness.js';
import {
  CutSet,
  baseName,
  confirmDeleteText,
  dirName,
  failureSummary,
  failureText,
  newFolderName,
  normalizeRef,
  parseClipboard,
  parseTrashInfo,
  pickTrashEntry,
  refKind,
  renameTarget,
  renamedText,
  shortName,
  toastPlacement,
  transferDecision,
  trashInfoPathFor,
  trashedText,
  UNDOABLE_OPS,
} from '../stackFileOpsRules.js';

const { check, finish } = createChecker();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// refs
check(['trash', 'move', 'copy', 'rename', 'mkdir'].every((op) => UNDOABLE_OPS.has(op)) && !UNDOABLE_OPS.has('restore') && !UNDOABLE_OPS.has('delete') && UNDOABLE_OPS.size === 5, 'UNDOABLE_OPS is exactly the ops the log can invert');
check(refKind('/home/u/a') === 'path' && refKind('file:///a') === 'uri' && refKind('trash:///a') === 'uri', 'Paths and URIs are told apart');
check(normalizeRef('/tmp/a b') === 'file:///tmp/a%20b' && normalizeRef('file:///x') === 'file:///x', 'A path normalizes to its file URI');
check(baseName('file:///a/b%20c.txt') === 'b c.txt' && baseName('trash:///%E0%A4%A') === '%E0%A4%A', 'A URI base name is decoded when it can be');
check(baseName('/a/b/c.txt') === 'c.txt' && baseName('/a/b/') === 'b' && dirName('/a/b/c.txt') === '/a/b' && dirName('/a') === '/', 'baseName and dirName');
check(shortName('a.png') === 'a.png' && [...shortName('x'.repeat(80))].length === 48 && shortName(`${'a'.repeat(60)}-end.png`).endsWith('-end.png'), 'A long name is cut in the middle');

// .trashinfo
const info = '[Trash Info]\nPath=/home/u/a%20b%23.png\nDeletionDate=2026-11-03T18:22:48\n';
check(same(parseTrashInfo(info), { origPath: '/home/u/a b#.png', deletionDate: '2026-11-03T18:22:48' }), 'A trashinfo is parsed and its path decoded');
check(parseTrashInfo('Path=/a') === null && parseTrashInfo('[Trash Info]\nPath=relative\n') === null && parseTrashInfo('[Trash Info]\nPath=%E0%A4%A\n') === null && parseTrashInfo(null) === null, 'Broken trashinfo files give null');
check(trashInfoPathFor('/h/.local/share/Trash/files/a.txt') === '/h/.local/share/Trash/info/a.txt.trashinfo' && trashInfoPathFor('/h/a.txt') === null, 'The trashinfo path of a trashed file');

// which trash entry
const entries = [
  { location: 'trash:///old', origPath: '/h/a', deletionDate: '2026-11-03T10:00:00' },
  { location: 'trash:///a.2', origPath: '/h/a', deletionDate: '2026-11-03T10:05:00' },
  { location: 'trash:///b', origPath: '/h/b', deletionDate: '2026-11-03T10:05:00' },
];
check(pickTrashEntry(entries, '/h/a').location === 'trash:///a.2', 'The newest entry of the path wins');
check(pickTrashEntry(entries, '/h/a', new Set(['trash:///a.2'])).location === 'trash:///old', 'An entry claimed earlier is skipped');
check(pickTrashEntry(entries, '/h/zz') === null && pickTrashEntry([], '/h/a') === null, 'No entry gives null');
check(pickTrashEntry([{ location: 'x', origPath: '/p', deletionDate: '1' }, { location: 'y', origPath: '/p', deletionDate: '1' }], '/p').location === 'y', 'On a tie the later listed entry wins');

// transfer decisions
check(same(transferDecision({ mode: 'move', inOwnFolder: true, intoItself: false }), { action: 'skip' }), 'A move into the own folder is skipped');
check(same(transferDecision({ mode: 'copy', inOwnFolder: true, intoItself: false }), { action: 'go', style: 'copy' }), 'A copy into the own folder is a duplicate');
check(same(transferDecision({ mode: 'copy', inOwnFolder: false, intoItself: false }), { action: 'go', style: 'keep-both' }), 'Anywhere else keeps both');
check(transferDecision({ mode: 'move', inOwnFolder: false, intoItself: true }).action === 'refuse', 'A folder into itself is refused');

// rename and new folder
const taken = (set) => (name) => set.has(name);
check(same(renameTarget('a.txt', 'b.txt', taken(new Set())), { name: 'b.txt', keptBoth: false }), 'A free name is taken as typed');
check(same(renameTarget('a.txt', 'b.txt', taken(new Set(['b.txt']))), { name: 'b 2.txt', keptBoth: true }), 'A taken name keeps both');
check(renameTarget('a.txt', 'a.txt', taken(new Set(['a.txt']))).noop === true, 'The same name is a no-op, not a collision');
check(['', '.', '..', 'a/b', 'a\0b', 'x'.repeat(256), null].every((bad) => typeof renameTarget('a', bad, taken(new Set())).error === 'string'), 'Empty, dot, slash, NUL, too long and non-text names are refused');
check(renameTarget('a', 'я'.repeat(127), taken(new Set())).name !== undefined && renameTarget('a', 'я'.repeat(128), taken(new Set())).error !== undefined, 'The length limit counts UTF-8 bytes');
check(newFolderName(taken(new Set())) === 'untitled folder' && newFolderName(taken(new Set(['untitled folder', 'untitled folder 2']))) === 'untitled folder 3', 'New folder names');

// texts
check(failureText('trash', 'a.png', 'Permission denied') === 'Could not move "a.png" to the Trash: Permission denied', 'Trash failure text');
check(failureText('move', 'a.png', 'Permission\ndenied  \n') === 'Could not move "a.png": Permission denied', 'Move failure text, one line');
check(failureText('trash', 'ghost.txt', 'Error trashing file /tmp/a: b/ghost.txt: No such file or directory') === 'Could not move "ghost.txt" to the Trash: No such file or directory', "GIO's \"Error ... file <path>:\" lead-in is dropped");
check(failureText('move', 'a', 'Error moving file /x/a: Permission denied') === 'Could not move "a": Permission denied' && failureText('move', 'a', 'Error: something odd: really') === 'Could not move "a": Error: something odd: really', 'Only GIO-shaped errors are shortened');
check([...failureText('move', 'a', 'w'.repeat(500))].length < 200 && failureText('move', 'a', 'w'.repeat(500)).endsWith('\u2026'), 'A very long reason is cut');
check(failureText('mkdir', 'n', '') === 'Could not create the folder "n"', 'No reason, no colon');
check(failureText('nonsense', 'n', 'x').startsWith('Could not move "n"'), 'An unknown op reads as a move');
check(failureSummary('trash', [{ name: 'a', message: 'm' }]) === 'Could not move "a" to the Trash: m', 'One failure is named in full');
check(failureSummary('copy', [{ name: 'a', message: 'm' }, { name: 'b', message: 'n' }]) === 'Could not copy 2 items: m', 'Several failures give the count and the first reason');
check(renamedText('a.txt', 'b.txt', false) === 'Renamed "a.txt" to "b.txt"' && renamedText('a.txt', 'b 2.txt', true).includes('both are kept'), 'Rename texts');
check(trashedText(1, 1) === 'Moved 1 item to Trash' && trashedText(3, 3) === 'Moved 3 items to Trash' && trashedText(3, 1) === 'Moved 3 items to Trash (2 cannot be undone)', 'Trash texts');
check(same(confirmDeleteText(['a.png']), { title: 'Delete "a.png" permanently?', body: 'This cannot be undone.', confirmLabel: 'Delete Permanently' }), 'Confirmation for one item');
check(confirmDeleteText(['a', 'b', 'c']).title === 'Delete 3 items permanently?' && confirmDeleteText(['a'], { noTrash: true }).body === '"a" cannot be moved to the Trash on this drive. This cannot be undone.', 'Confirmation for several items and for a drive without Trash');

// clipboard fallbacks
check(same(parseClipboard({ copied: 'cut\nfile:///a\nfile:///b' }), { cut: true, uris: ['file:///a', 'file:///b'] }), 'The gnome-copied-files format wins and keeps cut');
check(same(parseClipboard({ copied: 'garbage', uriList: '# c\r\nfile:///a\r\n\r\nfile:///b%20c\r\n' }), { cut: false, uris: ['file:///a', 'file:///b%20c'] }), 'Then text/uri-list (a copy)');
check(parseClipboard({ uriList: 'https://example.org/\r\n' }) === null, 'A web link in a uri-list is not a paste');
check(same(parseClipboard({ text: '/home/u/a b.png\nfile:///x/y\n' }), { cut: false, uris: ['file:///home/u/a%20b.png', 'file:///x/y'] }), 'Then plain text lines that are paths or file URIs');
check(parseClipboard({ text: '/home/u/a\nhello there' }) === null && parseClipboard({ text: 'hello' }) === null && parseClipboard({}) === null && parseClipboard() === null, 'Mixed or ordinary text is not a paste');

// the cut set
{
  const cut = new CutSet();
  const seen = [];
  const id = cut.connect('cut-changed', (uris) => seen.push(uris.length));
  cut.set(['/tmp/a b', 'file:///tmp/c']);
  check(cut.has('/tmp/a b') && cut.has('file:///tmp/a%20b') && cut.has('/tmp/c') && !cut.has('/tmp/d'), 'The cut set matches paths and URIs of one file');
  cut.set(['file:///tmp/c', '/tmp/a b']);
  check(same(seen, [2]), 'Setting the same set again does not notify');
  cut.clear();
  check(same(seen, [2, 0]) && cut.uris().length === 0, 'Clearing notifies once');
  cut.clear();
  check(same(seen, [2, 0]), 'Clearing an empty set is silent');
  cut.disconnect(id);
  cut.set(['/x']);
  check(same(seen, [2, 0]), 'A disconnected listener hears nothing');
  let threw = false;
  try {
    cut.connect('bogus', () => {});
  } catch {
    threw = true;
  }
  check(threw, 'Only cut-changed exists');
}

// the toast position
{
  const monitor = { x: 0, y: 0, width: 1200, height: 800 };
  const size = { width: 300, height: 40 };
  check(same(toastPlacement({ monitor, dock: { x: 400, y: 720, width: 400, height: 70 }, location: 'bottom', size }), { x: 450, y: 666 }), 'A bottom dock: centred, a gap above the dock');
  check(same(toastPlacement({ monitor, dock: { x: 400, y: 790, width: 400, height: 70 }, location: 'bottom', size }), { x: 450, y: 736 }), 'A hidden bottom dock: above the screen edge instead');
  check(same(toastPlacement({ monitor, dock: { x: 0, y: 100, width: 70, height: 400 }, location: 'left', size }), { x: 450, y: 736 }), 'A side dock: bottom centre');
  check(same(toastPlacement({ monitor: { x: 1920, y: 100, width: 1000, height: 600 }, dock: null, location: 'bottom', size }), { x: 2270, y: 636 }), 'A second monitor is respected');
  check(toastPlacement({ monitor, dock: null, location: 'bottom', size: { width: 3000, height: 2000 } }).y === 24 && toastPlacement({ monitor, dock: null, location: 'bottom', size: { width: 3000, height: 2000 } }).x === 0, 'A toast bigger than the monitor stays at its top left');
}

finish();
