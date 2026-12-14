'use strict';

// The permanent-delete confirmation of the stack file operations: a modal dialog
// that resolves true only when "Delete Permanently" is pressed. Cancel is the
// default button: it has the initial key focus, so Enter presses Cancel, and Escape
// is bound to it explicitly; the other choice cannot be undone, so nothing here
// deletes on a stray key. The wording is stackFileOpsRules.confirmDeleteText.
//
// The link editor of the design's module table belongs to the dock-links slice and
// is not part of this file.

import Clutter from 'gi://Clutter';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import { confirmDeleteText } from './stackFileOpsRules.js';

export class StackDialogs {
  #open = null;
  #notify;
  #destroyed = false;

  // `notify(text)` shows a plain error toast (the dialog could not be shown).
  constructor({ notify = null } = {}) {
    this.#notify = notify;
  }

  // The dialog on screen, if any (for probes).
  get current() {
    return this.#open?.dialog ?? null;
  }

  // Asks whether `names` may be deleted for good. `noTrash`: the drive has no
  // Trash, so this stands in for a trash that could not be done.
  confirmDelete(names, { noTrash = false } = {}) {
    if (this.#destroyed) return Promise.resolve(false);
    this.dismiss();
    const text = confirmDeleteText(names, { noTrash });
    return new Promise((resolve) => {
      const dialog = new ModalDialog.ModalDialog({ destroyOnClose: true });
      let settled = false;
      const settle = (answer) => {
        if (settled) return;
        settled = true;
        if (this.#open?.dialog === dialog) this.#open = null;
        resolve(answer);
      };
      dialog.contentLayout.add_child(
        new Dialog.MessageDialogContent({ title: text.title, description: text.body })
      );
      dialog.addButton({
        label: 'Cancel',
        action: () => {
          settle(false);
          dialog.close();
        },
        key: Clutter.KEY_Escape,
        default: true,
      });
      const confirm = dialog.addButton({
        label: text.confirmLabel,
        action: () => {
          settle(true);
          dialog.close();
        },
      });
      confirm?.add_style_class_name('destructive-action');
      // closed any other way (a grab lost, the extension disabled) is a refusal
      dialog.connect('closed', () => settle(false));
      dialog.connect('destroy', () => settle(false));
      this.#open = { dialog, settle };
      if (!dialog.open()) {
        // another modal holds the screen (the lock screen, a system dialog)
        settle(false);
        dialog.destroy();
        this.#notify?.('Could not ask for confirmation, so nothing was deleted');
      }
    });
  }

  // Closes the dialog on screen as a refusal.
  dismiss() {
    const open = this.#open;
    if (!open) return;
    open.settle(false);
    open.dialog.close();
  }

  destroy() {
    this.#destroyed = true;
    this.dismiss();
  }
}
