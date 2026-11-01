'use strict';

// The groups of the launcher screen (docs/LAUNCHER_SCREEN.md) as pure functions
// (no gi:// imports), so tests/app_library_groups_check.js runs them under plain
// gjs. launcherScreen.js gathers the Shell's data and calls buildGroups().
//
// The user's wish: "группировка по most recent installed, most frequently used и
// группировка по типам ... как на айфоне [App Library] но без папок с дом кликом,
// а просто в виде групп. в лончере дублировать можно между группами".
// So the screen shows, always visible and in this order:
//   * recent    - the newest installed apps;
//   * frequent  - the most used apps;
//   * by type   - one group per kind of app (Internet, Development, ...);
// an app that is recent or frequent is also listed in its type group (that is
// the allowed duplicate). Within the type groups an app has ONE home: an app
// whose launcher says "System;Utility;TerminalEmulator" would otherwise show up
// in two or three type groups and every group would be half noise; the home is
// the first group in TYPE_PRIORITY that any of its categories maps to.

// the dock's own launcher entries (Trash, Downloads, Recents, mounts, ...)
const HELPER_SUFFIX = '-hyperdock.desktop';

export const DEFAULT_RECENT = 12;
export const DEFAULT_FREQUENT = 12;

// key -> heading. The array order is the default order of the groups on screen.
export const GROUPS = [
  { key: 'recent', title: 'Recently Installed' },
  { key: 'frequent', title: 'Most Used' },
  { key: 'internet', title: 'Internet' },
  { key: 'development', title: 'Development' },
  { key: 'graphics', title: 'Graphics & 3D' },
  { key: 'office', title: 'Office' },
  { key: 'media', title: 'Media' },
  { key: 'games', title: 'Games' },
  { key: 'education', title: 'Education' },
  { key: 'system', title: 'System' },
  { key: 'utilities', title: 'Utilities' },
  { key: 'other', title: 'Other' },
];

export const DEFAULT_ORDER = GROUPS.map((group) => group.key);

const TITLES = new Map(GROUPS.map((group) => [group.key, group.title]));

// Which type group wins when an app's categories map to several: the more
// specific kind first. A Qt Designer ("Development;Qt;GUIDesigner;Utility")
// belongs to Development, VS Code ("Utility;TextEditor;Development;IDE") too,
// gedit ("Utility;TextEditor") to Utilities; "System;FileTools;Utility" is System.
export const TYPE_PRIORITY = [
  'games',
  'development',
  'graphics',
  'media',
  'office',
  'internet',
  'education',
  'system',
  'utilities',
];

// freedesktop.org Desktop Menu Specification (main and additional categories)
// plus the few vendor ones every desktop sets.
const TYPE_CATEGORIES = {
  games: [
    'Game', 'ActionGame', 'AdventureGame', 'ArcadeGame', 'BoardGame', 'BlocksGame',
    'CardGame', 'Emulator', 'KidsGame', 'LogicGame', 'RolePlaying', 'Shooter',
    'Simulation', 'SportsGame', 'StrategyGame',
  ],
  development: [
    'Development', 'Building', 'Debugger', 'IDE', 'GUIDesigner', 'Profiling',
    'RevisionControl', 'Translation', 'WebDevelopment',
  ],
  graphics: [
    'Graphics', '2DGraphics', '3DGraphics', 'VectorGraphics', 'RasterGraphics',
    'Scanning', 'OCR', 'Photography', 'Viewer',
  ],
  media: [
    'AudioVideo', 'Audio', 'Video', 'Midi', 'Mixer', 'Sequencer', 'Tuner', 'TV',
    'AudioVideoEditing', 'Player', 'Recorder', 'DiscBurning', 'Music',
  ],
  office: [
    'Office', 'Calendar', 'ContactManagement', 'Database', 'Dictionary', 'Chart',
    'Finance', 'FlowChart', 'PDA', 'Presentation', 'Spreadsheet', 'WordProcessor',
    'Publishing', 'ProjectManagement',
  ],
  internet: [
    'Network', 'Dialup', 'Email', 'InstantMessaging', 'Chat', 'IRCClient', 'Feed',
    'FileTransfer', 'HamRadio', 'News', 'P2P', 'RemoteAccess', 'Telephony',
    'TelephonyTools', 'VideoConference', 'WebBrowser',
  ],
  education: [
    'Education', 'Science', 'Art', 'ArtificialIntelligence', 'Astronomy', 'Biology',
    'Chemistry', 'ComputerScience', 'DataVisualization', 'Economy', 'Electricity',
    'Geography', 'Geology', 'Geoscience', 'History', 'Humanities', 'ImageProcessing',
    'Languages', 'Literature', 'Maps', 'Math', 'MedicalSoftware', 'NumericalAnalysis',
    'ParallelComputing', 'Physics', 'Robotics', 'Spirituality', 'Sports',
  ],
  system: [
    'System', 'Settings', 'DesktopSettings', 'HardwareSettings', 'PackageManager',
    'Printing', 'Security', 'Monitor', 'Accessibility', 'TerminalEmulator',
    'FileManager', 'Filesystem', 'X-GNOME-Settings-Panel', 'X-GNOME-SystemSettings',
  ],
  utilities: [
    'Utility', 'Archiving', 'Compression', 'Calculator', 'Clock', 'TextEditor',
    'TextTools', 'Documentation', 'FileTools', 'X-GNOME-Utilities',
  ],
};

