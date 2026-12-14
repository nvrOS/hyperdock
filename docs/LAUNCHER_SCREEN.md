# The launcher screen: apps in groups, in columns

## What the user asked for

2026-11-01, quoted verbatim:

«на экране тоже сделай группировку по этим most recent installed, most frequently used и группировка по типам. сделай примерно как на айфоне но без папок с дом кликом а просто в виде групп. в лончере при этом дублировать можно между группами. сделай 3 столца верстка.»

The screen that opens from the dock's apps icon and from the Super key shows the apps as the iPhone App Library does, except that nothing is a folder to tap open: every group is a section that is always visible. The groups are *Recently Installed*, *Most Used* and one group per kind of app. An app may be in several groups. Three columns.

The decision memo behind building it here, not adopting an external launcher, is hyperdock#40 (hybrid: this screen is native GNOME; a Raycast-style palette such as Vicinae can be installed beside it on another key, there is no dependency either way).

## Getting the stock Super and app grid back

Set `launcher-screen-on-super` to off (Preferences, Others, Launcher Screen, "Open with Super"): a Super tap and Super+A open the Overview as before, at once, no re-login. `launcher-screen` off also sends the dock's apps icon to the Shell's app grid.

The Super override is undone on its own: `disable()` (turning the extension off, the lock screen's session mode change, a shell restart) calls `LauncherKeys.restore()`, which disconnects our `overlay-key` handler, removes our `toggle-application-view` binding and puts back the Shell's own handler and binding (`_toggleAppsPage`). If the Shell's Overview controls are not as expected, nothing is touched at all.

## How it is done

| Requirement | Where |
|---|---|
| Groups: *Recently Installed* (newest first, 12), *Most Used* (12), then Internet, Development, Graphics & 3D, Office, Media, Games, Education, System, Utilities, Other; empty groups are not shown | `appLibraryGroups.js` (`buildGroups`), pure and tested |
| Duplicates: an app that is recent or frequent is also in its group by kind. Inside the groups by kind an app has one home: the first of games, development, graphics, media, office, internet, education, system, utilities that any of its `Categories=` maps to (so a terminal, `System;TerminalEmulator;Utility`, is System, not three times) | `TYPE_PRIORITY`, `typeGroupOf` |
| Categories: the freedesktop main and additional categories, a few vendor ones; Chrome / Brave / Edge app and PWA launchers and Firefox PWAs with no category go to Internet; anything else with no usable category is Other; Flatpak and Snap entries are grouped by their own `Categories=` | `TYPE_CATEGORIES`, `isWebAppId` |
| Left out: hidden launchers (`NoDisplay`, `OnlyShowIn` elsewhere), the dock's own `*-hyperdock.desktop` entries, an entry the Shell has no app for | `buildGroups`, `launcherCatalog.js` |
| Same data as the apps icon's pile: the Shell's usage ranking and the stored time an app was first seen installed, so the icon and the screen agree on what is new | `launcherCatalog.js`, `appFirstSeenStore.js` (shared with `appGridPile.js`), `appFirstSeen.js` |
| Three columns, groups flowing into the shortest column ("masonry": the first three groups start side by side at the top and the columns end at about the same height, where a row-major flow would leave gaps under a tall block). Fewer columns when the screen is too narrow for three columns of at least three tiles (two, then one); a fixed count in the settings is only a wish, `0` = as many as fit up to four | `appLibraryLayout.js` (`layoutScreen`, `columnsFor`), pure and tested |
| Tiles in a group: as many per row as the column fits, every group on the same grid; icon size from the settings (logical px, HiDPI scales every measure), the name under the icon on one line with an ellipsis | `appLibraryLayout.js` (`metrics`), `launcherBlock.js`, `launcherTile.js` |
| Taller than the screen: a scroll view (mouse wheel, the selection scrolls into view, the blocks fade out at its edges); the docks over the work area are cleared even when they hide themselves | `launcherView.js`, `clearOfDocks`, `scrollToReveal` |
| Search: the entry at the top has the keyboard at once, typing replaces the groups with one flat *Results* list (the Shell's own relevance ranking, then names containing the text), the first result is selected, Enter launches it; the first Escape clears the text, the next closes | `appLibrarySearch.js`, `launcherCatalog.js` (`search`), `launcherView.js` |
| Keyboard: arrows move a selection over the tiles (inside a group, then to the neighbouring group that is level with it; up and down stay in the screen column), Tab and Shift+Tab jump between groups, Enter launches, Esc closes | `moveSelection`, `jumpGroup` |
| Mouse: a click launches (middle click or Ctrl+click opens a new window), a click on the empty backdrop closes, right click or long press opens the Shell's app menu worded as the dock's (*Add to Dock* / *Remove from Dock*, *Show Details*, *New Window*, the app's actions) | `launcherTile.js` |
| Drag a tile onto the dock to pin it: the dock's own Dash takes the drop (placeholder, position, favourites) | `launcherDrag.js` |
| Looks: a translucent backdrop, translucent rounded plates like the dock's, readable headings; the dark or light colour scheme follows `org.gnome.desktop.interface color-scheme` (read at each opening) | `stylesheet.css` (`.d2da-launcher*`) |
| Fast: built once, 4 s after the extension starts (so the icons are loaded), kept; opening only moves, fades and focuses it. A block is rebuilt only when its list of apps changed; the installed apps are scanned again only after `installed-changed` | `launcherScreen.js` (`_warmUp`), `launcherView.js` (`rebuild`) |

## Build or adopt (decision, hyperdock#40)

The candidates were judged against what the wish needs: (1) a grouped, always-visible, 3-column screen of apps (recent, frequent, by kind, duplicates allowed), (2) opened by the Super tap, Super+A and the dock's apps icon, (3) tiles that can be dragged onto the dock, (4) the same usage and first-seen data as the apps icon's pile, (5) nothing to install or keep in step with GNOME releases beyond the extension.

| Candidate | What it is | Why it does not replace the screen |
|---|---|---|
| Vicinae | Raycast-style command palette (own toolkit, extension store) | A search-first palette: a list of results, no grouped App-Library page; on GNOME it is a normal window, since Mutter does not implement `wlr-layer-shell`; it cannot take a drop onto our dock |
| Sherlock, Walker, Anyrun | Wayland launchers built on `wlr-layer-shell` | Same: search lists, and the layer-shell surface they are made for is not offered by Mutter |
| Ulauncher, Albert | Classic search launchers (GTK / Qt) | Search lists in a window; no groups by kind, no Super handling inside the Shell, no dock drag |
| GNOME extensions that patch the app grid (the VertiGrid kind) | Rewrite the Overview's `AppDisplay` page | Closest in spirit, but they patch `ControlsManager` internals that change between releases; none groups by recent, frequent and kind; they would still need our dock integration and first-seen data |
| Build into hyperdock | A full-screen `St` actor | Chosen |

Decision: **build it here**, as a native Shell actor (see Hosting below), and do not depend on any launcher. A palette such as Vicinae can still be installed next to it on another key; the two never talk to each other. What is reused, not rebuilt: the Shell's app system, usage ranking and search relevance, the dock's own drop handling for pinning, the pile's first-seen record.

## Hosting: an actor of our own, not a page of the Overview

Two ways were possible: replace the app grid page *inside* the Overview (what VertiGrid does, patching `Main.overview._overview.controls` and the ControlsManager's layout), or a full-screen actor shown on its own. The actor is used, because the Overview's app grid is wired into ControlsManager's state machine, its layout and its search controller, all private and rewritten between GNOME releases; an `St.Widget` in `uiGroup` and the public `Main.pushModal()` are stable. It also costs less: no Overview animation (workspaces, thumbnails) runs, which is where the opening time goes.

- It sits in `uiGroup` just below the panel and the dock (`insert_child_below(panelBox)`), over the windows, so the top bar and the dock stay visible and usable.
- Input: `Main.pushModal(global.stage, {actionMode: OVERVIEW})`, the Overview's own way, so the dock keeps getting pointer events (click an app there, drag a tile onto it) while the keyboard is the search entry's.
- It closes when a window takes focus (an app started, an app activated from the dock), when the Overview opens, when the session locks, on Escape, on a click on the backdrop, and after a launch.

## Entry points

| Entry | How | Setting |
|---|---|---|
| The dock's apps icon (every dock, on its own monitor) | `dock.js` asks `extension.showApps()`, which asks `LauncherScreen.routeApps()`; false (screen off) falls back to the Shell's app grid exactly as before | `launcher-screen` |
| A tap on the Super key | the display's `overlay-key` signal. The Shell connects its own handler in `ControlsManager`; `launcherKeys.js` disconnects that one (`global.display.disconnectObject(controls)`: it is the only display connection owned by the ControlsManager) and connects its own. With the screen on the tap toggles the screen; with `launcher-screen-on-super` off it runs the Shell's own handler (reproduced from `overviewControls.js` 50.1, sticky-keys check included) | `launcher-screen-on-super` |
| Super+A (`toggle-application-view`) | the keybinding is removed and bound again to the same schema key with a handler that toggles the screen, or the ControlsManager's `_toggleAppsPage` when the setting is off | `launcher-screen-on-super` |
| Show Apps inside the Overview, or any code calling `Overview.showApps()` | `showAppsButton` `notify::checked` while the Overview is visible: the Overview is hidden and the screen opened | `launcher-screen-on-super` |

`disable()` restores the Shell's own `overlay-key` handler and `toggle-application-view` binding (`LauncherKeys.restore()`), so nothing is left behind. When the ControlsManager is not what 50.1 has (a method renamed), `install()` does nothing and the stock Overview keeps working on Super; only the Super routing is lost, the dock icon still opens the screen.

### The API for other code (hyperdock#36)

`extension.launcherScreen` has one public API: `toggle(monitorIndex?)`, `open(monitorIndex?)`, `close()`, `isOpen`, `takesSuper()`. Code that handles Super itself (a dock dropdown that grabs input, hyperdock#36) calls `extension.launcherScreen.toggle()` where it would otherwise let the Shell open the Overview; it does not need to know whether the screen is on (`extension.showApps()` falls back to the Overview). The screen never touches the popovers' grabs: it pushes its own grab on top when it opens and pops it when it closes.

## Settings

| Key | Default | Meaning |
|---|---|---|
| `launcher-screen` | on | the grouped screen from the apps icon; off: the Shell's app grid |
| `launcher-screen-on-super` | on | Super tap and Super+A open the screen instead of the Overview; off: the Overview as before |
| `launcher-screen-recent` | 12 (0..24) | apps in *Recently Installed*; 0 hides the group |
| `launcher-screen-frequent` | 12 (0..24) | apps in *Most Used*; 0 hides the group |
| `launcher-screen-columns` | 3 (0..4) | columns; 0 = as many as fit (up to four) |
| `launcher-screen-icon-size` | 64 (32..96) | icon size, logical px |
| `launcher-screen-groups` | empty | which groups, in which order (`recent, frequent, internet, development, graphics, office, media, games, education, system, utilities, other`); empty = all, in that order; unknown names are ignored |

Preferences: Others, group *Launcher Screen*. The keys are applied live (`REACTIONS` in `extension.js`).

### Choices where the wish was ambiguous

- "Дублировать можно между группами" is read as: *Recently Installed* and *Most Used* repeat apps that are also in their group by kind. Inside the groups by kind an app is listed once, otherwise every terminal, file manager and editor would stand in two or three groups and each group would be half noise. The mapping has one test per rule.
- "Как на айфоне, но без папок" is read literally: no tile opens another view. App Library's big-tile-with-four-small-icons folders are not reproduced.
- The screen covers the monitor under the pointer (or the dock's monitor), not every monitor; the work area (below the top bar, clear of the docks) holds the content.
- Hiding the Overview from Super is the price of Super opening the screen: the window overview is reachable by a hot corner, a touchpad gesture, or by turning `launcher-screen-on-super` off. `toggle-overview` is empty in this setup and is not touched.

## Testing

- Pure rules: `tests/app_library_groups_check.js` (recent/frequent/by-kind, duplicates, exclusions, the category table and its fallbacks incl. Chrome and Firefox web-app launchers, Flatpak and Snap ids), `tests/app_library_layout_check.js` (three columns, masonry, tiles per row, 1/2/3/4 column degrade, HiDPI, the docks' strip, arrow-key and Tab navigation, scrolling), `tests/app_library_search_check.js` (run by `make test`).
- Real shell: `tools/launcher-screen-shell.sh` boots a nested headless shell (private bus and XDG dirs, scratch HOME, no display variables, no core dumps, a virtual keyboard and pointer on the seat; the shared helper `tools/nested-shell-env.sh`) on this machine's real launchers (read-only), seeded with the real usage ranking, then drives it with the virtual devices (scenario `launcher`, `launcherScreenScenarios.js`): a click on the dock's apps icon, a Super tap, typing, Enter, the arrow keys, Tab, a right click, a click on a tile, a drag onto the dock, both colour schemes, the settings, `restore()` and `install()`. It measures open to first painted frame and saves screenshots to `launcher-screen-out/shots`. `D2DA_LAUNCHER_GEOMETRY=1000x1000` runs the narrow case.

Measured in the nested shell (software rendering, `llvmpipe`, the screen already built): open to first painted frame 5 to 19 ms, median 12 to 13 ms at both 1600x1000 and 1000x1000, on a machine busy with other work (single runs reached 65 ms). The extension code itself takes 2 to 7 ms of that.

## Limits

- Not verified on the real session (the live shell still has the old code): the Super tap and Super+A on real hardware (Super is verified with a virtual keyboard), the lock screen, sticky keys, several monitors, a real GPU's first-frame time, fractional scaling. A re-login is needed to try it.
- The Super override relies on `Main.overview._overview.controls` and the ControlsManager's `_toggleAppsPage`, `_shiftState`, `_stateAdjustment`, `_lastOverlayKeyTime` (private in GNOME Shell 50.1); the dock icon and every other entry do not.
- The tile's right-click menu reuses the Shell's `AppMenu` and its private `_updateFavoriteItem`, `_toggleFavoriteItem`, `_detailsItem` (`launcherTile.js`); when they change, the menu fails and the rest of the screen still works.
- `launcherDrag.js` wraps the static `Dash.getAppFromSource` while the extension is on, because GNOME 50's Dash accepts only the Overview's own `AppIcon` as a dragged app.
- A dock that hides itself is cleared only while it is shown; with an auto-hidden dock the bottom row may lie under it when the dock slides in.
- *Recently Installed* is "first seen installed" (see `docs/APP_GRID_PILE.md`): on the very first run it is seeded from the launchers' file times.
