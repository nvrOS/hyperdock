// gjs -m tests/app_library_layout_check.js - the launcher screen's layout (pure
// logic, no GNOME Shell): three columns, masonry placement, tiles per row,
// degrading on narrow screens, keyboard navigation. Exits 1 on failure.
import { assert, createSuite } from './mini_test.js';
import {
  MAX_COLUMNS,
  clearOfDocks,
  columnsFor,
  firstTile,
  jumpGroup,
  layoutScreen,
  metrics,
  moveSelection,
  scrollToReveal,
  tileRect,
} from '../appLibraryLayout.js';

const { test, run } = createSuite();

const groups = (...counts) => counts.map((count, i) => ({ key: `g${i}`, count }));
const REALISTIC = groups(12, 12, 9, 14, 7, 6, 11, 5, 8, 3, 9, 4);
const WIDE = { width: 1600, columns: 3, iconSize: 64, scale: 1 };

const overlap = (a, b) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test('three columns on a 1600 px screen, blocks inside it', () => {
  const layout = layoutScreen(REALISTIC, WIDE);
  assert.equal(layout.columns, 3);
  assert.equal(new Set(layout.blocks.map((b) => b.column)).size, 3);
  for (const b of layout.blocks) {
    assert.ok(b.x >= 0 && b.x + b.w <= 1600, `block ${b.key} inside the screen`);
    assert.equal(b.w, layout.columnWidth);
  }
  assert.ok(layout.perRow >= 3, `tiles per row ${layout.perRow}`);
});

test('every group becomes one block, in order; empty groups are skipped', () => {
  const layout = layoutScreen(groups(5, 0, 7), WIDE);
  assert.deepEqual(layout.blocks.map((b) => b.key), ['g0', 'g2']);
  assert.deepEqual(layout.blocks.map((b) => b.tiles.length), [5, 7]);
  assert.equal(layoutScreen([], WIDE).blocks.length, 0);
  assert.equal(layoutScreen([], WIDE).contentHeight, 0);
});

test('masonry: the first three blocks start side by side, then the shortest column', () => {
  const layout = layoutScreen(REALISTIC, WIDE);
  assert.deepEqual(layout.blocks.slice(0, 3).map((b) => [b.column, b.y]), [[0, 0], [1, 0], [2, 0]]);
  const bottoms = [0, 0, 0];
  for (const b of layout.blocks) {
    assert.equal(b.y, bottoms[b.column] === 0 ? 0 : bottoms[b.column], `${b.key} stacks under its column`);
    const shortest = Math.min(...bottoms);
    assert.equal(bottoms[b.column], shortest, `${b.key} went to a shortest column`);
    bottoms[b.column] += b.h + layout.metrics.blockGap;
  }
});

test('masonry beats row-major: columns end within one tall block of each other', () => {
  const layout = layoutScreen(REALISTIC, WIDE);
  const ends = [0, 1, 2].map((c) =>
    Math.max(...layout.blocks.filter((b) => b.column === c).map((b) => b.y + b.h))
  );
  const tallest = Math.max(...layout.blocks.map((b) => b.h));
  assert.ok(Math.max(...ends) - Math.min(...ends) <= tallest, `ends ${ends}, tallest ${tallest}`);
  assert.equal(layout.contentHeight, Math.max(...ends));
});

test('no two blocks overlap, no two tiles overlap, tiles stay inside their block', () => {
  for (const width of [1000, 1280, 1600, 2560]) {
    const layout = layoutScreen(REALISTIC, { ...WIDE, width, columns: 0 });
    const { metrics: m } = layout;
    layout.blocks.forEach((a, i) => {
      layout.blocks.slice(i + 1).forEach((b) => assert.ok(!overlap(a, b), `${a.key}/${b.key} at ${width}`));
      const rects = a.tiles.map((_, t) => tileRect(layout, a.index, t));
      rects.forEach((r, t) => {
        assert.ok(r.x >= a.x + m.blockPad - 1 && r.x + r.w <= a.x + a.w - m.blockPad + 1, `tile ${t} of ${a.key} inside at ${width}`);
        assert.ok(r.y + r.h <= a.y + a.h - m.blockPad + 1, `tile ${t} of ${a.key} above the bottom at ${width}`);
        rects.slice(t + 1).forEach((o) => assert.ok(!overlap(r, o), `tiles of ${a.key} at ${width}`));
      });
    });
  }
});

