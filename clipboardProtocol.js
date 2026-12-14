'use strict';

// What the multi-format clipboard helper (apps/clipboard.js) offers for a copy
// or a cut, and the line protocol between the Shell (stackClipboardHelper.js)
// and the helper, as pure functions (no gi:// imports) so both ends and
// tests/clipboard_helper_check.js share them.
//
//   stdin   copy <id> <uri>...   own the clipboard with these files, as a copy
//           cut <id> <uri>...    the same, as a cut
//           cancel               drop a copy that has not been made yet
//           (<id> counts the Shell's requests: the helper repeats it in its
//           events so a late answer to an earlier copy is told from the answer
//           to the current one)
//   stdout  {"ready":true}  {"focused":<id>}  {"owned":<id>}
//           {"failed":"<why>"}  (no event for losing the clipboard: only the
//           focused client is told, so the Shell watches Meta.Selection instead)
//   events are written with encodeEvent of dragOutProtocol.js
//
// Why a client at all: St.Clipboard and Meta.SelectionSourceMemory carry
// exactly one mimetype and a GJS subclass of Meta.SelectionSource cannot be
// registered, so the Shell alone cannot offer x-special/gnome-copied-files
// (what Files pastes, cut or copy) next to text/uri-list (what browsers and
// chat apps read) and text/plain. A GTK4 client owns the selection with all of
// them at once.
//
// A line the parser does not understand is null, never a guess.

import { pathOfFileUri } from './dragOutPayload.js';
import { buildCopiedFiles, toUriList } from './stackClipboard.js';

const URI_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\S*$/;
const ID_RE = /^\d+$/;
// a line to the helper is one pipe write on the compositor's thread: past this
// size it would block the Shell when the helper is slow to read
export const MAX_LINE_BYTES = 48 * 1024;

// { copiedFiles, uriList, plain }: the three payloads, or null for no items.
// text/plain is what pasting into a text field gives: paths for local files. A
// path with a control character (a file named "x\nrm -rf ~\n") stays its
// escaped URI: pasted into a terminal it would run.
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const plainOf = (uri) => {
  const path = pathOfFileUri(uri);
  return path === null || CONTROL_RE.test(path) ? uri : path;
};

export function clipboardTexts(uris, cut) {
  const copiedFiles = buildCopiedFiles(uris, cut);
  if (copiedFiles === null) return null;
  return {
    copiedFiles,
    uriList: toUriList(uris),
    plain: uris.map(plainOf).join('\n'),
  };
}

export function encodeSet(uris, cut, id) {
  if (!Array.isArray(uris) || uris.length === 0 || !uris.every((u) => URI_RE.test(u))) return null;
  if (!Number.isInteger(id) || id < 0) return null;
  const line = [cut ? 'cut' : 'copy', id, ...uris].join(' ');
  return new TextEncoder().encode(line).length > MAX_LINE_BYTES ? null : line;
}

// { cmd: 'set', cut, id, uris } | { cmd: 'cancel' } | null
export function parseCommand(line) {
  const [cmd, ...args] = String(line).trim().split(' ');
  if (cmd === 'cancel' && args.length === 0) return { cmd };
  if (cmd !== 'copy' && cmd !== 'cut') return null;
  const [id, ...uris] = args;
  if (!ID_RE.test(id ?? '') || uris.length === 0 || !uris.every((u) => URI_RE.test(u))) return null;
  return { cmd: 'set', cut: cmd === 'cut', id: Number(id), uris };
}

// { type: 'ready' } | { type: 'focused'|'owned', id } | { type: 'failed', message } | null
export function parseEvent(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return null;
  }
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) return null;
  if (msg.ready === true) return { type: 'ready' };
  for (const type of ['focused', 'owned']) {
    if (Number.isInteger(msg[type]) && msg[type] >= 0) return { type, id: msg[type] };
  }
  if (typeof msg.failed === 'string') return { type: 'failed', message: msg.failed };
  return null;
}
