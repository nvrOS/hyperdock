'use strict';

// "Edit Link": a small modal dialog with the title and URL of a dock link.
// The caller decides what saving means (it validates with dockLinkEntries and
// answers with the error text, which the dialog shows instead of closing).

import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

const ENTRY_WIDTH = 360;

function labelledEntry(layout, label, text) {
  layout.add_child(new St.Label({ text: label, style: 'font-weight: bold;' }));
  const entry = new St.Entry({
    text,
    can_focus: true,
    width: ENTRY_WIDTH,
    x_expand: true,
  });
  layout.add_child(entry);
  return entry;
}

// `link` is { title, url }; `onSave({ title, url })` returns null when saved
// (the dialog closes) or the message to show.
export function openLinkDialog(link, onSave) {
  const dialog = new ModalDialog.ModalDialog({ destroyOnClose: true });
  const content = new Dialog.MessageDialogContent({ title: 'Edit Link' });
  dialog.contentLayout.add_child(content);

  const fields = new St.BoxLayout({ vertical: true, style: 'spacing: 6px;' });
  const titleEntry = labelledEntry(fields, 'Title', link.title);
  const urlEntry = labelledEntry(fields, 'Address', link.url);
  const message = new St.Label({
    style: 'color: #ff6b6b;',
    visible: false,
  });
  fields.add_child(message);
  dialog.contentLayout.add_child(fields);

  const save = () => {
    const error = onSave({
      title: titleEntry.get_text(),
      url: urlEntry.get_text(),
    });
    if (error === null) {
      dialog.close();
      return;
    }
    message.text = error;
    message.visible = true;
  };

  dialog.addButton({
    label: 'Cancel',
    action: () => dialog.close(),
    key: Clutter.KEY_Escape,
  });
  dialog.addButton({ label: 'Save', action: save, default: true });
  urlEntry.clutter_text.connect('activate', save);
  titleEntry.clutter_text.connect('activate', save);

  dialog.open();
  titleEntry.grab_key_focus();
  return dialog;
}
