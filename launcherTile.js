'use strict';

// One app on the launcher screen: its icon over its name (one line, ellipsis),
// a click launches it, a right click or a long press opens the Shell's own app
// menu, and it can be dragged onto the dock to pin it (the dock's Dash accepts a
// drag whose source has `app`, as the Overview's app grid does).

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Fav from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { AppMenu } from 'resource:///org/gnome/shell/ui/appMenu.js';

// the wording of the dock's menus (the Shell says "Pin to Dash" / "Unpin")
const PIN_LABEL = 'Add to Dock';
const UNPIN_LABEL = 'Remove from Dock';
const DETAILS_LABEL = 'Show Details';

// The Shell's app menu with this screen's wording.
function newAppMenu(tile, app) {
  const menu = new AppMenu(tile, St.Side.TOP, {
    favoritesSection: true,
    showSingleWindows: true,
  });
  const update = menu._updateFavoriteItem.bind(menu);
  menu._updateFavoriteItem = () => {
    update();
    const item = menu._toggleFavoriteItem;
    if (!item.visible) return;
    const pinned = Fav.getAppFavorites().isFavorite(app.get_id());
    item.label.text = pinned ? UNPIN_LABEL : PIN_LABEL;
  };
  menu._detailsItem.label.text = DETAILS_LABEL;
  menu.setApp(app);
  return menu;
}

export const LauncherTile = GObject.registerClass(
  {
    Signals: {
      // button: the mouse button that clicked (1 primary, 2 middle)
      activated: { param_types: [GObject.TYPE_UINT] },
      'menu-state-changed': { param_types: [GObject.TYPE_BOOLEAN] },
    },
  },
  class LauncherTile extends St.Button {
    // entry: {id, name, app}; iconSize in logical px
    _init(entry, iconSize) {
      super._init({
        style_class: 'd2da-launcher-tile',
        reactive: true,
        can_focus: false,
        track_hover: true,
        button_mask: St.ButtonMask.ONE | St.ButtonMask.TWO,
      });
      this.app = entry.app;
      this.id = entry.id;
      this._iconSize = iconSize;
      this._menu = null;
      this._menuManager = null;
      this._buildContent(entry.name);
      this._wireGestures();
      this._delegate = this;
      this._draggable = DND.makeDraggable(this, { timeoutThreshold: 200 });
      this._wireDragLifecycle();
    }

    // The Dash prepares its drop target (the placeholder, the empty-dock target)
    // on the Overview's item-drag signals, which makeDraggable() does not send.
    _wireDragLifecycle() {
      this._dragging = false;
      this._draggable.connectObject(
        'drag-begin',
        () => {
          this._dragging = true;
          Main.overview.beginItemDrag(this);
        },
        'drag-cancelled',
        () => Main.overview.cancelledItemDrag(this),
        'drag-end',
        () => {
          this._dragging = false;
          Main.overview.endItemDrag(this);
        },
        this
      );
      this.connect('destroy', () => {
        if (this._dragging) Main.overview.endItemDrag(this);
      });
    }

    _buildContent(name) {
      const box = new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        x_expand: true,
        y_expand: true,
      });
      this._icon = this.app.create_icon_texture(this._iconSize);
      this._icon.x_align = Clutter.ActorAlign.CENTER;
      this._icon.y_align = Clutter.ActorAlign.CENTER;
      this._label = new St.Label({
        text: name,
        style_class: 'd2da-launcher-label',
        x_align: Clutter.ActorAlign.FILL,
        x_expand: true,
      });
      this._label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
      this._label.clutter_text.x_align = Clutter.ActorAlign.CENTER;
      box.add_child(this._icon);
      box.add_child(this._label);
      this.set_child(box);
    }

    _wireGestures() {
      this.connect('clicked', (_tile, button) => this.emit('activated', button));
      const longPress = new Clutter.LongPressGesture();
      longPress.connect('recognize', () => this.popupMenu());
      this.add_action(longPress);
      const rightClick = new Clutter.ClickGesture({
        required_button: Clutter.BUTTON_SECONDARY,
        recognize_on_press: true,
      });
      rightClick.connect('recognize', () => this.popupMenu());
      this.add_action(rightClick);
    }

    setSelected(selected) {
      if (selected) this.add_style_pseudo_class('selected');
      else this.remove_style_pseudo_class('selected');
    }

    popupMenu() {
      if (!this._menu) {
        this._menu = newAppMenu(this, this.app);
        this._menu.connect('open-state-changed', (_menu, open) =>
          this.emit('menu-state-changed', open)
        );
        this._menuManager = new PopupMenu.PopupMenuManager(this);
        this._menuManager.addMenu(this._menu);
        Main.uiGroup.add_child(this._menu.actor);
        this.connect('destroy', () => this._menu?.destroy());
      }
      this.emit('menu-state-changed', true);
      this._menu.open(BoxPointer.PopupAnimation.FULL);
    }

    closeMenu() {
      this._menu?.close(BoxPointer.PopupAnimation.NONE);
    }

    // the drag handle's interface (the Dash reads `app` off the source)
    getDragActor() {
      return this.app.create_icon_texture(this._iconSize);
    }

    getDragActorSource() {
      return this._icon;
    }
  }
);
