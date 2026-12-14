'use strict';

// stackBand.js - the rubber band of a Grid dropdown
// (docs/STACKS.md, "Rubber band in the Grid"): press on the empty background,
// drag, and the cells the rectangle touches become the selection; Ctrl adds to the selection
// the press found. A press on a cell is not ours: the cell's own drag (file
// drag-out) and click handle it.
//
// The geometry and the selection rules are stackRubberBand.js and stackHit.js
// (pure, checked); this module is the event plumbing. While a band is armed the
// pointer is followed through the panel's capture phase (the panel is the
// modal grab, so every pointer event reaches it whatever is under the pointer,
// even outside the dropdown), the events that would make the cells under a
// drawn band hover-select are held back, a pointer at the top or bottom edge
// scrolls the content, and a release ends it. Escape cannot be seen there (the
// panel holds the key focus, so it is the target of key presses, not a
// bystander of them): the panel's key handler asks `handleKey` first.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import { cellAt } from './stackHit.js';
import { autoScrollStep, bandSelection, cellsTouched, dragStarted, rectFromPoints } from './stackRubberBand.js';

// ms between scroll steps of a band held at the edge
const SCROLL_TICK = 30;

export class StackBand {
  // panel: the modal grab actor; content: the StackContent; selection:
  // { get(), set(selection) } the dropdown's selection
  constructor({ panel, content, selection }) {
    this._panel = panel;
    this._content = content;
    this._selection = selection;
    this._press = content.canvas.connect('button-press-event', (actor, evt) => this._onPress(evt));
    this._active = null;
  }

  // Whether a press has started a band that is armed or drawn.
  get busy() {
    return this._active !== null;
  }

  _onPress(evt) {
    if (this._active || evt.get_button() !== Clutter.BUTTON_PRIMARY) return Clutter.EVENT_PROPAGATE;
    if (global.stage.get_event_actor(evt) !== this._content.canvas) return Clutter.EVENT_PROPAGATE;
    const [x, y] = evt.get_coords();
    const from = this._content.layoutPoint(x, y);
    // a press the grid has a cell for is that cell's (the layout rects cover
    // what an actor of a cell not made yet would)
    if (!from || cellAt(this._content.layout.cells, from.x, from.y)) return Clutter.EVENT_PROPAGATE;
    this._active = { from, stage: { x, y }, base: this._selection.get(), drawn: false, tick: 0, ctrl: false, edgeFree: false };
    this._capture = this._panel.connect('captured-event', (actor, e) => this._onEvent(e));
    return Clutter.EVENT_PROPAGATE;
  }

  _onEvent(evt) {
    const band = this._active;
    if (!band) return Clutter.EVENT_PROPAGATE;
    switch (evt.type()) {
      case Clutter.EventType.MOTION: {
        const [x, y] = evt.get_coords();
        band.stage = { x, y };
        band.ctrl = (evt.get_state() & Clutter.ModifierType.CONTROL_MASK) !== 0;
        this._update();
        return band.drawn ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
      }
      case Clutter.EventType.BUTTON_RELEASE:
        this._end(false);
        return Clutter.EVENT_STOP;
      case Clutter.EventType.ENTER:
      case Clutter.EventType.LEAVE:
        // the cells the band sweeps over must not hover-select under it
        return band.drawn ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
      default:
        return Clutter.EVENT_PROPAGATE;
    }
  }

  // A key press while a band is armed; true when it ended a drawn band (Escape
  // puts the selection back and the dropdown stays open). A band that was only
  // pressed and not moved is ended too, but Escape then closes the dropdown as
  // it does without one.
  handleKey(press) {
    if (!this._active || press.key !== 'Escape') return false;
    const drawn = this._active.drawn;
    this._end(true);
    return drawn;
  }

  // The band follows the pointer: the rectangle, the cells it touches and the
  // selection they give; the first time past the threshold it is drawn.
  _update() {
    const band = this._active;
    const to = this._content.layoutPoint(band.stage.x, band.stage.y);
    if (!to) return;
    if (!band.drawn) {
      if (!dragStarted(band.from, to)) return;
      band.drawn = true;
      // a press that began inside an edge zone (a batch header is shorter than
      // the zone) must not scroll before the pointer has left it
      band.edgeFree = autoScrollStep(to.y, ...this._windowOf()) === 0;
      band.tick = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SCROLL_TICK, () => this._scrollTick());
    }
    const rect = rectFromPoints(band.from, to);
    this._content.setBand(rect);
    // a drag exactly along one axis has no height or width: a pixel of it still sweeps
    const swept = { ...rect, w: Math.max(rect.w, 1), h: Math.max(rect.h, 1) };
    this._selection.set(bandSelection(band.base, cellsTouched(this._content.layout.cells, swept), { ctrl: band.ctrl }));
  }

  _scrollTick() {
    const band = this._active;
    if (!band) return GLib.SOURCE_REMOVE;
    const at = this._content.layoutPoint(band.stage.x, band.stage.y);
    if (!at) return GLib.SOURCE_CONTINUE;
    const step = autoScrollStep(at.y, ...this._windowOf());
    if (step === 0) band.edgeFree = true;
    if (step !== 0 && band.edgeFree && this._content.scrollBy(step)) this._update();
    return GLib.SOURCE_CONTINUE;
  }

  // [top, height] of the window the scroll view shows, in layout px
  _windowOf() {
    const { top, height } = this._content.viewWindow();
    return [top, height];
  }

  // Escape (`cancel`) puts the selection back to what the press found.
  _end(cancel) {
    const band = this._active;
    if (!band) return;
    this._active = null;
    this._panel.disconnect(this._capture);
    this._capture = 0;
    if (band.tick) GLib.source_remove(band.tick);
    this._content.setBand(null);
    // repainting also gives the cells the hover they were kept from during the band
    if (band.drawn) this._selection.set(cancel ? band.base : this._selection.get());
  }

  destroy() {
    this._end(false);
    this._content.canvas.disconnect(this._press);
  }
}
