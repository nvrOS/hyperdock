'use strict';

// The interaction controller of a stack dropdown: the selection and the focus
// of its items, the keyboard, hover, click and type-to-select, and the look of
// the selected cells. It owns one `selection` (stackSelection.js) and turns
// Clutter events into the plain values the pure modules decide on
// (stackHotkeys.js `commandFor`, stackSelection.js, stackInteractionRules.js);
// nothing is decided here except what to call next.
//
// The panel talks to it through a handful of calls: `onKey` (the backdrop's
// key-press-event), `onCell` and `onHover` (every cell), `styleCell` (a cell
// was made). Later slices plug in without editing this file:
//   registerCommand(name, fn)  fn(cmd) handles a command of the hotkey map
//                              (copy, cut, paste, trash, rename, undo, ...); a
//                              command nobody handles is not consumed, so its
//                              key goes on to the Shell. fn may return false
//                              to say it did not use the key.
//   hasCommand(name), runCommand(name, extra)  the context menu enables an entry
//                              when its command has a handler and runs it as the
//                              keyboard would; true when the command was used
//   extendOptions(opts)        adds options after construction (a slice that needs
//                              the controller to exist before it can make them)
//   opts.decorateCell(number, actor)  after every restyle of a cell (cut dimming)
//   setPreview(ctrl)           the Quick Look overlay, see below
//   setMode(mode)              'browse' | 'preview' | 'rename' | 'menu'; the
//                              slice that owns the mode sets it and sets it back
//   opts.preKey(press)         called before the hotkey map; true = consumed
//   opts.activate(item, i)     opens one of the items being opened, i = 0 first
//   opts.stackContext          { kind: 'folder' | 'recents', writable } or a
//                              function returning it (default: folder when the
//                              stack has a path, never writable)
//   opts.clipboardHasFiles     function: does the clipboard hold files (Ctrl+V)
//   opts.onSelectionChange(sel)  after every change (the caption)
//   opts.onDragStart({numbers, uris, event})  kept as `onDragStart` for the drag-out slice
//   opts.cells                 { forEachCell, cellActor, ensureVisible } of the
//                              view (default: the panel's StackContent; the fan
//                              passes its own)
// Quick Look controller: { open(items, focusNumber, counted), update(focusNumber),
// close(), isOpen } with items [{ number, uri, path, name, mime }].

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { commandFor, layoutLacksLatin } from './stackHotkeys.js';
import {
  HoverTrail,
  PointerGate,
  TypeBuffer,
  cellStyle,
  clickAction,
  nameStyle,
  previewScope,
  previewStep,
  printableText,
  sameSelection,
} from './stackInteractionRules.js';
import {
  actTargets,
  applyNav,
  clickSelect,
  hoverSelect,
  initialSelection,
  reconcile,
  selectAll,
  toggleFocus,
  typeSelect,
} from './stackSelection.js';

const MODES = ['browse', 'preview', 'rename', 'menu'];
const { ModifierType } = Clutter;

// the system accent colour's nick ('blue', ...), null when the Shell gives none
function accentNick() {
  const accent = St.Settings.get().accent_color;
  const nicks = St.SystemAccentColor ?? {};
  const key = Object.keys(nicks).find((name) => nicks[name] === accent);
  return key ? key.toLowerCase() : null;
}

const pointerPosition = () => global.get_pointer().slice(0, 2);

function previewItem(item, number) {
  const path = item.path ?? '';
  return {
    number,
    uri: path ? GLib.filename_to_uri(path, null) : '',
    path,
    name: item.name ?? '',
    mime: item.type ?? '',
  };
}

// the active input source's id ('us', 'ru', 'us+dvorak'), undefined when the
// input source manager is not up
const currentLayoutId = () => Main.inputSourceManager?.currentSource?.id;

