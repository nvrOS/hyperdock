// gjs -m tests/stack_transfer_check.js - the decision half of a drop onto a
// stack: move or copy, what is skipped or refused, collision-safe names, which
// route does the work and the words shown to the user. Pure logic, no GNOME
// Shell and no file system. Exits 1 on failure.
import { createChecker } from './harness.js';
import {
  actionLabel,
  describeFailure,
  describeRefusal,
  describeTransfer,
  planTransfer,
  routeFor,
  withNames,
} from '../stackTransfer.js';

const { check, finish } = createChecker();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const file = (name, parent = '/src', extra = {}) => ({
  uri: `file://${parent}/${name}`,
  path: `${parent}/${name}`,
  parent,
  isDir: false,
  fsId: 'fs-a',
  ...extra,
});
const remote = { uri: 'smb://nas/share/a.png', path: null, parent: null, isDir: false, fsId: null };
const DEST = { path: '/dest', fsId: 'fs-a' };
const uris = (list) => list.map((e) => e.source.uri);
const total = (plan) => plan.moves.length + plan.copies.length + plan.skipped.length + plan.refused.length;

// ---- same file system moves, another copies --------------------------------
{
  const plan = planTransfer([file('a.png')], DEST, {});
  check(same(uris(plan.moves), ['file:///src/a.png']) && plan.copies.length === 0, 'same file system: a move');
  check(plan.moves[0].crossFs === false, 'same file system: no cross-fs mark');
}
{
  const plan = planTransfer([file('a.png', '/src', { fsId: 'fs-b' })], DEST, {});
  check(plan.copies.length === 1 && plan.moves.length === 0, 'another file system: a copy');
  check(plan.copies[0].crossFs === true, 'another file system is marked');
}
{
  const plan = planTransfer([file('a.png', '/src', { fsId: null })], DEST, {});
  check(plan.copies.length === 1 && plan.copies[0].crossFs === true, 'unknown source file system: a copy, never a blind move');
}
{
  const plan = planTransfer([file('a.png')], { path: '/dest', fsId: null }, {});
  check(plan.copies.length === 1, 'unknown destination file system: a copy');
}

// ---- modifiers -------------------------------------------------------------
{
  const plan = planTransfer([file('a.png')], DEST, { copy: true });
  check(plan.copies.length === 1 && plan.moves.length === 0, 'Ctrl or Alt copies on the same file system');
  check(plan.copies[0].crossFs === false, 'a forced copy is not a cross-fs copy');
}
{
  const plan = planTransfer([file('a.png', '/src', { fsId: 'fs-b' })], DEST, { move: true });
  check(plan.moves.length === 1 && plan.moves[0].crossFs === true, 'Shift moves across file systems');
}
{
  const plan = planTransfer([file('a.png')], DEST, { copy: true, move: true });
  check(plan.copies.length === 1 && plan.moves.length === 0, 'Ctrl together with Shift copies (the safe one)');
}

// ---- already there, not local, into itself ----------------------------------
{
  const plan = planTransfer([file('a.png', '/dest')], DEST, {});
  check(plan.skipped.length === 1 && plan.skipped[0].uri === 'file:///dest/a.png' && plan.moves.length === 0 && plan.refused.length === 0, 'a file already in the folder is skipped silently');
}
{
  const plan = planTransfer([file('a.png', '/dest')], DEST, { copy: true });
  check(plan.skipped.length === 1 && plan.copies.length === 0, 'already there stays skipped when copying (nothing to duplicate)');
}
{
  const plan = planTransfer([remote], DEST, {});
  check(plan.refused.length === 1 && plan.refused[0].reason === 'not-local' && plan.moves.length + plan.copies.length === 0, 'a non-file URI is refused, never handed to GIO');
}
{
  const http = { uri: 'http://example.com/a.png', path: null, parent: null, isDir: false, fsId: null };
  const plan = planTransfer([http], DEST, { copy: true });
  check(plan.refused.length === 1 && plan.refused[0].reason === 'not-local' && plan.copies.length === 0, 'an http URI is refused even when copying');
}
{
  const dir = file('Docs', '/dest', { isDir: true });
  const plan = planTransfer([dir], { path: '/dest/Docs', fsId: 'fs-a' }, {});
  check(plan.refused.length === 1 && plan.refused[0].reason === 'into-itself', 'a folder dropped on itself is refused');
}
{
  const dir = file('Docs', '/src', { isDir: true });
  const plan = planTransfer([dir], { path: '/src/Docs/sub/deep', fsId: 'fs-a' }, {});
  check(plan.refused.length === 1 && plan.refused[0].reason === 'into-itself', 'a folder dropped into its own subtree is refused');
}
{
  // ~/Pics is a link to /real/Proj/pics: the folder is known by its real path
  const dir = { ...file('Proj', '/real', { isDir: true }), realPath: '/real/Proj' };
  const plan = planTransfer([dir], { path: '/real/Proj/pics', fsId: 'fs-a' }, {});
  check(plan.refused.length === 1 && plan.refused[0].reason === 'into-itself', 'a folder into itself through a symlinked stack is refused');
}
{
  const dir = file('Docs', '/src', { isDir: true });
  const plan = planTransfer([dir], { path: '/src/Docs2', fsId: 'fs-a' }, {});
  check(plan.moves.length === 1 && plan.refused.length === 0, 'a sibling whose name only starts the same is not the subtree');
}
{
  const plan = planTransfer([file('Docs', '/src', { isDir: true })], { path: null, fsId: null }, {});
  check(plan.copies.length === 1 && plan.refused.length === 0, 'a volume without a local path takes a copy');
}
{
  const plan = planTransfer([file('a.png', '/src')], { path: '/src/a.png', fsId: 'fs-a' }, {});
  check(plan.refused.length === 0, 'a plain file onto a path of the same name is no folder rule');
}
{
  const plan = planTransfer([file('a.png'), file('b.png', '/dest'), remote], DEST, {});
  check(plan.moves.length === 1 && plan.skipped.length === 1 && plan.refused.length === 1, 'a batch is judged file by file');
}
{
  check(total(planTransfer([], DEST, {})) === 0, 'nothing dropped, nothing planned');
}
{
  const plan = planTransfer([file('a.png'), file('a.png')], DEST, {});
  check(plan.moves.length === 1, 'the same file twice in one drop is planned once');
}

