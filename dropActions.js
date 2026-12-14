// What a drop does once the place it landed and the kind of each thing are
// known: one function per action name of dropClassify.dropActionFor.
//
// Accessed via: fileDrops.js `_perform`, which groups a drop's files and
// payloads by their action and calls ACTIONS[action](job) with
// job = { extension, mods, target, drop }:
// mods   { copy, move } from the modifiers held at the moment of the drop; the
//        user-visible words go to extension.stackFileOps (record with Undo,
//        notify), which is absent until that module is there
// target { kind: 'stack' | 'trash' | 'app' | 'dock', item, dock, ... } with, for
//        a stack, `dir` (Gio.File) and `title`; for an app `info`
// drop   { files: [inspected file], links: [{ url, title }], text, image }
//        files only holds the ones this action is for
//
// Assumptions: nothing here hands a non-file URI to GIO (see stackTransfer.js).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { DOCK_ACTIONS } from './dockDropActions.js';
import { childNames, inspectFile } from './dropFiles.js';
import {
  describeFailure,
  describeRefusal,
  describeTransfer,
  planTransfer,
  routeFor,
  withNames,
} from './stackTransfer.js';
import {
  nautilusCall,
  nautilusOwned,
  transferViaGio,
  transferViaNautilus,
} from './stackTransferRun.js';

const say = (extension, text) => extension.stackFileOps?.notify(text);

// Move or copy into a stack or a volume. The same name keeps both files, a
// file already in the folder is left alone, a folder never goes into itself.
async function moveOrCopy({ extension, mods, target, drop }) {
  const { dir, title } = target;
  const destInfo = await inspectFile(dir, { follow: true });
  const plan = planTransfer(
    drop.files,
    { path: destInfo.realPath, fsId: destInfo.fsId },
    mods
  );
  if (plan.refused.length) say(extension, describeRefusal(plan.refused[0].reason));
  const owned = await nautilusOwned();
  for (const [op, entries] of [
    ['move', plan.moves],
    ['copy', plan.copies],
  ]) {
    if (entries.length === 0) continue;
    if (routeFor(entries, owned) === 'nautilus') {
      try {
        await transferViaNautilus(op, entries, dir);
        continue;
      } catch (e) {
        // no reply from Files at all: do it here
        console.error('d2da: file-drops Files route', e);
      }
    }
    const named = withNames(entries, await childNames(dir));
    const { items, failures } = await transferViaGio(op, named, dir);
    if (items.length) {
      extension.stackFileOps?.record(
        { op, items },
        describeTransfer({ op, items }, title)
      );
    }
    if (failures.length) say(extension, describeFailure(failures[0].message, title));
  }
}

function trashViaGio(uri) {
  return new Promise((resolve) => {
    Gio.File.new_for_uri(uri).trash_async(GLib.PRIORITY_DEFAULT, null, (f, res) => {
      try {
        f.trash_finish(res);
      } catch (e) {
        console.error('d2da: file-drops trash', uri, e);
      }
      resolve();
    });
  });
}

// Files does it when it runs, so its progress and Undo show; GIO otherwise
async function trash({ drop }) {
  const uris = drop.files.map((f) => f.uri);
  if (await nautilusOwned()) {
    try {
      await nautilusCall('TrashURIs', uris, null);
      return;
    } catch (e) {
      console.error('d2da: file-drops Files route', e);
    }
  }
  await Promise.all(uris.map(trashViaGio));
}

function openWith({ target, drop }) {
  const uris = [...drop.files.map((f) => f.uri), ...drop.links.map((l) => l.url)];
  // async: a D-Bus activated app must not block the compositor
  target.info.launch_uris_async(
    uris,
    global.create_app_launch_context(0, -1),
    null,
    (info, res) => {
      try {
        info.launch_uris_finish(res);
      } catch (e) {
        console.error('d2da: file-drops open with', info.get_id(), e);
      }
    }
  );
  target.dock._maybeBounce?.(target.item);
}

export const ACTIONS = {
  'move-or-copy': moveOrCopy,
  trash,
  'open-with': openWith,
  ...DOCK_ACTIONS,
};