const TYPE_OF_CATEGORY = new Map(
  Object.entries(TYPE_CATEGORIES).flatMap(([type, names]) =>
    names.map((name) => [name, type])
  )
);

// Chrome / Chromium / Brave / Edge app and PWA launchers
// (chrome-<32 letters a-p>-Default.desktop, also under a Flatpak prefix) and
// Firefox PWAs (FFPWA-<id>.desktop). Their launchers often carry no Categories
// at all, and what they open is a website.
const WEB_APP_ID =
  /(^|\.)((chrome|chromium|brave|msedge|vivaldi|opera)-[a-p]{32}-[^/]+|FFPWA-[0-9A-Z]+)\.desktop$/;

export function isHelperId(id) {
  return typeof id === 'string' && id.endsWith(HELPER_SUFFIX);
}

export function isWebAppId(id) {
  return typeof id === 'string' && WEB_APP_ID.test(id);
}

// "A;B;" (what Gio.DesktopAppInfo.get_categories() returns) or an array
const categoryList = (categories) =>
  (Array.isArray(categories) ? categories : String(categories ?? '').split(';'))
    .map((name) => String(name).trim())
    .filter(Boolean);

// The type group (a key of GROUPS, never 'recent' or 'frequent') an app lives in.
export function typeGroupOf({ id, categories }) {
  const types = new Set();
  for (const name of categoryList(categories)) {
    const type = TYPE_OF_CATEGORY.get(name);
    if (type) types.add(type);
  }
  const home = TYPE_PRIORITY.find((type) => types.has(type));
  if (home) return home;
  return isWebAppId(id) ? 'internet' : 'other';
}

// a name's sort key: case-insensitive, so "gedit" sits between "Files" and "Gimp"
const nameKey = (app) => String(app.name ?? app.id).toLowerCase();

function byName(a, b) {
  const x = nameKey(a);
  const y = nameKey(b);
  if (x !== y) return x < y ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

const byIdentity = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// newest first; an app with no usable time never counts as new
const newest = (a, b) => b.firstSeen - a.firstSeen || byName(a, b) || byIdentity(a, b);
const mostUsed = (a, b) => b.usageScore - a.usageScore || byName(a, b);

const usable = (app) => Number.isFinite(app.firstSeen) && app.firstSeen > 0;
const used = (app) => Number.isFinite(app.usageScore) && app.usageScore > 0;

// The group keys to show, from a stored list (the `launcher-screen-groups`
// setting): known keys only, each once, in the stored order. An empty or
// unreadable list means the default one, so a bad value never leaves a blank screen.
export function normalizeOrder(stored) {
  const keys = [];
  for (const key of Array.isArray(stored) ? stored : []) {
    if (TITLES.has(key) && !keys.includes(key)) keys.push(key);
  }
  return keys.length ? keys : [...DEFAULT_ORDER];
}

const take = (list, count) => (count > 0 ? list.slice(0, count) : []);

// apps: [{id, name, categories, firstSeen, usageScore, isHidden}]
//   categories: the desktop file's Categories= (string or array)
//   firstSeen:  seconds, when the app was first seen installed (appFirstSeen.js)
//   usageScore: the Shell's usage ranking, higher = used more (0: never used)
//   isHidden:   no visible launcher (NoDisplay, OnlyShowIn elsewhere, ...)
// options: { recentCount, frequentCount, order }
// -> [{ key, title, apps }] in `order`, empty groups left out; every `apps`
//    entry is the very object passed in. Hidden entries and the dock's own
//    launchers never appear; an app may appear in several groups.
export function buildGroups(
  apps,
  { recentCount = DEFAULT_RECENT, frequentCount = DEFAULT_FREQUENT, order = DEFAULT_ORDER } = {}
) {
  const seen = new Set();
  const shown = apps.filter((app) => {
    if (!app?.id || app.isHidden || isHelperId(app.id) || seen.has(app.id)) return false;
    seen.add(app.id);
    return true;
  });
  const byKey = {
    recent: take(shown.filter(usable).sort(newest), recentCount),
    frequent: take(shown.filter(used).sort(mostUsed), frequentCount),
  };
  for (const app of [...shown].sort(byName)) {
    const key = typeGroupOf(app);
    (byKey[key] ??= []).push(app);
  }
  return normalizeOrder(order)
    .filter((key) => byKey[key]?.length)
    .map((key) => ({ key, title: TITLES.get(key), apps: byKey[key] }));
}
