'use strict';

// The one owner of the first-seen state (appFirstSeen.js has the rules). The apps
// icon's pile and the launcher screen both record the launchers they scan through
// the same holder, so neither works from a private copy that could overwrite what
// the other recorded. Pure (no gi:// imports): the file access is injected, and
// tests/app_first_seen_holder_check.js runs it under plain gjs.

import { mergeFirstSeen, parseFirstSeen } from './appFirstSeen.js';

export class FirstSeenHolder {
  // io: { load(): state, save(state), now(): seconds }
  constructor(io) {
    this._io = io;
    this._state = null;
  }

  // Record the scanned launchers ([{id, time}]) and give back when each id was
  // first seen: {id: seconds}. The state is read once, then kept here; it is
  // stored again only when it changed.
  record(installed) {
    this._state ??= this._io.load() ?? parseFirstSeen('');
    const { state, changed } = mergeFirstSeen(this._state, installed, this._io.now());
    this._state = state;
    if (changed) this._io.save(state);
    return state.firstSeen;
  }
}
