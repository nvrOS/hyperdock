// gjs -m tests/app_first_seen_holder_check.js - the apps icon's pile and the launcher
// screen record launchers through one holder: what one writes the other sees, and
// neither can overwrite the other's record with a stale private copy. Exits 1 on failure.
import { assert, createSuite } from './mini_test.js';
import { FirstSeenHolder } from '../appFirstSeenHolder.js';

const { test, run } = createSuite();
const NOW = 5_000_000;

function disk(initial = { firstSeen: {}, goneSince: {} }) {
  const io = {
    stored: initial,
    saves: 0,
    clock: NOW,
    load: () => JSON.parse(JSON.stringify(io.stored)),
    save: (state) => {
      io.stored = JSON.parse(JSON.stringify(state));
      io.saves++;
    },
    now: () => io.clock,
  };
  return io;
}

test('two readers of one holder see the same record after either writes', () => {
  const io = disk();
  const holder = new FirstSeenHolder(io);
  const pile = (installed) => holder.record(installed);
  const screen = (installed) => holder.record(installed);
  pile([{ id: 'a.desktop', time: 100 }]);
  // an app installed between two pile rescans: the screen scans it first
  screen([{ id: 'a.desktop', time: 100 }, { id: 'new.desktop', time: NOW - 50 }]);
  // the pile's next scan sees the launcher upgraded (a later time) and must keep the record
  const seen = pile([{ id: 'a.desktop', time: 100 }, { id: 'new.desktop', time: NOW - 5 }]);
  assert.equal(seen['new.desktop'], NOW - 50, 'the screen record survived the pile scan');
  assert.equal(io.stored.firstSeen['new.desktop'], NOW - 50, 'and is on disk');
});

test('the state is read once; a later scan does not read the file again', () => {
  const io = disk({ firstSeen: { 'a.desktop': 1 }, goneSince: {} });
  let reads = 0;
  const load = io.load;
  io.load = () => (reads++, load());
  const holder = new FirstSeenHolder(io);
  holder.record([{ id: 'a.desktop', time: 9 }]);
  holder.record([{ id: 'a.desktop', time: 9 }]);
  assert.equal(reads, 1);
});

test('nothing is stored when nothing changed', () => {
  const io = disk({ firstSeen: { 'a.desktop': 1 }, goneSince: {} });
  const holder = new FirstSeenHolder(io);
  holder.record([{ id: 'a.desktop', time: 1 }]);
  holder.record([{ id: 'a.desktop', time: 1 }]);
  assert.equal(io.saves, 0);
  holder.record([{ id: 'a.desktop', time: 1 }, { id: 'b.desktop', time: 2 }]);
  assert.equal(io.saves, 1);
});

test('a missing or unreadable file is nothing known', () => {
  const io = disk();
  io.load = () => null;
  const seen = new FirstSeenHolder(io).record([{ id: 'a.desktop', time: 7 }]);
  assert.deepEqual(seen, { 'a.desktop': 7 });
});

run();
