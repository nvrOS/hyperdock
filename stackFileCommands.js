'use strict';

// stackFileCommands.js - the file commands of a stack dropdown's keyboard (and
// of its context menu): copy, cut, paste, trash, delete permanently, rename,
// undo, redo, new folder. (Copy path, show in Files and properties are carried
// out by the context menu's own handlers, stackContextMenu.js, on the same seam.)
//
// It registers one handler per command on the interaction controller
// (`registerCommand`, stackInteraction.js) and does nothing of its own accord:
// what a command means for the stack is decided by stackFileCommandsRules.js,
// the work is done by the services of the extension (`stackFileOps`,
// `stackClipboard`, `stackToast`, `stackDialogs`, section 9 of
// docs/STACK_INTERACTIONS.md). The context menu runs the same names through
// `interaction.runCommand(name)`.
//
// Cut items are dimmed (icon opacity 50%, 4.8) through the controller's
// `decorateCell` hook, which also covers the cells made later while scrolling;
// the clipboard's `cut-changed` restyles the open dropdown.
//
// Rename (4.6): F2 replaces the name label of the cell by an St.Entry holding
// the name, the extension left out of the first selection; the controller is in
// mode 'rename', where every key but Enter and Esc belongs to the entry. Enter
// commits through stackFileOps.rename (keep-both on a collision), Esc and loss
// of the key focus cancel. After every command that changes the folder the
// panel lists it again (`panel.setFiles`) and the selection follows what was
// created, renamed or is left.
//
// The commands run one after the other: a permanent delete that waits for its
// dialog holds back the next key.

import Gio from 'gi://Gio';
import St from 'gi://St';

import { listFolder } from './stackFolder.js';
import {
  CUT_ICON_OPACITY,
  FILE_COMMANDS,
  FULL_ICON_OPACITY,
  indexOfPath,
  planFor,
  renameSelectionRange,
  selectionAfterRemoval,
  stackContextFor,
} from './stackFileCommandsRules.js';

const ENTRY_STYLE =
  'color: white; font-size: 9pt; background-color: rgba(0,0,0,0.55); ' +
  'border: 1px solid rgba(255,255,255,0.7); border-radius: 6px; padding: 2px 4px;';

// the label under a cell's icon (the last label of the cell's box)
function nameLabelOf(cell) {
  const box = cell.get_child?.();
  const labels = (box?.get_children() ?? []).filter((child) => child instanceof St.Label);
  return labels.at(-1) ?? null;
}

// the actor of a cell that holds the icon (the first child of its box)
const iconOf = (cell) => cell.get_child?.()?.get_first_child?.() ?? null;

export class StackFileCommands {
  // panel: the StackPanel; stack: its stack (path, sort); extension: the
  // Hyperdock extension that holds stackFileOps and the other services
  constructor({ panel, stack, extension }) {
    this._panel = panel;
    this._stack = stack;
    this._extension = extension;
    this._interaction = null;
    this._writable = new Map();
    this._tail = Promise.resolve();
    this._rename = null;
    this._cutWatch = 0;
    this._destroyed = false;
  }

