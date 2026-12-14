// gjs -m tests/stack_caption_check.js - the caption line and the fan label cut. Exits 1 on failure.
import GLib from 'gi://GLib';
import { createChecker } from './harness.js';
import { FAN_LABEL_MAX, captionFor, formatSize, middleCut, whenLabel } from '../stackCaption.js';

const { check, finish } = createChecker();

// local-time instants, so the checks hold in every time zone
const at = (y, mo, d, h = 0, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s);
const secs = (date) => Math.floor(date.getTime() / 1000);
const NOW = at(2026, 10, 31, 12, 0, 0);
const file = (name, size, when, extra = {}) => ({
  name,
  type: 'image/png',
  size,
  date: { tv_sec: secs(when) },
  ...extra,
});

// ---- formatSize: the semantics of GLib.format_size (1000-based, "kB") ------------
check(formatSize(0) === '0 bytes', '0 bytes');
check(formatSize(1) === '1 byte', '1 byte (singular)');
check(formatSize(999) === '999 bytes', '999 bytes');
check(formatSize(1000) === '1.0 kB', '1000 bytes is 1.0 kB, not 1 KiB');
check(formatSize(1234567) === '1.2 MB', '1234567 bytes is 1.2 MB');
check(formatSize(1050) === '1.1 kB' && formatSize(1250) === '1.2 kB' && formatSize(1350) === '1.4 kB' && formatSize(1750) === '1.8 kB' && formatSize(1650) === '1.6 kB', 'Rounding follows the exact binary value, true ties go to the even tenth, as printf does');
check(formatSize(4100000) === '4.1 MB', '4.1 MB');
check(formatSize(5e9) === '5.0 GB', '5.0 GB');
check(formatSize(999999) === '1.0 MB', 'A size that rounds up to 1000.0 kB moves to the next unit');
check(formatSize(-5) === '0 bytes', 'A negative size is shown as 0 bytes');
check(formatSize(NaN) === '', 'An unknown size is empty');
check(formatSize(undefined) === '', 'No size is empty');
{
  // parity with the platform call on sizes away from the rounding edge; GLib
  // puts a no-break space before the unit, the caption a plain one
  const platform = (n) => GLib.format_size(n).replace('\u00a0', ' ');
  const samples = [0, 1, 2, 17, 999, 1000, 1250, 1350, 1001, 1536, 9999, 12345, 54321, 123456, 1.5e6, 7.77e7, 2.5e9, 3.3e12, 4.4e15];
  const bad = samples.filter((n) => formatSize(n) !== platform(n));
  check(bad.length === 0, `formatSize equals GLib.format_size for ${samples.length} sizes (differences: ${bad.map((n) => `${n}:${formatSize(n)}/${platform(n)}`)})`);
  // a dense sweep; the one allowed difference is the rounding up to 1000.0
  const sweep = [];
  for (let n = 1000; n <= 2000000; n += 10) sweep.push(n);
  for (let n = 1000000; n <= 1100000000; n += 100003) sweep.push(n);
  const off = sweep.filter((n) => formatSize(n) !== platform(n) && platform(n) !== '1000.0 kB' && platform(n) !== '1000.0 MB');
  check(off.length === 0, `formatSize equals GLib.format_size over a dense sweep of ${sweep.length} sizes (first differences: ${off.slice(0, 5).map((n) => `${n}:${formatSize(n)}/${platform(n)}`)})`);
}

// ---- whenLabel: relative day and time, formatted here (no locale) --------------
check(whenLabel(secs(at(2026, 10, 31, 9, 5)), NOW) === 'Today 09:05', 'Today, zero-padded 24-hour time');
check(whenLabel(secs(at(2026, 10, 31, 0, 0)), NOW) === 'Today 00:00', 'Midnight today is today');
check(whenLabel(secs(at(2026, 10, 30, 23, 59)), NOW) === 'Yesterday 23:59', '23:59 the day before is Yesterday');
check(whenLabel(secs(at(2026, 10, 30, 0, 0)), at(2026, 10, 31, 0, 0, 1)) === 'Yesterday 00:00', 'Yesterday counts calendar days, not 24 hours');
check(whenLabel(secs(at(2026, 10, 29, 19, 41)), NOW) === 'Oct 29, 2026 19:41', 'Two days ago is a date');
check(whenLabel(secs(at(2025, 1, 2, 3, 4)), NOW) === 'Jan 2, 2025 03:04', 'A date of another year, day not padded');
check(whenLabel(secs(at(2026, 11, 1, 8, 0)), NOW) === 'Nov 1, 2026 08:00', 'A date in the future is a date, never Today');
check(whenLabel(secs(at(2026, 10, 31, 23, 0)), NOW) === 'Today 23:00', 'Later today (clock ahead) is still Today');
check(whenLabel(secs(at(2026, 3, 1, 12, 0)), at(2026, 3, 2, 0, 30)) === 'Yesterday 12:00', 'Across a month start');
check(whenLabel(secs(at(2025, 12, 31, 23, 0)), at(2026, 1, 1, 0, 30)) === 'Yesterday 23:00', 'Across a year start');
check(whenLabel(0, NOW) === '', 'No date (0) is empty');
check(whenLabel(undefined, NOW) === '', 'Unknown date is empty');
{
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const got = months.map((m, i) => whenLabel(secs(at(2020, i + 1, 15, 10, 0)), NOW));
  check(got.every((g, i) => g === `${months[i]} 15, 2020 10:00`), 'All twelve month names');
}

