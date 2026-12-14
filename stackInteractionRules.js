'use strict';

// The decisions of the stack dropdown's interaction controller (stackInteraction.js)
// that need no Shell: when pointer motion counts as a hover, what a click does, the
// type-to-select buffer, which typed characters are text, how Quick Look steps, the
// selection look and the shape of the layout. Pure (no gi:// imports) so
// tests/stack_interaction_check.js runs it under plain gjs; the controller only
// converts Clutter events into the plain values used here.

import { PANEL } from './stackLayout.js';

// ---- hover: only real pointer motion selects -----------------------------------

const MOTION_PX = 1;

// A cell reports hover when the actor under the pointer changes, and that also
// happens with a stationary pointer: the dropdown opens under it, the list
// scrolls beneath it. The gate remembers the last pointer position the
// controller has accounted for; a hover counts only when the pointer is
// somewhere else. `acknowledge` is called when the content moves by itself.
export class PointerGate {
  constructor(position = null) {
    this._at = position;
  }

  acknowledge(position) {
    this._at = position;
  }

  // true when `position` is a real move away from the acknowledged one; the
  // new position is remembered either way
  moved(position) {
    const before = this._at;
    this._at = position;
    if (!before || !position) return false;
    return Math.hypot(position[0] - before[0], position[1] - before[1]) >= MOTION_PX;
  }
}

// A selection as a value: the same focus, anchor and items.
export const sameSelection = (a, b) =>
  a.focus === b.focus &&
  a.anchor === b.anchor &&
  a.selected.length === b.selected.length &&
  a.selected.every((n, i) => n === b.selected[i]);

// Hover selects a cell, so a Ctrl or Shift click on it would toggle or extend
// from a selection the pointer made on its way there. The trail remembers the
// selection from before the pointer's run of hover selections: a modified
// click on the cell the pointer selected builds on that one.
export class HoverTrail {
  constructor() {
    this._result = null;
    this._base = null;
    this._number = -1;
  }

  // the pointer's hover changed the selection from `before` to `after`
  hovered(before, after, number) {
    if (!this._result || !sameSelection(before, this._result)) this._base = before;
    this._result = after;
    this._number = number;
  }

  // the selection a click on cell `number` starts from while `current` is the selection
  baseFor(current, number) {
    const own = this._result && this._number === number && sameSelection(current, this._result);
    return own ? this._base : current;
  }
}

// ---- clicks --------------------------------------------------------------------

export const BUTTON_PRIMARY = 1;
export const BUTTON_SECONDARY = 3;

// What a click on a cell asks for:
//   { kind: 'select', mods }   the selection rules of stackSelection.clickSelect
//                              (a plain one also opens, that is clickSelect's `open`)
//   { kind: 'openSelected' }   a double click: open what is selected
//   { kind: 'context' }        right click: the item menu
//   null                       any other button
export function clickAction({ button, ctrl = false, shift = false, clickCount = 1 }) {
  if (button === BUTTON_SECONDARY) return { kind: 'context' };
  if (button !== BUTTON_PRIMARY) return null;
  if (shift || ctrl) return { kind: 'select', mods: { shift, ctrl: ctrl && !shift } };
  if (clickCount >= 2) return { kind: 'openSelected' };
  return { kind: 'select', mods: {} };
}

// ---- typing --------------------------------------------------------------------

export const TYPE_WINDOW_MS = 1000;

// The characters typed within the last second (stackSelection.typeSelect owns
// matching; this owns the timer).
export class TypeBuffer {
  constructor(windowMs = TYPE_WINDOW_MS) {
    this._windowMs = windowMs;
    this._text = '';
    this._last = -Infinity;
  }

  push(text, nowMs) {
    if (nowMs - this._last > this._windowMs) this._text = '';
    this._text += text;
    this._last = nowMs;
    return this._text;
  }

  reset() {
    this._text = '';
    this._last = -Infinity;
  }
}

