// What a drop between dock items does: a folder becomes a stack at that place,
// an application's launcher is pinned there.
//
// Accessed via: dropActions.js, which merges DOCK_ACTIONS into ACTIONS; the
// drop reaches it through fileDrops.js with target = { kind: 'dock', dock,
// index, before } (`before` the dock items standing before the gap).
//
// Assumptions: the new stack is written to `folder-stacks` with every field
// explicit, so a later change of a default never changes the user's stack; the
// dock rebuilds its stacks in entry order when the setting changes, which is
// what puts the new one at the gap.

import Gio from 'gi://Gio';
import * as Fav from 'resource:///org/gnome/shell/ui/appFavorites.js';

import { realPath } from './dropFiles.js';
import { addFolder } from './folderStackEntries.js';

const NEW_STACK = { display: 'stack', view: 'automatic', sort: 'date-added', group: 'none' };

// The index in folder-stacks a stack dropped at a gap takes: after the last
// entry standing before the gap (Downloads and the built-in Screenshots stack
// are no entries), at the start when none stands before it.
function entryIndexAt(before) {
  const indexes = before.map((item) => item._folderStack?.entryIndex).filter(Number.isInteger);
  return indexes.length > 0 ? Math.max(...indexes) + 1 : 0;
}

// the dock item that already shows this folder (Downloads and Screenshots too)
function shownStack(dock, path) {
  return [...(dock._folderIcons?.values() ?? [])].find(
    (item) => item._folderStack?.path && realPath(item._folderStack.path) === path
  );
}

function addFolderStacks({ extension, target, drop }) {
  const settings = extension._settings;
  let entries;
  try {
    entries = JSON.parse(settings.get_string('folder-stacks'));
  } catch (e) {
    // the user's own text: never overwritten by guesswork
    console.warn('d2da: folder-stacks is not valid JSON, no folder added', e);
    return;
  }
  const env = { normalize: realPath };
  let next = entries;
  let at = entryIndexAt(target.before);
  for (const file of drop.files) {
    const shown = shownStack(target.dock, realPath(file.path));
    if (shown) {
      // a folder already in the dock is not added twice; its item answers
      target.dock._maybeBounce(shown, true);
      continue;
    }
    const added = addFolder(next, file.path, at, env, NEW_STACK);
    if (added !== next) {
      next = added;
      at += 1;
    }
  }
  if (next !== entries) settings.set_string('folder-stacks', JSON.stringify(next));
}

const appIdOf = (item) => item._appwell?.app?.get_id?.() ?? null;

// The favourites stand on the left of the dock and everything else after
// them: a gap among them is a position, a gap anywhere else appends.
function favoritePosition(before, favorites) {
  return before.filter((item) => {
    const id = appIdOf(item);
    return id !== null && favorites.isFavorite(id);
  }).length;
}

function pinApps({ extension, target, drop }) {
  const favorites = Fav.getAppFavorites();
  let at = favoritePosition(target.before, favorites);
  for (const file of drop.files) {
    const id = Gio.DesktopAppInfo.new_from_filename(file.path)?.get_id();
    if (!id) {
      // a launcher outside the applications folders is no application the Shell knows
      extension.stackFileOps?.notify('Only installed applications can be pinned');
      continue;
    }
    if (favorites.isFavorite(id)) {
      // an app already in the dock is not added twice; its icon answers
      const shown = target.dock._icons?.find((item) => appIdOf(item) === id);
      if (shown) target.dock._maybeBounce(shown, true);
      continue;
    }
    favorites.addFavoriteAtPos(id, at);
    at += 1;
  }
}

export const DOCK_ACTIONS = {
  'add-folder': addFolderStacks,
  'add-favorite': pinApps,
};
