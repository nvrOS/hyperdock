'use strict';

// Pure checks on what the open stack panel's Grid laid out, kept free of Shell
// imports so tests/stack_grid_problems_check.js can run them under plain gjs.
// stackGridScenarios.js reads the actors, stackOpenScenarios.js asks these.

// Two rectangles overlap when their intersection has positive area; sharing
// only an edge or a corner (adjacent cells) is not an overlap.
export function rectsOverlap(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

// What is wrong with the grid as laid out (empty when nothing): a cell off the
// column grid or overlapping another by any area, a header that does not span
// the width.
export function gridProblems(geometry) {
  const problems = [];
  const cell = Math.min(...geometry.cells.map((c) => c.w).filter((w) => w > 0), Infinity);
  geometry.cells.forEach((c, i) => {
    if (c.x % cell !== 0) problems.push(`cell ${i} is off the columns: x=${c.x}`);
    for (let j = 0; j < i; j++) {
      if (rectsOverlap(geometry.cells[j], c)) problems.push(`cell ${i} overlaps cell ${j}`);
    }
  });
  const widest = Math.max(0, ...geometry.cells.map((c) => c.x + c.w));
  geometry.headers.forEach((hd) => {
    if (hd.x !== 0 || hd.w < widest) problems.push(`header "${hd.text}" does not span the width`);
  });
  return problems;
}

// What is wrong with the list scrolled to its end (empty when nothing). `end`:
//   atEnd     the scroll really sits at the bottom
//   inView    realized cells inside the scroll's viewport
//   pictures  of those, cells of image files (which must show a thumbnail)
//   loaded    of those, how many show a texture
//   failed    realized image items whose thumbnail failed
// A list passes only with cells in view, every image cell showing a texture
// and none failed; "nothing to wait for" because everything failed or no cell
// is realized must not count as loaded.
export function endOfListProblems(end) {
  const problems = [];
  if (!end.atEnd) problems.push('the list is not scrolled to its end');
  if (end.inView <= 0) problems.push('no cell is in view at the end of the list');
  if (end.pictures <= 0) problems.push('no picture is in view at the end of the list');
  else if (end.loaded < end.pictures) problems.push(`${end.pictures - end.loaded} of ${end.pictures} end pictures have no texture`);
  if (end.failed > 0) problems.push(`${end.failed} fixture thumbnails failed`);
  return problems;
}