// The typed character of a key press as text for type-to-select: '' for
// control characters (Return, Escape, Tab, BackSpace, Delete), for whitespace
// and for no character at all. `codePoint` is Clutter.keysym_to_unicode(keysym)
// (event.get_key_unicode() gives a string in GJS, not a number).
export function printableText(codePoint) {
  if (!Number.isInteger(codePoint) || codePoint <= 0x20) return '';
  if (codePoint >= 0x7f && codePoint <= 0x9f) return '';
  if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return '';
  return String.fromCodePoint(codePoint);
}

// ---- Quick Look ----------------------------------------------------------------

// The item the preview shows after a step of `delta` (-1 previous, +1 next)
// among `numbers` (the items given to the preview); no wrap-around. A focus
// that is not among them starts from the first.
export function previewStep(numbers, focus, delta) {
  if (numbers.length === 0) return -1;
  const at = numbers.indexOf(focus);
  if (at < 0) return numbers[0];
  return numbers[Math.min(numbers.length - 1, Math.max(0, at + delta))];
}

// What Space opens Quick Look on: one selected item (or none) previews every
// item of the stack around it; several preview just the selected ones.
// -> { numbers, focus, counted }
export function previewScope(selection, count) {
  const selected = selection.selected;
  if (selected.length > 1) {
    const focus = selected.includes(selection.focus) ? selection.focus : selected[0];
    return { numbers: [...selected], focus, counted: true };
  }
  const focus = selected.length === 1 ? selected[0] : selection.focus;
  return { numbers: Array.from({ length: count }, (_, i) => i), focus, counted: false };
}

// ---- the look of a selected cell (docs/STACK_INTERACTIONS.md, 4.8) ----------------

// libadwaita's accent colours by their GSettings nick
const ACCENTS = {
  blue: [53, 132, 228],
  teal: [33, 144, 164],
  green: [58, 148, 74],
  yellow: [200, 136, 0],
  orange: [237, 91, 0],
  red: [230, 45, 66],
  pink: [213, 97, 153],
  purple: [145, 65, 172],
  slate: [111, 131, 150],
};
const FALLBACK_PLATE = 'rgba(255,255,255,0.22)';
const RING = 'rgba(255,255,255,0.7)';
const HOVER_PLATE = 'rgba(255,255,255,0.16)';

// The accent plate's colour: the accent at 55%, or white at 22% when the
// system gives none (or one this table does not know).
export function plateColor(accentNick) {
  const rgb = ACCENTS[accentNick];
  return rgb ? `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0.55)` : FALLBACK_PLATE;
}

// The css a cell gets on top of its own style. The border is always one pixel
// wide (transparent when there is no ring) so a focus change never shifts the
// content. state: { selected, focused, hovered }
export function cellStyle(state, accentNick) {
  const ring = state.focused ? RING : 'transparent';
  let plate = '';
  if (state.selected) plate = `background-color: ${plateColor(accentNick)};`;
  else if (state.hovered) plate = `background-color: ${HOVER_PLATE};`;
  return `${plate} border: 1px solid ${ring};`;
}

// The name under a grid icon: a pill in the plate's colour when selected.
export function nameStyle(selected, accentNick) {
  if (!selected) return '';
  return `background-color: ${plateColor(accentNick)}; border-radius: 8px; padding: 0 6px;`;
}

// ---- shape of the layout --------------------------------------------------------

// The `shape` stackSelection.js navigates by, read from a stackLayout layout;
// `viewportHeight` (layout px) gives the rows a PageUp/PageDown step moves.
export function shapeFromLayout(layout, viewportHeight) {
  const rowHeight = layout.view === 'list' ? PANEL.LIST_ROW : PANEL.GRID_ROW;
  const sizes = [];
  for (const cell of layout.cells) sizes[cell.group] = (sizes[cell.group] ?? 0) + 1;
  return {
    view: layout.view,
    count: layout.cells.length,
    columns: layout.columns,
    groupSizes: Array.from(sizes, (n) => n ?? 0),
    pageRows: Math.max(1, Math.floor(viewportHeight / rowHeight)),
  };
}
