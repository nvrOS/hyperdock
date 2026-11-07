// gjs -m tests/stack_rubber_band_check.js - the rubber band of the Grid (pure
// logic, no GNOME Shell): the rectangle a drag makes, the cells it touches
// (against the real layout of stackLayout.js) and the selection it gives.
// Exits 1 on failure.
import { createChecker } from './harness.js';
import { layoutGrid, PANEL } from '../stackLayout.js';
import { AUTOSCROLL, autoScrollStep, bandSelection, cellsTouched, dragStarted, rectFromPoints } from '../stackRubberBand.js';

const { check, finish } = createChecker();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const batch = (n, key = 'all', title = null) => ({
  key,
  title,
  items: Array.from({ length: n }, (_, i) => ({ name: `f${i}` })),
});
const C = PANEL.GRID_CELL;
const R = PANEL.GRID_ROW;

// ---- rectFromPoints ---------------------------------------------------------------
{
  check(same(rectFromPoints({ x: 10, y: 20 }, { x: 40, y: 80 }), { x: 10, y: 20, w: 30, h: 60 }), 'a drag down and right');
  check(same(rectFromPoints({ x: 40, y: 80 }, { x: 10, y: 20 }), { x: 10, y: 20, w: 30, h: 60 }), 'a drag up and left is the same rectangle');
  check(same(rectFromPoints({ x: 40, y: 20 }, { x: 10, y: 80 }), { x: 10, y: 20, w: 30, h: 60 }), 'a drag down and left');
  check(same(rectFromPoints({ x: 5, y: 5 }, { x: 5, y: 5 }), { x: 5, y: 5, w: 0, h: 0 }), 'no motion is an empty rectangle');
}

// ---- dragStarted ------------------------------------------------------------------
{
  check(!dragStarted({ x: 0, y: 0 }, { x: 0, y: 0 }, 8), 'no motion is no drag');
  check(!dragStarted({ x: 0, y: 0 }, { x: 5, y: 5 }, 8), 'under the threshold is a click');
  check(dragStarted({ x: 0, y: 0 }, { x: 8, y: 0 }, 8), 'the threshold itself starts the drag');
  check(dragStarted({ x: 0, y: 0 }, { x: 0, y: -9 }, 8), 'motion in any direction counts');
  check(dragStarted({ x: 0, y: 0 }, { x: 6, y: 6 }, 8), 'the distance is euclidean (8.48)');
  check(!dragStarted({ x: 10, y: 10 }, { x: 10, y: 10 }), 'the default threshold is not zero');
}

// ---- cellsTouched: one batch of 12 in 5 columns (rows of 5, 5, 2) -------------------
{
  const layout = layoutGrid([batch(12)], 5);
  const touched = (rect) => cellsTouched(layout.cells, rect);
  check(same(touched({ x: C * 1 + 10, y: 10, w: 20, h: 20 }), [1]), 'a rectangle inside one cell touches it');
  check(same(touched({ x: 0, y: 0, w: 5 * C, h: R }), [0, 1, 2, 3, 4]), 'a whole row');
  check(same(touched({ x: C - 1, y: 0, w: 2, h: 2 }), [0, 1]), 'two pixels across a column edge touch both columns');
  check(same(touched({ x: C, y: 0, w: 5, h: 5 }), [1]), 'a rectangle that starts exactly at an edge does not touch the cell before it');
  check(same(touched({ x: C - 5, y: 0, w: 5, h: 5 }), [0]), 'one that ends exactly at an edge does not touch the cell after it');
  check(same(touched({ x: 0, y: R - 1, w: 2, h: 2 }), [0, 5]), 'two pixels across a row edge touch both rows');
  check(same(touched({ x: C * 4 - 1, y: R * 2 - 1, w: C + 2, h: 2 }), [8, 9]), 'across a row edge and past the last column only existing cells are touched');
  check(same(touched({ x: 0, y: 0, w: 5 * C, h: 3 * R }), Array.from({ length: 12 }, (_, i) => i)), 'the whole grid touches every cell');
  check(same(touched({ x: 2 * C, y: 2 * R + 10, w: 3 * C, h: 20 }), []), 'the empty part of the last row touches nothing');
  check(same(touched({ x: 0, y: 2 * R + 10, w: 3 * C, h: 20 }), [10, 11]), 'only the cells that exist in the last row');
  check(same(touched({ x: -50, y: -50, w: 20, h: 20 }), []), 'a rectangle outside the content touches nothing');
  check(same(touched({ x: 10, y: 10, w: 0, h: 0 }), []), 'an empty rectangle touches nothing');
  check(same(touched({ x: 0, y: 0, w: 5 * C, h: 10000 }), Array.from({ length: 12 }, (_, i) => i)), 'a rectangle far past the bottom is fine');
  check(same(touched({ x: C * 5 + 40, y: 0, w: 30, h: 30 }), []), 'right of the last column touches nothing');
}

