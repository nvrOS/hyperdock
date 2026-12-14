'use strict';

// The Shell side of copy, cut and paste in the stack dropdowns: puts
// x-special/gnome-copied-files on the St.Clipboard (the format Files pastes),
// reads a paste back and remembers which items are cut so the open dropdowns can
// dim them. The payload and the fallbacks are pure (stackClipboard.js,
// stackFileOpsRules.js); this file only talks to St and Meta.Selection.
//
// Cut dimming ends when the clipboard owner changes (Meta.Selection
// `owner-changed`, for the CLIPBOARD selection) or after a paste cleared it.
// Our own set_content raises that signal too: it is ignored while we publish.
//
// Everything Shell-specific is a constructor option, so the check drives the
// object with fakes (tests/stack_clipboard_glue_check.js).

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import { COPIED_FILES_MIME, buildCopiedFiles } from './stackClipboard.js';
import { CutSet, normalizeRef, parseClipboard } from './stackFileOpsRules.js';

const URI_LIST_MIME = 'text/uri-list';
// an owner that never answers must not freeze a paste
const READ_TIMEOUT_MS = 2000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export class StackClipboardGlue {
  #clipboard;
  #selection;
  #clipboardType;
  #cut = new CutSet();
  #publishing = false;
  #ownerChangedId = 0;
  #selectionType;
  #readTimeoutMs;
  #helperCopies = 0;

  constructor({
    clipboard = St.Clipboard.get_default(),
    selection = global.display.get_selection(),
    clipboardType = St.ClipboardType.CLIPBOARD,
    selectionType = Meta.SelectionType.SELECTION_CLIPBOARD,
    readTimeoutMs = READ_TIMEOUT_MS,
  } = {}) {
    this.#readTimeoutMs = readTimeoutMs;
    this.#clipboard = clipboard;
    this.#selection = selection;
    this.#clipboardType = clipboardType;
    this.#selectionType = selectionType;
    this.#ownerChangedId = selection.connect('owner-changed', (_selection, type) => {
      if (type !== this.#selectionType || this.#publishing || this.#helperCopies > 0) return;
      this.#cut.clear();
    });
  }

  destroy() {
    if (this.#ownerChangedId !== 0) this.#selection.disconnect(this.#ownerChangedId);
    this.#ownerChangedId = 0;
  }

  // Items (paths or URIs) to the clipboard as a copy. false for an empty list.
  copy(refs) {
    return this.#publish(refs, false);
  }

  // Items to the clipboard as a cut: nothing is deleted until the paste.
  cut(refs) {
    return this.#publish(refs, true);
  }

  // Empties the clipboard and ends the dimming.
  clearClipboard() {
    this.#publishing = true;
    try {
      this.#clipboard.set_text(this.#clipboardType, '');
    } finally {
      this.#publishing = false;
    }
    this.#cut.clear();
  }

  // After a cut was pasted: empties the clipboard only while it still holds that
  // same cut (`parsed` is what read() returned). Whatever was copied meanwhile,
  // here or in another application, stays.
  async clearIfHolding(parsed) {
    const now = await this.read();
    const holds =
      now?.cut === true &&
      parsed?.cut === true &&
      now.uris.length === parsed.uris.length &&
      now.uris.every((uri, i) => uri === parsed.uris[i]);
    if (holds) this.clearClipboard();
    return holds;
  }

  // A helper process (the drag-out client) puts the files on the clipboard itself:
  // the clipboard changes owner without any other application being involved, so
  // the change must not end the cut dimming. Bracket the helper's copy with these;
  // `endHelperCopy` says what was published (`cut: true` marks the items cut, else
  // the cut marking is cleared, as for a plain copy). A helper that takes the
  // clipboard after `endHelperCopy` returns is outside this guard.
  beginHelperCopy() {
    this.#helperCopies += 1;
  }

  endHelperCopy({ refs = [], cut = false } = {}) {
    this.#helperCopies = Math.max(0, this.#helperCopies - 1);
    this.#cut.set(cut ? refs.map(normalizeRef) : []);
  }

  cutUris() {
    return this.#cut.uris();
  }

  isCut(ref) {
    return this.#cut.has(ref);
  }

  // 'cut-changed' (callback gets the cut URIs); returns an id for disconnect().
  connect(name, handler) {
    return this.#cut.connect(name, handler);
  }

  disconnect(id) {
    this.#cut.disconnect(id);
  }

  // Does the clipboard offer files right now? (a synchronous look at the offered
  // formats, for enabling "Paste" in a menu)
  hasFiles() {
    const offered = this.#selection.get_mimetypes(this.#selectionType) ?? [];
    return offered.includes(COPIED_FILES_MIME) || offered.includes(URI_LIST_MIME);
  }

  // What a paste would take: `{ cut, uris }` or null.
  async read() {
    const deadline = GLib.get_monotonic_time() / 1000 + this.#readTimeoutMs;
    const copied = await this.#getContent(COPIED_FILES_MIME, deadline);
    const first = parseClipboard({ copied });
    if (first) return first;
    const uriList = await this.#getContent(URI_LIST_MIME, deadline);
    const second = parseClipboard({ uriList });
    if (second) return second;
    return parseClipboard({ text: await this.#getText(deadline) });
  }

  #publish(refs, cut) {
    const uris = refs.map(normalizeRef);
    const payload = buildCopiedFiles(uris, cut);
    if (payload === null) return false;
    this.#publishing = true;
    try {
      this.#clipboard.set_content(
        this.#clipboardType,
        COPIED_FILES_MIME,
        GLib.Bytes.new(encoder.encode(payload))
      );
    } finally {
      this.#publishing = false;
    }
    this.#cut.set(cut ? uris : []);
    return true;
  }

  #getContent(mime, deadline) {
    return this.#withTimeout(deadline, (done) =>
      this.#clipboard.get_content(this.#clipboardType, mime, (_clipboard, bytes) =>
        // an empty GLib.Bytes hands out no data at all
        done(bytes ? decoder.decode(bytes.get_data() ?? new Uint8Array(0)) : null)
      )
    );
  }

  #getText(deadline) {
    return this.#withTimeout(deadline, (done) =>
      this.#clipboard.get_text(this.#clipboardType, (_clipboard, text) => done(text ?? null))
    );
  }

  // `deadline` (monotonic ms) is shared by the reads of one paste: an owner that
  // never answers costs one timeout, not one per format.
  #withTimeout(deadline, start) {
    const remaining = Math.max(1, Math.ceil(deadline - GLib.get_monotonic_time() / 1000));
    return new Promise((resolve) => {
      let timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, remaining, () => {
        timer = 0;
        resolve(null);
        return GLib.SOURCE_REMOVE;
      });
      start((value) => {
        if (timer === 0) return;
        GLib.source_remove(timer);
        timer = 0;
        resolve(value);
      });
    });
  }
}
