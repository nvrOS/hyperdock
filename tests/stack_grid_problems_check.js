// gjs -m tests/stack_grid_problems_check.js - the stackopen scenario's grid and end-of-list rules. Exits 1 on failure.
import { createChecker } from './harness.js';
import { rectsOverlap, gridProblems, endOfListProblems } from '../gridProblems.js';

const { check, finish } = createChecker();
const r = (x, y, w = 100, h = 100) => ({ x, y, w, h });
const grid = (cells, headers = []) => ({ cells, headers });
const overlaps = (cells) => gridProblems(grid(cells)).some((p) => p.includes('overlaps'));

check(rectsOverlap(r(0, 0), r(0, 50)), 'Rows shifted by half a cell overlap vertically');
check(rectsOverlap(r(0, 0), r(0, 99)), 'A one-pixel vertical intrusion overlaps');
check(rectsOverlap(r(0, 0), r(50, 0)), 'Columns shifted by half a cell overlap horizontally');
check(rectsOverlap(r(0, 0), r(99, 0)), 'A one-pixel horizontal intrusion overlaps');
check(rectsOverlap(r(0, 0), r(0, 0)), 'Identical rectangles overlap');
check(rectsOverlap(r(0, 0), r(50, 50)), 'A diagonal partial overlap is found');
check(!rectsOverlap(r(0, 0), r(0, 100)), 'Rows touching exactly do not overlap');
check(!rectsOverlap(r(0, 0), r(100, 0)), 'Columns touching exactly do not overlap');
check(!rectsOverlap(r(0, 0), r(100, 100)), 'Corner-touching cells do not overlap');
check(!rectsOverlap(r(0, 0), r(300, 300)), 'Distant cells do not overlap');

check(overlaps([r(0, 0), r(0, 60)]), 'A partially overlapped row at the same x is reported (origins differ)');
check(!overlaps([r(0, 0), r(100, 50)]), 'A neighbouring column dropped half a cell down only touches edges and passes');
check(overlaps([r(0, 0, 150, 100), r(100, 0)]), 'A wide cell reaching into its neighbour is reported');
check(overlaps([r(0, 0), r(0, 0)]), 'Two cells at one origin are reported');
check(gridProblems(grid([r(0, 0), r(100, 0), r(0, 100), r(100, 100)])).length === 0, 'A clean 2x2 grid with touching edges has no problems');
check(gridProblems(grid([r(0, 0), r(40, 0)])).some((p) => p.includes('off the columns')), 'A cell off the column grid is reported');
check(gridProblems(grid([r(0, 0), r(100, 0)], [{ text: 'Today', x: 0, y: 0, w: 200, h: 20 }])).length === 0, 'A header spanning the width passes');
check(gridProblems(grid([r(0, 0), r(100, 0)], [{ text: 'Today', x: 0, y: 0, w: 100, h: 20 }])).some((p) => p.includes('span')), 'A short header is reported');
check(gridProblems(grid([])).length === 0, 'An empty grid has no problems');

const good = { atEnd: true, inView: 12, pictures: 8, loaded: 8, failed: 0 };
check(endOfListProblems(good).length === 0, 'In-view end cells all showing textures pass');
check(endOfListProblems({ ...good, inView: 0, pictures: 0, loaded: 0 }).length > 0, 'No cell in view at the end fails');
check(endOfListProblems({ ...good, pictures: 0, loaded: 0 }).length > 0, 'No picture in view at the end fails');
check(endOfListProblems({ ...good, inView: 20, pictures: 8, loaded: 7 }).length > 0, 'One of eight image cells without a texture fails');
check(endOfListProblems({ ...good, loaded: 5 }).length > 0, 'An end picture without a texture fails');
check(endOfListProblems({ ...good, loaded: 0, failed: 8 }).length > 0, 'Every thumbnail failed fails even with nothing left to wait for');
check(endOfListProblems({ ...good, failed: 1 }).length > 0, 'A single failed fixture thumbnail fails');
check(endOfListProblems({ ...good, atEnd: false }).length > 0, 'A list not scrolled to the end fails');

finish();