  // Hooks into the controller: the stack's kind and the clipboard for the hotkey
  // map, the cut look of the cells, one handler per command.
  attach(interaction) {
    this._interaction = interaction;
    interaction.extendOptions({
      stackContext: () => this.stackContext(),
      clipboardHasFiles: () => this._extension.stackClipboard?.hasFiles() ?? false,
      decorateCell: (number, actor) => this._decorate(number, actor),
    });
    for (const name of FILE_COMMANDS) {
      interaction.registerCommand(name, () => this._enqueue(name));
    }
    interaction.registerCommand('commitRename', () => this._endRename(true));
    interaction.registerCommand('cancelRename', () => this._endRename(false));
    this._cutWatch =
      this._extension.stackClipboard?.connect('cut-changed', () => interaction.restyle()) ?? 0;
    this._panel.connect('destroy', () => this.destroy());
  }

  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    if (this._cutWatch) this._extension.stackClipboard?.disconnect(this._cutWatch);
    this._cutWatch = 0;
    this._rename = null;
  }

  // ---- what the stack is -----------------------------------------------------

  _folderPath() {
    return this._panel._navigator?.path ?? this._stack.path ?? null;
  }

  _folderWritable() {
    const path = this._folderPath();
    if (!path) return false;
    if (!this._writable.has(path)) {
      let writable = false;
      try {
        const info = Gio.File.new_for_path(path).query_info(
          Gio.FILE_ATTRIBUTE_ACCESS_CAN_WRITE,
          Gio.FileQueryInfoFlags.NONE,
          null
        );
        writable = info.get_attribute_boolean(Gio.FILE_ATTRIBUTE_ACCESS_CAN_WRITE);
      } catch {
        // a folder that cannot even be looked at is not writable
      }
      this._writable.set(path, writable);
    }
    return this._writable.get(path);
  }

  // { kind, writable } of the stack now: what the hotkey map and the context menu ask
  stackContext() {
    return stackContextFor(this._stack, this._folderWritable());
  }

  _planContext() {
    return {
      stack: this.stackContext(),
      items: this._interaction.selectedItems(),
      folderPath: this._folderPath(),
      clipboardHasFiles: this._extension.stackClipboard?.hasFiles() ?? false,
    };
  }

  // ---- the cut look ------------------------------------------------------------

  _decorate(number, actor) {
    const icon = iconOf(actor);
    if (!icon) return;
    const path = this._interaction.items[number]?.path;
    const cut = path !== undefined && this._extension.stackClipboard?.isCut(path) === true;
    icon.opacity = cut ? CUT_ICON_OPACITY : FULL_ICON_OPACITY;
  }

  // ---- running a command -------------------------------------------------------

  // The handler of every command: plans it, and when the plan is not a refusal
  // runs it after the commands before it. false = nothing to do, the key is not used.
  _enqueue(name) {
    if (!this._extension.stackFileOps) return false;
    const plan = planFor(name, this._planContext());
    if (plan.op === 'refuse') return false;
    this._tail = this._tail
      .then(() => this._execute(plan))
      .catch((error) => console.error(`d2da: stack command ${name} failed`, error));
    return true;
  }

  async _execute(plan) {
    if (this._destroyed) return;
    const ops = this._extension.stackFileOps;
    const clipboard = this._extension.stackClipboard;
    switch (plan.op) {
      case 'copy':
        clipboard.copy(plan.refs);
        break;
      case 'cut':
        clipboard.cut(plan.refs);
        break;
      case 'paste':
        await this._reload(await ops.paste(plan.dest), 'paths');
        break;
      case 'trash':
        await this._reload(await ops.trash(plan.refs), 'removal');
        break;
      case 'deletePermanently':
        await this._reload(await ops.deletePermanently(plan.refs), 'removal');
        break;
      case 'undo':
      case 'redo':
        await ops[plan.op]();
        await this._reload([], 'keep');
        break;
      case 'newFolder':
        await this._newFolder(plan.parent);
        break;
      case 'rename':
        this._beginRename(plan.ref);
        break;
    }
  }

  // ---- listing again -----------------------------------------------------------

  // Lists the folder again into the open dropdown and moves the selection:
  // 'removal' to what followed the `paths` that left, 'paths' onto the `paths`
  // that came, 'keep' on what was selected and is still there.
  async _reload(paths, how) {
    const panel = this._panel;
    const interaction = this._interaction;
    const folder = this._folderPath();
    if (how !== 'keep' && paths.length === 0) return;
    if (this._destroyed || panel._closed || !folder || typeof panel.setFiles !== 'function') return;
    const before = interaction.items;
    const kept = interaction.selectedItems().map((item) => item.path);
    const { files } = await listFolder(folder, {
      sort: this._stack.sort,
      iconOf: (names) => this._extension.lookup_icon_from_names(names),
    });
    if (this._destroyed || panel._closed) return;
    panel.setFiles(files);
    const after = interaction.items;
    let numbers;
    if (how === 'paths') numbers = paths.map((path) => indexOfPath(after, path));
    else if (how === 'keep') numbers = kept.map((path) => indexOfPath(after, path));
    else numbers = [selectionAfterRemoval(before, after, paths)];
    numbers = numbers.filter((number) => number >= 0);
    if (numbers.length === 0 && after.length > 0 && how === 'keep') numbers = [0];
    if (numbers.length > 0) this._select(numbers);
  }

  _select(numbers) {
    const focus = numbers[0];
    this._interaction.setSelection({ focus, anchor: focus, selected: [...numbers] });
    this._interaction.reveal(focus);
  }

  async _newFolder(parent) {
    const path = await this._extension.stackFileOps.newFolder(parent);
    if (path === null) return;
    await this._reload([path], 'paths');
    const number = indexOfPath(this._interaction.items, path);
    if (number >= 0) this._beginRename(path);
  }

  // ---- rename ------------------------------------------------------------------

  _beginRename(ref) {
    const interaction = this._interaction;
    const number = indexOfPath(interaction.items, ref);
    if (number < 0 || this._rename) return;
    interaction.reveal(number);
    const cell = interaction.cellActor(number);
    const label = cell ? nameLabelOf(cell) : null;
    if (!label) return;
    const name = interaction.items[number].name;
    const entry = new St.Entry({
      text: name,
      style: ENTRY_STYLE,
      can_focus: true,
      x_expand: true,
      x_align: label.x_align,
      y_align: label.y_align,
    });
    entry.set_width(Math.max(label.width, 96 * this._panel._scale));
    label.get_parent().insert_child_above(entry, label);
    label.hide();
    this._rename = { ref, number, entry, label, name };
    interaction.setMode('rename');
    const text = entry.clutter_text;
    text.grab_key_focus();
    const { start, end } = renameSelectionRange(name);
    text.set_selection(start, end);
    text.connect('activate', () => this._endRename(true));
    text.connect('key-focus-out', () => this._endRename(false));
    entry.connect('destroy', () => {
      if (this._rename?.entry === entry) this._finishRename();
    });
  }

  // Ends the rename: commit = rename the file to what was typed. Resolves to
  // true when a rename was open (the key was used).
  _endRename(commit) {
    const open = this._rename;
    if (!open) return false;
    const typed = open.entry.get_text();
    this._finishRename();
    if (commit) {
      this._tail = this._tail
        .then(async () => {
          const path = await this._extension.stackFileOps.rename(open.ref, typed);
          await this._reload(path === null ? [] : [path], path === null ? 'keep' : 'paths');
        })
        .catch((error) => console.error('d2da: rename failed', error));
    }
    return true;
  }

  // puts the label back, takes the entry away and gives the keys back to the dropdown
  _finishRename() {
    const open = this._rename;
    this._rename = null;
    if (!open) return;
    this._interaction.setMode('browse');
    open.label.show();
    open.entry.destroy();
    if (!this._panel._closed) this._panel.grab_key_focus();
  }
}
