'use strict';

// Where the launcher screen puts its group blocks and app tiles, as pure
// functions (no gi:// imports) so tests/app_library_layout_check.js runs them
// under plain gjs. launcherScreen.js only applies the numbers.
//
// The user asked for "3 столца верстка": three columns. The blocks (a heading
// and a grid of app tiles each) are placed one after the other in the order of
// the groups, each into the column that is shortest at that moment
// ("masonry"). The first three blocks, the ones that matter most (recently
// installed, most used, the first type), therefore always start side by side at
// the top, and the columns end at about the same height whatever the group
// sizes. A row-major flow would leave a tall block's neighbours with gaps below
// them. When the screen is too narrow for three columns of at least three tiles
// each, it degrades to two, then to one.
//
// Units: stage pixels. `scale` is the theme's scale factor; every measure below
// is the logical one times it, rounded, so the layout is sharp on HiDPI.

export const DEFAULT_COLUMNS = 3;
export const MAX_COLUMNS = 4;
export const MIN_TILES_PER_ROW = 3;
export const DEFAULT_ICON_SIZE = 64;

// logical px
const MARGIN = 48; // between the screen edge and the columns
const COLUMN_GAP = 24;
const BLOCK_GAP = 24; // between blocks of a column
const BLOCK_PAD = 16;
const HEADER_HEIGHT = 36;
const TILE_GAP_X = 8;
const TILE_GAP_Y = 12;
const TILE_PAD_Y = 6;
const LABEL_GAP = 6;
const LABEL_HEIGHT = 18;
// a tile is wider than its icon so the name has room
const TILE_WIDTH_PER_ICON = 1.55;
const MAX_WIDTH = 1800;

const px = (value, scale) => Math.round(value * scale);

// Every measure of the layout for an icon size, in stage pixels.
export function metrics(iconSize = DEFAULT_ICON_SIZE, scale = 1) {
  const icon = px(iconSize, scale);
  const tilePadY = px(TILE_PAD_Y, scale);
  const labelGap = px(LABEL_GAP, scale);
  const labelHeight = px(LABEL_HEIGHT, scale);
  return {
    icon,
    margin: px(MARGIN, scale),
    columnGap: px(COLUMN_GAP, scale),
    blockGap: px(BLOCK_GAP, scale),
    blockPad: px(BLOCK_PAD, scale),
    headerHeight: px(HEADER_HEIGHT, scale),
    tileGapX: px(TILE_GAP_X, scale),
    tileGapY: px(TILE_GAP_Y, scale),
    tilePadY,
    labelGap,
    labelHeight,
    tileWidth: Math.max(icon, Math.round(icon * TILE_WIDTH_PER_ICON)),
    tileHeight: tilePadY + icon + labelGap + labelHeight + tilePadY,
    maxWidth: px(MAX_WIDTH, scale),
  };
}

// the narrowest column that still shows MIN_TILES_PER_ROW tiles
function minColumnWidth(m) {
  return 2 * m.blockPad + MIN_TILES_PER_ROW * m.tileWidth + (MIN_TILES_PER_ROW - 1) * m.tileGapX;
}

// How many columns fit `width`. `requested` is the setting: 0 (or anything
// unreadable) = automatic, as many as fit up to MAX_COLUMNS; n = n columns, fewer
// when they do not fit. Never fewer than one.
export function columnsFor(width, requested, m) {
  const usable = Math.min(width, m.maxWidth) - 2 * m.margin;
  let fit = 1;
  while (
    fit < MAX_COLUMNS &&
    (usable - fit * m.columnGap) / (fit + 1) >= minColumnWidth(m)
  ) {
    fit++;
  }
  const wanted = Number.isInteger(requested) && requested > 0 ? requested : MAX_COLUMNS;
  return Math.max(1, Math.min(wanted, MAX_COLUMNS, fit));
}

// Tiles of one block: `count` tiles in rows of `perRow`, each centred in an
// equal cell so the tiles of every block line up with the other blocks'.
function placeTiles(count, perRow, innerWidth, m) {
  const cell = innerWidth / perRow;
  return Array.from({ length: count }, (_, i) => {
    const col = i % perRow;
    const row = Math.floor(i / perRow);
    return {
      row,
      col,
      x: Math.round(col * cell + (cell - m.tileWidth) / 2),
      y: row * (m.tileHeight + m.tileGapY),
      w: m.tileWidth,
      h: m.tileHeight,
    };
  });
}

