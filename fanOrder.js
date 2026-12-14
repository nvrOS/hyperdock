'use strict';

// The order of the entries of a stack's fan, nearest the dock first. Pure
// (no gi:// imports). macOS puts the first file of the sort (the newest for a
// date sort) right next to the Dock and "More..." at the far end.
//
// The order does not depend on the dock edge: slideIn mirrors the geometry
// (up from a bottom dock, down from a top dock, sideways from a side dock)
// and walks the entries from the dock outwards, whichever way that points.

// `files`: the stack's entries as numbered by stackModel.sortStackItems
// (`index` 0 is the first of the sort), in any order. `more`: the "More..."
// entry, or null when the fan shows every file. A new array; the entries are
// the callers' own objects.
export function fanOrder(files, more) {
  const ordered = [...files].sort((a, b) => a.index - b.index);
  return more ? [...ordered, more] : ordered;
}
