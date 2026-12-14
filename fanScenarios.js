'use strict';

// Fan order scenario for the nested smoke shell (D2DA_PROBE=1,
// D2DA_PROBE_SCENARIO=fan, driven by tools/stacks-shell.sh): Downloads is
// opened as a fan by a real click on its dock item and the entries are
// measured against the dock item. With the date sort the newest file must stand
// nearest the dock and "More..." farthest (macOS order, ticket #69); a name
// longer than the fan label's limit is cut in the middle (ticket #57). `h`
// carries probeScenarios.js's helpers: check, say, sleep, shot, closeOverview.

import GLib from 'gi://GLib';
import { FAN_LABEL_MAX, middleCut } from './stackCaption.js';
import { pointerFor } from './stackScenarios.js';

const S = 'fan';
const FAN = 0;
const LONG_NAME = 'Quarterly financial report with a very long descriptive title - final reviewed copy 2026-10-30 19-41-08.pdf';

// the entries of the open fan with their distance from the dock item,
// nearest first
function entriesByDistance(dock, d) {
  const list = dock._list;
  if (!list?._box || !list._target) return [];
  const [tx, ty] = d.centreOf(list._target);
  return list._box
    .get_children()
    .filter((c) => c._icon)
    .map((c) => {
      const [x, y] = d.centreOf(c._icon);
      return { label: c._label.text, distance: Math.hypot(x - tx, y - ty) };
    })
    .sort((a, b) => a.distance - b.distance);
}

export async function fanScenario(ext, h) {
  const dock = ext.docks?.[0];
  if (!dock) return h.check(S, 'a dock exists', false);
  await h.closeOverview();
  await h.sleep(3000);

  // the newest file of the stack, with a name that must be cut
  const folder = ext._settings.get_string('downloads-path');
  GLib.file_set_contents(GLib.build_filenamev([folder, LONG_NAME]), 'x');

  ext._settings.set_int('downloads-stack-view', FAN);
  await h.sleep(2500);
  const item = dock._folderIcons?.get('downloads');
  if (!item) return h.check(S, 'the Downloads stack item exists', false);

  const d = pointerFor(dock, h);
  await d.clickOn(item._renderer ?? item);
  await h.sleep(2500);
  const entries = entriesByDistance(dock, d);
  h.say({ scenario: S, entries });
  h.check(S, 'the fan shows the five files and More...', entries.length === 6, { count: entries.length });
  if (entries.length) {
    const labels = entries.map((e) => e.label);
    h.check(S, 'the newest file is the entry nearest the dock', labels[0] === middleCut(LONG_NAME), { nearest: labels[0] });
    h.check(S, 'More... is the entry farthest from the dock', labels[labels.length - 1] === 'More...', { farthest: labels[labels.length - 1] });
    h.check(S, 'the files in between run from newer to older', labels.slice(1, -1).join(',') === 'report-00.pdf,report-01.pdf,report-02.pdf,report-03.pdf', { labels });
    h.check(S, `the long name is cut in the middle at ${FAN_LABEL_MAX} characters`, Array.from(labels[0]).length === FAN_LABEL_MAX && labels[0].includes('...') && labels[0].endsWith('08.pdf'), { label: labels[0] });
  }
  await h.shot('fan-downloads-open');
  await d.park();
  dock._destroyList?.();
}