// groups: [{key, count}] in display order (an empty group is skipped)
// options: { width, columns (0 = auto), iconSize, scale, maxWidth }
// -> {
//      columns, columnWidth, left, contentWidth, contentHeight, perRow, metrics,
//      blocks: [{ index, group, key, column, x, y, w, h, rows, tiles: [{row, col, x, y, w, h}] }]
//    }
// `index` is the block's place in `blocks`, `group` its place in `groups`.
// Block x, y are from the layout's top left; tile x, y from the block's top
// left (below its heading: add metrics.blockPad + metrics.headerHeight).
export function layoutScreen(groups, { width, columns = 0, iconSize, scale = 1, maxWidth } = {}) {
  const m = metrics(iconSize, scale);
  if (maxWidth) m.maxWidth = Math.round(maxWidth * scale);
  const count = columnsFor(width, columns, m);
  const contentWidth = Math.max(m.tileWidth, Math.min(width, m.maxWidth) - 2 * m.margin);
  const columnWidth = Math.floor((contentWidth - (count - 1) * m.columnGap) / count);
  const left = Math.round((width - contentWidth) / 2);
  const innerWidth = columnWidth - 2 * m.blockPad;
  const perRow = Math.max(
    1,
    Math.floor((innerWidth + m.tileGapX) / (m.tileWidth + m.tileGapX))
  );
  const bottoms = Array(count).fill(0);
  const blocks = [];
  groups.forEach((group, index) => {
    if (!(group.count > 0)) return;
    const rows = Math.ceil(group.count / perRow);
    const h =
      2 * m.blockPad + m.headerHeight + rows * m.tileHeight + (rows - 1) * m.tileGapY;
    // shortest column first; the leftmost of equals
    const column = bottoms.indexOf(Math.min(...bottoms));
    blocks.push({
      index: blocks.length,
      group: index,
      key: group.key,
      column,
      x: left + column * (columnWidth + m.columnGap),
      y: bottoms[column],
      w: columnWidth,
      h,
      rows,
      tiles: placeTiles(group.count, perRow, innerWidth, m),
    });
    bottoms[column] += h + m.blockGap;
  });
  const tallest = Math.max(0, ...bottoms);
  return {
    columns: count,
    columnWidth,
    left,
    contentWidth,
    contentHeight: tallest ? tallest - m.blockGap : 0,
    perRow,
    metrics: m,
    blocks,
  };
}

// Where a tile is on the layout: its rectangle from the layout's top left.
export function tileRect(layout, blockIndex, tileIndex) {
  const { metrics: m } = layout;
  const block = layout.blocks[blockIndex];
  const tile = block?.tiles[tileIndex];
  if (!tile) return null;
  return {
    x: block.x + m.blockPad + tile.x,
    y: block.y + m.blockPad + m.headerHeight + tile.y,
    w: tile.w,
    h: tile.h,
  };
}

// The tile a new selection starts on: the first tile of the first block.
export function firstTile(layout) {
  return layout.blocks.length ? { block: 0, tile: 0 } : null;
}

const centre = (rect) => ({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });

// Arrow keys on the screen. Selection is {block, tile}: a position in the layout
// (the same app can be in several blocks, so an app id would not say where).
//   left / right: the nearest tile to that side in the same row of tiles; at a
//                 row's end, the tile of the next block over that is level with
//                 it, or failing one level, the nearest tile of another block.
//   up / down:    the tile above / below in the same column of the screen: the
//                 next row of the block (the nearest tile of it when that row is
//                 short), then the block above / below.
// Returns the new selection, or the old one when there is nowhere to go.
const LEVEL_WEIGHT = 3; // being off the direction's axis costs this much per px

// the best tile in `direction` among those `accept` lets through: smallest
// distance along the axis plus LEVEL_WEIGHT times the one across it
function nearest(layout, from, direction, accept) {
  const here = centre(tileRect(layout, from.block, from.tile));
  const horizontal = direction === 'left' || direction === 'right';
  const sign = direction === 'left' || direction === 'up' ? -1 : 1;
  let best = null;
  layout.blocks.forEach((block, b) => {
    block.tiles.forEach((_, t) => {
      if (b === from.block && t === from.tile) return;
      const there = centre(tileRect(layout, b, t));
      const along = (horizontal ? there.x - here.x : there.y - here.y) * sign;
      const across = Math.abs(horizontal ? there.y - here.y : there.x - here.x);
      if (along <= 1 || !accept(b, t, across)) return;
      const score = along + LEVEL_WEIGHT * across;
      if (!best || score < best.score) best = { block: b, tile: t, score };
    });
  });
  return best && { block: best.block, tile: best.tile };
}

