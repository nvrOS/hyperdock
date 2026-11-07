'use strict';

// The line protocol between the Shell (stackDragOut.js) and the drag-out
// helper client (apps/drag-out.js), as pure functions (no gi:// imports) so
// both ends and tests/drag_out_check.js share one parser.
//
//   stdin   drag <uri>...   arm the payload; the helper finds the drag icon
//                           and the allowed actions from the URIs itself
//           show            present the undecorated window (the Shell places it first)
//           hide            unmap it (a running drag survives)
//   stdout  {"ready":true}  {"mapped":true}  {"hidden":true}  {"enter":true}
//           {"pressed":{"button":N}}  {"dragBegin":true}
//           {"dragEnd":{"action":0|1|2}}   0 refused/cancelled, 1 copy, 2 move
//           {"dragFailed":"<why>"}         Gdk.Drag.begin refused
//
// `mapped`, `hidden` and `dragFailed` extend the lines of design section 5.2:
// the warm-up needs to know the window mapped and unmapped, and a refused
// begin must reach the Shell without waiting for its timeout. The icon and the
// actions are the helper's business (it runs the file queries off the
// compositor's main loop), so neither travels on the wire.
//
// A line the parser does not understand is null, never a guess.

// a scheme, then anything but whitespace: a URI list is whitespace-separated
const URI_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\S*$/;
const EVENT_FLAGS = ['ready', 'mapped', 'hidden', 'enter', 'dragBegin'];
const DRAG_END_ACTIONS = [0, 1, 2];

export function encodeDrag(uris) {
  if (!Array.isArray(uris) || uris.length === 0 || !uris.every((u) => URI_RE.test(u))) return null;
  return ['drag', ...uris].join(' ');
}

// { cmd: 'drag', uris } | { cmd: 'show' } | { cmd: 'hide' } | null
export function parseCommand(line) {
  const [cmd, ...args] = String(line).trim().split(' ');
  if ((cmd === 'show' || cmd === 'hide') && args.length === 0) return { cmd };
  if (cmd !== 'drag' || args.length === 0 || !args.every((u) => URI_RE.test(u))) return null;
  return { cmd, uris: args };
}

export function encodeEvent(event) {
  return JSON.stringify(event);
}

// { type: 'ready'|'mapped'|'hidden'|'enter'|'dragBegin' } | { type: 'pressed', button }
// | { type: 'dragEnd', action } | { type: 'dragFailed', message } | null
export function parseEvent(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return null;
  }
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) return null;
  for (const type of EVENT_FLAGS) {
    if (msg[type] === true) return { type };
  }
  if (Number.isInteger(msg.pressed?.button)) return { type: 'pressed', button: msg.pressed.button };
  if (DRAG_END_ACTIONS.includes(msg.dragEnd?.action)) return { type: 'dragEnd', action: msg.dragEnd.action };
  if (typeof msg.dragFailed === 'string') return { type: 'dragFailed', message: msg.dragFailed };
  return null;
}