test('rows hold as many tiles as the column fits; the last row may be short', () => {
  const layout = layoutScreen(groups(10), WIDE);
  const [block] = layout.blocks;
  assert.equal(block.rows, Math.ceil(10 / layout.perRow));
  assert.equal(Math.max(...block.tiles.map((t) => t.col)) + 1, layout.perRow);
  assert.equal(block.tiles.at(-1).row, block.rows - 1);
  // the same grid in every block: column 0 of every block starts at the same offset
  const other = layoutScreen(groups(10, 3), WIDE);
  assert.equal(other.blocks[0].tiles[0].x, other.blocks[1].tiles[0].x);
});

test('degrades to two columns, then one, on narrow screens', () => {
  const m = metrics(64, 1);
  assert.equal(columnsFor(1600, 3, m), 3);
  assert.equal(columnsFor(1000, 3, m), 2);
  assert.equal(columnsFor(600, 3, m), 1);
  assert.equal(columnsFor(300, 3, m), 1);
  const small = layoutScreen(REALISTIC, { ...WIDE, width: 1000 });
  assert.equal(small.columns, 2);
  assert.ok(small.perRow >= 3);
  const tiny = layoutScreen(REALISTIC, { ...WIDE, width: 480 });
  assert.equal(tiny.columns, 1);
  assert.equal(new Set(tiny.blocks.map((b) => b.column)).size, 1);
  assert.ok(tiny.perRow >= 1);
  for (const b of tiny.blocks) assert.ok(b.x + b.w <= 480);
});

test('a smaller icon fits three columns on a narrower screen', () => {
  assert.equal(layoutScreen(REALISTIC, { ...WIDE, width: 1000, iconSize: 64 }).columns, 2);
  assert.equal(layoutScreen(REALISTIC, { ...WIDE, width: 1000, iconSize: 40 }).columns, 3);
  // big icons need wider columns: 1600 px hold two of them
  assert.equal(layoutScreen(REALISTIC, { ...WIDE, width: 1600, iconSize: 128 }).columns, 2);
});

test('auto picks as many columns as fit, up to four; a fixed number is only a wish', () => {
  const m = metrics(64, 1);
  assert.equal(columnsFor(1600, 0, m), 4);
  assert.equal(columnsFor(1600, 2, m), 2);
  assert.equal(columnsFor(1600, 9, m), MAX_COLUMNS);
  assert.equal(columnsFor(3840, 0, m), 4, 'ultrawide stays at the cap');
  assert.equal(columnsFor(1600, NaN, m), 4);
  assert.equal(columnsFor(1600, -3, m), 4);
  assert.equal(columnsFor(500, 4, m), 1);
});

test('HiDPI: scale 2 doubles every measure and gives the same columns on a doubled width', () => {
  const one = layoutScreen(REALISTIC, { ...WIDE, width: 1600, scale: 1 });
  const two = layoutScreen(REALISTIC, { ...WIDE, width: 3200, scale: 2 });
  assert.equal(two.columns, one.columns);
  assert.equal(two.perRow, one.perRow);
  assert.equal(two.metrics.tileWidth, 2 * one.metrics.tileWidth);
  assert.equal(two.blocks.length, one.blocks.length);
  assert.ok(Math.abs(two.contentHeight - 2 * one.contentHeight) <= 2 * REALISTIC.length);
  assert.equal(metrics(64, 1.5).icon, 96);
});

test('very wide screens are capped and centred', () => {
  const layout = layoutScreen(REALISTIC, { ...WIDE, width: 3840, columns: 3 });
  assert.ok(layout.contentWidth <= layout.metrics.maxWidth - 2 * layout.metrics.margin);
  assert.equal(layout.left, Math.round((3840 - layout.contentWidth) / 2));
  const results = layoutScreen(groups(40), { ...WIDE, columns: 1, maxWidth: 1100 });
  assert.equal(results.columns, 1);
  assert.ok(results.contentWidth <= 1100);
  assert.ok(results.perRow > layoutScreen(groups(40), WIDE).perRow);
});

test('search results: one block in one column, wide, every tile placed', () => {
  const layout = layoutScreen(groups(23), { width: 1000, columns: 1, maxWidth: 1100, iconSize: 64 });
  assert.equal(layout.blocks.length, 1);
  assert.equal(layout.columns, 1);
  assert.equal(layout.blocks[0].tiles.length, 23);
  assert.ok(layout.perRow >= 6, `tiles per row ${layout.perRow}`);
  let at = firstTile(layout);
  for (let i = 0; i < 22; i++) {
    const next = moveSelection(layout, at, 'right');
    at = next.tile === at.tile ? moveSelection(layout, at, 'down') : next;
  }
  assert.ok(tileRect(layout, at.block, at.tile));
});