// a Clutter key event as the `press` of stackHotkeys.commandFor
export function pressOf(event) {
  const state = event.get_state();
  const symbol = event.get_key_symbol();
  return {
    key: Clutter.keyval_name(symbol) ?? '',
    keycode: event.get_key_code(),
    ctrl: !!(state & ModifierType.CONTROL_MASK),
    shift: !!(state & ModifierType.SHIFT_MASK),
    alt: !!(state & ModifierType.MOD1_MASK),
    super: !!(state & (ModifierType.SUPER_MASK | ModifierType.META_MASK)),
    text: printableText(Clutter.keysym_to_unicode(symbol)),
    latinFree: layoutLacksLatin(currentLayoutId()),
  };
}

export class StackInteraction {
  constructor({ panel, stack, items, shape, opts = {} }) {
    this._panel = panel;
    this._stack = stack;
    this._items = items;
    this._shape = shape;
    this._opts = opts;
    this.onDragStart = opts.onDragStart ?? null;
    this._mode = 'browse';
    this._sel = initialSelection(shape);
    this._hover = -1;
    this._typed = new TypeBuffer();
    this._preview = null;
    this._previewNumbers = [];
    this._previewCounted = false;
    this._previewFocus = -1;
    this._commands = new Map();
    this._accent = accentNick();
    this._gate = new PointerGate(pointerPosition());
    this._trail = new HoverTrail();
    this._registerBuiltins();

    const settings = St.Settings.get();
    this._accentWatch = settings.connect('notify::accent-color', () => {
      this._accent = accentNick();
      this.restyle();
    });
    panel.connect('destroy', () => this.destroy());
    this._watchScroll();
  }

  destroy() {
    if (this._accentWatch) St.Settings.get().disconnect(this._accentWatch);
    this._accentWatch = 0;
    this._typed.reset();
  }

  // ---- state ---------------------------------------------------------------

  get mode() {
    return this._mode;
  }

  setMode(mode) {
    if (!MODES.includes(mode)) throw new Error(`unknown interaction mode '${mode}'`);
    this._mode = mode;
  }

  get selection() {
    return this._sel;
  }

  // the items of the view, in reading order (a cell's number indexes it)
  get items() {
    return this._items;
  }

  extendOptions(opts) {
    Object.assign(this._opts, opts);
  }

  reveal(number) {
    this._reveal(number);
  }

  // The actor of cell `number`, scrolled to and made now when the content
  // builds its cells lazily; null when it cannot be (the fan keeps all of them)
  realize(number) {
    const cells = this._cells();
    if (cells?.realize) return cells.realize(number);
    this._reveal(number);
    return this.cellActor(number);
  }

  cellActor(number) {
    return this._cells()?.cellActor(number) ?? null;
  }

  setSelection(sel) {
    const old = this._sel;
    if (sameSelection(old, sel)) return;
    this._sel = sel;
    const was = new Set(old.selected);
    const is = new Set(sel.selected);
    const touched = new Set([...was, ...is, old.focus, sel.focus]);
    for (const number of touched) {
      const same =
        was.has(number) === is.has(number) && (old.focus === number) === (sel.focus === number);
      if (!same) this._restyleCell(number);
    }
    this._opts.onSelectionChange?.(sel);
  }

  selectedItems() {
    return actTargets(this._sel)
      .map((number) => this._items[number])
      .filter(Boolean);
  }

  // The view's items changed: keep what is still there (reconcile), or with
  // `reset` (the Grid navigated into another folder) start over from the
  // default selection of the new items.
  setItems(items, shape, { reset = false } = {}) {
    this._items = items;
    this._shape = shape;
    this._hover = -1;
    this._typed.reset();
    this._sel = reset ? initialSelection(shape) : reconcile(this._sel, shape);
    this._gate.acknowledge(pointerPosition());
    this._watchScroll();
    this.restyle();
    this._opts.onSelectionChange?.(this._sel);
  }

  // ---- look ----------------------------------------------------------------

  styleFor(number) {
    return cellStyle(
      {
        selected: this._sel.selected.includes(number),
        focused: this._sel.focus === number,
        hovered: this._hover === number,
      },
      this._accent
    );
  }