// ---- captionFor ----------------------------------------------------------------
check(captionFor([], NOW) === '', 'No items: empty caption');
check(captionFor(null, NOW) === '', 'No list: empty caption');
check(
  captionFor([file('Screenshot From 2026-10-30 19-41-08.png', 1234567, at(2026, 10, 31, 19, 41, 8))], NOW) ===
    'Screenshot From 2026-10-30 19-41-08.png - 1.2 MB - Today 19:41',
  'One file: full name, size, day and time'
);
check(
  captionFor([file('a.png', 2048, at(2026, 10, 30, 8, 0))], NOW) === 'a.png - 2.0 kB - Yesterday 08:00',
  'One file from yesterday'
);
check(
  captionFor([file('a.png', 2048, at(2024, 2, 29, 8, 0))], NOW) === 'a.png - 2.0 kB - Feb 29, 2024 08:00',
  'One file from a leap day'
);
check(captionFor([file('a.png', 0, at(2026, 10, 31, 8, 0))], NOW) === 'a.png - 0 bytes - Today 08:00', 'An empty file shows 0 bytes');
check(captionFor([file('a.png', undefined, at(2026, 10, 31, 8, 0))], NOW) === 'a.png - Today 08:00', 'Unknown size is left out');
check(captionFor([{ name: 'a.png', size: 10 }], NOW) === 'a.png - 10 bytes', 'Unknown date is left out');
check(captionFor([{ name: 'a.png', size: 10, date: { tv_sec: 0 } }], NOW) === 'a.png - 10 bytes', 'A date of 0 (never set) is left out');
check(captionFor([{ name: 'a.png' }], NOW) === 'a.png', 'Only the name when nothing else is known');
{
  const longName = `${'long '.repeat(30)}end.png`;
  check(captionFor([file(longName, 1, at(2026, 10, 31, 1, 2))], NOW).startsWith(`${longName} - `), 'The name is never cut in the caption');
}
{
  const withInfo = { name: 'b.txt', type: 'text/plain', date: { tv_sec: secs(at(2026, 10, 31, 6, 7)) }, fileInfo: { get_size: () => 4096 } };
  check(captionFor([withInfo], NOW) === 'b.txt - 4.1 kB - Today 06:07', 'The size is read from the Gio.FileInfo of a stack entry');
  const own = { ...withInfo, size: 5, fileInfo: { get_size: () => 4096 } };
  check(captionFor([own], NOW) === 'b.txt - 5 bytes - Today 06:07', 'An explicit size wins over the FileInfo');
}

// folders
const folder = (extra = {}) => ({ name: 'Projects', type: 'inode/directory', size: 4096, date: { tv_sec: secs(at(2026, 10, 31, 8, 0)) }, ...extra });
check(captionFor([folder({ childCount: 12 })], NOW) === 'Projects - Folder - 12 items', 'Folder: its name and the item count');
check(captionFor([folder({ childCount: 1 })], NOW) === 'Projects - Folder - 1 item', 'Folder: one item, singular');
check(captionFor([folder({ childCount: 0 })], NOW) === 'Projects - Folder - 0 items', 'Folder: empty');
check(captionFor([folder()], NOW) === 'Projects - Folder', 'Folder whose count is not known yet');

// recent apps: the app name only
const app = { name: 'Firefox Web Browser', type: 'application/x-desktop', date: { tv_sec: 0 }, created: 0, activate() {} };
check(captionFor([app], NOW) === 'Firefox Web Browser', 'A recent app shows only its name');
check(captionFor([{ ...app, activate: undefined }], NOW) === 'Firefox Web Browser', 'An application entry without activate too');
check(captionFor([{ name: 'Tool', activate() {}, size: 99, date: { tv_sec: 5 } }], NOW) === 'Tool', 'An activatable entry shows no size or date');

