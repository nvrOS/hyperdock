'use strict';

// stackHit.js - which cell of an open dropdown a point is on (the hit test the
// pointer features share: dropping into a sub-folder cell, the rubber band's
// "did the press start on a cell").
//
// Pure (no `gi://` imports; tests/stack_hit_check.js runs it under plain
// `gjs -m`): it works on the rectangles stackLayout.js placed, in layout px
// (the canvas of StackContent, scroll included), and finds the cell with the
// same binary search the content uses to realise cells, so a folder of a
// thousand files costs the same as one of ten.

import { visibleSlice } from './stackLayout.js';
import { isFolder } from './stackNav.js';

// The cell whose rectangle holds (x, y), or null for the background (a batch
// header, the unused end of a row, the margins). A rectangle owns its left and
// top edge, so two neighbours never both claim a point.
export function cellAt(cells, x, y) {
  if (x < 0 || y < 0) return null;
  const [first, last] = visibleSlice(cells, y, 1);
  for (let i = first; i < last; i++) {
    const cell = cells[i];
    if (cell.y <= y && y < cell.y + cell.h && cell.x <= x && x < cell.x + cell.w) return cell;
  }
  return null;
}

// The sub-folder under (x, y): `{ number, item }` when that cell shows a
// folder, else null. `items` is the level's items in reading order, indexed by
// cell number.
export function folderAt(cells, items, x, y) {
  const cell = cellAt(cells, x, y);
  const item = cell ? items[cell.number] : undefined;
  return item && isFolder(item) ? { number: cell.number, item } : null;
}