  // Styles one cell actor: its own base style (`_baseStyle`) plus the selection
  // look, and the name under its icon (`_nameLabel`, `_nameBase`) when it has one.
  styleCell(number, actor) {
    actor.style = (actor._baseStyle ?? '') + this.styleFor(number);
    if (actor._nameLabel) {
      const pill = nameStyle(this._sel.selected.includes(number), this._accent);
      actor._nameLabel.style = (actor._nameBase ?? '') + pill;
    }
    this._opts.decorateCell?.(number, actor);
  }

  restyle() {
    this._cells()?.forEachCell((number, actor) => this.styleCell(number, actor));
  }

  _restyleCell(number) {
    const actor = this._cells()?.cellActor(number);
    if (actor) this.styleCell(number, actor);
  }

  _cells() {
    return this._opts.cells ?? this._panel._content;
  }

  _reveal(number) {
    if (number >= 0) this._cells()?.ensureVisible(number);
  }

  // The content moving under a stationary pointer is not pointer motion:
  // note where the pointer is whenever the scroll position changes.
  _watchScroll() {
    const adjustment = this._cells()?.actor?.vadjustment;
    if (!adjustment || adjustment === this._watched) return;
    this._watched = adjustment;
    // never disconnected: the scroll view disposes its adjustment with its handlers
    adjustment.connect('notify::value', () => this._gate.acknowledge(pointerPosition()));
  }

  // ---- pointer -------------------------------------------------------------

  // A cell was clicked: `button` is the pointer button, `event` the click's
  // Clutter event (modifiers and click count).
  onCell(number, button, event) {
    if (this._mode !== 'browse') return;
    const state = event?.get_state() ?? 0;
    const action = clickAction({
      button,
      ctrl: !!(state & ModifierType.CONTROL_MASK),
      shift: !!(state & ModifierType.SHIFT_MASK),
      clickCount: event?.get_click_count?.() ?? 1,
    });
    if (action?.kind === 'select') {
      const base = this._trail.baseFor(this._sel, number);
      const { selection, open } = clickSelect(base, number, action.mods, this._shape);
      this.setSelection(selection);
      if (open) this.openItems([this._items[number]]);
    } else if (action?.kind === 'openSelected') {
      this.openItems(this.selectedItems());
    } else if (action?.kind === 'context') {
      // an item outside the selection becomes the selection first
      if (!this._sel.selected.includes(number)) {
        this.setSelection(clickSelect(this._sel, number, {}, this._shape).selection);
      }
      this._commands.get('contextMenu')?.({ command: 'contextMenu', number, event });
    }
  }

  // The pointer entered (or left) a cell. Entering selects it, but only after
  // real pointer motion, and never over a multi-selection (hoverSelect).
  onHover(number, hovered = true) {
    if (!hovered) {
      if (this._hover !== number) return;
      this._hover = -1;
      this._restyleCell(number);
      return;
    }
    const previous = this._hover;
    this._hover = number;
    if (this._mode === 'browse' && this._gate.moved(pointerPosition())) {
      const before = this._sel;
      this.setSelection(hoverSelect(before, number, this._shape));
      if (this._sel !== before) this._trail.hovered(before, this._sel, number);
    }
    if (previous >= 0 && previous !== number) this._restyleCell(previous);
    this._restyleCell(number);
  }

  // ---- keyboard ------------------------------------------------------------

  // The backdrop's key-press-event: Clutter.EVENT_STOP for a key the dropdown
  // used, EVENT_PROPAGATE for everything else (Super, layout switch, modifiers,
  // commands nobody handles).
  onKey(event) {
    if (this._mode === 'preview' && this._preview && !this._preview.isOpen) this._mode = 'browse';
    const press = pressOf(event);
    if (this._opts.preKey?.(press)) return Clutter.EVENT_STOP;
    const cmd = commandFor(press, this._context());
    if (!cmd) return Clutter.EVENT_PROPAGATE;
    const handler = this._commands.get(cmd.command);
    if (!handler || handler(cmd) === false) return Clutter.EVENT_PROPAGATE;
    return Clutter.EVENT_STOP;
  }

