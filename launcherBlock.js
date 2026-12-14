'use strict';

// One group of the launcher screen: a translucent rounded plate with the
// group's heading and a grid of app tiles. The numbers come from
// appLibraryLayout.js; this only applies them. A block is built once for a list
// of apps and is kept while that list stays the same (see `signature`).

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';
import { LauncherTile } from './launcherTile.js';

// what identifies the apps a block shows, in order: equal signatures mean the
// block need not be rebuilt
// (a launcher edited in place keeps its id, so the name and icon count too)
export function signatureOf(group, iconSize) {
  const apps = group.apps.map((app) => `${app.id}=${app.name}=${app.iconKey ?? ''}`);
  return `${iconSize}:${group.title}:${apps.join('|')}`;
}

export const LauncherBlock = GObject.registerClass(
  class LauncherBlock extends St.Widget {
    // group: {key, title, apps: [{id, name, app}]}; iconSize in logical px
    _init(group, iconSize) {
      super._init({ style_class: 'd2da-launcher-block', reactive: true });
      this.key = group.key;
      this.signature = signatureOf(group, iconSize);
      this._header = new St.Label({
        text: group.title,
        style_class: 'd2da-launcher-header',
        y_align: Clutter.ActorAlign.CENTER,
      });
      this.add_child(this._header);
      this.tiles = group.apps.map((entry) => new LauncherTile(entry, iconSize));
      this.tiles.forEach((tile) => this.add_child(tile));
    }

    // whether the tiles still stand for these very apps (a rescan can hand out
    // new Shell.App objects for the same ids)
    holds(group) {
      return group.apps.every((entry, i) => this.tiles[i]?.app === entry.app);
    }

    // block: a layout block of appLibraryLayout.js, m: its metrics
    place(block, m) {
      this.set_position(block.x, block.y);
      this.set_size(block.w, block.h);
      this._header.set_position(m.blockPad + m.tileGapX, m.blockPad);
      this._header.set_size(block.w - 2 * (m.blockPad + m.tileGapX), m.headerHeight);
      const top = m.blockPad + m.headerHeight;
      this.tiles.forEach((tile, i) => {
        const at = block.tiles[i];
        tile.set_position(m.blockPad + at.x, top + at.y);
        tile.set_size(at.w, at.h);
      });
    }
  }
);
