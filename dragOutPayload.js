'use strict';

// What a drag out of a stack dropdown offers (design section 5.4), as pure
// functions (no gi:// imports) so tests/drag_out_check.js runs them under plain
// gjs and the helper client (apps/drag-out.js) shares them with the tests.
// The dropdown decides which items are dragged (the dragged item alone, or the
// whole selection when it is part of it) and hands over their URIs; this module
// only says what those URIs allow and what the drag icon shows.
//
// Choices where the design is silent:
//   * A launcher (.desktop file) inside an applications directory is a system
//     or user app entry that dropping on a folder must never move or trash, and
//     a link has no file to move: either one makes the whole drag copy only.
//   * The drag icon is the first item's; the badge counts all of them.

const BADGE_MAX = 99;

// The local path of a file:/// URI, or null for any other URI.
export function pathOfFileUri(uri) {
  if (!uri.startsWith('file:///')) return null;
  try {
    return decodeURIComponent(uri.slice('file://'.length));
  } catch {
    return null;
  }
}

export function isAppEntry(uri, appDirs) {
  const path = pathOfFileUri(uri);
  return path !== null && path.endsWith('.desktop') && appDirs.some((dir) => path.startsWith(`${dir}/`));
}

// 'copy' or 'copy-move': which actions the drag offers a target. `appDirs` are
// the absolute `applications` directories of the XDG data dirs.
export function dragActions(uris, appDirs) {
  const copyOnly = uris.some((uri) => pathOfFileUri(uri) === null || isAppEntry(uri, appDirs));
  return copyOnly ? 'copy' : 'copy-move';
}

// The item whose picture is the drag icon, or null when nothing is dragged.
export function iconSourceUri(uris) {
  return uris.length > 0 ? uris[0] : null;
}

// The number on the drag icon's badge: none for one item, '99+' past 99.
export function badgeText(count) {
  if (count <= 1) return '';
  return count > BADGE_MAX ? `${BADGE_MAX}+` : String(count);
}
