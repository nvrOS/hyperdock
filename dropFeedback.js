// What the dock shows while a drag hovers: over an item that takes it, an accent
// ring around the item and the dock label saying what a drop does ("Move to
// Downloads"); over a gap between items, the insertion marker. A place that
// refuses shows nothing; its refusal is the drag cursor, which the drop helper
// sets.
//
// Accessed via: fileDrops.js, on every drag position.
//
// Assumptions: the ring lives in the UI group just under the drop layer, so it
// never sits above the helper's windows; the label is the St.Label of the
// DashItemContainer, restored when the drag leaves the item.

import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { DockDropMarker } from './dockDropMarker.js';

const RING_PAD = 4;

export class DropFeedback {
  constructor(layer) {
    this._layer = layer;
    this._item = null;
    this._label = null;
    this._savedText = null;
    this._ring = new St.Widget({
      name: 'd2daDropRing',
      style_class: 'd2da-drop-ring',
      reactive: false,
      visible: false,
    });
    Main.layoutManager.uiGroup.add_child(this._ring);
    this._marker = new DockDropMarker(layer);
  }

  // the insertion marker of a gap between items; rect as DockDropMarker.show
  showMarker(rect) {
    this._clearItem();
    this._marker.show(rect);
  }

  // `text` replaces the item's label while it is the target
  show(item, text) {
    this._marker.hide();
    if (item !== this._item) {
      this._restoreLabel();
      this._item = item;
      this._label = item._label ?? null;
      this._savedText = this._label?.text ?? null;
      this._label?.connectObject('destroy', () => (this._label = null), this);
      Main.layoutManager.uiGroup.set_child_below_sibling(this._ring, this._layer);
      this._ring.show();
    }
    if (this._label && this._label.text !== text) this._label.text = text;
    this.follow();
  }

  // the item magnifies and slides while the pointer moves
  follow() {
    if (!this._item) return;
    const renderer = this._item._renderer ?? this._item;
    const [x, y] = renderer.get_transformed_position();
    const [w, h] = renderer.get_transformed_size();
    if ([x, y, w, h].some(Number.isNaN)) return;
    this._ring.set_position(Math.round(x) - RING_PAD, Math.round(y) - RING_PAD);
    this._ring.set_size(Math.round(w) + 2 * RING_PAD, Math.round(h) + 2 * RING_PAD);
  }

  clear() {
    this._clearItem();
    this._marker.hide();
  }

  destroy() {
    this.clear();
    this._ring.destroy();
    this._marker.destroy();
  }

  _clearItem() {
    this._restoreLabel();
    this._item = null;
    this._ring.hide();
  }

  _restoreLabel() {
    if (this._label && this._savedText !== null) this._label.text = this._savedText;
    this._label?.disconnectObject(this);
    this._label = null;
    this._savedText = null;
  }
}
