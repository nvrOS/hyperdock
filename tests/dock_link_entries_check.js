// gjs -m tests/dock_link_entries_check.js - the `dock-links` setting as pure
// logic (no GNOME Shell): which entries render, what a label and a badge are,
// and every edit (add at an index, dedupe, edit, remove) leaving the entries
// the dock does not understand exactly as the user wrote them.
// Exits 1 on failure.
import { createChecker } from './harness.js';
import {
  editUrlEntry,
  hostBadge,
  insertFile,
  insertUrl,
  labelOf,
  linkEntries,
  removeEntry,
} from '../dockLinkEntries.js';

const { check, finish } = createChecker();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const url = (u, title) => (title === undefined ? { kind: 'url', url: u } : { kind: 'url', url: u, title });
const file = (path, title) => (title === undefined ? { kind: 'file', path } : { kind: 'file', path, title });

// ---- linkEntries: what renders -----------------------------------------------
{
  const raw = [
    url('https://example.com/a', 'Example'),
    file('/home/u/notes.pdf', 'notes'),
    url('javascript:alert(1)'),
    url('data:text/html,hi'),
    url('file:///etc/passwd'),
    url('not a url'),
    file('relative/path.pdf'),
    file(''),
    { kind: 'folder', path: '/tmp' },
    'https://example.com/string-entry',
    null,
    42,
    url('https://Example.COM:443/a#frag', 'Same page again'),
    url('http://other.example/x'),
  ];
  const entries = linkEntries(raw);
  check(same(entries.map((e) => e.at), [0, 1, 13]), 'only valid entries render; their position in the setting is kept', entries.map((e) => e.at));
  check(entries[0].kind === 'url' && entries[0].url === 'https://example.com/a' && entries[0].title === 'Example', 'a url entry carries its normalised url and title');
  check(entries[1].kind === 'file' && entries[1].path === '/home/u/notes.pdf' && entries[1].title === 'notes', 'a file entry carries its path and title');
  check(new Set(entries.map((e) => e.key)).size === entries.length, 'every entry has its own key');
  check(linkEntries('x').length === 0 && linkEntries(null).length === 0 && linkEntries({}).length === 0, 'a setting that is no array renders nothing');
  check(linkEntries([url('HTTP://Host.Example:80/p')])[0].url === 'http://host.example/p', 'a stored url is shown normalised');
  check(linkEntries([url('https://a.example/', 7)])[0].title === '', 'a title that is no string is empty');
  check(linkEntries([url('https://a.example/', '  two\n words  ')])[0].title === 'two words', 'a title is cleaned like every other title');
  check(linkEntries([file('/a/b\0c')]).length === 0, 'a path with a NUL byte is no file');
}

// ---- labelOf ---------------------------------------------------------------
{
  const [plain, titled, doc, docTitled] = linkEntries([
    url('https://www.example.com/a'),
    url('https://example.org/', 'Org'),
    file('/home/u/Documents/report.final.pdf'),
    file('/home/u/x.pdf', 'Title'),
  ]);
  check(labelOf(plain) === 'example.com', 'no title: the host without www.', labelOf(plain));
  check(labelOf(titled) === 'Org', 'the title wins');
  check(labelOf(plain, 'Fetched page') === 'Fetched page', 'a fetched title fills in an empty one');
  check(labelOf(titled, 'Fetched page') === 'Org', 'a fetched title never replaces the user title');
  check(labelOf(doc) === 'report.final.pdf', 'a file without title shows its file name', labelOf(doc));
  check(labelOf(docTitled) === 'Title', 'a file title wins');
}