  registerCommand(name, fn) {
    this._commands.set(name, fn);
  }

  // Whether a command has a handler, and running one by name; the context
  // menu enables an entry only when its command has one.
  hasCommand(name) {
    return this._commands.has(name);
  }

  runCommand(name, extra = {}) {
    const handler = this._commands.get(name);
    return !!handler && handler({ command: name, ...extra }) !== false;
  }

  get hasPreview() {
    return !!this._preview;
  }

  _context() {
    const given = this._opts.stackContext;
    const stack =
      (typeof given === 'function' ? given() : given) ?? {
        kind: this._stack.path ? 'folder' : 'recents',
        writable: false,
      };
    return {
      mode: this._mode,
      stack,
      hasSelection: actTargets(this._sel).length > 0,
      clipboardHasFiles: !!this._opts.clipboardHasFiles?.(),
    };
  }

  _registerBuiltins() {
    const on = (name, fn) => this.registerCommand(name, fn);
    on('nop', () => {});
    on('close', () => this._panel.close());
    on('nav', ({ key, shift, ctrl }) => {
      this.setSelection(applyNav(this._sel, key, { shift, ctrl }, this._shape));
      this._reveal(this._sel.focus);
    });
    on('selectAll', () => {
      this.setSelection(selectAll(this._shape));
      this._reveal(this._sel.focus);
    });
    on('toggleFocus', () => this.setSelection(toggleFocus(this._sel)));
    on('open', () => {
      this._closePreview();
      this.openItems(this.selectedItems());
    });
    on('typeSelect', ({ text }) => this._typeSelect(text));
    on('quickLook', () => this._openPreview());
    on('closePreview', () => this._closePreview());
    on('previewPrev', () => this._stepPreview(-1));
    on('previewNext', () => this._stepPreview(1));
  }

  _typeSelect(text) {
    const buffer = this._typed.push(text, GLib.get_monotonic_time() / 1000);
    const names = this._items.map((item) => item.name ?? '');
    const found = typeSelect(names, buffer, this._sel.focus);
    if (found < 0) return;
    this.setSelection({ focus: found, anchor: found, selected: [found] });
    this._reveal(found);
  }

  // ---- opening -------------------------------------------------------------

  // Opens every item (a file in its app, a recent app starts); the first one
  // closes the dropdown (`activate` of the panel), the rest follow it.
  openItems(items) {
    const activate = this._opts.activate ?? ((item, index) => this._panel._open(item, index));
    items.forEach((item, index) => activate(item, index));
  }

  // ---- Quick Look ----------------------------------------------------------

  setPreview(ctrl) {
    this._preview = ctrl;
  }

  _openPreview() {
    if (!this._preview) return false;
    const scope = previewScope(this._sel, this._items.length);
    this._previewNumbers = scope.numbers;
    this._previewCounted = scope.counted;
    this._previewFocus = scope.focus;
    const shown = scope.numbers.map((n) => previewItem(this._items[n], n));
    this._preview.open(shown, scope.focus, scope.counted);
    this._mode = 'preview';
    return true;
  }

  _closePreview() {
    if (this._mode !== 'preview') return;
    this._preview?.close();
    this._mode = 'browse';
  }

  _stepPreview(delta) {
    if (!this._preview) return false;
    const focus = previewStep(this._previewNumbers, this._previewFocus, delta);
    if (focus < 0) return;
    this._preview.update(focus);
    this.previewMoved(focus);
  }

  // The preview itself moved to item `number` (its own keys or buttons): follow
  // it without calling update(). One selected item: the focus moves in the stack too.
  previewMoved(number) {
    this._previewFocus = number;
    if (this._previewCounted) return;
    this.setSelection({ focus: number, anchor: number, selected: [number] });
    this._reveal(number);
  }
}
