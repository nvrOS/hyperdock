'use strict';

// When the apps icon's pile picture must be drawn, as a pure class (no gi://
// imports) so tests/app_grid_pile_render_check.js runs it under plain gjs.
// The picture is drawn in a separate process that can fail (no gjs, a broken
// icon file, a killed process) and then reports nothing. A signature is
// therefore only "shown" once its picture arrived; one that is still unanswered
// after `timeoutMs` counts as failed and is asked for again on the next
// refresh. Only one picture is asked for at a time, so an arrival always
// belongs to the signature asked for last.

export const RENDER_TIMEOUT_MS = 15_000;

export class RenderGate {
  constructor(timeoutMs = RENDER_TIMEOUT_MS) {
    this._timeoutMs = timeoutMs;
    this.reset();
  }

  // forget everything: the picture is gone (the pile is destroyed or turned off)
  reset() {
    this._shown = null;
    this._asked = null;
    this._askedAt = 0;
    this._wanted = null;
  }

  // the picture for `signature` is wanted; true when a draw must start now
  want(signature, now) {
    this._wanted = signature;
    return this._next(now);
  }

  // the asked picture arrived; true when the wish moved on meanwhile and the
  // newer picture must be drawn now
  arrived(now) {
    if (this._asked === null) return false;
    this._shown = this._asked;
    this._asked = null;
    return this._next(now);
  }

  _next(now) {
    const drawing = this._asked !== null && now - this._askedAt < this._timeoutMs;
    if (drawing || this._wanted === this._shown) return false;
    this._asked = this._wanted;
    this._askedAt = now;
    return true;
  }
}
