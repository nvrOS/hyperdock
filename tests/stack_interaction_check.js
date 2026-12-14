// gjs -m tests/stack_interaction_check.js - the decisions of the stack dropdown's
// interaction controller that need no Shell: the pointer-motion filter for hover,
// the click-to-action table, the type-to-select buffer, typed text, Quick Look
// steps, the selection look and the shape read from a layout. Exits 1 on failure.
import { createChecker } from './harness.js';
import {
  HoverTrail,
  PointerGate,
  TypeBuffer,
  cellStyle,
  clickAction,
  nameStyle,
  plateColor,
  previewScope,
  previewStep,
  printableText,
  sameSelection,
  shapeFromLayout,
} from '../stackInteractionRules.js';
import { layoutGrid, layoutList } from '../stackLayout.js';
import { initialSelection, typeSelect } from '../stackSelection.js';

const { check, finish } = createChecker();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- hover only on real pointer motion -------------------------------------------
{
  const gate = new PointerGate([100, 100]);
  check(gate.moved([100, 100]) === false, 'a hover with the pointer where it was is not a move (dropdown opened under it)');
  check(gate.moved([100.4, 100.4]) === false, 'sub-pixel jitter is not a move');
  check(gate.moved([140, 100]) === true, 'a hover after the pointer travelled is a move');
  check(gate.moved([140, 100]) === false, 'the same position again is not a move');
  gate.acknowledge([300, 300]);
  check(gate.moved([300, 300]) === false, 'content scrolled under the pointer after acknowledge: not a move');
  check(gate.moved([301, 300]) === true, 'one pixel of travel counts');
  const blind = new PointerGate();
  check(blind.moved([5, 5]) === false, 'with no known position the first hover is not trusted');
  check(blind.moved([50, 5]) === true, 'and the next one that moved is');
  check(new PointerGate([1, 1]).moved(null) === false, 'an unreadable pointer is not a move');
}

// ---- click table -----------------------------------------------------------------
{
  check(same(clickAction({ button: 1 }), { kind: 'select', mods: {} }), 'plain click: select (and open, by clickSelect)');
  check(same(clickAction({ button: 1, ctrl: true }), { kind: 'select', mods: { shift: false, ctrl: true } }), 'ctrl click toggles');
  check(same(clickAction({ button: 1, shift: true }), { kind: 'select', mods: { shift: true, ctrl: false } }), 'shift click selects a range');
  check(clickAction({ button: 1, shift: true, ctrl: true }).mods.ctrl === false, 'shift beats ctrl as in the key rules');
  check(clickAction({ button: 1, clickCount: 2 }).kind === 'openSelected', 'double click opens the selected items');
  check(clickAction({ button: 1, clickCount: 2, ctrl: true }).kind === 'select', 'a modified double click still only selects');
  check(clickAction({ button: 3 }).kind === 'context', 'right click asks for the item menu');
  check(clickAction({ button: 2 }) === null, 'middle click does nothing');
}

// ---- a modified click builds on the selection from before the hover ------------------
{
  const one = (n) => ({ focus: n, anchor: n, selected: [n] });
  const trail = new HoverTrail();
  const start = one(0);
  trail.hovered(start, one(3), 3);
  check(trail.baseFor(one(3), 3) === start, 'ctrl or shift click on the cell the pointer just selected starts from the old selection');
  trail.hovered(one(3), one(4), 4);
  check(trail.baseFor(one(4), 4) === start, 'a run of hover selections keeps the selection from before the run');
  check(sameSelection(trail.baseFor(one(4), 3), one(4)), 'a click on another cell than the hovered one starts from the current selection');
  check(sameSelection(trail.baseFor(one(7), 4), one(7)), 'a selection changed since (keyboard) is the base again');
  trail.hovered(one(7), one(9), 9);
  check(sameSelection(trail.baseFor(one(9), 9), one(7)), 'a new run after a keyboard change starts from that change');
  check(sameSelection({ focus: 1, anchor: 0, selected: [0, 1] }, { focus: 1, anchor: 0, selected: [0, 1] }), 'sameSelection compares by value');
  check(!sameSelection(one(1), { focus: 1, anchor: 0, selected: [1] }), 'sameSelection sees the anchor');
}

