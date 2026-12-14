// "Remove from Dock" for a stack: the item's menu entry (and the drag-off
// gesture) end here. Where a stack is kept decides what is removed: a
// folder-stacks entry loses its entry, Downloads and the built-in Screenshots
// stack switch their own icon setting off. Recents is not a folder and has its
// own count setting, so it is not removable here.
//
// Assumptions: the write rebuilds the stacks and the item whose menu asked for
// it, so it runs after the activation that asked has finished.

import GLib from 'gi://GLib';

import { realPath } from './dropFiles.js';
import { removeFolder } from './folderStackEntries.js';

export const canRemoveFromDock = (stack) => !stack.isRecents;

function removeEntry(settings, stack) {
  let entries;
  try {
    entries = JSON.parse(settings.get_string('folder-stacks'));
  } catch (e) {
    // the user's own text: never overwritten by guesswork
    console.warn('d2da: folder-stacks is not valid JSON, nothing removed', e);
    return;
  }
  const next = removeFolder(entries, stack.path, { normalize: realPath });
  if (next !== entries) settings.set_string('folder-stacks', JSON.stringify(next));
}

export function removeFromDock(extension, stack) {
  if (!canRemoveFromDock(stack)) return;
  GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
    const settings = extension._settings;
    if (!settings) return GLib.SOURCE_REMOVE;
    if (stack.isDownloads) settings.set_boolean('downloads-icon', false);
    else if (stack.entryIndex !== undefined) removeEntry(settings, stack);
    else settings.set_boolean('screenshots-icon', false);
    return GLib.SOURCE_REMOVE;
  });
}
