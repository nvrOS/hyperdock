'use strict';

// Which apps the app-grid icon's pile shows, as pure functions (no gi://
// imports) so tests/app_grid_pile_selection_check.js runs them under plain
// gjs. appGridPile.js gathers the Shell's data and calls selectPileApps().
//
// The user's wish: "вместо точечек слева 3 недавно установленных приложения
// которых нет в доке и 6 наиболее часто используемых", and again: nothing the
// dock already shows, in either group. Read as:
//   * frequent - the Shell's most used apps, in its order, skipping every app
//                in the dock, so the next most used fills the place;
//   * recent   - the newest installed apps, skipping the dock and the frequent
//                ones, so the two groups never share an app;
// at most the asked counts of each, fewer when the system has fewer. "In the
// dock" is everything the dock shows as an app (pinned, running, the apps in the
// Recents stack), compared by appGridPileDock.js keys, not by exact id.

import { appKeys, groupSameApps } from './appGridPileDock.js';
import { isHelperId } from './appHelperId.js';


// The first `count` ids of `ids`, skipping helpers, every app whose group is in
// `skip` (a Set of groupSameApps() numbers, grown with every pick so repeats
// under another id are skipped too) and whatever `usable(id)` rejects (no
// visible entry, no icon file).
function take(ids, count, skip, usable, groupOf) {
  const picked = [];
  if (!(count > 0)) return picked;
  for (const id of ids) {
    if (picked.length >= count) break;
    if (!id || isHelperId(id)) continue;
    const group = groupOf.get(id);
    if (skip.has(group)) continue;
    if (!usable(id)) continue;
    picked.push(id);
    skip.add(group);
  }
  return picked;
}

// installed: [{id, time}], newest first; equal times fall back to the id so
// the order never depends on the directory listing
export function newestFirst(installed) {
  return [...installed]
    .sort((a, b) => b.time - a.time || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((entry) => entry.id);
}

// The pile from best (top) to worst (bottom): the two lists merged in
// proportion, so the newest installs are never all buried under the frequent
// apps. With 6 frequent and 3 recent: F R F F R F F R F.
export function interleave(frequent, recent) {
  const keyed = [
    ...frequent.map((id, i) => ({ id, key: (i + 0.5) / frequent.length, tie: 0 })),
    ...recent.map((id, i) => ({ id, key: (i + 0.5) / recent.length, tie: 1 })),
  ];
  keyed.sort((a, b) => a.key - b.key || a.tie - b.tie);
  return keyed.map((entry) => entry.id);
}

// mostUsed:   app ids, most used first (Shell.AppUsage)
// installed:  [{id, time}] of every app with a visible launcher, time = when
//             it was first seen installed (appFirstSeen.js)
// dockKeys:   appGridPileDock.js keys of each app the dock shows, string[][]
// usable(id): true when the app can be drawn (visible entry, icon file)
// keysOf(id): the keys of an app, appKeys() plus what the launcher declares
// -> { frequent, recent, order }; order is what the pile shows, top first
export function selectPileApps({
  mostUsed,
  installed,
  dockKeys,
  usable,
  frequentCount,
  recentCount,
  keysOf = appKeys,
}) {
  // Which launchers are one app is decided over the dock's apps and every
  // candidate together, not candidate by candidate: an app that only matches
  // another launcher of a dock app is the dock's app too, whatever the order of
  // the lists and the counts of the groups.
  const candidates = [...new Set([...mostUsed, ...installed.map((entry) => entry.id)])].filter(
    (id) => id && !isHelperId(id)
  );
  const groups = groupSameApps([...dockKeys, ...candidates.map((id) => keysOf(id))]);
  const groupOf = new Map(candidates.map((id, i) => [id, groups[dockKeys.length + i]]));
  const skip = new Set(groups.slice(0, dockKeys.length));
  const frequent = take(mostUsed, frequentCount, skip, usable, groupOf);
  // `skip` now holds the frequent apps too: no app in both groups
  const recent = take(newestFirst(installed), recentCount, skip, usable, groupOf);
  return { frequent, recent, order: interleave(frequent, recent) };
}
