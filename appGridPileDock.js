'use strict';

// When two launcher ids name the same app, as pure functions (no gi:// imports)
// so tests/app_grid_pile_dock_check.js runs them under plain gjs. The pile must
// not show an app the dock already shows, but the dock and the Shell's usage
// list do not agree on the id: the Shell's most used list has `firefox.desktop`
// where a user launcher says `org.mozilla.firefox.desktop` or a snap says
// `firefox_firefox.desktop`. appGridPile.js passes in the ids; the comparison is
// by the keys below (sameApp), and groupSameApps() closes that over a whole list
// so a launcher that only matches another launcher of the dock's app is the same
// app too.

// the last part of a reverse-DNS id says nothing about the app in these
const GENERIC_LAST = new Set([
  'app',
  'client',
  'desktop',
  'device',
  'gtk',
  'gui',
  'main',
  'stable',
]);
const REVERSE_DNS = /^(?:org|com|io|net|de|fr|app|dev|me|ch|eu|im)\./;
const MIN_LAST = 3;

// `firefox_firefox` -> `firefox`: a snap or flatpak id names package and app, and
// is the same app as the plain id when both are one name. Any other underscore
// (`first-pkg_app`, `photo_editor`) is no such pair: it only means itself.
function snapApp(base) {
  const [pkg, app, ...rest] = base.split('_');
  return app !== undefined && !rest.length && pkg === app ? app : base;
}

// The keys an app answers to, all lower case, two kinds:
//   `i:` an identity from the id: the id without `.desktop`, the app of a snap
//        `app_app` id;
//   `w:` the window class the launcher declares;
//   `a:` only on a reverse-DNS id: its program name (`org.videolan.VLC` -> vlc).
// A program name is weaker evidence than an identity: `org.gnome.Calculator`
// and `org.example.Calculator` are two apps. So it only joins a reverse-DNS id
// to an id that is not one (see sameApp()), never to another program name or a
// window class, and never when both launchers declare window classes and share
// none: two different programs that merely have the same name.
// -> string[], never empty for a non-empty id
export function appKeys(id, wmClass = '') {
  const base = String(id ?? '')
    .replace(/\.desktop$/, '')
    .toLowerCase();
  if (!base) return [];
  const keys = new Set([`i:${base}`]);
  const app = snapApp(base);
  keys.add(`i:${app}`);
  if (REVERSE_DNS.test(app) && app.split('.').length >= 3) {
    const last = app.slice(app.lastIndexOf('.') + 1);
    if (last.length >= MIN_LAST && !GENERIC_LAST.has(last)) keys.add(`a:${last}`);
  }
  const wm = String(wmClass ?? '').toLowerCase();
  if (wm) keys.add(`w:${wm}`);
  return [...keys];
}

const nameOf = (key) => key.slice(2);
const keyedBy = (keys, prefix) => keys.filter((key) => key.startsWith(prefix));

// A shared identity or window class, or an identity and a window class of one name.
function sharesName(a, b) {
  const names = new Set(a.filter((key) => !key.startsWith('a:')).map(nameOf));
  return b.some((key) => !key.startsWith('a:') && names.has(nameOf(key)));
}

// A program name against an identity: weak, see appKeys().
function aliasJoins(a, b) {
  const ids = new Set(keyedBy(b, 'i:').map(nameOf));
  return keyedBy(a, 'a:').some((key) => ids.has(nameOf(key)));
}

// Both declare a window class and no class is shared.
function classesDisagree(a, b) {
  const wa = keyedBy(a, 'w:');
  const wb = keyedBy(b, 'w:');
  return wa.length > 0 && wb.length > 0 && !wa.some((key) => wb.includes(key));
}

// Are two apps, given by their appKeys(), one app?
export function sameApp(a, b) {
  if (sharesName(a, b)) return true;
  return (aliasJoins(a, b) || aliasJoins(b, a)) && !classesDisagree(a, b);
}

// The keys of each app the dock shows. entries: [{id, wmClass?}] -> string[][]
export function dockKeys(entries) {
  return entries.map(({ id, wmClass }) => appKeys(id, wmClass)).filter((keys) => keys.length);
}

// apps that share a name, by name: only these can be one app
function indexByName(apps) {
  const byName = new Map();
  apps.forEach((keys, i) => {
    for (const name of new Set(keys.map(nameOf))) {
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(i);
    }
  });
  return byName;
}

// Union-find over `apps`. Each set remembers the identities of its reverse-DNS
// members, so a weak program-name alias never joins two sets that each hold a
// reverse-DNS app with different identities: `org.gnome.Calculator` and
// `org.example.Calculator` both alias a plain `calculator.desktop` and are still two apps.
function makeUnion(apps) {
  const parent = apps.map((_, i) => i);
  const owned = apps.map((keys) =>
    keys.some((key) => key.startsWith('a:')) ? new Set(keyedBy(keys, 'i:')) : new Set()
  );
  const find = (i) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const merge = (x, y) => {
    const rx = find(x);
    const ry = find(y);
    parent[rx] = ry;
    owned[ry] = new Set([...owned[rx], ...owned[ry]]);
  };
  const clashes = (x, y) => {
    const a = owned[find(x)];
    const b = owned[find(y)];
    return a.size > 0 && b.size > 0 && ![...a].some((id) => b.has(id));
  };
  return { find, merge, clashes };
}

// every pair inside one name's members that `joins` says are one app and are not yet joined
function joinPairs(members, find, merge, joins) {
  for (let x = 1; x < members.length; x++) {
    for (let y = 0; y < x; y++) {
      if (find(members[x]) !== find(members[y]) && joins(members[x], members[y])) merge(members[x], members[y]);
    }
  }
}

// Which of these apps are one app. apps: string[][] (appKeys of each) -> number[],
// the same number for apps that are one app and a different one otherwise. The
// closure matters: with the dock's `telegram-desktop.desktop`, the snap id
// `telegram-desktop_telegram-desktop.desktop` and a custom launcher that has only
// the snap's window class, the custom one matches the snap, not the dock's entry;
// it is still the dock's app, whichever of the three comes first in a list.
export function groupSameApps(apps) {
  const { find, merge, clashes } = makeUnion(apps);
  const byName = indexByName(apps);
  const passes = [
    (x, y) => sharesName(apps[x], apps[y]),
    (x, y) => sameApp(apps[x], apps[y]) && !clashes(x, y),
  ];
  for (const joins of passes) {
    for (const members of byName.values()) joinPairs(members, find, merge, joins);
  }
  return apps.map((_, i) => find(i));
}