// ---- hostBadge ---------------------------------------------------------------
{
  const a = hostBadge('https://www.example.com/a');
  const b = hostBadge('https://example.com/other');
  check(a.letter === 'E', 'the badge letter is the first letter of the host without www.', a.letter);
  check(a.background === b.background, 'the same host always gets the same colour');
  check(/^#[0-9a-f]{6}$/.test(a.background), 'the colour is a hex colour', a.background);
  const hosts = ['example.com', 'github.com', 'wikipedia.org', 'news.ycombinator.com', 'mozilla.org', 'kernel.org'];
  const colours = new Set(hosts.map((h) => hostBadge(`https://${h}/`).background));
  check(colours.size >= 5, 'different hosts get (nearly always) different colours', [...colours]);
  check(hostBadge('https://123.example/').letter === '1', 'a digit is a letter too');
  check(hostBadge('https://ßa.example/').letter === 'S', 'an upper-case form of several characters is cut to one');
  check(hostBadge('https://пример.рф/').letter === 'П', 'a non-latin host gets its upper-case first letter');
  check(hostBadge('https://[::1]:8080/').letter === '?', 'an address with no letter shows a question mark');
  check(hostBadge('nonsense').letter === '?', 'not a url: question mark');
  const spoof = hostBadge('https://x@good.example:1@evil.example/');
  check(spoof.background === hostBadge('https://evil.example/').background && spoof.background !== hostBadge('https://good.example/').background, 'the badge shows the host the browser opens (after the last @)');
  check(labelOf(linkEntries([url('https://x@good.example:1@evil.example/')])[0]) === 'evil.example', 'and so does the label');
}

// ---- insertUrl ---------------------------------------------------------------
{
  const raw = [url('https://a.example/', 'A'), file('/x/y.pdf'), url('https://b.example/')];
  const snapshot = JSON.stringify(raw);
  const r = insertUrl(raw, { url: 'https://c.example/p', title: 'C' }, 1);
  check(r.added && r.raw.length === 4 && r.raw[1].url === 'https://c.example/p' && r.raw[1].kind === 'url' && r.raw[1].title === 'C', 'a link lands at the given index of the rendered run', r.raw);
  check(r.key === linkEntries(r.raw)[1].key, 'the returned key addresses the new item');
  check(JSON.stringify(raw) === snapshot, 'the input is not changed');
  check(insertUrl(raw, { url: 'https://c.example/', title: '' }, 0).raw[0].title === undefined, 'no title: no title field');
  check(insertUrl(raw, { url: 'https://c.example/' }, 99).raw[3].url === 'https://c.example/', 'an index past the end appends');
  check(insertUrl(raw, { url: 'https://c.example/' }, -4).raw[0].url === 'https://c.example/', 'a negative index prepends');
  check(insertUrl(raw, { url: 'https://c.example/' }, Number.NaN).raw[3].url === 'https://c.example/', 'a NaN index appends');
  const dup = insertUrl(raw, { url: 'HTTPS://B.example', title: 'Better' }, 0);
  check(!dup.added && dup.raw[2].title === 'Better' && dup.raw.length === 3, 'a link already there keeps its place and adopts a title it lacked', dup);
  check(dup.key === linkEntries(raw)[2].key, 'the key of an existing link is returned so its item can bounce');
  const kept = insertUrl(raw, { url: 'https://a.example/', title: 'Other' }, 0);
  check(!kept.added && kept.raw === raw, 'an existing title is never replaced (same array back)');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/hosts', 'not a url', '', 'https://evil\\@good.example/', 'vbscript:x']) {
    const refused = insertUrl(raw, { url: bad }, 0);
    check(!refused.added && refused.key === null && refused.raw === raw, `refused: ${bad}`);
  }
  check(insertUrl(raw, null, 0).key === null && insertUrl(raw, {}, 0).key === null, 'no link: refused');
  const withJunk = [null, url('javascript:x'), url('https://a.example/'), 'junk', url('https://b.example/')];
  const j = insertUrl(withJunk, { url: 'https://n.example/' }, 1);
  check(j.raw[0] === null && j.raw[1].url === 'javascript:x' && j.raw[3].url === 'https://n.example/' && j.raw[4] === 'junk', 'entries the dock skips stay where they were; index 1 is after the first rendered link', j.raw);
  const empty = insertUrl('garbage', { url: 'https://n.example/' }, 0);
  check(!empty.added && empty.raw === 'garbage', 'a setting that is no array is never rewritten');
}

// ---- insertFile ---------------------------------------------------------------
{
  const raw = [url('https://a.example/')];
  const r = insertFile(raw, '/home/u/a.pdf', 0);
  check(r.added && r.raw[0].kind === 'file' && r.raw[0].path === '/home/u/a.pdf' && r.raw[1].url === 'https://a.example/', 'a file link is inserted at the index');
  check(r.raw[0].title === undefined, 'no title field by default');
  const again = insertFile(r.raw, '/home/u/a.pdf', 1);
  check(!again.added && again.raw === r.raw && again.key === r.key, 'the same file twice is one entry and returns its key');
  check(insertFile(raw, 'relative.pdf', 0).key === null, 'a relative path is refused');
  check(insertFile(raw, '', 0).key === null && insertFile(raw, null, 0).key === null, 'an empty path is refused');
  check(insertFile(raw, '/a/b/', 0).raw[0].path === '/a/b', 'a trailing slash is dropped');
  check(insertFile(raw, '/a/./b//c', 0).raw[0].path === '/a/b/c', 'dot segments and doubled slashes are normalised');
  check(insertFile(raw, '/a/../etc', 0).raw[0].path === '/a/../etc', 'dot-dot stays as written (a folder on the way may be a symlink)');
}