// ---- names: keep both ------------------------------------------------------
{
  const [entry] = withNames(planTransfer([file('a.png')], DEST, {}).moves, new Set(['a.png']));
  check(entry.name === 'a 2.png' && entry.renamed === true, 'a taken name keeps both: a 2.png');
}
{
  const [entry] = withNames(planTransfer([file('a.png')], DEST, {}).moves, new Set());
  check(entry.name === 'a.png' && entry.renamed === false, 'a free name stays');
}
{
  const moves = planTransfer([file('a.png', '/x'), file('a.png', '/y')], DEST, {}).moves;
  const named = withNames(moves, new Set());
  check(same(named.map((e) => e.name), ['a.png', 'a 2.png']), 'two sources of one name in one drop do not collide with each other');
}
{
  const moves = planTransfer([file('a.png')], DEST, {}).moves;
  const taken = new Set(['a.png']);
  withNames(moves, taken);
  check(taken.size === 1, 'the caller\'s taken set is not changed');
}
{
  const moves = planTransfer([file('a.png', '/x'), file('a 2.png', '/y')], DEST, {}).moves;
  const named = withNames(moves, new Set(['a.png']));
  check(new Set(named.map((e) => e.name)).size === 2 && !named.some((e) => e.name === 'a.png'), 'names handed out in one drop never repeat or take a taken one');
}

// ---- route -----------------------------------------------------------------
const entry = (extra = {}) => ({ source: file('x', '/src', extra), crossFs: false });
const many = (n) => Array.from({ length: n }, (_, i) => entry({ uri: `file:///src/${i}` }));
check(routeFor([entry(), entry({ uri: 'file:///src/y' })], true) === 'gio', 'a small batch of plain files goes through GIO');
check(routeFor([entry({ isDir: true })], true) === 'nautilus', 'a folder goes through Nautilus when it is there');
check(routeFor([entry({ isDir: true })], false) === 'gio', 'a folder goes through GIO when Nautilus is not');
check(routeFor([{ ...entry(), crossFs: true }], true) === 'nautilus', 'a cross-file-system copy goes through Nautilus');
check(routeFor(many(21), true) === 'nautilus', '21 files go through Nautilus');
check(routeFor(many(20), true) === 'gio', '20 files do not');
check(routeFor(many(21), false) === 'gio', '21 files go through GIO without Nautilus');
check(routeFor([], true) === 'gio', 'an empty group stays gio');

// ---- words -----------------------------------------------------------------
check(actionLabel('move', 'Downloads') === 'Move to Downloads', 'label: move');
check(actionLabel('copy', 'Screenshots') === 'Copy to Screenshots', 'label: copy');
check(actionLabel(undefined, 'Downloads') === 'Move to Downloads', 'label: anything unknown moves');

const done = (op, items) => ({ op, items });
check(describeTransfer(done('move', [{ from: '/s/a.png', to: '/d/a.png' }]), 'Downloads') === 'Moved to Downloads', 'toast: one file moved, same name');
check(describeTransfer(done('move', [{ from: '/s/a.png', to: '/d/a 2.png' }]), 'Downloads') === 'Moved to Downloads as "a 2.png"', 'toast: a new name is said');
check(describeTransfer(done('copy', [{ from: '/s/a.png', to: '/d/a.png' }]), 'Downloads') === 'Copied to Downloads', 'toast: a copy');
check(describeTransfer(done('move', [1, 2, 3].map((n) => ({ from: `/s/${n}`, to: `/d/${n}` }))), 'Downloads') === 'Moved 3 items to Downloads', 'toast: three files');
check(describeTransfer(done('move', []), 'Downloads') === '', 'toast: nothing done is empty');

check(describeRefusal('not-local') === 'Only files on this computer can go in a stack', 'refusal: a remote file');
check(describeRefusal('into-itself') === 'A folder cannot go inside itself', 'refusal: a folder into itself');
check(describeRefusal('kind') === 'Only folders and files can go in a stack', 'refusal: a link or text');
check(describeFailure('Permission denied', 'Downloads') === 'Could not put it in Downloads: Permission denied', 'a failure names its reason');

finish();
