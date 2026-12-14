'use strict';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { trySpawnCommandLine } from './utils.js';
// import { trySpawnCommandLine } from 'resource:///org/gnome/shell/misc/util.js';

import Gio from 'gi://Gio';
import Shell from 'gi://Shell';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import Graphene from 'gi://Graphene';
const Point = Graphene.Point;

import { DockPosition } from './dock.js';
import { Vector } from './vector.js';
import { StackPanel } from './stackPanel.js';
import { fillThumbnail } from './stackThumbs.js';
import { Latest } from './stackModel.js';
import { snapToPixel } from './iconGeometry.js';
import { fanOrder } from './fanOrder.js';
import { middleCut } from './stackCaption.js';
import { FanInteraction } from './fanInteraction.js';

const ANIM_POSITION_PER_SEC = 450 / 1000;

// The configured view of a stack, with 'automatic' resolved as in macOS:
// fan while the files fit in it, else grid.
function resolveStackView(f, maxFan) {
  let view = f.stack?.view ?? 'fan';
  if (view === 'automatic') {
    view = f.total() <= maxFan ? 'fan' : 'grid';
  }
  return view;
}

// Caps the fan at maxFan files and adds a 'More...' entry that opens the
// folder when files were cut. Returned nearest the dock first (fanOrder).
function buildFanItems(f, files, maxFan, file_explorer, target) {
  files = files.slice(0, maxFan);
  // a stack with no folder (Recents) has nowhere for "More..." to go
  let more = null;
  if (f.folder && files.length < f.total()) {
    more = {
      index: -1,
      name: 'More...',
      exec: `${file_explorer} ${GLib.shell_quote(f.folder)}`,
      icon: target._icon.icon_name,
      type: 'exec',
    };
  }
  return fanOrder(files, more);
}

// The command a fan entry runs: "More..." its own, a folder in the file
// manager, anything else in its default application.
function fanCommand(item, fileExplorer) {
  if (item.type.includes('exec')) return item.exec;
  let path = GLib.shell_quote(item.path);
  return item.type.includes('directory') ? `${fileExplorer} ${path}` : `xdg-open ${path}`;
}

// Creates, slides out or raises the dock's fan list as its state
// requires, then slides the items in unless it is on its way out.
function showFanList(dock, target, files) {
  if (!dock._list) {
    dock._list = new DockItemList();
    dock._list.dock = dock;
    Main.uiGroup.add_child(dock._list);
  } else if (dock._list.visible) {
    dock._list.slideOut();
  } else {
    // remove and re-add so that it is repositioned to topmost
    Main.uiGroup.remove_child(dock._list);
    Main.uiGroup.add_child(dock._list);
    dock._list.visible = true;
  }

  if (dock._list && dock._list.visible && !dock._list._hidden) {
    dock._list.slideIn(target, files);
  }
}

// Waits for the stack's files and says whether the click that waited is still
// the one to act on: another dropdown opened meanwhile (every click takes a
// ticket, cached or not), or the dock was rebuilt and this item with it, and a
// late one would replace the dropdown the user is looking at.
async function prepareStillWanted(dock, target, f, ticket) {
  let gone = false;
  let destroyId = target.connect('destroy', () => (gone = true));
  await f.prepare();
  if (!gone) target.disconnect(destroyId);
  return !gone && dock._stackClicks.isCurrent(ticket);
}

