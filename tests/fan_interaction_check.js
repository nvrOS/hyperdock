// gjs -m tests/fan_interaction_check.js - the fan's pure decisions: numbering,
// the default selection, arrow keys per dock edge, click versus press (no
// GNOME Shell). Exits 1 on failure.
import { createChecker } from './harness.js';
import {
  entryPointerAction,
  fanInitialSelection,
  fanLabelStyle,
  fanNavKey,
  fanShape,
  fanStep,
  pressClosesFan,
} from '../fanInteractionRules.js';
import { applyNav } from '../stackSelection.js';

const { check, finish } = createChecker();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const focusAfter = (start, keys, edge, count) => {
  let sel = { focus: start, anchor: start, selected: [start] };
  for (const key of keys) sel = fanStep(sel, key, edge, count);
  return sel;
};

// ---- shape and default selection
check(same(fanShape(3), { view: 'fan', count: 3, visual: [0, 1, 2] }), 'The shape numbers the entries from the one nearest the dock');
check(same(fanShape(0), { view: 'fan', count: 0, visual: [] }), 'No entries: an empty shape');
check(same(fanInitialSelection(4), { focus: 0, anchor: 0, selected: [0] }), 'The fan opens with the entry nearest the dock selected');
check(fanInitialSelection(0).focus === -1 && fanInitialSelection(0).selected.length === 0, 'An empty fan selects nothing');
check(same(fanInitialSelection(1), { focus: 0, anchor: 0, selected: [0] }), 'A fan of one entry selects it');

// ---- keys per dock edge: 0 is nearest the dock, 5 the farthest ("More...")
check(focusAfter(0, ['Up'], 'bottom', 6).focus === 1, 'Bottom dock: Up moves away from the dock');
check(focusAfter(3, ['Down'], 'bottom', 6).focus === 2, 'Bottom dock: Down moves toward the dock');
check(focusAfter(0, ['Down'], 'top', 6).focus === 1, 'Top dock: Down moves away from the dock');
check(focusAfter(3, ['Up'], 'top', 6).focus === 2, 'Top dock: Up moves toward the dock');
check(focusAfter(0, ['Up', 'Up', 'Up'], 'bottom', 6).focus === 3, 'Three Ups walk three entries out');
check(focusAfter(0, ['Down', 'Down', 'Down'], 'top', 6).focus === 3, 'Three Downs from a top dock walk three entries out');
check(focusAfter(0, ['Down'], 'bottom', 6).focus === 0, 'Bottom dock: Down at the nearest entry stays (no wrap)');
check(focusAfter(0, ['Up'], 'top', 6).focus === 0, 'Top dock: Up at the nearest entry stays (no wrap)');
check(focusAfter(5, ['Up'], 'bottom', 6).focus === 5, 'Bottom dock: Up at the farthest entry stays (no wrap)');
check(focusAfter(5, ['Down'], 'top', 6).focus === 5, 'Top dock: Down at the farthest entry stays (no wrap)');
check(focusAfter(0, ['Right'], 'bottom', 6).focus === 1 && focusAfter(0, ['Right'], 'top', 6).focus === 1, 'Right moves away from the dock on both edges');
check(focusAfter(2, ['Left'], 'bottom', 6).focus === 1 && focusAfter(2, ['Left'], 'top', 6).focus === 1, 'Left moves toward the dock on both edges');
check(focusAfter(2, ['End'], 'bottom', 6).focus === 5 && focusAfter(2, ['End'], 'top', 6).focus === 5, 'End is the farthest entry on both edges');
check(focusAfter(4, ['Home'], 'bottom', 6).focus === 0 && focusAfter(4, ['Home'], 'top', 6).focus === 0, 'Home is the nearest entry on both edges');
check(focusAfter(0, ['PageUp'], 'bottom', 8).focus === 4, 'Bottom dock: PageUp jumps four entries away from the dock');
check(focusAfter(0, ['PageDown'], 'top', 8).focus === 4, 'Top dock: PageDown jumps four entries away from the dock');
check(focusAfter(7, ['PageUp'], 'top', 8).focus === 3, 'Top dock: PageUp comes four entries back toward the dock');
check(focusAfter(2, ['PageDown'], 'bottom', 8).focus === 0, 'Bottom dock: PageDown stops at the entry nearest the dock');
check(focusAfter(0, ['Up'], 'bottom', 1).focus === 0, 'One entry: nowhere to go');
check(focusAfter(-1, ['Up'], 'bottom', 3).focus === 2, 'With no focus Up lands on the farthest entry, as in the other views');
check(focusAfter(-1, ['Down'], 'bottom', 3).focus === 0, 'With no focus Down lands on the nearest entry');
check(same(fanStep({ focus: -1, anchor: -1, selected: [] }, 'Up', 'bottom', 0), { focus: -1, anchor: -1, selected: [] }), 'An empty fan ignores keys');

// ---- one entry at a time: no range, no second selected entry
const stepped = fanStep({ focus: 1, anchor: 1, selected: [1] }, 'Up', 'bottom', 6);
check(same(stepped.selected, [2]) && stepped.anchor === 2, 'A step selects exactly the entry it lands on');

// ---- the mirror is a pure key swap
check(fanNavKey('Up', 'top') === 'Down' && fanNavKey('Down', 'top') === 'Up', 'Top edge swaps Up and Down');
check(fanNavKey('PageUp', 'top') === 'PageDown' && fanNavKey('PageDown', 'top') === 'PageUp', 'Top edge swaps PageUp and PageDown');
check(fanNavKey('Up', 'bottom') === 'Up' && fanNavKey('Down', 'bottom') === 'Down', 'Bottom edge keeps the keys');
check(['Left', 'Right', 'Home', 'End'].every((k) => fanNavKey(k, 'top') === k), 'Left, Right, Home and End are the same on the top edge');
// the same selection model as the panel: a fan step equals applyNav on the fan shape
const direct = applyNav({ focus: 2, anchor: 2, selected: [2] }, 'Up', {}, fanShape(6));
check(same(fanStep({ focus: 2, anchor: 2, selected: [2] }, 'Up', 'bottom', 6), direct), 'A bottom-dock step is the shared model on the fan shape');

// ---- pointer: press versus click
check(entryPointerAction('press', 1) === null, 'A left press alone does nothing');
check(entryPointerAction('press', 3) === null, 'A right press alone does nothing');
check(entryPointerAction('press', 2) === null, 'A middle press alone does nothing');
check(entryPointerAction('click', 1) === 'activate', 'A left click opens the entry');
check(entryPointerAction('click', 3) === 'context', 'A right click asks for the item menu, it does not open the file');
check(entryPointerAction('click', 2) === null, 'A middle click does nothing');
check(entryPointerAction('click', 8) === null, 'A side button click does nothing');
check(entryPointerAction('release', 1) === null, 'Only a click acts, not a bare release');

// ---- label look
check(fanLabelStyle('background-color: rgba(237,91,0,0.55); border-radius: 8px; padding: 0 6px;') === 'background-color: rgba(237,91,0,0.55);', 'A selected label takes only the pill colour');
check(fanLabelStyle('') === '' && fanLabelStyle(undefined) === '', 'An unselected label has no style of its own');
check(fanLabelStyle('border-radius: 8px;') === '', 'A style without a colour gives none');

// ---- backdrop
check(pressClosesFan(false) === true, 'A press on the empty backdrop closes the fan');
check(pressClosesFan(true) === false, 'A press on an entry leaves the fan open for its click');

finish();