const nav = layoutScreen(groups(5, 5, 5, 8), WIDE);
const at = (block, tile) => ({ block, tile });

test('keys: right and left walk a row, then cross to the next block over', () => {
  assert.deepEqual(firstTile(nav), at(0, 0));
  assert.deepEqual(moveSelection(nav, at(0, 0), 'right'), at(0, 1));
  assert.deepEqual(moveSelection(nav, at(0, 1), 'left'), at(0, 0));
  // end of the first row of block 0 -> block 1 (the next column), same height
  const last = nav.perRow - 1;
  const crossed = moveSelection(nav, at(0, last), 'right');
  assert.equal(crossed.block, 1);
  assert.equal(nav.blocks[1].tiles[crossed.tile].row, 0);
  assert.equal(nav.blocks[1].tiles[crossed.tile].col, 0);
  assert.deepEqual(moveSelection(nav, crossed, 'left'), at(0, last));
});

test('keys: nothing past the edges', () => {
  assert.deepEqual(moveSelection(nav, at(0, 0), 'left'), at(0, 0));
  assert.deepEqual(moveSelection(nav, at(0, 0), 'up'), at(0, 0));
  // block 2 is in the rightmost column, the last block ends the first column
  assert.equal(nav.blocks[2].column, 2);
  const edge = nav.blocks[2].tiles.length - 1;
  assert.deepEqual(moveSelection(nav, at(2, edge), 'right'), at(2, edge));
  const lastBlock = nav.blocks.length - 1;
  const lastTile = nav.blocks[lastBlock].tiles.length - 1;
  assert.deepEqual(moveSelection(nav, at(lastBlock, lastTile), 'down'), at(lastBlock, lastTile));
});

test('keys: down and up stay in the screen column and go through the blocks', () => {
  const layout = layoutScreen(groups(3, 3, 3, 3, 3, 3), WIDE);
  // 3 columns, each with two blocks: g0 over g3, g1 over g4, g2 over g5
  assert.deepEqual(layout.blocks.map((b) => b.column), [0, 1, 2, 0, 1, 2]);
  assert.deepEqual(moveSelection(layout, at(0, 1), 'down'), at(3, 1));
  assert.deepEqual(moveSelection(layout, at(3, 1), 'up'), at(0, 1));
  assert.deepEqual(moveSelection(layout, at(1, 0), 'down'), at(4, 0));
  // a short last row: down from a tile whose column does not exist below lands on the nearest
  const rows = layoutScreen(groups(layoutScreen(groups(1), WIDE).perRow + 1), WIDE);
  const lastCol = rows.perRow - 1;
  const below = moveSelection(rows, at(0, lastCol), 'down');
  assert.deepEqual(below, at(0, rows.perRow));
});

test('keys: down from a column the short last row lacks goes to that row, not past it', () => {
  const layout = layoutScreen(groups(5, 30, 30, 8), WIDE);
  assert.equal(layout.perRow, 4);
  assert.deepEqual(moveSelection(layout, at(0, 3), 'down'), at(0, 4));
  assert.deepEqual(moveSelection(layout, at(0, 4), 'up'), at(0, 0));
  // below the short row the next block takes over, from the row's own tile
  const below = moveSelection(layout, at(0, 4), 'down');
  assert.equal(layout.blocks[below.block].column, layout.blocks[0].column);
  assert.ok(below.block !== 0, 'a block below');
});

test('keys: up and down visit every block of a column, never skip one', () => {
  const layout = layoutScreen(groups(4, 1, 4), { width: 600, columns: 1, iconSize: 64 });
  assert.equal(layout.columns, 1);
  assert.equal(layout.perRow, 4);
  assert.equal(moveSelection(layout, at(0, 3), 'down').block, 1);
  assert.equal(moveSelection(layout, at(1, 0), 'down').block, 2);
  assert.equal(moveSelection(layout, at(2, 3), 'up').block, 1);
  assert.equal(moveSelection(layout, at(1, 0), 'up').block, 0);
  // a tall block above: the edge row, not its first row
  const tall = layoutScreen(groups(9, 2), { width: 600, columns: 1, iconSize: 64 });
  const up = moveSelection(tall, at(1, 1), 'up');
  assert.equal(up.block, 0);
  assert.equal(tall.blocks[0].tiles[up.tile].row, tall.blocks[0].rows - 1);
});

