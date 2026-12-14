'use strict';

// What a drag that has not been dropped yet offers, and whether a dock item
// takes it. The drop helper (apps/file-drops.js) reports a drag's mimetypes
// when it enters its window and, for a text/uri-list, the URIs read ahead; the
// glue adds the kind of each file once GIO told it. From those this module
// names the kinds dropClassify.js's table knows, so the cursor and the target
// highlight agree with what the drop will do. Pure (no gi:// imports): runs
// under plain gjs in tests/drop_offer_check.js.
//
// Rules:
//   * A browser marker (text/x-moz-url, _NETSCAPE_URL, text/html) makes the
//     drag a web link whatever its uri-list says: a page controls every
//     payload, so file URIs next to a marker are never a list of files.
//   * Until the uri-list is read the drag is judged one plain file, so the
//     cursor is not refused for the first few milliseconds; the drop itself
//     is classified from the data, never from this guess.

import { dropActionFor } from './dropClassify.js';
import { baseMime } from './webLinks.js';

export const BROWSER_MARKERS = ['text/x-moz-url', '_netscape_url', 'text/html'];
const FILE_LIST_MIMES = ['text/uri-list', 'x-special/gnome-copied-files'];
const FILE_URI_RE = /^file:\/\//i;
const HTTP_URI_RE = /^https?:/i;

// offer: { mimes, uris, fileList? } uris is the uri-list read ahead or null,
//   fileList true when the source offers a Gdk.FileList (a sandboxed app);
// fileKinds: classifyFile results for `uris`, or null while unknown
// -> kinds for dropActionFor()
export function offerKinds({ mimes, uris, fileList }, fileKinds) {
  const offered = new Set(mimes.map(baseMime));
  const marked = BROWSER_MARKERS.some((m) => offered.has(m));
  if (!marked && Array.isArray(uris) && uris.length > 0) {
    if (uris.every((uri) => FILE_URI_RE.test(uri))) {
      return fileKinds?.length === uris.length ? fileKinds : ['file'];
    }
    // web links, else places that are no files (smb:, sftp:, trash:)
    return uris.some((uri) => HTTP_URI_RE.test(uri)) ? ['url'] : ['remote'];
  }
  if (marked) return ['url'];
  if (fileList || FILE_LIST_MIMES.some((m) => offered.has(m))) return ['file'];
  if (offered.has('text/plain')) return ['text'];
  if ([...offered].some((m) => m.startsWith('image/'))) return ['image-data'];
  return ['none'];
}

// the first action any of the kinds has on `target` ('stack', 'trash', 'app',
// 'dock') that `canDo(action)` accepts, or 'refuse' when none has one; an
// action nothing implements yet is a refusal, not a drop that does nothing
export function offerAction(kinds, target, canDo = () => true) {
  for (const kind of kinds) {
    const action = dropActionFor(kind, target);
    if (action !== 'refuse' && canDo(action)) return action;
  }
  return 'refuse';
}
