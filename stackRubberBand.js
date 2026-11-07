'use strict';

// stackRubberBand.js - the rubber band of the Grid
// (docs/STACKS.md, "Rubber band in the Grid"): a drag on the empty background
// selects the cells the rectangle touches, Ctrl adds them to what is selected.
//
// Pure (no `gi://` imports; tests/stack_rubber_band_check.js runs it under plain
// `gjs -m`): it turns two points into a rectangle, finds the cells that
// rectangle touches among the rectangles stackLayout.js placed, and says what
// the selection becomes. Everything is in layout px (the canvas of
// StackContent, scroll included), so the glue converts the pointer once and
// the result does not depend on the theme scale. Finding the cells is a binary
// search on the rows (`visibleSlice`), so a band over a folder of a thousand
// files costs the same as over ten.

import { visibleSlice } from './stackLayout.js';

// the distance (layout px, so it scales with the theme) the pointer must
// travel before a press on the background becomes a band instead of a click
export const BAND_THRESHOLD = 8;

// The rectangle between the press point and the pointer, whichever way it was
// dragged.
export function rectFromPoints(a, b) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

// Whether the pointer has left the press point far enough to start a band.
export function dragStarted(from, to, threshold = BAND_THRESHOLD) {
  return Math.hypot(to.x - from.x, to.y - from.y) >= threshold;
}

// How a band at the edge of the view scrolls it: within ZONE px of the top or
// bottom the view moves up to MAX_STEP px per tick, faster the nearer the
// pointer is to (or beyond) the edge.
export const AUTOSCROLL = { ZONE: 28, MAX_STEP: 24 };

// The scroll step (px, negative = up) for a pointer at `y` over a view that
// starts at `top` and is `height` tall; 0 away from the edges. A view too short
// for two zones gives each edge half of it.
export function autoScrollStep(y, top, height) {
  const zone = Math.min(AUTOSCROLL.ZONE, height / 2);
  const above = top + zone - y;
  const below = y - (top + height - zone);
  if (above > 0) return -Math.min(AUTOSCROLL.MAX_STEP, Math.ceil((AUTOSCROLL.MAX_STEP * above) / zone));
  if (below > 0) return Math.min(AUTOSCROLL.MAX_STEP, Math.ceil((AUTOSCROLL.MAX_STEP * below) / zone));
  return 0;
}

// The numbers of the cells `rect` overlaps, in reading order. Cells that only
// share an edge with the rectangle are not touched; an empty rectangle touches
// nothing. `cells` is `layout.cells` (ascending in y).
export function cellsTouched(cells, rect) {
  if (!(rect.w > 0 && rect.h > 0)) return [];
  const [first, last] = visibleSlice(cells, rect.y, rect.h);
  const touched = [];
  for (let i = first; i < last; i++) {
    const cell = cells[i];
    if (cell.x < rect.x + rect.w && cell.x + cell.w > rect.x) touched.push(cell.number);
  }
  return touched;
}

// The selection while a band covers `touched` (the panel's { focus, anchor, selected } shape).
// `base` is the selection as it was when the press started, not the one the
// last motion produced, so shrinking the band gives cells back. The first
// touched cell in reading order is the anchor and the last the focus, whichever
// way the band was dragged. A band over nothing clears the
// selection (the focus stays so the keyboard has a place to start), unless
// Ctrl is held: then it changes nothing.
export function bandSelection(base, touched, { ctrl }) {
  if (touched.length === 0) {
    return ctrl ? base : { focus: base.focus, anchor: base.anchor, selected: [] };
  }
  const selected = ctrl ? [...new Set([...base.selected, ...touched])].sort((a, b) => a - b) : [...touched];
  return { focus: touched[touched.length - 1], anchor: touched[0], selected };
}
