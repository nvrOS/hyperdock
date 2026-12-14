'use strict';

// Type-to-search on the launcher screen, as a pure function (no gi:// imports)
// so tests/app_library_search_check.js runs it under plain gjs. The Shell's own
// search (Gio.DesktopAppInfo.search: names, keywords, generic names, comments,
// localized) ranks by relevance; names that merely contain the typed text are
// added after it, so "stud" still finds "Android Studio" when a launcher has no
// matching keyword.

import { isHelperId } from './appHelperId.js';

// apps:      [{id, name, isHidden}], every app the screen knows
// query:     what was typed
// rankedIds: ids from the Shell's search, best first (may name unknown or
//            hidden apps; those are skipped)
// -> the apps to list, best first, each once; nothing for a blank query
export function searchApps(apps, query, rankedIds = []) {
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return [];
  const known = new Map();
  for (const app of apps) {
    if (app?.id && !app.isHidden && !isHelperId(app.id) && !known.has(app.id)) {
      known.set(app.id, app);
    }
  }
  const found = [];
  const seen = new Set();
  const add = (app) => {
    if (!app || seen.has(app.id)) return;
    seen.add(app.id);
    found.push(app);
  };
  for (const id of rankedIds) add(known.get(id));
  const name = (app) => String(app.name ?? app.id).toLowerCase();
  const byName = (a, b) => (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0);
  const named = [...known.values()].filter((app) => name(app).includes(needle));
  named.filter((app) => name(app).startsWith(needle)).sort(byName).forEach(add);
  named.sort(byName).forEach(add);
  return found;
}
