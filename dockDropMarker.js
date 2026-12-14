// The insertion marker of a drop between dock items: a thin accent line in the
// gap where the dropped folder, app or link will stand. It is only drawn; the
// item it stands for appears when the drop lands.
//
// Accessed via: dropFeedback.js, for a drag over a gap of the dock.
//
// Assumptions: the marker sits in the UI group just under the drop layer so it
// never covers the helper's windows, and takes no input.

import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export class DockDropMarker {
  constructor(layer) {
    this._layer = layer;
    this._line = new St.Widget({
      name: 'd2daDropMarker',
      style_class: 'd2da-drop-marker',
      reactive: false,
      visible: false,
    });
    Main.layoutManager.uiGroup.add_child(this._line);
  }

  // rect: { x, y, w, h } in stage coordinates
  show({ x, y, w, h }) {
    if (!this._line.visible) {
      Main.layoutManager.uiGroup.set_child_below_sibling(this._line, this._layer);
      this._line.show();
    }
    this._line.set_position(x, y);
    this._line.set_size(w, h);
  }

  hide() {
    this._line.hide();
  }

  destroy() {
    this._line.destroy();
  }
}
