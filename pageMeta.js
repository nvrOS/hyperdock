'use strict';

// What the opt-in fetch of a dock link reads from a page (no gi:// imports, so
// tests/page_meta_check.js runs under plain gjs): the page's title and the
// address of its icon. The network code (webLinkFetch.js) only moves bytes;
// every decision about what a page said is here, and an address a page names
// is only ever followed when it is http(s) (a page controls its own markup).

import { cleanTitle, htmlText, normalizeUrl } from './webLinks.js';

const ORIGIN_RE = /^(https?:\/\/[^/?#]+)([^?#]*)/i;
// '[^<>]*' (not '[^>]*') so a page of unclosed tags costs one pass, not one per tag
const TITLE_RE = /<title(?:\s[^<>]*)?>([\s\S]*?)<\/title\s*>/i;
const HEAD_END_RE = /<\/head\s*>/i;
const TAG_RE = /<(link|meta)\s[^<>]*>/gi;

// The http(s) address `ref` (as a page wrote it) stands for on page `base`,
// or null. Only a base that already is a normalised http(s) URL resolves.
export function resolveUrl(base, ref) {
  if (typeof ref !== 'string') return null;
  const text = ref.trim();
  const page = ORIGIN_RE.exec(typeof base === 'string' ? base : '');
  if (text === '' || page === null || normalizeUrl(base) === null) return null;
  const [, origin, path] = page;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return normalizeUrl(text);
  if (text.startsWith('//')) {
    return normalizeUrl(`${origin.slice(0, origin.indexOf(':'))}:${text}`);
  }
  let target;
  if (text.startsWith('/')) target = text;
  else if (text.startsWith('?')) target = `${path}${text}`;
  else target = `${path.slice(0, path.lastIndexOf('/') + 1)}${text}`;
  const cut = target.search(/[?#]/);
  const tail = cut < 0 ? '' : target.slice(cut);
  const segments = [];
  for (const part of (cut < 0 ? target : target.slice(0, cut)).split('/')) {
    if (part === '.') continue;
    if (part === '..') segments.pop();
    else segments.push(part);
  }
  const resolved = segments.join('/').replace(/^\/*/, '/');
  return normalizeUrl(`${origin}${resolved}${tail}`);
}

function attributeOf(tag, name) {
  const match = new RegExp(
    `\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
    'i'
  ).exec(tag);
  return match ? (match[1] ?? match[2] ?? match[3]) : null;
}

function titleOf(html) {
  const headEnd = HEAD_END_RE.exec(html);
  const head = headEnd ? html.slice(0, headEnd.index) : html;
  const fromHead = TITLE_RE.exec(head);
  const title = fromHead ? cleanTitle(htmlText(fromHead[1])) : '';
  if (title !== '') return title;
  for (const [tag] of head.matchAll(TAG_RE)) {
    if (/^<meta/i.test(tag) && attributeOf(tag, 'property')?.toLowerCase() === 'og:title') {
      const og = cleanTitle(htmlText(attributeOf(tag, 'content') ?? ''));
      if (og !== '') return og;
    }
  }
  const anywhere = TITLE_RE.exec(html);
  return anywhere ? cleanTitle(htmlText(anywhere[1])) : '';
}

// rel=icon (also "shortcut icon") before apple-touch-icon; the first
// usable one of each kind wins
function iconHref(html) {
  const found = { icon: null, touch: null };
  for (const [tag] of html.matchAll(TAG_RE)) {
    if (!/^<link/i.test(tag)) continue;
    const rel = (attributeOf(tag, 'rel') ?? '').toLowerCase().split(/\s+/);
    const href = attributeOf(tag, 'href');
    if (href === null) continue;
    if (rel.includes('icon')) found.icon ??= href;
    else if (rel.includes('apple-touch-icon')) found.touch ??= href;
  }
  return [found.icon, found.touch].filter((href) => href !== null);
}

// { title, iconUrl } of `html`, the page at `pageUrl`. title '' without one;
// iconUrl is the page's icon link, else /favicon.ico of its origin, null for
// a page that is not an http(s) URL.
export function parsePageMeta(html, pageUrl) {
  const text = typeof html === 'string' ? html : '';
  const page = ORIGIN_RE.exec(typeof pageUrl === 'string' ? pageUrl : '');
  const title = titleOf(text);
  if (page === null || normalizeUrl(pageUrl) === null) {
    return { title, iconUrl: null };
  }
  for (const href of iconHref(text)) {
    const resolved = resolveUrl(pageUrl, href);
    if (resolved !== null) return { title, iconUrl: resolved };
  }
  return { title, iconUrl: `${page[1]}/favicon.ico` };
}