// ---- pages that differ only in the query are two links ---------------------------
{
  const both = linkEntries([url('https://example.com/?path=/'), url('https://example.com/?path=')]);
  check(both.length === 2, 'a slash that ends the query keeps two pages apart');
  const r = insertUrl([url('https://a.example/')], { url: 'https://a.example/', title: '  New ' }, 0);
  check(r.raw[0].title === 'New', 'a link without a title adopts the one dropped later (blank included)');
  check(insertUrl([url('https://a.example/', '   ')], { url: 'https://a.example/', title: 'New' }, 0).raw[0].title === 'New', 'a whitespace title counts as none');
  check(insertUrl([url('https://a.example/')], { url: 'https://a.example/', title: '  ' }, 0).raw.length === 1, 'a blank title changes nothing');
}

// ---- removeEntry --------------------------------------------------------------
{
  const raw = [url('https://a.example/'), 'junk', file('/x/y.pdf'), url('javascript:x')];
  const snapshot = JSON.stringify(raw);
  const [a, f] = linkEntries(raw);
  const out = removeEntry(raw, a.key);
  check(out.length === 3 && out[0] === 'junk' && out[2].url === 'javascript:x', 'removing one entry leaves junk exactly as it was', out);
  const twice = [url('https://a.example/'), url('HTTPS://A.example/#x')];
  check(linkEntries(removeEntry(twice, linkEntries(twice)[0].key)).length === 0, 'removing a page also removes its other spellings');
  check(removeEntry(raw, f.key).length === 3, 'a file entry is removed by its key');
  check(removeEntry(raw, 'url:https://nothing.example') === raw, 'an unknown key returns the same array');
  check(removeEntry('garbage', 'x') === 'garbage', 'a setting that is no array is left alone');
  check(JSON.stringify(raw) === snapshot, 'the input is not changed');
}

// ---- editUrlEntry ----------------------------------------------------------------
{
  const raw = [{ kind: 'url', url: 'https://a.example/', title: 'A', extra: 1 }, url('https://b.example/')];
  const [a] = linkEntries(raw);
  const done = editUrlEntry(raw, a.key, { url: 'c.example/new', title: ' New  title ' });
  check(done.error === null && done.raw[0].url === 'https://c.example/new' && done.raw[0].title === 'New title', 'url and title are replaced, the url normalised', done);
  check(done.raw[0].extra === 1 && done.raw[1] === raw[1], 'fields the editor does not know and other entries are untouched');
  check(done.key === linkEntries(done.raw)[0].key && done.key !== a.key, 'the new key is returned');
  const cleared = editUrlEntry(raw, a.key, { url: 'https://a.example/', title: '   ' });
  check(cleared.raw[0].title === undefined && cleared.error === null, 'an empty title removes the field');
  check(editUrlEntry(raw, a.key, { url: 'javascript:alert(1)', title: 'x' }).error === 'invalid-url', 'javascript: is refused');
  check(editUrlEntry(raw, a.key, { url: '', title: 'x' }).error === 'invalid-url', 'an empty url is refused');
  check(editUrlEntry(raw, a.key, { url: 'https://b.example', title: 'x' }).error === 'duplicate', 'another link already has that page');
  check(editUrlEntry(raw, 'url:https://zzz.example', { url: 'https://q.example', title: '' }).error === 'missing', 'an entry that is gone is reported');
  const unchanged = editUrlEntry(raw, a.key, { url: 'https://a.example/', title: 'A' });
  check(unchanged.raw === raw && unchanged.error === null, 'saving without change returns the same array');
  check(editUrlEntry(raw, a.key, { url: 'https://a.example/#frag', title: 'A' }).raw[0].url === 'https://a.example/#frag', 'a fragment is kept when the user types one');
  const withFile = [file('/x/y.pdf')];
  const hidden = [url('https://a.example/'), url('HTTPS://A.example/#x')];
  const moved = editUrlEntry(hidden, linkEntries(hidden)[0].key, { url: 'https://c.example/', title: '' });
  check(linkEntries(moved.raw).length === 1 && linkEntries(moved.raw)[0].url === 'https://c.example/', 'editing a page also drops its other spellings, they must not take its place', moved.raw);
  check(editUrlEntry(withFile, linkEntries(withFile)[0].key, { url: 'https://q.example', title: '' }).error === 'missing', 'a file entry cannot be edited as a link');
}

finish();
