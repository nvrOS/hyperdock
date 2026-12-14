'use strict';

// Names for the stack dropdowns: the caption line under the selection and the
// middle cut of a long name in the fan. Pure (no gi:// imports); dates are
// formatted here, in English, so no locale changes what the caption says.
//
// Entries are the stack items of stackFolder.js / stackSources.js: `name`,
// `type` (the content type), `date.tv_sec` (modification time, seconds) and
// `fileInfo` (a Gio.FileInfo, read for `get_size()` only); a caller may set
// `size` (bytes) itself, and `childCount` (the number of entries of a folder,
// listed by whoever shows the caption) which no stack entry carries.

import { splitName } from './uniqueName.js';

// the fan label is cut in the middle past this many characters
export const FAN_LABEL_MAX = 48;

const SEPARATOR = ' - ';
const UNITS = ['kB', 'MB', 'GB', 'TB', 'PB', 'EB'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86400000;
// how many characters of the stem stand before the extension in a cut name:
// the part that tells screenshots apart is the time at the end of the stem
const TAIL_STEM_CHARS = 8;
const ELLIPSIS = '...';

const two = (n) => String(n).padStart(2, '0');

// Gio.format_size semantics: units of 1000 (kB, MB, GB, not KiB), one decimal
// above 1000 bytes. The one difference: a size that rounds up to "1000.0 kB"
// moves to the next unit ("1.0 MB"). '' when the size is not known.
export function formatSize(bytes) {
  if (!Number.isFinite(bytes)) return '';
  const size = Math.max(0, Math.floor(bytes));
  if (size < 1000) return size === 1 ? '1 byte' : `${size} bytes`;
  let value = size / 1000;
  let unit = 0;
  while (unit < UNITS.length - 1 && Number(oneDecimal(value)) >= 1000) {
    value /= 1000;
    unit++;
  }
  return `${oneDecimal(value)} ${UNITS[unit]}`;
}

// printf("%.1f"), which GLib uses: the exact binary value is rounded, so 1.05
// (really 1.0500000000000000444) gives 1.1. toFixed does the same except on a
// true tie, which in binary only x.25 and x.75 are: toFixed rounds those up,
// printf to the even tenth (1.25 -> 1.2, 1.75 -> 1.8).
function oneDecimal(value) {
  const fraction = value % 1;
  if (fraction === 0.25 || fraction === 0.75) {
    const tenths = Math.floor(value * 10);
    return ((tenths % 2 === 0 ? tenths : tenths + 1) / 10).toFixed(1);
  }
  return value.toFixed(1);
}

// "Today 19:41", "Yesterday 08:00", else "Oct 29, 2026 19:41": calendar days
// in local time, a 24-hour clock. `seconds` is a Unix time, `now` a Date.
// '' when the time is not known (0 stands for "never set" in the stack items).
export function whenLabel(seconds, now) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const date = new Date(seconds * 1000);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  // rounded: a day is 23 or 25 hours across a daylight saving change
  const ago = Math.round((today - day) / DAY_MS);
  const clock = `${two(date.getHours())}:${two(date.getMinutes())}`;
  if (ago === 0) return `Today ${clock}`;
  if (ago === 1) return `Yesterday ${clock}`;
  return `${MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()} ${clock}`;
}

const isApp = (item) => typeof item.activate === 'function' || item.type === 'application/x-desktop';
const isFolder = (item) => (item.type ?? '').includes('directory');

function sizeOf(item) {
  const size = item.size ?? item.fileInfo?.get_size?.();
  return Number.isFinite(size) && size >= 0 ? size : null;
}

function describeOne(item, now) {
  const name = item.name ?? '';
  if (isApp(item)) return name;
  if (isFolder(item)) {
    const count = item.childCount;
    if (!Number.isFinite(count)) return [name, 'Folder'].filter(Boolean).join(SEPARATOR);
    return [name, 'Folder', `${count} ${count === 1 ? 'item' : 'items'}`].filter(Boolean).join(SEPARATOR);
  }
  const size = sizeOf(item);
  return [name, size === null ? '' : formatSize(size), whenLabel(item.date?.tv_sec, now)].filter(Boolean).join(SEPARATOR);
}

// The one-line caption of a selection: the full name, size and day of a single
// file ("Screenshot From 2026-10-30 19-41-08.png - 1.2 MB - Today 19:41"), the
// name and item count of a folder, the name alone of a recent app; for several
// items their number and the total size of the files among them
// ("3 items selected - 4.1 MB"). '' for no items. `now` is a Date.
export function captionFor(items, now) {
  if (!items?.length) return '';
  if (items.length === 1) return describeOne(items[0], now);
  let total = 0;
  let known = false;
  for (const item of items) {
    if (isApp(item) || isFolder(item)) continue;
    const size = sizeOf(item);
    if (size === null) continue;
    total += size;
    known = true;
  }
  const head = `${items.length} items selected`;
  return known ? `${head}${SEPARATOR}${formatSize(total)}` : head;
}

// `name` cut to `max` characters (code points) by dropping the middle:
// "Screenshot From 2026-10-30 19-41-08 and... of it.png". The start is kept and
// so is the end with the extension; the cut is marked with three dots and the
// result has exactly `max` characters. A name of at most `max` is unchanged;
// with `max` of 3 or less there is no room for a middle and the tail is cut.
export function middleCut(name, max = FAN_LABEL_MAX) {
  const chars = Array.from(name ?? '');
  if (chars.length <= max) return chars.join('');
  if (max <= ELLIPSIS.length) return chars.slice(0, Math.max(0, max)).join('');
  const budget = max - ELLIPSIS.length;
  const { ext } = splitName(name);
  // the end never takes more than half of what is left
  const tail = Math.min(ext.length + TAIL_STEM_CHARS, Math.floor(budget / 2));
  const head = budget - tail;
  return chars.slice(0, head).join('') + ELLIPSIS + chars.slice(chars.length - tail).join('');
}