// ---- cellsTouched across batches with headers --------------------------------------
{
  const layout = layoutGrid([batch(7, 'today', 'Today'), batch(3, 'older', 'Earlier')], 5);
  const touched = (rect) => cellsTouched(layout.cells, rect);
  const header = layout.headers[0];
  check(same(touched({ x: 0, y: header.y, w: 5 * C, h: header.h - 2 }), []), 'a header strip touches no cell');
  const second = layout.cells[7];
  check(second.y > layout.cells[6].y, 'the second batch starts a new row');
  check(
    same(touched({ x: 0, y: layout.cells[5].y + R - 1, w: C + 10, h: 2 }), [5, 6]),
    'a rectangle that ends in the second header touches only the cells of the row above it'
  );
  check(same(touched({ x: 0, y: second.y + 1, w: 2 * C, h: 5 }), [7, 8]), 'numbers count across batches');
  const secondHeader = layout.headers[1];
  check(same(touched({ x: 0, y: secondHeader.y, w: 5 * C, h: secondHeader.h }), []), 'the second header strip touches no cell');
  check(
    same(touched({ x: 0, y: layout.cells[5].y, w: 2 * C, h: second.y + R - layout.cells[5].y }), [5, 6, 7, 8]),
    'a rectangle over two batches takes both, in reading order'
  );
}

// ---- a big grid: the answer is exact -------------------------------------
{
  const layout = layoutGrid([batch(1000)], 5);
  const touched = cellsTouched(layout.cells, { x: C + 10, y: 100 * R + 10, w: C * 2, h: R * 3 });
  const expected = layout.cells
    .filter((c) => c.x < C + 10 + C * 2 && c.x + c.w > C + 10 && c.y < 100 * R + 10 + R * 3 && c.y + c.h > 100 * R + 10)
    .map((c) => c.number);
  check(same(touched, expected) && expected.length === 12, `1000 cells: a 3 by 4 block is found (${expected.length})`);
  check(
    same(cellsTouched(layout.cells, { x: 0, y: R - 0.5, w: 5 * C, h: 20 }), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]),
    'a band that starts in the last pixel of a row at a fractional y touches that row too'
  );
}

// ---- bandSelection ------------------------------------------------------------------
{
  const base = { focus: 3, anchor: 3, selected: [3] };
  const plain = bandSelection(base, [1, 2, 6], { ctrl: false });
  check(same(plain.selected, [1, 2, 6]), 'without Ctrl the band replaces the selection');
  check(plain.anchor === 1 && plain.focus === 6, 'the anchor is the first touched cell, the focus the last');
  check(same(base, { focus: 3, anchor: 3, selected: [3] }), 'the base selection is not changed');
  const added = bandSelection(base, [1, 2, 6], { ctrl: true });
  check(same(added.selected, [1, 2, 3, 6]), 'with Ctrl the band adds to the selection, sorted');
  check(added.anchor === 1 && added.focus === 6, 'with Ctrl the focus is still the last touched cell');
  const again = bandSelection(base, [3], { ctrl: true });
  check(same(again.selected, [3]), 'adding a cell that is selected already keeps one copy');
  const empty = bandSelection(base, [], { ctrl: false });
  check(same(empty.selected, []) && empty.focus === 3, 'a band over nothing clears the selection and keeps the focus');
  const emptyCtrl = bandSelection(base, [], { ctrl: true });
  check(same(emptyCtrl, base), 'a Ctrl band over nothing keeps the selection');
  const sparse = bandSelection({ focus: -1, anchor: -1, selected: [] }, [4], { ctrl: false });
  check(same(sparse, { focus: 4, anchor: 4, selected: [4] }), 'one touched cell is focus, anchor and selection');
}

// ---- autoScrollStep: the band at the edge of the view scrolls it -------------------
{
  const { ZONE, MAX_STEP } = AUTOSCROLL;
  check(autoScrollStep(200, 100, 300) === 0, 'a pointer well inside the view does not scroll it');
  check(autoScrollStep(100 + ZONE, 100, 300) === 0, 'the inner edge of the zone does not scroll yet');
  check(autoScrollStep(100, 100, 300) === -MAX_STEP, 'at the top edge the view scrolls up at full speed');
  check(autoScrollStep(400, 100, 300) === MAX_STEP, 'at the bottom edge it scrolls down at full speed');
  check(autoScrollStep(-500, 100, 300) === -MAX_STEP, 'a pointer far above is clamped to full speed');
  check(autoScrollStep(900, 100, 300) === MAX_STEP, 'a pointer far below is clamped to full speed');
  const slow = autoScrollStep(100 + ZONE - 1, 100, 300);
  check(slow === -1, `just inside the zone it scrolls one pixel (${slow})`);
  check(autoScrollStep(100 + ZONE / 4, 100, 300) < autoScrollStep(100 + ZONE / 2, 100, 300), 'the nearer the top edge the faster it scrolls up');
  check(autoScrollStep(400 - ZONE / 4, 100, 300) > autoScrollStep(400 - ZONE / 2, 100, 300), 'the nearer the bottom edge the faster it scrolls down');
  check(Number.isInteger(autoScrollStep(100 + 7, 100, 300)), 'a step is whole pixels');
  check(autoScrollStep(119, 100, 38) === 0, 'in a view shorter than two zones the middle does not scroll');
  check(autoScrollStep(110, 100, 38) < 0 && autoScrollStep(130, 100, 38) > 0, 'a short view splits into an upper half that scrolls up and a lower half that scrolls down');
}

finish();