test('keys: Tab and Shift+Tab jump between groups and wrap', () => {
  assert.deepEqual(jumpGroup(nav, at(0, 3), 1), at(1, 0));
  assert.deepEqual(jumpGroup(nav, at(3, 2), 1), at(0, 0));
  assert.deepEqual(jumpGroup(nav, at(0, 0), -1), at(3, 0));
  assert.deepEqual(jumpGroup(nav, null, 1), at(0, 0));
  assert.deepEqual(jumpGroup(nav, null, -1), at(0, 0));
  assert.equal(jumpGroup(layoutScreen([], WIDE), null, 1), null);
});

test('navigation works from any selection and ignores a missing one', () => {
  for (let b = 0; b < nav.blocks.length; b++) {
    for (let t = 0; t < nav.blocks[b].tiles.length; t++) {
      for (const dir of ['left', 'right', 'up', 'down']) {
        const to = moveSelection(nav, at(b, t), dir);
        assert.ok(tileRect(nav, to.block, to.tile), `${dir} from ${b}:${t}`);
      }
    }
  }
  assert.deepEqual(moveSelection(nav, at(99, 0), 'down'), at(0, 0));
  assert.equal(moveSelection(layoutScreen([], WIDE), at(0, 0), 'down'), null);
  assert.equal(tileRect(nav, 0, 99), null);
});

test('docks that float over the work area take their strip, on every side', () => {
  const area = { x: 0, y: 32, w: 1600, h: 968 };
  assert.deepEqual(clearOfDocks(area, []), area);
  const taking = (dock) => clearOfDocks(area, [dock]);
  assert.deepEqual(taking({ x: 500, y: 920, w: 600, h: 80, side: 'bottom' }), { x: 0, y: 32, w: 1600, h: 888 });
  assert.deepEqual(taking({ x: 0, y: 300, w: 80, h: 400, side: 'left' }), { x: 80, y: 32, w: 1520, h: 968 });
  assert.deepEqual(taking({ x: 1520, y: 300, w: 80, h: 400, side: 'right' }), { x: 0, y: 32, w: 1520, h: 968 });
  assert.deepEqual(taking({ x: 500, y: 32, w: 600, h: 70, side: 'top' }), { x: 0, y: 102, w: 1600, h: 898 });
});

test('the side decides, not the shape: full-height, full-width and compact docks', () => {
  const area = { x: 0, y: 32, w: 1600, h: 968 };
  const taking = (dock) => clearOfDocks(area, [dock]);
  assert.deepEqual(taking({ x: 0, y: 32, w: 80, h: 968, side: 'left' }), { x: 80, y: 32, w: 1520, h: 968 });
  assert.deepEqual(taking({ x: 1520, y: 32, w: 80, h: 968, side: 'right' }), { x: 0, y: 32, w: 1520, h: 968 });
  assert.deepEqual(taking({ x: 0, y: 920, w: 1600, h: 80, side: 'bottom' }), { x: 0, y: 32, w: 1600, h: 888 });
  // a compact dock, as wide as it is tall
  assert.deepEqual(taking({ x: 0, y: 476, w: 80, h: 80, side: 'left' }), { x: 80, y: 32, w: 1520, h: 968 });
  assert.deepEqual(taking({ x: 760, y: 920, w: 80, h: 80, side: 'bottom' }), { x: 0, y: 32, w: 1600, h: 888 });
});

test('a dock outside the area, or already out of the struts, changes nothing', () => {
  const area = { x: 0, y: 32, w: 1600, h: 888 };
  assert.deepEqual(clearOfDocks(area, [{ x: 500, y: 920, w: 600, h: 80, side: 'bottom' }]), area);
  assert.deepEqual(clearOfDocks(area, [{ x: 2000, y: 0, w: 50, h: 50, side: 'left' }]), area);
  const squeezed = clearOfDocks({ x: 0, y: 0, w: 10, h: 10 }, [{ x: 0, y: 0, w: 99, h: 99, side: 'left' }]);
  assert.ok(squeezed.w >= 0 && squeezed.h >= 0);
});

test('scrolling reveals a tile with the least movement and stays inside the content', () => {
  const rect = (y) => ({ y, h: 100 });
  assert.equal(scrollToReveal(0, 500, 2000, rect(100), 10), 0, 'already visible');
  assert.equal(scrollToReveal(0, 500, 2000, rect(700), 10), 310, 'below: its bottom at the edge');
  assert.equal(scrollToReveal(800, 500, 2000, rect(300), 10), 290, 'above: its top at the edge');
  assert.equal(scrollToReveal(0, 500, 2000, rect(1950), 10), 1500, 'never past the end');
  assert.equal(scrollToReveal(50, 500, 300, rect(0), 20), 0, 'content shorter than the page');
});

run();
