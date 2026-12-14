// gjs -m tests/stack_folder_peek_check.js - counting what is inside the
// sub-folders a dropdown shows (real files in a temp dir, no GNOME Shell).
// Exits 1 on failure.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { createChecker } from './harness.js';
import { COUNT_CAP, FolderPeeker, NEWEST_MAX } from '../stackFolderPeek.js';

const { check, finish } = createChecker();

const root = GLib.dir_make_tmp('d2da-peek-XXXXXX');
const at = (...parts) => GLib.build_filenamev([root, ...parts]);
const dir = (...parts) => Gio.File.new_for_path(at(...parts)).make_directory_with_parents(null);
const touch = (...parts) =>
  Gio.File.new_for_path(at(...parts)).replace_contents(new Uint8Array(1), null, false, Gio.FileCreateFlags.NONE, null);

dir('three');
['a', 'b', 'c'].forEach((n) => touch('three', n));
dir('empty');
dir('mixed');
['x', '.hidden', 'y~'].forEach((n) => touch('mixed', n));
dir('mixed', 'child');
dir('many');
for (let i = 0; i < COUNT_CAP + 50; i++) touch('many', `f${i}`);
// mostly hidden: the visible ones still reach the cap
dir('hiddenheavy');
for (let i = 0; i < 700; i++) touch('hiddenheavy', `.h${i}`);
for (let i = 0; i < COUNT_CAP + 5; i++) touch('hiddenheavy', `v${i}`);

const ask = (peeker, path) => new Promise((resolve) => peeker.peek(path, (peek) => resolve(peek?.count ?? null)));
const peekOf = (peeker, path) => new Promise((resolve) => peeker.peek(path, resolve));

{
  const peeker = new FolderPeeker();
  check((await ask(peeker, at('three'))) === 3, 'a folder of three files counts three');
  check((await ask(peeker, at('empty'))) === 0, 'an empty folder counts zero');
  check((await ask(peeker, at('mixed'))) === 3, 'hidden files are not counted (as in the listing of the level), sub-folders and backups are');
  check((await ask(peeker, at('many'))) === COUNT_CAP, `a huge folder reports the cap (${COUNT_CAP})`);
  check((await ask(peeker, at('hiddenheavy'))) === COUNT_CAP, 'hundreds of hidden entries do not hide how many visible ones there are');
  check((await ask(peeker, at('missing'))) === null, 'a folder that is gone has no count');
  check((await ask(peeker, at('three', 'a'))) === null, 'a file has no count');
  peeker.destroy();
}

// the newest items: what the pile of a folder cell draws
{
  const peeker = new FolderPeeker();
  const stamp = (parts, seconds) =>
    Gio.File.new_for_path(at(...parts)).set_attribute_uint64('time::modified', seconds, Gio.FileQueryInfoFlags.NONE, null);
  dir('pile');
  [['old.txt', 1000], ['mid.png', 2000], ['new.pdf', 3000], ['newer.txt', 4000], ['.hidden', 9000]].forEach(([name, t]) => {
    touch('pile', name);
    stamp(['pile', name], t);
  });
  dir('pile', 'newest-dir');
  stamp(['pile', 'newest-dir'], 5000);
  const peek = await peekOf(peeker, at('pile'));
  const names = peek.newest.map((item) => item.name);
  check(names.join() === 'newest-dir,newer.txt,new.pdf', `the newest items come first, hidden files never (${names.join()})`);
  check(peek.newest.length === NEWEST_MAX && NEWEST_MAX >= 1, `a pile holds at most ${NEWEST_MAX} items`);
  check(peek.newest[0].path === at('pile', 'newest-dir') && peek.newest[0].type === 'inode/directory', 'an item carries its path and content type');
  check(peek.newest[1].type === 'text/plain' && peek.newest[2].type === 'application/pdf', 'files carry their type');
  check(peek.count === 5, `the count is the visible entries (${peek.count})`);
  const few = await peekOf(peeker, at('three'));
  check(few.newest.length === Math.min(3, NEWEST_MAX), 'a folder of three shows what it has');
  const none = await peekOf(peeker, at('empty'));
  check(none.newest.length === 0 && none.count === 0, 'an empty folder has no pile');
  check((await peekOf(peeker, at('missing'))) === null, 'a folder that is gone has no peek at all');
  peeker.destroy();
}

// the same path asked twice reads the folder once; every asker is answered
{
  const peeker = new FolderPeeker();
  const answers = [];
  peeker.peek(at('three'), (p) => answers.push(p.count));
  peeker.peek(at('three'), (p) => answers.push(p.count));
  await ask(peeker, at('three'));
  check(answers.length === 2 && answers.every((n) => n === 3), 'two askers of one folder both get the count');
  const calls = [];
  const probe = new FolderPeeker();
  probe.peek(at('three'), (p) => calls.push(p.count));
  await ask(probe, at('three'));
  const before = calls.length;
  let late = null;
  probe.peek(at('three'), (p) => (late = p.count));
  check(late === 3 && calls.length === before, 'a folder counted already answers at once from the cache');
  peeker.destroy();
  probe.destroy();
}

// many folders at once: none is lost, and no more than the limit run together
{
  const names = [];
  for (let i = 0; i < 40; i++) {
    dir('batch', `d${i}`);
    for (let j = 0; j < i % 5; j++) touch('batch', `d${i}`, `f${j}`);
    names.push(`d${i}`);
  }
  const peeker = new FolderPeeker();
  const got = await Promise.all(names.map((n) => ask(peeker, at('batch', n))));
  check(got.every((n, i) => n === i % 5), `forty folders at once all get their own count (${got.join('')})`);
  check(peeker.peakRunning <= peeker.limit, `at most ${peeker.limit} enumerations ran together (peak ${peeker.peakRunning})`);
  peeker.destroy();
}

// destroy: pending askers are dropped, nothing is delivered afterwards
{
  const peeker = new FolderPeeker();
  let delivered = 0;
  for (let i = 0; i < 40; i++) peeker.peek(at('batch', `d${i}`), () => delivered++);
  peeker.destroy();
  await new Promise((resolve) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => (resolve(), GLib.SOURCE_REMOVE)));
  check(delivered === 0, `a destroyed peeker delivers nothing (${delivered})`);
  let late = 'untouched';
  peeker.peek(at('three'), (p) => (late = p));
  await new Promise((resolve) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => (resolve(), GLib.SOURCE_REMOVE)));
  check(late === 'untouched', 'asking a destroyed peeker does nothing');
}

GLib.spawn_command_line_sync(`rm -rf ${GLib.shell_quote(root)}`);
finish();
