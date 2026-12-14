'use strict';

// The fan's side of the stack interaction controller (stackInteraction.js): the
// same selection, keyboard and hover rules as Grid and List, over the fan's own
// entries. DockItemList (dockItemMenu.js) builds the entries; this adapter
//   - numbers them from the one nearest the dock (fanInteractionRules.js),
//   - wires each entry's icon: hover selects after real pointer motion, a click
//     of button 1 opens the entry, a click of button 3 goes to the list's
//     `onItemContext(number, event)`; a bare press does nothing, so a drag can
//     start from an entry,
//   - turns the dock's edge into the direction of the arrow keys,
//   - and styles the selection on the entry's label (the fan has no plate: the
//     label carries the accent, see styleCell's `_nameLabel`).
// The controller is `fan.controller`; later slices register their commands on it.

import Clutter from 'gi://Clutter';

import { StackInteraction } from './stackInteraction.js';
import { entryPointerAction, fanLabelStyle, fanShape, fanStep, pressClosesFan } from './fanInteractionRules.js';

export class FanInteraction {
  // list: the DockItemList (its `close()`, `onItemContext`, 'destroy' signal).
  // opts: { edge: the dock's position, stack: the stack shown (or undefined),
  //         activate(item): opens one entry, onDragStart: the drag-out slice's hook }
  constructor(list, { edge, stack, activate, onDragStart }) {
    this._list = list;
    this._edge = edge;
    this._items = [];
    this._cells = [];
    this._controller = new StackInteraction({
      panel: list,
      stack: stack ?? {},
      items: [],
      shape: fanShape(0),
      opts: {
        activate: (item) => activate(item),
        onDragStart,
        // the fan lists a stack's files; nothing in it can be written to
        stackContext: { kind: stack?.path ? 'folder' : 'recents', writable: false },
        cells: {
          forEachCell: (fn) => this._cells.forEach((cell, number) => fn(number, cell.styled)),
          cellActor: (number) => this._cells[number]?.styled,
          ensureVisible: () => {},
        },
      },
    });
    // one entry at a time, whatever the modifiers: Enter opens a single file
    this._controller.registerCommand('nav', ({ key }) => {
      const count = this._items.length;
      this._controller.setSelection(fanStep(this._controller.selection, key, this._edge, count));
    });
    this._controller.registerCommand('selectAll', () => {});
    this._controller.registerCommand('toggleFocus', () => {});
  }

  get controller() {
    return this._controller;
  }

  // The entries of the open fan, nearest the dock first. `cells[number]` holds
  // the entry's `icon` (what is clicked and hovered) and its `label`.
  // Selection restarts at the entry nearest the dock.
  setEntries(items, cells) {
    this._items = items;
    this._cells = cells.map(({ icon, label }) => ({
      icon,
      // the controller styles `.style` of a cell and `_nameLabel` under it;
      // an entry is not painted as a plate, so the cell is a stand-in whose
      // name label hands the pill's colour to the fan's own label
      styled: {
        style: '',
        _nameLabel: {
          set style(css) {
            label.style = fanLabelStyle(css);
          },
        },
        _nameBase: '',
      },
    }));
    cells.forEach(({ icon }, number) => this._wireEntry(icon, number));
    this._controller.setItems(items, fanShape(items.length), { reset: true });
  }

  _wireEntry(icon, number) {
    icon.connect('notify::hover', () => this._controller.onHover(number, icon.hover));
    for (const button of [Clutter.BUTTON_PRIMARY, Clutter.BUTTON_SECONDARY]) {
      // recognized on release, and cancelled once the pointer moved beyond the
      // drag threshold with the button down, so a drag is never a click
      const click = new Clutter.ClickGesture({ required_button: button });
      click.connect('recognize', () => this._clicked(number, button, Clutter.get_current_event()));
      icon.add_action(click);
    }
  }

  _clicked(number, button, event) {
    const action = entryPointerAction('click', button);
    if (!action || !this._items[number]) return;
    this._controller.setSelection({ focus: number, anchor: number, selected: [number] });
    if (action === 'activate') this._controller.openItems([this._items[number]]);
    else this._list.onItemContext(number, event);
  }

  // Whether a press landed on one of the entries (and so is theirs to handle).
  pressedEntry(actor) {
    return !!actor && this._cells.some(({ icon }) => icon.contains(actor));
  }

  // The backdrop's press: does it close the fan?
  pressCloses(actor) {
    return pressClosesFan(this.pressedEntry(actor));
  }

  // The list's key-press-event: Clutter.EVENT_STOP for a key the fan used.
  onKey(event) {
    return this._controller.onKey(event);
  }
}