// The block next to this one in the screen column, one step (-1 up, 1 down) away.
function adjacentBlock(layout, from, step) {
  const here = layout.blocks[from.block];
  let best = -1;
  layout.blocks.forEach((block, i) => {
    const distance = (block.y - here.y) * step;
    if (block.column !== here.column || distance <= 0) return;
    if (best < 0 || distance < (layout.blocks[best].y - here.y) * step) best = i;
  });
  return best;
}

// up / down: the next row of the block (the nearest tile of it when that row is
// short), then the adjacent block's edge row, never a block further away
function moveVertically(layout, from, direction) {
  const block = layout.blocks[from.block];
  const row = block.tiles[from.tile].row;
  const step = direction === 'up' ? -1 : 1;
  const nextRow = (b, t) => b === from.block && block.tiles[t].row === row + step;
  const inBlock = nearest(layout, from, direction, nextRow);
  if (inBlock) return inBlock;
  const next = adjacentBlock(layout, from, step);
  if (next < 0) return from;
  const edge = step > 0 ? 0 : layout.blocks[next].rows - 1;
  const onEdge = (b, t) => b === next && layout.blocks[b].tiles[t].row === edge;
  return nearest(layout, from, direction, onEdge) ?? from;
}

export function moveSelection(layout, from, direction) {
  if (!tileRect(layout, from.block, from.tile)) return firstTile(layout);
  if (direction === 'up' || direction === 'down') return moveVertically(layout, from, direction);
  const { metrics: m } = layout;
  // same row of tiles, or level with it in a neighbouring block
  const level = (_b, _t, across) => across <= (m.tileHeight + m.tileGapY) / 2;
  const other = (b) => b !== from.block;
  return (
    nearest(layout, from, direction, level) ??
    nearest(layout, from, direction, other) ??
    from
  );
}

// Tab / Shift+Tab: the first tile of the next (previous) block, wrapping.
export function jumpGroup(layout, from, step) {
  const count = layout.blocks.length;
  if (!count) return null;
  const block = (((from?.block ?? -step) + step) % count + count) % count;
  return { block, tile: 0 };
}

const intersects = (a, b) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// The part of `area` {x, y, w, h} the content may use when docks float over it.
// Each dock is {x, y, w, h, side}: its rectangle in the same coordinates and the
// screen edge it stands on ('top', 'bottom', 'left', 'right'; the dock knows,
// its shape does not say: a compact dock is as wide as it is tall). A dock that
// overlaps the area takes the strip between its far side and that edge, so a
// dock that hides itself and so is not in the work area's struts still leaves its
// icons uncovered. A dock that does not overlap the area changes nothing.
export function clearOfDocks(area, docks) {
  let { x, y, w, h } = area;
  for (const dock of docks) {
    if (!intersects({ x, y, w, h }, dock)) continue;
    if (dock.side === 'top') [y, h] = [dock.y + dock.h, y + h - (dock.y + dock.h)];
    else if (dock.side === 'bottom') h = dock.y - y;
    else if (dock.side === 'left') [x, w] = [dock.x + dock.w, x + w - (dock.x + dock.w)];
    else if (dock.side === 'right') w = dock.x - x;
  }
  return { x, y, w: Math.max(0, w), h: Math.max(0, h) };
}

// Where a scroll view must be to show `rect` (its y and height in the scrolled
// content) with `pad` to spare: the current `value` when it is already visible,
// else the nearest value that makes it so. `page` is the visible height and
// `upper` the content height.
export function scrollToReveal(value, page, upper, rect, pad = 0) {
  const top = rect.y - pad;
  const bottom = rect.y + rect.h + pad;
  let next = value;
  if (top < value) next = top;
  else if (bottom > value + page) next = bottom - page;
  return Math.max(0, Math.min(next, Math.max(0, upper - page)));
}