// several
const three = [file('a', 1000000, NOW), file('b', 1500000, NOW), file('c', 1600000, NOW)];
check(captionFor(three, NOW) === '3 items selected - 4.1 MB', 'Several: count and total size');
check(captionFor([file('a', 1, NOW), file('b', 2, NOW)], NOW) === '2 items selected - 3 bytes', 'Two items, byte total');
check(captionFor([file('a', undefined, NOW), file('b', undefined, NOW)], NOW) === '2 items selected', 'Several without known sizes: no size');
check(captionFor([file('a', 1000, NOW), file('b', undefined, NOW)], NOW) === '2 items selected - 1.0 kB', 'Unknown sizes count as nothing');
check(captionFor([file('a', 1000, NOW), folder({ childCount: 3 })], NOW) === '2 items selected - 1.0 kB', 'A folder adds no size to the total');
check(captionFor([file('a', 1000, NOW), app], NOW) === '2 items selected - 1.0 kB', 'A recent app adds no size to the total');
check(captionFor([folder(), folder()], NOW) === '2 items selected', 'Only folders: no size');

// ---- middleCut -----------------------------------------------------------------
check(FAN_LABEL_MAX === 48, 'The fan label is cut at 48 characters');
check(middleCut('short.png', 48) === 'short.png', 'A short name is unchanged');
check(middleCut('x'.repeat(48), 48) === 'x'.repeat(48), 'Exactly the maximum is unchanged');
check(middleCut('', 48) === '', 'The empty name is unchanged');
check(middleCut(undefined, 48) === '', 'A missing name is empty');
{
  const name = 'Screenshot From 2026-10-30 19-41-08 and a very long description of it.png';
  const cut = middleCut(name, 48);
  check(cut.length === 48, `A long name is cut to exactly the maximum (${cut.length}: ${cut})`);
  check(cut.startsWith('Screenshot From 2026-10-30'), 'The start of the name is kept');
  check(cut.endsWith('of it.png'), 'The end and the extension are kept');
  check(cut.includes('...'), 'The cut is marked with three dots');
  check(cut.indexOf('...') > 10 && cut.indexOf('...') < cut.length - 10, 'The cut is in the middle');
}
{
  // the part that tells screenshots apart (the time) is the end of the stem
  const a = middleCut('Screenshot From 2026-10-30 19-41-08 with a long suffix text here.png', 48);
  const b = middleCut('Screenshot From 2026-10-30 19-41-08 with a long suffix text there.png', 48);
  check(a !== b, 'Names that differ only near the end stay different');
}
check(middleCut('a'.repeat(60) + '.tar.gz', 48).endsWith('.tar.gz'), 'A double extension is kept whole');
check(middleCut('a'.repeat(60), 48).length === 48, 'A long name without an extension is cut to the maximum');
check(middleCut('a'.repeat(60), 48).endsWith('aaaaaaaa'), 'A name without an extension keeps its last characters');
check(middleCut('.' + 'h'.repeat(60), 48).length === 48, 'A long dot file is cut to the maximum');
{
  const cyr = middleCut('Снимок экрана от 2026-10-30 в 19-41-08 с длинным пояснением к нему.png', 48);
  check(Array.from(cyr).length === 48 && cyr.endsWith('.png'), 'Cyrillic names are cut by characters');
  const emoji = middleCut('😀'.repeat(60) + '.png', 48);
  check(Array.from(emoji).length === 48 && !/[\ud800-\udbff](?![\udc00-\udfff])/.test(emoji) && !/(?<![\ud800-\udbff])[\udc00-\udfff]/.test(emoji), 'A surrogate pair is never split');
}
check(middleCut('abcdefghij.png', 13) === 'abcde...j.png', 'A small maximum: head, three dots, the end with the extension');
check(middleCut('abcdefghijklmno', 3) === 'abc', 'A maximum of 3 or less cuts the tail (no room for a middle)');
check(middleCut('abcdef', 0) === '', 'A maximum of 0 is empty');
{
  const long = 'a'.repeat(30) + '.' + 'b'.repeat(8);
  const cut = middleCut(long + 'c'.repeat(40), 20);
  check(Array.from(cut).length === 20, 'A long unsplittable tail still respects the maximum');
}

finish();
