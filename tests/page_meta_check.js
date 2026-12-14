// gjs -m tests/page_meta_check.js - what the opt-in fetch of a dock link
// takes from a page (no GNOME Shell, no network): its title and the address
// of its icon, and how a relative address resolves against the page.
// Exits 1 on failure.
import { createChecker } from './harness.js';
import { parsePageMeta, resolveUrl } from '../pageMeta.js';

const { check, finish } = createChecker();
const page = 'https://example.com/docs/index.html?q=1#top';

// ---- resolveUrl --------------------------------------------------------------
{
  const r = (ref, base = page) => resolveUrl(base, ref);
  check(r('https://cdn.example.net/i.png') === 'https://cdn.example.net/i.png', 'an absolute address stays');
  check(r('//cdn.example.net/i.png') === 'https://cdn.example.net/i.png', 'a protocol-relative address takes the scheme of the page');
  check(r('/favicon.ico') === 'https://example.com/favicon.ico', 'a root-relative address');
  check(r('icon.png') === 'https://example.com/docs/icon.png', 'a relative address sits next to the page');
  check(r('../img/icon.png') === 'https://example.com/img/icon.png', 'dot-dot climbs one folder');
  check(r('../../../../x.png') === 'https://example.com/x.png', 'dot-dot never climbs above the root');
  check(r('./a/./b.png') === 'https://example.com/docs/a/b.png', 'dot segments go');
  check(r('icon.png', 'http://host.example:8080/a') === 'http://host.example:8080/icon.png', 'port and scheme of the page are kept');
  check(r('x.png?v=2') === 'https://example.com/docs/x.png?v=2', 'a query stays');
  check(r('javascript:alert(1)') === null, 'javascript: is no address');
  check(r('data:image/png;base64,AAAA') === null, 'data: is no address (nothing to fetch)');
  check(r('file:///etc/passwd') === null, 'file: is no address');
  check(r('') === null && r('   ') === null && r(null) === null, 'nothing resolves to nothing');
  check(r('x.png', 'not a url') === null, 'a base that is no http(s) page resolves nothing');
  check(r('https://evil.example\\@good.example/x.png') === null, 'a backslash is refused (as in webLinks)');
}

// ---- title ---------------------------------------------------------------------
{
  const t = (html) => parsePageMeta(html, page).title;
  check(t('<html><head><title>Example Domain</title></head>') === 'Example Domain', 'the <title>');
  check(t('<TITLE lang="en">\n  Spaced \n out  </TITLE>') === 'Spaced out', 'case, attributes and whitespace');
  check(t('<title>Tom &amp; Jerry &#39;99 &lt;3</title>') === "Tom & Jerry '99 <3", 'entities decode');
  check(t('<meta property="og:title" content="Open Graph"><title></title>') === 'Open Graph', 'an empty <title> falls back to og:title');
  check(t('<meta content="Reversed" property="og:title">') === 'Reversed', 'og:title with the attributes the other way round');
  check(t('<p>no title here</p>') === '', 'no title: empty');
  check(t('<title>unterminated') === '', 'an unterminated title is empty');
  check(t('<title>' + 'x'.repeat(500) + '</title>').length <= 120, 'a long title is cut like every other title');
  check(t('<title><script>alert(1)</script>Safe</title>').includes('<') === false, 'no markup survives in the title');
  check(t(null) === '' && t(undefined) === '' && t(7) === '', 'no page, no title');
  check(t('<head><title>Page</title></head><body><svg><title>Icon</title></svg>') === 'Page', 'the title of the head, not that of an inline svg');
  check(t('<head></head><body><title>Late</title>') === 'Late', 'no title in the head: the first one anywhere');
}

// ---- icon ----------------------------------------------------------------------
{
  const i = (html, url = page) => parsePageMeta(html, url).iconUrl;
  check(i('<link rel="icon" href="/img/fav.png">') === 'https://example.com/img/fav.png', 'rel=icon');
  check(i('<link rel="shortcut icon" href="fav.ico">') === 'https://example.com/docs/fav.ico', 'rel="shortcut icon"');
  check(i('<link href="/a.png" rel="ICON" type="image/png">') === 'https://example.com/a.png', 'attribute order and case do not matter');
  check(i('<link rel="apple-touch-icon" href="/touch.png"><link rel="icon" href="/small.png">') === 'https://example.com/small.png', 'rel=icon beats apple-touch-icon');
  check(i('<link rel="apple-touch-icon" href="/touch.png">') === 'https://example.com/touch.png', 'apple-touch-icon alone is used');
  check(i('<link rel="stylesheet" href="/x.css">') === 'https://example.com/favicon.ico', 'no icon link: /favicon.ico');
  check(i('') === 'https://example.com/favicon.ico', 'no markup: /favicon.ico');
  check(i('<link rel="icon" href="javascript:alert(1)">') === 'https://example.com/favicon.ico', 'a hostile icon address is ignored');
  check(i('<link rel="icon" href="data:image/png;base64,AAAA">') === 'https://example.com/favicon.ico', 'a data: icon is not fetched');
  check(i('<link rel="icon" href="//cdn.example.net/i.png">') === 'https://cdn.example.net/i.png', 'an icon on another host');
  check(i('<link rel="icon" href="/x.png">', 'http://h.example:81/p') === 'http://h.example:81/x.png', 'port and scheme follow the page');
  check(i('<link rel=icon href=/unquoted.png>') === 'https://example.com/unquoted.png', 'unquoted attributes');
  check(parsePageMeta('<title>t</title>', 'not a url').iconUrl === null, 'a page address that is no http(s) URL has no icon');
}

// ---- hostile pages cost one pass -------------------------------------------------
{
  // a page controls its markup: unclosed tags must not make the scan quadratic
  const start = Date.now();
  for (const hostile of ['<link rel="icon" '.repeat(15000), '<meta property="og:title" '.repeat(15000), '<title '.repeat(30000)]) {
    parsePageMeta(hostile, page);
  }
  check(Date.now() - start < 1500, 'pages of unclosed tags are read in linear time', Date.now() - start);
}

finish();
