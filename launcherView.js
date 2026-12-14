'use strict';

// The launcher screen's widgets (docs/LAUNCHER_SCREEN.md): a translucent
// backdrop over one monitor, a search entry at the top and, in a scroll view, the
// group blocks in columns. Which apps are in which group is appLibraryGroups.js,
// where everything goes is appLibraryLayout.js; this applies the numbers.
//
// Built once and kept: a block is rebuilt only when its list of apps changed
// (launcherBlock.js signatureOf), a layout pass only moves them. Keyboard focus
// stays on the search entry, so typing searches at once; the arrow keys move a
// selection over the tiles instead of the text cursor.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';
import { buildGroups } from './appLibraryGroups.js';
import {
  clearOfDocks,
  firstTile,
  jumpGroup,
  layoutScreen,
  moveSelection,
  scrollToReveal,
  tileRect,
} from './appLibraryLayout.js';
import { LauncherBlock, signatureOf } from './launcherBlock.js';

// logical px
const SEARCH_WIDTH = 520;
const SEARCH_HEIGHT = 46;
const TOP_GAP = 28;
const BELOW_SEARCH = 24;
const BOTTOM_GAP = 32;
const RESULTS_WIDTH = 1100;
const REVEAL_PAD = 12;

const ARROWS = {
  [Clutter.KEY_Left]: 'left',
  [Clutter.KEY_Right]: 'right',
  [Clutter.KEY_Up]: 'up',
  [Clutter.KEY_Down]: 'down',
};
const ENTER = new Set([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_ISO_Enter]);

