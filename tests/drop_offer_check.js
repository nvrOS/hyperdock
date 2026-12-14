// gjs -m tests/drop_offer_check.js - what a drag still in flight offers (its
// mimetypes, the uri-list read ahead, the file kinds found for it) and whether
// a dock item takes it, before anything is dropped. Exits 1 on failure.
import { createChecker } from './harness.js';
import { offerAction, offerKinds } from '../dropOffer.js';

const { check, finish } = createChecker();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const FILE_URI = 'file:///home/u/a.png';
const WEB_URI = 'https://example.com/a.png';
const GTK = ['text/uri-list', 'text/plain;charset=utf-8'];
const CHROME = ['text/uri-list', 'text/plain', 'text/html'];
const FIREFOX = ['text/x-moz-url', 'text/uri-list', 'text/plain', 'text/html'];

// ---- kinds -----------------------------------------------------------------
check(same(offerKinds({ mimes: GTK, uris: [FILE_URI] }, ['image']), ['image']), 'files read ahead: their own kinds');
check(same(offerKinds({ mimes: GTK, uris: [FILE_URI] }, null), ['file']), 'files read ahead, kinds not known yet: one plain file');
check(same(offerKinds({ mimes: GTK, uris: null }, null), ['file']), 'a uri-list not read yet is judged a plain file');
check(same(offerKinds({ mimes: CHROME, uris: [WEB_URI] }, null), ['url']), 'Chrome: a web link');
check(same(offerKinds({ mimes: FIREFOX, uris: null }, null), ['url']), 'Firefox: a web link before any read');
check(same(offerKinds({ mimes: CHROME, uris: [FILE_URI] }, ['file']), ['url']), 'file URIs next to browser markers are never files');
check(same(offerKinds({ mimes: ['text/uri-list'], uris: [WEB_URI] }, null), ['url']), 'a uri-list of web links is a link');
check(same(offerKinds({ mimes: ['text/uri-list'], uris: [FILE_URI, WEB_URI] }, null), ['url']), 'a uri-list mixing a file and a link is no list of files');
check(same(offerKinds({ mimes: ['text/uri-list'], uris: ['smb://nas/x'] }, null), ['remote']), 'a non-file, non-web URI is a remote file');
check(same(offerKinds({ mimes: ['text/plain;charset=utf-8', 'text/plain'], uris: null }, null), ['text']), 'text only');
check(same(offerKinds({ mimes: ['image/png'], uris: null }, null), ['image-data']), 'an image without a file');
check(same(offerKinds({ mimes: ['application/x-thing'], uris: null }, null), ['none']), 'anything else');
check(same(offerKinds({ mimes: [], fileList: true, uris: null }, null), ['file']), 'a portal file list counts as files');
check(same(offerKinds({ mimes: ['TEXT/URI-LIST;x=y'], uris: null }, null), ['file']), 'mimetypes compare without case and parameters');
check(same(offerKinds({ mimes: GTK, uris: [FILE_URI, `${FILE_URI}2`] }, ['folder', 'file']), ['folder', 'file']), 'a batch keeps every kind');

// ---- the table, item by item -------------------------------------------------
check(offerAction(['file'], 'stack') === 'move-or-copy', 'a file goes into a stack');
check(offerAction(['url', 'folder'], 'stack') === 'move-or-copy', 'one takeable kind is enough to accept');
check(offerAction(['url'], 'stack') === 'refuse', 'a web link is refused by a stack');
check(offerAction(['text'], 'trash') === 'refuse', 'text is refused by the Trash');
check(offerAction(['url'], 'trash') === 'refuse', 'a web link is refused by the Trash');
check(offerAction(['url'], 'app') === 'open-with', 'a web link opens in an app');
check(offerAction(['text'], 'app') === 'refuse', 'text is refused by an app');
check(offerAction(['file'], 'trash') === 'trash', 'a file goes to the Trash');
check(offerAction(['none'], 'stack') === 'refuse', 'nothing known is refused');
check(offerAction([], 'stack') === 'refuse', 'an empty offer is refused');
const only = (...names) => (action) => names.includes(action);
check(offerAction(['file'], 'dock', only('add-folder')) === 'refuse', 'an action nothing implements is a refusal');
check(offerAction(['file', 'folder'], 'dock', only('add-folder')) === 'add-folder', 'the first kind with an implemented action decides');
check(offerAction(['file'], 'dock', only('add-file')) === 'add-file', 'an implemented action is returned');

finish();