// ---- typed text and the one second buffer ----------------------------------------
{
  check(printableText(0x61) === 'a', 'a Latin letter is text');
  check(printableText(0x0441) === 'с', 'a Cyrillic letter is text');
  check(printableText(0x1f600) === '\u{1f600}', 'a character outside the BMP is text');
  for (const code of [0, 0x0d, 0x1b, 0x09, 0x08, 0x7f, 0x20, 0x85, -1, 0xd800, NaN]) {
    check(printableText(code) === '', `code ${code} is not text`);
  }
  const buffer = new TypeBuffer();
  check(buffer.push('a', 0) === 'a', 'first character');
  check(buffer.push('b', 600) === 'ab', 'a second within the window is appended');
  check(buffer.push('c', 1500) === 'abc', 'the window is measured from the last key, not the first');
  check(buffer.push('d', 2600) === 'd', 'after a pause longer than a second the buffer restarts');
  buffer.reset();
  check(buffer.push('x', 2700) === 'x', 'reset empties it');

  const names = ['Alpha.txt', 'apple.png', 'Борис.doc', 'берёза.jpg', 'Charlie', '.hidden', 'beta'];
  const jump = (text, from) => typeSelect(names, text, from);
  const typing = new TypeBuffer();
  check(jump(typing.push('б', 0), 0) === 2, 'Cyrillic "б" finds the first б name (Борис, case-insensitive)');
  check(jump(typing.push('е', 300), 2) === 3, '"бе" moves on to берёза');
  check(jump(new TypeBuffer().push('Б', 0), 0) === 2, 'case-insensitive, Cyrillic capital');
  const again = new TypeBuffer();
  const first = jump(again.push('a', 0), 0);
  const second = jump(again.push('a', 100), first);
  check(first === 0 && second === 1, 'a repeated letter inside the window cycles through the matches');
  check(jump(new TypeBuffer().push('h', 0), 0) === 5, 'a leading dot is ignored');
  check(jump(new TypeBuffer().push('z', 0), 2) === -1, 'no match keeps the selection (-1)');
}

// ---- Quick Look ------------------------------------------------------------------
{
  check(previewStep([3, 5, 9], 5, 1) === 9 && previewStep([3, 5, 9], 5, -1) === 3, 'steps among the given items');
  check(previewStep([3, 5, 9], 9, 1) === 9 && previewStep([3, 5, 9], 3, -1) === 3, 'no wrap-around at the ends');
  check(previewStep([3, 5, 9], 4, 1) === 3, 'a focus that is not among them starts at the first');
  check(previewStep([], 0, 1) === -1, 'nothing to preview');
  const one = { focus: 2, anchor: 2, selected: [2] };
  check(same(previewScope(one, 4), { numbers: [0, 1, 2, 3], focus: 2, counted: false }), 'one selected item: every item, uncounted');
  const many = { focus: 5, anchor: 1, selected: [1, 3, 5] };
  check(same(previewScope(many, 8), { numbers: [1, 3, 5], focus: 5, counted: true }), 'several selected: only those, counted');
  const ring = { focus: 7, anchor: 1, selected: [1, 3] };
  check(previewScope(ring, 8).focus === 1, 'the focus outside the selection falls back to its first item');
  check(previewScope({ focus: 1, anchor: -1, selected: [] }, 3).focus === 1, 'nothing selected: the focus item');
}

// ---- the look ---------------------------------------------------------------------
{
  check(plateColor('blue') === 'rgba(53,132,228,0.55)', 'the accent plate is the accent at 55%');
  check(plateColor(undefined) === 'rgba(255,255,255,0.22)', 'no accent: white at 22%');
  check(plateColor('chartreuse') === 'rgba(255,255,255,0.22)', 'an unknown accent: white at 22%');
  const both = cellStyle({ selected: true, focused: true, hovered: true }, 'green');
  check(both.includes('rgba(58,148,74,0.55)') && both.includes('rgba(255,255,255,0.7)'), 'selected and focused: accent plate and white ring');
  check(!both.includes('0.16'), 'selection wins over the hover plate');
  check(cellStyle({ hovered: true }, 'blue').includes('rgba(255,255,255,0.16)'), 'hover alone: the white 16% plate');
  const plain = cellStyle({}, 'blue');
  check(plain.includes('transparent') && !plain.includes('background'), 'nothing: no plate, a transparent ring');
  check(/border: 1px solid/.test(plain) && /border: 1px solid/.test(both), 'the border is one pixel in every state (no layout shift)');
  check(nameStyle(false, 'blue') === '' && nameStyle(true, 'blue').includes('rgba(53,132,228,0.55)'), 'the name pill appears when selected');
}

// ---- shape of a layout -------------------------------------------------------------
{
  const group = (n, title) => ({ title, key: title, items: Array.from({ length: n }, (_, i) => ({ name: `f${i}` })) });
  const grid = shapeFromLayout(layoutGrid([group(7, 'Today'), group(3, 'Earlier'), group(5, 'Old')], 5), 432);
  check(same(grid, { view: 'grid', count: 15, columns: 5, groupSizes: [7, 3, 5], pageRows: 4 }), 'grid shape: columns, batches, a page of four rows');
  const list = shapeFromLayout(layoutList([group(40, '')]), 36 * 12);
  check(list.view === 'list' && list.count === 40 && list.pageRows === 12 && list.columns === 1, 'list shape');
  check(shapeFromLayout(layoutList([]), 100).count === 0, 'an empty stack has an empty shape');
  check(shapeFromLayout(layoutGrid([group(2, '')], 5), 10).pageRows === 1, 'a page is at least one row');
  check(initialSelection(grid).focus === 0, 'the shape feeds initialSelection');
}

finish();