export const LauncherView = GObject.registerClass(
  class LauncherView extends St.Widget {
    // host: { catalog, options(), activate(tile, button), close() }
    _init(host) {
      super._init({
        name: 'd2daLauncher',
        style_class: 'd2da-launcher',
        reactive: true,
        visible: false,
      });
      this._host = host;
      this._blocks = [];
      this._layout = null;
      this._selected = null;
      this._geometry = null;
      this._query = '';
      this._buildChrome();
      this._connectInput();
    }

    _buildChrome() {
      this._entry = new St.Entry({
        style_class: 'd2da-launcher-search',
        hint_text: 'Search apps',
        can_focus: true,
        track_hover: true,
      });
      this._entry.set_primary_icon(new St.Icon({ icon_name: 'edit-find-symbolic' }));
      this._scroll = new St.ScrollView({
        style_class: 'd2da-launcher-scroll',
        hscrollbar_policy: St.PolicyType.NEVER,
        vscrollbar_policy: St.PolicyType.AUTOMATIC,
        overlay_scrollbars: true,
      });
      this._content = new St.Widget({ reactive: true });
      // a scroll view takes a scrollable child: a box, which holds the blocks' canvas
      const holder = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL });
      holder.add_child(this._content);
      this._scroll.set_child(holder);
      this._empty = new St.Label({
        text: 'No apps found',
        style_class: 'd2da-launcher-header',
        visible: false,
      });
      this._content.add_child(this._empty);
      this.add_child(this._scroll);
      this.add_child(this._entry);
    }

    _connectInput() {
      const text = this._entry.clutter_text;
      text.connect('key-press-event', (_actor, event) => this._onKey(event));
      text.connect('text-changed', () => this._onQuery(text.get_text()));
      // a click on the empty backdrop closes; a press on a block or the entry is
      // left alone (St.Button is a click gesture that an ancestor's STOP cancels)
      this.connect('button-press-event', (_actor, event) => {
        if (!this._isBackground(global.stage.get_event_actor(event))) {
          return Clutter.EVENT_PROPAGATE;
        }
        this._host.close();
        return Clutter.EVENT_STOP;
      });
    }

    _isBackground(actor) {
      for (let node = actor; node && node !== this; node = node.get_parent()) {
        if (node instanceof LauncherBlock || node === this._entry) return false;
        if (node instanceof St.ScrollBar) return false;
      }
      return true;
    }

    // ---- geometry -------------------------------------------------------

    // monitor, work: {x, y, w, h} on the stage; docks: rects over the work area
    present({ monitor, work, docks, scale, light }) {
      const area = clearOfDocks(work, docks);
      this._geometry = { monitor, area, scale };
      if (light) this.add_style_class_name('light');
      else this.remove_style_class_name('light');
      this.set_position(monitor.x, monitor.y);
      this.set_size(monitor.w, monitor.h);
      this._placeChrome();
      this._clearSearch();
      this.rebuild();
      this._scroll.vadjustment.set_value(0);
    }

    _placeChrome() {
      const { monitor, area, scale } = this._geometry;
      const width = Math.min(SEARCH_WIDTH * scale, area.w - 32 * scale);
      const top = area.y - monitor.y + TOP_GAP * scale;
      this._entry.set_size(width, SEARCH_HEIGHT * scale);
      this._entry.set_position(area.x - monitor.x + (area.w - width) / 2, top);
      const below = top + (SEARCH_HEIGHT + BELOW_SEARCH) * scale;
      this._scroll.set_position(area.x - monitor.x, below);
      this._scroll.set_size(area.w, area.y + area.h - monitor.y - below);
    }

    // ---- content --------------------------------------------------------

    _groups() {
      const options = this._host.options();
      if (this._query) {
        return [{ key: 'results', title: 'Results', apps: this._host.catalog.search(this._query) }]
          .filter((group) => group.apps.length);
      }
      return buildGroups(this._host.catalog.apps(), {
        recentCount: options.recentCount,
        frequentCount: options.frequentCount,
        order: options.order,
      });
    }

    // bring the blocks and their places up to date with the apps and settings
    rebuild() {
      if (!this._geometry) return;
      this._tileAt(this._selected)?.setSelected(false);
      this._selected = null;
      const groups = this._groups();
      const iconSize = this._host.options().iconSize;
      const kept = new Map(this._blocks.map((block) => [block.signature, block]));
      this._blocks = groups.map((group) => {
        const signature = signatureOf(group, iconSize);
        const cached = kept.get(signature);
        const block = cached?.holds(group) ? cached : this._newBlock(group, iconSize);
        if (block === cached) kept.delete(signature);
        return block;
      });
      kept.forEach((block) => block.destroy());
      this._blocks.forEach((block) => {
        if (!block.get_parent()) this._content.add_child(block);
      });
      this.setInteractive(this._interactive !== false);
      this._empty.visible = !groups.length;
      this._placeBlocks(groups);
      this._selectInitial();
    }

    _newBlock(group, iconSize) {
      const block = new LauncherBlock(group, iconSize);
      block.tiles.forEach((tile) => {
        tile.connect('activated', (_tile, button) => this._host.activate(tile, button));
        // the menu's grab gives the keyboard back: typing goes to the search again
        tile.connect('menu-state-changed', (_tile, open) => {
          if (!open) this.focusSearch();
        });
      });
      return block;
    }

    _placeBlocks(groups) {
      const { area, scale } = this._geometry;
      const options = this._host.options();
      const results = !!this._query;
      this._layout = layoutScreen(
        groups.map((group) => ({ key: group.key, count: group.apps.length })),
        {
          width: area.w,
          columns: results ? 1 : options.columns,
          iconSize: options.iconSize,
          scale,
          maxWidth: results ? RESULTS_WIDTH : undefined,
        }
      );
      const { metrics } = this._layout;
      this._layout.blocks.forEach((block, i) => this._blocks[i].place(block, metrics));
      this._content.set_size(area.w, this._layout.contentHeight + BOTTOM_GAP * scale);
      this._empty.set_position(area.w / 2 - this._empty.width / 2, 40 * scale);
    }

    // ---- search ---------------------------------------------------------

    _clearSearch() {
      this._query = '';
      this._entry.set_text('');
    }

    _onQuery(text) {
      const query = text.trim();
      if (query === this._query) return;
      this._query = query;
      this.rebuild();
      this._scroll.vadjustment.set_value(0);
    }

    // searching selects the first result, so Enter launches it
    _selectInitial() {
      this._select(this._query ? firstTile(this._layout) : null);
    }

    // ---- selection and keys ---------------------------------------------

    _tileAt(selection) {
      return selection ? this._blocks[selection.block]?.tiles[selection.tile] : null;
    }

    _select(selection) {
      this._tileAt(this._selected)?.setSelected(false);
      this._selected = selection;
      this._tileAt(selection)?.setSelected(true);
      if (selection) this._reveal(selection);
    }

    _reveal({ block, tile }) {
      const rect = tileRect(this._layout, block, tile);
      const adjustment = this._scroll.vadjustment;
      const pad = REVEAL_PAD * this._geometry.scale;
      adjustment.set_value(
        scrollToReveal(adjustment.value, adjustment.page_size, adjustment.upper, rect, pad)
      );
    }

    selectedTile() {
      return this._tileAt(this._selected);
    }

    _onKey(event) {
      const symbol = event.get_key_symbol();
      if (symbol === Clutter.KEY_Escape) return this._onEscape();
      if (ENTER.has(symbol)) return this._onEnter();
      if (symbol === Clutter.KEY_Tab || symbol === Clutter.KEY_ISO_Left_Tab) {
        return this._onTab(symbol === Clutter.KEY_Tab ? 1 : -1);
      }
      const direction = ARROWS[symbol];
      return direction ? this._onArrow(direction) : Clutter.EVENT_PROPAGATE;
    }

    // the first Escape clears a search, the next one closes the screen
    _onEscape() {
      if (this._query) this._entry.set_text('');
      else this._host.close();
      return Clutter.EVENT_STOP;
    }

    _onEnter() {
      const tile = this.selectedTile();
      if (tile) this._host.activate(tile, 1);
      return Clutter.EVENT_STOP;
    }

    _onTab(step) {
      this._select(jumpGroup(this._layout, this._selected, step));
      return Clutter.EVENT_STOP;
    }

    _onArrow(direction) {
      if (!this._layout.blocks.length) return Clutter.EVENT_STOP;
      const next = this._selected
        ? moveSelection(this._layout, this._selected, direction)
        : firstTile(this._layout);
      this._select(next);
      return Clutter.EVENT_STOP;
    }

    // ---- lifecycle ------------------------------------------------------

    // whether the tiles take the pointer: off while the screen is fading out or
    // waiting off-stage (the view's own `reactive` does not reach its children)
    setInteractive(interactive) {
      this._interactive = interactive;
      this._blocks.forEach((block) => block.tiles.forEach((tile) => (tile.reactive = interactive)));
    }

    focusSearch() {
      this._entry.grab_key_focus();
    }

    closeMenus() {
      this._blocks.forEach((block) => block.tiles.forEach((tile) => tile.closeMenu()));
    }
  }
);
