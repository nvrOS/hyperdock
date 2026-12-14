'use strict';

// The `dock-links` setting as pure logic (no gi:// imports, so
// tests/dock_link_entries_check.js runs under plain gjs): which entries the
// dock renders, what their label and badge are, and every edit (insert at a
// position, dedupe, edit, remove).
//
// The setting is JSON the user may have edited by hand, so nothing here ever
// rewrites what it does not understand: entries the dock skips (wrong kind,
// bad url, relative path, garbage) stay in the array exactly where they were,
// and a setting that is no array is returned untouched.
//
// Entry shapes:
//   { kind: 'url',  url, title? }   http(s) page, url as webLinks.normalizeUrl
//   { kind: 'file', path, title? }  absolute local path
// `index` of an insert counts RENDERED entries (the position among the links
// the user sees), not raw array slots.

import { cleanTitle, hostOf, linkKey, normalizeUrl, urlTitle } from './webLinks.js';

// '/a/./b//c/d/' -> '/a/b/c/d'; null for anything but an absolute path
// without NUL bytes. '..' stays as written: resolving it as text would open
// another file when a folder on the way is a symlink.
function normalizePath(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('\0')) {
    return null;
  }
  const parts = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    parts.push(part);
  }
  return `/${parts.join('/')}`;
}

const keyOfUrl = (url) => `url:${linkKey(url)}`;
const keyOfPath = (path) => `file:${path}`;

function describe(raw, at) {
  if (raw === null || typeof raw !== 'object') return null;
  const title = cleanTitle(raw.title);
  if (raw.kind === 'url') {
    const url = normalizeUrl(raw.url);
    return url === null ? null : { at, kind: 'url', url, title, key: keyOfUrl(url) };
  }
  if (raw.kind === 'file') {
    const path = normalizePath(raw.path);
    return path === null ? null : { at, kind: 'file', path, title, key: keyOfPath(path) };
  }
  return null;
}

// The entries the dock renders, in setting order; `at` is the slot in `raw`.
// A page or file listed twice renders once, at its first slot.
export function linkEntries(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const entries = [];
  raw.forEach((item, at) => {
    const entry = describe(item, at);
    if (entry === null || seen.has(entry.key)) return;
    seen.add(entry.key);
    entries.push(entry);
  });
  return entries;
}

// The label of a rendered entry. `fetchedTitle` (opt-in page title) only
// fills in when the user gave none.
export function labelOf(entry, fetchedTitle = '') {
  const title = entry.title !== '' ? entry.title : cleanTitle(fetchedTitle);
  if (entry.kind === 'url') return urlTitle({ url: entry.url, title });
  if (title !== '') return title;
  return cleanTitle(entry.path.slice(entry.path.lastIndexOf('/') + 1)) || entry.path;
}

// FNV-1a: a stable, well spread hash of a host name
function hostHash(text) {
  let hash = 0x811c9dc5;
  for (const char of text) {
    hash = Math.imul(hash ^ char.codePointAt(0), 0x01000193) >>> 0;
  }
  return hash;
}

function hslToHex(h, s, l) {
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const channel = (n) => {
    const v = l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return Math.round(v * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

// The badge on a link's browser icon: the first letter of the host (without
// www.) on a colour derived from the host, so a site always looks the same
// and no network is needed.
export function hostBadge(url) {
  const host = hostOf(url);
  const first = Array.from(host)[0] ?? '';
  // 'ß' upper-cases to 'SS': the badge holds one character
  const upper = Array.from(first.toUpperCase())[0] ?? '';
  const letter = /^[\p{L}\p{N}]$/u.test(first) ? upper : '?';
  return {
    letter,
    background: hslToHex(hostHash(host.toLowerCase()) % 360, 0.55, 0.4),
    foreground: '#ffffff',
  };
}

// The slot of `raw` where an entry shown at rendered position `index` goes:
// right after the rendered entry before it, so skipped entries stay put.
function slotFor(raw, entries, index) {
  if (entries.length === 0 || !Number.isFinite(index)) return raw.length;
  const at = Math.trunc(index);
  if (at <= 0) return entries[0].at;
  if (at >= entries.length) return entries[entries.length - 1].at + 1;
  return entries[at - 1].at + 1;
}

const refused = (raw) => ({ raw, added: false, key: null });

function insertEntry(raw, entry, title, index) {
  if (!Array.isArray(raw)) return refused(raw);
  const entries = linkEntries(raw);
  const existing = entries.find((e) => e.key === entry.key);
  if (existing) {
    // a page seen again keeps its place and only learns the title it lacked
    if (existing.title !== '' || title === '') {
      return { raw, added: false, key: existing.key };
    }
    const next = raw.slice();
    next[existing.at] = { ...raw[existing.at], title };
    return { raw: next, added: false, key: existing.key };
  }
  const next = raw.slice();
  next.splice(slotFor(raw, entries, index), 0, entry.stored);
  return { raw: next, added: true, key: entry.key };
}

// Inserts a web link { url, title? } at rendered position `index`.
// -> { raw, added, key }: `key` addresses the entry (new or already there),
// null when the link was refused.
export function insertUrl(raw, link, index) {
  const url = normalizeUrl(link?.url);
  if (url === null) return refused(raw);
  const title = cleanTitle(link.title);
  const stored = title === '' ? { kind: 'url', url } : { kind: 'url', url, title };
  return insertEntry(raw, { key: keyOfUrl(url), stored }, title, index);
}

// Inserts an absolute local file path at rendered position `index`; same
// result shape as insertUrl.
export function insertFile(raw, path, index) {
  const normal = normalizePath(path);
  if (normal === null) return refused(raw);
  return insertEntry(
    raw,
    { key: keyOfPath(normal), stored: { kind: 'file', path: normal } },
    '',
    index
  );
}

// `raw` without the slots that render under `key`, except slot `keep`.
function dropKey(raw, key, keep) {
  return raw.filter((item, at) => at === keep || describe(item, at)?.key !== key);
}

// Removes every entry the dock renders under `key` (spellings of one page
// included, or one would take the place of the removed one). Same array back
// when nothing matches.
export function removeEntry(raw, key) {
  if (!Array.isArray(raw)) return raw;
  const next = dropKey(raw, key, -1);
  return next.length === raw.length ? raw : next;
}

// Replaces the url and title of a rendered url entry. -> { raw, key, error }
// with error null, 'missing' (no such url entry), 'invalid-url' or
// 'duplicate' (another entry already shows that page). Fields the editor does
// not know stay on the entry.
export function editUrlEntry(raw, key, { url, title }) {
  const entries = linkEntries(raw);
  const entry = entries.find((e) => e.key === key && e.kind === 'url');
  if (!entry) return { raw, key, error: 'missing' };
  const nextUrl = normalizeUrl(url);
  if (nextUrl === null) return { raw, key, error: 'invalid-url' };
  const nextKey = keyOfUrl(nextUrl);
  if (entries.some((e) => e.key === nextKey && e.at !== entry.at)) {
    return { raw, key, error: 'duplicate' };
  }
  const nextTitle = cleanTitle(title);
  if (nextUrl === entry.url && nextTitle === entry.title) {
    return { raw, key, error: null };
  }
  const edited = { ...raw[entry.at], url: nextUrl };
  if (nextTitle === '') delete edited.title;
  else edited.title = nextTitle;
  const next = raw.slice();
  next[entry.at] = edited;
  // other spellings of the page being replaced would show up in its place
  const kept = nextKey === key ? next : dropKey(next, key, entry.at);
  return { raw: kept, key: nextKey, error: null };
}
