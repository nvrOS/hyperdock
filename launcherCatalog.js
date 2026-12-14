'use strict';

// The apps the launcher screen lists, with what appLibraryGroups.js needs to
// group them: name, Categories=, when first seen installed and the usage rank.
// The data is the same as the apps icon's pile uses (appGridPile.js), so the icon
// and the screen agree. The list is scanned once and again only after the Shell
// reports installed-changed; the usage rank is refreshed on every read because
// Shell.AppUsage has no change signal.

import Gio from 'gi://Gio';
import Shell from 'gi://Shell';
import * as ParentalControls from 'resource:///org/gnome/shell/misc/parentalControlsManager.js';
import { launcherTime } from './appFirstSeenStore.js';
import { searchApps } from './appLibrarySearch.js';

export class LauncherCatalog {
  // onFilterChanged: called after the parental-control filter changed (the catalog
  // is already stale then); the open screen rebuilds, or closes
  // firstSeen: the FirstSeenHolder shared with the apps icon's pile
  constructor(firstSeen, onFilterChanged) {
    this._apps = null;
    this._firstSeen = firstSeen;
    this._onFilterChanged = onFilterChanged;
    this._parental = ParentalControls.getDefault();
    // an app the filter now allows or denies
    this._parental.connectObject(
      'app-filter-changed',
      () => {
        this.invalidate();
        this._onFilterChanged?.();
      },
      this
    );
  }

  destroy() {
    this._parental.disconnectObject(this);
    this._parental = null;
  }

  // the installed apps changed: scan again on the next read
  invalidate() {
    this._apps = null;
  }

  // every launcher, hidden ones included (they keep their first-seen record):
  // [{id, name, categories, firstSeen, usageScore, isHidden, app}]
  _scan() {
    const infos = Gio.AppInfo.get_all().filter((info) => info.get_id());
    const launchers = infos.map((info) => ({
      id: info.get_id(),
      time: launcherTime(info.get_filename?.() ?? ''),
    }));
    const firstSeen = this._firstSeen.record(launchers);
    const appSystem = Shell.AppSystem.get_default();
    return infos.map((info) => {
      const app = appSystem.lookup_app(info.get_id());
      return {
        id: info.get_id(),
        name: info.get_display_name() ?? info.get_name(),
        categories: info.get_categories?.() ?? '',
        firstSeen: firstSeen[info.get_id()] ?? 0,
        usageScore: 0,
        // an entry the Shell has no app for cannot be launched from here; one the
        // parental controls deny is hidden as in the Shell's own grid and search
        iconKey: info.get_icon()?.to_string() ?? '',
        isHidden: !info.should_show() || !app || !this._parental.shouldShowApp(info),
        app,
      };
    });
  }

  // The Shell's usage ranking as a score: the most used app has the highest.
  _rank(apps) {
    const used = Shell.AppUsage.get_default().get_most_used();
    const score = new Map(used.map((app, i) => [app.get_id(), used.length - i]));
    for (const entry of apps) entry.usageScore = score.get(entry.id) ?? 0;
  }

  apps() {
    this._apps ??= this._scan();
    this._rank(this._apps);
    return this._apps;
  }

  // The apps matching what was typed, best first (Gio.DesktopAppInfo.search
  // ranks by relevance over names, keywords and comments).
  search(query) {
    const text = String(query ?? '').trim();
    if (!text) return [];
    const ranked = Gio.DesktopAppInfo.search(text).flat();
    this._apps ??= this._scan();
    return searchApps(this._apps, text, ranked);
  }
}
