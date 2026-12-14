// gjs -m tests/fan_order_check.js - the order of the fan entries, nearest the dock first. Exits 1 on failure.
import { createChecker } from './harness.js';
import { fanOrder } from '../fanOrder.js';

const { check, finish } = createChecker();
const names = (list) => list.map((e) => e.name).join(',');
const file = (name, index) => ({ name, index });
const more = { name: 'More...', index: -1 };

// the stack's own order: index 0 is the first file of the sort (the newest
// for a date sort), numbered as stackModel.sortStackItems does
const files = [file('new', 0), file('mid', 1), file('old', 2)];

check(names(fanOrder(files, null)) === 'new,mid,old', 'The first file of the sort comes first (nearest the dock)');
check(names(fanOrder(files, more)) === 'new,mid,old,More...', 'More... is the last entry (farthest from the dock)');
check(names(fanOrder([...files].reverse(), more)) === 'new,mid,old,More...', 'Files are ordered by their index, whatever order they arrive in');
check(names(fanOrder([file('a', 3), file('b', 7), file('c', 5)], null)) === 'a,c,b', 'Indexes need not be contiguous');
check(names(fanOrder([], null)) === '', 'No files, no More...: nothing');
check(names(fanOrder([], more)) === 'More...', 'No files but More...: just More...');
check(names(fanOrder([file('only', 0)], more)) === 'only,More...', 'One file then More...');
check(names(fanOrder([file('x', 0), file('y', 0)], null)) === 'x,y', 'Equal indexes keep the arrival order (stable)');

const input = [file('b', 1), file('a', 0)];
const copy = JSON.stringify(input);
fanOrder(input, more);
check(JSON.stringify(input) === copy, 'The input list is not modified');
check(fanOrder(files, more)[3] === more, 'The More... entry itself is returned, not a copy');

// No dock edge is passed on purpose: the order is the same on all four. slideIn
// mirrors the geometry (up from a bottom dock, down from a top dock, sideways
// from a side dock) and never reorders entries, so "the first file stands
// nearest the dock" holds for bottom, top, left and right alike.

finish();
