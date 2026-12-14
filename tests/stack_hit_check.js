// gjs -m tests/stack_hit_check.js - which cell of a dropdown's Grid or List a
// point is on, and which sub-folder (pure logic, no GNOME Shell), against the
// real layouts of stackLayout.js. Exits 1 on failure.
import { createChecker } from './harness.js';
import { layoutGrid, layoutList, PANEL } from '../stackLayout.js';
import { cellAt, folderAt } from '../stackHit.js';

const { check, finish } = createChecker();

const C = PANEL.GRID_CELL;
const R = PANEL.GRID_ROW;
const batch = (items, key = 'all', title = null) => ({ key, title, items });
const files = (n) => Array.from({ length: n }, (_, i) => ({ name: `f${i}` }));

// ---- cellAt on a Grid of 12 in 5 columns (rows of 5, 5, 2) -------------------------
{
  const { cells } = layoutGrid([batch(files(12))], 5);
  check(cellAt(cells, 10, 10)?.number === 0, 'the top left corner area is cell 0');
  check(cellAt(cells, 2 * C + 40, R + 50)?.number === 7, 'a point in the middle of the second row, third column');
  check(cellAt(cells, 0, 0)?.number === 0, 'the first pixel belongs to cell 0');
  check(cellAt(cells, C, 0)?.number === 1, 'a column edge belongs to the cell on its right');
  check(cellAt(cells, C - 0.5, 0)?.number === 0, 'just left of the edge is the cell on the left');
  check(cellAt(cells, 10, R - 0.5)?.number === 0, 'the last pixel of a row, at a fractional y, is still its cell');
  check(cellAt(cells, 10, 2 * R - 0.25)?.number === 5, 'and so it is in the second row');
  check(cellAt(cells, 0, R)?.number === 5, 'a row edge belongs to the row below');
  check(cellAt(cells, 1 * C + 1, 2 * R + 1)?.number === 11, 'the last cell');
  check(cellAt(cells, 2 * C + 1, 2 * R + 1) === null, 'the empty end of the last row is background');
  check(cellAt(cells, 5 * C, 10) === null, 'right of the last column is background');
  check(cellAt(cells, 5 * C - 1, 10)?.number === 4, 'the last pixel of the last column is its cell');
  check(cellAt(cells, 10, 3 * R + 5) === null, 'below the last row is background');
  check(cellAt(cells, -1, 10) === null && cellAt(cells, 10, -1) === null, 'negative coordinates are background');
  check(cellAt([], 5, 5) === null, 'no cells at all is background');
}

// ---- cellAt across batches with headers --------------------------------------------
{
  const layout = layoutGrid([batch(files(7), 'today', 'Today'), batch(files(3), 'older', 'Earlier')], 5);
  const header = layout.headers[0];
  check(cellAt(layout.cells, 10, header.y + 5) === null, 'the first header strip is background');
  const second = layout.headers[1];
  check(cellAt(layout.cells, 10, second.y + 5) === null, 'the second header strip is background');
  check(cellAt(layout.cells, 10, second.y + second.h + 5)?.number === 7, 'the first cell of the second batch');
  check(cellAt(layout.cells, 3 * C + 5, second.y + second.h + 5) === null, 'the unused columns of a short batch are background');
}

// ---- cellAt on a List ----------------------------------------------------------------
{
  const { cells } = layoutList([batch(files(30))]);
  check(cellAt(cells, 100, PANEL.LIST_ROW * 7 + 3)?.number === 7, 'a point in the eighth row of the list');
  check(cellAt(cells, PANEL.LIST_WIDTH + 1, 3) === null, 'right of the list is background');
}

// ---- a big grid: exact and cheap ------------------------------------------------------
{
  const { cells } = layoutGrid([batch(files(2000))], 5);
  const wrong = [];
  for (let i = 0; i < 2000; i += 37) {
    const hit = cellAt(cells, cells[i].x + 5, cells[i].y + 5);
    if (hit?.number !== i) wrong.push(i);
  }
  check(wrong.length === 0, `every sampled cell of 2000 is found at its own point (${wrong.join(',')})`);
}

// ---- folderAt: the sub-folder under a point ---------------------------------------------
{
  const items = [
    { name: 'a.txt', path: '/r/a.txt', type: 'text/plain' },
    { name: 'Invoices', path: '/r/Invoices', type: 'inode/directory' },
    { name: 'b.png', path: '/r/b.png', type: 'image/png' },
    { name: 'Photos', path: '/r/Photos', type: 'inode/directory' },
  ];
  const { cells } = layoutGrid([batch(items)], 2);
  const at = (n) => folderAt(cells, items, cells[n].x + 4, cells[n].y + 4);
  check(at(1)?.item.path === '/r/Invoices' && at(1).number === 1, 'a cell of a folder gives the folder and its number');
  check(at(3)?.item.path === '/r/Photos', 'a second folder is found the same way');
  check(at(0) === null && at(2) === null, 'a file is not a folder');
  check(folderAt(cells, items, 5000, 5000) === null, 'background is not a folder');
  check(folderAt(cells, items.slice(0, 1), cells[1].x + 4, cells[1].y + 4) === null, 'a cell without an item is not a folder');
}

finish();
