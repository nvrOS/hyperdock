'use strict';

// Opt-in page title and favicon of the dock's web links (setting
// dock-links-fetch-titles, default off: fetching contacts the site and the
// address came from a drag). Nothing here runs, and no Soup session exists,
// until the dock asks for a link that has no title of the user's own.
//
// Results are cached in the user cache directory (one small JSON file per
// link, the icon next to it) so a page is fetched once; a failed fetch is
// remembered for an hour. What a page said is read by pageMeta.js; this file
// moves bytes with hard caps and short timeouts.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import Soup from 'gi://Soup?version=3.0';
import { linkKey } from './webLinks.js';
import { parsePageMeta } from './pageMeta.js';

const TIMEOUT_S = 8;
const PAGE_CAP = 256 * 1024;
const ICON_CAP = 256 * 1024;
const CHUNK = 16 * 1024;
const RETRY_AFTER_S = 3600;
const ICON_PX = 64;
const USER_AGENT = 'Hyperdock-link-title-fetch';

function cacheDir() {
  return GLib.build_filenamev([GLib.get_user_cache_dir(), 'hyperdock', 'links']);
}

function cacheName(url) {
  return GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, linkKey(url), -1);
}

function callbackPromise(start) {
  return new Promise((resolve, reject) => {
    start((source, result) => resolve({ source, result }), reject);
  });
}

// The body of `message`, at most `cap` bytes, as Uint8Array; null when the
// response is not 200 or its content type is not accepted by `acceptType`.
async function get(session, url, cap, acceptType, cancellable) {
  const message = Soup.Message.new('GET', url);
  if (message === null) return null;
  const { source, result } = await callbackPromise((done) =>
    session.send_async(message, GLib.PRIORITY_DEFAULT, cancellable, done)
  );
  const stream = source.send_finish(result);
  try {
    const [type, params] = message.get_response_headers().get_content_type();
    if (message.get_status() !== Soup.Status.OK || !acceptType(type ?? '')) {
      return null;
    }
    const chunks = [];
    let total = 0;
    while (total < cap) {
      const { source: input, result: read } = await callbackPromise((done) =>
        stream.read_bytes_async(CHUNK, GLib.PRIORITY_DEFAULT, cancellable, done)
      );
      const bytes = input.read_bytes_finish(read).toArray();
      if (bytes.length === 0) break;
      chunks.push(bytes);
      total += bytes.length;
    }
    const body = new Uint8Array(Math.min(total, cap));
    let at = 0;
    for (const chunk of chunks) {
      const part = chunk.subarray(0, Math.max(0, body.length - at));
      body.set(part, at);
      at += part.length;
    }
    return { body, charset: params?.charset ?? 'utf-8' };
  } finally {
    stream.close_async(GLib.PRIORITY_DEFAULT, null, (s, r) => {
      try {
        s.close_finish(r);
      } catch {
        // already closed by the cancelled read
      }
    });
  }
}

function decode(body, charset) {
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}

// An icon file only counts when gdk-pixbuf can read it: a page may serve
// anything at /favicon.ico.
function readableImage(path) {
  try {
    GdkPixbuf.Pixbuf.new_from_file_at_size(path, ICON_PX, ICON_PX);
    return true;
  } catch {
    return false;
  }
}

export class LinkMeta {
  // onChange(url): called when a link's meta became known
  constructor(onChange) {
    this._onChange = onChange;
    this._session = null;
    this._cancellable = new Gio.Cancellable();
    this._memory = new Map();
    this._pending = new Set();
  }

  // { title, iconPath } of a link already fetched (iconPath null without an
  // icon), or null while unknown or unfetched. Never touches the network.
  lookup(url) {
    const name = cacheName(url);
    if (this._memory.has(name)) return this._memory.get(name);
    const meta = this._readCache(name);
    if (meta !== null) this._memory.set(name, meta);
    return meta;
  }

  _readCache(name) {
    const base = GLib.build_filenamev([cacheDir(), name]);
    try {
      const [, bytes] = GLib.file_get_contents(`${base}.json`);
      const saved = JSON.parse(new TextDecoder().decode(bytes));
      const failedRecently =
        saved.failedAt && GLib.get_real_time() / 1e6 - saved.failedAt < RETRY_AFTER_S;
      if (saved.failedAt && !failedRecently) return null;
      const iconPath = saved.icon && GLib.file_test(`${base}.icon`, GLib.FileTest.EXISTS) ? `${base}.icon` : null;
      return { title: String(saved.title ?? ''), iconPath };
    } catch {
      return null;
    }
  }

  _writeCache(name, saved, icon) {
    const dir = cacheDir();
    GLib.mkdir_with_parents(dir, 0o700);
    const base = GLib.build_filenamev([dir, name]);
    if (icon) GLib.file_set_contents(`${base}.icon`, icon);
    GLib.file_set_contents(`${base}.json`, JSON.stringify({ ...saved, icon: !!icon }));
  }

  // Starts the fetch of `url` unless it is known or under way.
  request(url) {
    const name = cacheName(url);
    if (this._pending.has(name) || this.lookup(url) !== null) return;
    this._pending.add(name);
    this._fetch(url, name)
      .catch((e) => {
        if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
          console.warn('d2da: dock link fetch', url, e.message);
          this._remember(name, { failedAt: GLib.get_real_time() / 1e6, title: '' }, null);
        }
      })
      .finally(() => {
        this._pending.delete(name);
        this._onChange(url);
      });
  }

  _remember(name, saved, icon) {
    this._writeCache(name, saved, icon);
    this._memory.delete(name);
  }

  async _fetch(url, name) {
    this._session ??= new Soup.Session({ timeout: TIMEOUT_S, user_agent: USER_AGENT });
    const session = this._session;
    const page = await get(session, url, PAGE_CAP, (type) => /^(text\/html|application\/xhtml\+xml)$/i.test(type), this._cancellable);
    if (page === null) {
      this._remember(name, { failedAt: GLib.get_real_time() / 1e6, title: '' }, null);
      return;
    }
    const meta = parsePageMeta(decode(page.body, page.charset), url);
    let icon = null;
    if (meta.iconUrl !== null) {
      try {
        const reply = await get(session, meta.iconUrl, ICON_CAP, (type) => /^image\//i.test(type) || type === 'application/octet-stream', this._cancellable);
        icon = reply?.body ?? null;
      } catch (e) {
        if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) throw e;
        console.warn('d2da: dock link icon', meta.iconUrl, e.message);
      }
    }
    this._remember(name, { title: meta.title }, icon);
    if (icon && !readableImage(GLib.build_filenamev([cacheDir(), `${name}.icon`]))) {
      this._remember(name, { title: meta.title }, null);
    }
  }

  destroy() {
    this._cancellable.cancel();
    this._session?.abort();
    this._session = null;
    this._memory.clear();
  }
}
