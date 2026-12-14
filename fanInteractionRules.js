'use strict';

// What the fan of a stack decides without the Shell: how its entries are
// numbered for the selection, which way an arrow key walks for the dock's edge,
// and what a pointer press or a click on an entry does. Pure (no gi:// imports)
// so tests/fan_interaction_check.js runs it under plain gjs; fanInteraction.js
// turns Clutter events into the plain values used here.

import { applyNav, initialSelection } from './stackSelection.js';

// The shape the selection model navigates. Entries are numbered from the one
// nearest the dock (fanOrder.js), so the visual order is the numeric order.
// "More..." is an entry like any other here: Enter on it opens the folder.
export function fanShape(count) {
  return { view: 'fan', count, visual: Array.from({ length: count }, (_, number) => number) };
}

// The entry selected when the fan opens: the one nearest the dock.
export function fanInitialSelection(count) {
  return initialSelection(fanShape(count));
}

// stackSelection.js reads Up as "one step away from the dock", which is up the
// screen for a bottom dock. From a top dock the fan hangs downwards, so the
// vertical keys swap; Left, Right, Home and End mean the same on both edges.
const MIRRORED = new Map([
  ['Up', 'Down'],
  ['Down', 'Up'],
  ['PageUp', 'PageDown'],
  ['PageDown', 'PageUp'],
]);

export function fanNavKey(key, edge) {
  return edge === 'top' ? (MIRRORED.get(key) ?? key) : key;
}

// The selection after a navigation key. The fan selects one entry at a time
// (a Shift range or a Ctrl move would open several files with one Enter).
export function fanStep(selection, key, edge, count) {
  return applyNav(selection, fanNavKey(key, edge), {}, fanShape(count));
}

// What a pointer does to an entry. A press never does anything (a drag may
// follow); only the click, which the gesture reports after a release without
// motion beyond the drag threshold, acts: button 1 opens, button 3 asks for the
// item menu, every other button is ignored.
export function entryPointerAction(phase, button) {
  if (phase !== 'click') return null;
  if (button === 1) return 'activate';
  if (button === 3) return 'context';
  return null;
}

// A press anywhere on the fan's backdrop closes it, except on an entry: the
// entry's own gesture decides what that press means.
export function pressClosesFan(onEntry) {
  return !onEntry;
}

// The look of a fan label from the pill css the controller computes for a name
// (stackInteractionRules.nameStyle): only its colour. The pill keeps the shape
// and padding of the shell's own label, so a selected entry is no smaller or
// differently shaped than the others.
export function fanLabelStyle(nameCss) {
  const colour = /background-color:\s*[^;]+;/.exec(nameCss ?? '');
  return colour ? colour[0] : '';
}