export const DockItemList = GObject.registerClass(
  {},
  class DockItemList extends St.Widget {
    _init(renderer, params) {
      super._init({
        name: 'DockItemList',
        reactive: true,
        // style_class: 'hi',
        ...params,
      });

      this._box = null;
      this._labels = null;
      this._interaction = null;
      this._grab = null;
      this._dismissId = 0;
      // the drag-out slice sets this: called with { numbers, uris, event }
      this.onDragStart = null;

      // a press on an entry belongs to the entry (its click opens it, a drag
      // may start from it); a press anywhere else closes the fan
      this.connect('button-press-event', (obj, evt) => {
        if (!this._box || !this._box.get_children().length) {
          return Clutter.EVENT_PROPAGATE;
        }
        if (this._interaction?.pressCloses(global.stage.get_event_actor(evt)) ?? true) {
          this.slideOut();
        }
        return Clutter.EVENT_PROPAGATE;
      });
      this.connect('key-press-event', (obj, evt) =>
        this._interaction?.onKey(evt) ?? Clutter.EVENT_PROPAGATE
      );
      this.connect('destroy', () => {
        this._releaseGrab();
        if (this._dismissId) GLib.Source.remove(this._dismissId);
        this._dismissId = 0;
      });
    }

    static createItem(dock, f) {
      let file_explorer = dock.extension.file_explorer();
      let target = dock.createItem(f.path, f.icon);
      target._onClick = async () => {
        let now = Date.now();
        if (target._lastExecTime && now - target._lastExecTime < 1000) {
          return;
        }
        target._lastExecTime = now;
        dock._stackClicks ??= new Latest();
        let ticket = dock._stackClicks.start();
        // Recents is rebuilt from the app system, which may have been empty
        // when its stack was made
        if (!f.files() || f.stack?.isRecents) {
          if (!(await prepareStillWanted(dock, target, f, ticket))) return;
        }
        let files = f.files() || [];
        if (!files.length) return;
        let maxFan = dock.extension.services?.maxFanItems() ?? 5;
        let view = resolveStackView(f, maxFan);
        // a side dock has no fan and Recents no folder to open instead
        if (view === 'fan' && !f.folder && dock.isVertical()) view = 'grid';
        if (view === 'grid' || view === 'list') {
          dock._destroyList();
          dock._stackPanel = new StackPanel(dock, target, f.stack, files, view);
          return;
        }
        if (
          dock._position != DockPosition.BOTTOM &&
          dock._position != DockPosition.TOP
        ) {
          target.activateNewWindow();
          return;
        }
        files = buildFanItems(f, files, maxFan, file_explorer, target);
        showFanList(dock, target, files);
      };

      return target;
    }

    // `list` is nearest the dock first. The widgets are added farthest first
    // so that the nearer entry paints over the farther one, as it always did.
    slideIn(target, list) {
      if (this._box) {
        this.remove_child(this._box);
        this._box = null;
        this.remove_child(this._labels);
        this._labels = null;
      }

      if (!list.length) return;

      this.opacity = 0;

      let dock = this.dock;
      this.x = dock._monitor.x;
      this.y = dock._monitor.y;
      this.width = dock._monitor.width;
      this.height = dock._monitor.height;

      this._hidden = false;
      this._hiddenFrames = 0;

      this._target = target;

      this._box = new St.Widget({ name: 'd2daListBox' });
      this.add_child(this._box);
      this._labels = new St.Widget({ name: 'd2daListLabels' });
      this.add_child(this._labels);

      dock._updateIconEffect();

      let iconSize = dock._iconSizeScaledDown * dock._monitor.geometry_scale;
      // dock.dash._box.first_child._icon.width;

      // scaling hack - temporary
      let iconAdjust = 1;
      // if (dock._scaleFactor != 1 && dock._scaleFactor != 2) {
      //   iconAdjust += 0.5;
      // }

      let icon_size = iconSize * iconAdjust;
      let cells = [];
      [...list].reverse().forEach((l, i) => {
        let number = list.length - 1 - i;
        let w = new St.Widget({ name: 'd2daListItem' });
        let wl = new St.Widget({ name: 'd2daListLabelContainer' });
        let icon = new St.Widget({
          name: 'icon_placeholder',
          reactive: true,
          track_hover: true,
        });
        icon.set_size(icon_size, icon_size);

        this._box.add_child(w);
        this._labels.add_child(wl);

        let short = middleCut(l.name);
        let label = new St.Label({ name: 'd2daListLabel', style_class: 'dash-label', text: short });
        w.add_child(icon);
        w._label_container = wl;
        wl.add_child(label);
        w._icon = icon;
        w._label = label;
        w.createActualIcon = () => {
          // images show their picture, like the Finder stack fan: the
          // type icon at once, the cached or freshly made thumbnail when it
          // is there (stackThumbs.js; nothing is decoded on this loop)
          let bin = new St.Bin({ name: 'icon', width: icon_size, height: icon_size });
          fillThumbnail(bin, l, icon_size, {
            scale: 1,
            resourceScale: dock._monitor.geometry_scale,
            service: dock.extension.services?.thumbnails ?? null,
          });
          w._icon.add_child(bin);
        };
        label.opacity = 0;

        // label.style = 'font-size: 32pt';
        // label.set_scale(0.5, 0.5);

        // the entry is activated by its click (fanInteraction.js), never by the press
        w._number = number;
        cells[number] = { icon, label };
      });

      this._attachInteraction(list, cells);

      let tp = this._target.get_transformed_position();
      let angleInc = 0 + 2.5 * dock.extension.items_pullout_angle;
      let startAngle = 270 + 1 * angleInc;
      let angle = startAngle;
      let rad = iconSize; // * dock._scaleFactor;

      if (
        dock._position == DockPosition.TOP ||
        dock._position == DockPosition.RIGHT
      ) {
        rad = -iconSize;
      }

      let ox = 0;
      let oy = 0;

      this._iconSize = icon_size;
      let dir_angle = 0;

      switch (dock._position) {
        case DockPosition.BOTTOM:
          ox = 0;
          oy = -icon_size / 4;
          break;
        case DockPosition.TOP:
          ox = 0;
          oy = icon_size * 2;
          break;
        case DockPosition.LEFT:
          oy = icon_size / 4;
          ox = icon_size;
          dir_angle = 90;
          break;
        case DockPosition.RIGHT:
          oy = icon_size / 4;
          ox = -icon_size;
          dir_angle = 90;
          break;
      }

      let children = this._box.get_children();
      children.reverse();
      children.forEach((l) => {
        let hX = Math.cos((angle + dir_angle) * 0.0174533);
        let hY = Math.sin((angle + dir_angle) * 0.0174533);
        let hl = Math.sqrt(hX * hX + hY * hY);
        hX /= hl;
        hY /= hl;
        hX *= rad;
        hY *= rad;

        l.x = tp[0] - this.x + ox;
        l.y = tp[1] - this.y + oy;

        ox += hX;
        oy += hY;

        if (
          dock._position == DockPosition.TOP ||
          dock._position == DockPosition.LEFT
        ) {
          angle -= angleInc;
        } else {
          angle += angleInc;
        }

        l.rotation_angle_z = angle - startAngle;

        l._label_container.x = l.x;
        l._label_container.y = l.y;
        if (dock._position == DockPosition.TOP) {
          l._label_container.y = l.y + -rad / 4;
        }
      });

      if (children.length == 0) return;

      let first = children[0];
      let fx = first.x;
      let fy = first.y;
      children.forEach((l) => {
        l._ox = first.x;
        l._oy = first.y;
        l._oz = 0;
        l._label.opacity = 0;
        l._x = l.x;
        l._y = l.y;

        switch (dock._position) {
          case DockPosition.BOTTOM:
            l._y = l.y - rad * 0.9;
            break;
        }

        l._rotation_angle_z = l.rotation_angle_z;
        l.x = first.x;
        l.y = first.y;
        l._label_container.x = l.x;
        l._label_container.y = l.y;
        l.rotation_angle_z = 0;
      });

      for (let i = 0; i < children.length; i++) {
        let target = children[i];
        let wp = new Vector([first._x, first._y, 0]);
        wp.rotation_angle_z = target._rotation_angle_z;
        target._waypointsIn = [wp];
        target._waypointsOut = [wp];
        for (let j = 0; j <= i; j++) {
          let wp = new Vector([children[j]._x, children[j]._y, 0]);
          wp.rotation_angle_z = children[j]._rotation_angle_z;
          target._waypointsIn.push(wp);
          target._waypointsOut.unshift(wp);
        }

        let start = new Vector([tp[0] - this.x, tp[1] - this.y, 0]);
        target._waypointsIn.unshift(start);
        target._waypointsOut.push(start);
      }
    }

    // Gives the entries to the controller and takes the grab, so that Esc, the
    // arrows, Space and Enter reach the fan. The POPUP action mode lets the
    // shell's own shortcuts through (Super, Super+Space, Alt+Tab, screenshots).
    _attachInteraction(list, cells) {
      let dock = this.dock;
      this._interaction = new FanInteraction(this, {
        edge: dock._position,
        stack: this._target._folderStack,
        activate: (item) => this._openEntry(item),
        onDragStart: (info) => this.onDragStart?.(info),
      });
      this._interaction.setEntries(list, cells);
      if (!this._grab) this._grab = Main.pushModal(this, { actionMode: Shell.ActionMode.POPUP });
      this.grab_key_focus();
    }

    _releaseGrab() {
      if (!this._grab) return;
      Main.popModal(this._grab);
      this._grab = null;
    }

    // The controller's Escape. The fan fades out and goes with the grab.
    close() {
      this.slideOut();
    }

    // The seam of the item menu (a right click on an entry): `number` is the
    // entry's position, nearest the dock first; `event` the Clutter event.
    onItemContext(_number, _event) {}

    // Runs one entry: an app of the Recents stack starts itself, a file opens
    // in its default application, a folder (and "More...") in the file manager.
    // The fan is dismissed before it goes, but destroyed on the next idle:
    // the click that opened the entry is still being delivered to it.
    _openEntry(item) {
      let dock = this.dock;
      this._releaseGrab();
      this.visible = false;
      dock._maybeBounce(this._target);
      this._dismissId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        this._dismissId = 0;
        if (dock._list === this) dock._destroyList();
        return GLib.SOURCE_REMOVE;
      });
      if (item.activate) {
        item.activate();
        return;
      }
      trySpawnCommandLine(fanCommand(item, dock.extension.file_explorer())).catch((err) => {
        console.log(err);
      });
    }

    slideOut() {
      this._releaseGrab();
      if (!this._hidden) {
        this._hidden = true;
        this._hiddenFrames = 80;
      }
    }

    animate(dt) {
      // let faster
      for (let i = 0; i < 3; i++) {
        // more precise animation
        this._animate(dt / 2);
        this._animate(dt / 2);
      }
    }

    _animate(dt) {
      let dock = this.dock;
      let list = dock._list;
      if (!list) return;

      // list.opacity = 255;

      let target = list._target;
      let list_coef = 2;

      let speed = 3 * ANIM_POSITION_PER_SEC;
      let didAnimate = false;

      if (dock.isVertical()) {
        list.translationY = target._icon.translationY;
        list.translationX =
          -((dock._iconSizeScaledDown / 4) * target._scale) *
            (dock._position == 'left' ? -1 : 1) +
          target._icon.translationX;
      } else {
        list.translationX = target._icon.translationX;
        list.translationY =
          -((dock._iconSizeScaledDown / 4) * target._scale) +
          target._icon.translationY;
      }

      let tw = target.width * target._icon.scaleX;
      let th = target.height * target._icon.scaleY;
      let prev = null;

      if (list._box) {
        list._labels.x = list._box.x;
        list._labels.y = list._box.y;
      }

      list._box?.get_children().forEach((c) => {
        if (this._animateChild(c, list, dock, dt, speed)) {
          didAnimate = true;
        }
      });

      if (list._hidden) {
        let opacity = list.opacity - 2;
        if (opacity < 0) opacity = 0;
        list.opacity = opacity;
      } else {
        list.opacity = 255;
      }

      if (!didAnimate && list._hidden) {
        // console.log('destroy');
        dock._destroyList();
      }

      target._label.hide();
    }

    // Advances one child toward its next waypoint; returns whether it moved
    // (children without waypoints are left alone and don't keep the list alive).
    _animateChild(c, list, dock, dt, speed) {
      let waypoints = list._hidden ? c._waypointsOut : c._waypointsIn;
      if (!waypoints || !waypoints.length) {
        return false;
      }

      if (list._hidden) {
        c._icon.reactive = false;
      }

      let posVector = new Vector([c.x, c.y]);
      let wp = waypoints[0];

      let dir = wp.subtract(posVector);
      let mag = dir.magnitude();
      if (mag > 0) {
        dir = dir.normalize();
      }
      let delta = dir.multiplyScalar(speed * dt);
      posVector = posVector.add(delta);
      if (delta.magnitude() > mag || mag == 0) {
        waypoints.shift();
        posVector = wp;
      }
      // physical pixel grid: a fractional phase makes the picture shimmer
      let pixelScale = dock._monitor.geometry_scale || 1;
      c.x = snapToPixel(posVector.x, pixelScale);
      c.y = snapToPixel(posVector.y, pixelScale);

      this._placeChildLabel(c, list, dock, wp);

      if (!c._icon.first_child) {
        c.createActualIcon();
      }
      return true;
    }

    // Keeps a child's label container, label and rotation in step with the
    // child's freshly updated position.
    _placeChildLabel(c, list, dock, wp) {
      c._label_container.x = c.x;
      c._label_container.y = c.y;

      switch (dock._position) {
        case DockPosition.BOTTOM:
          c._label_container.y = c.y;
          break;
        case DockPosition.TOP:
          c._label_container.y = c.y + -this._iconSize / 4;
          break;
        case DockPosition.RIGHT:
          c._label_container.x = c.x;
          break;
        case DockPosition.LEFT:
          c._label_container.x = c.x + -this._iconSize / 4;
          break;
      }

      let lsz = c._label.get_transformed_size();

      if (dock.isVertical()) {
        // c._label.translationY = -lsz[1]; // c._label.height;
        c._label.translationX = -lsz[0]; // c._label.width;
      } else {
        c._label.translationX = -lsz[0]; // c._label.width;
      }

      if (list._hidden) {
        // let opacity = c._label.opacity - dt;
        // if (opacity < 50) opacity = 0;
        // c._label.opacity = opacity;
        c._label.opacity = 0;
      } else {
        c._label.opacity = 255;
      }
      c.rotation_angle_z =
        (c.rotation_angle_z + (wp.rotation_angle_z || 0)) / 2;

      if (dock.extension.downloads_icon_rotate_labels) {
        c._label_container.rotation_angle_z = c.rotation_angle_z;
        if (dock.isVertical()) {
          c._label_container.rotation_angle_z += 90;
        }
      }
    }
  }
);
