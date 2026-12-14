// gjs -m tests/app_grid_pile_render_check.js - when the apps icon's pile picture is
// drawn (pure logic, no GNOME Shell): a failed draw is asked for again, a signature
// counts as shown only once its picture arrived. Exits 1 on failure.
import { assert, createSuite } from './mini_test.js';
import { RenderGate } from '../appGridPileRender.js';

const { test, run } = createSuite();
const TIMEOUT = 1000;

test('a new signature is drawn once; asking again while it draws does nothing', () => {
  const gate = new RenderGate(TIMEOUT);
  assert.ok(gate.want('a', 0));
  assert.ok(!gate.want('a', 10));
  assert.ok(!gate.arrived(20), 'nothing newer is wanted');
  assert.ok(!gate.want('a', 30), 'shown now');
});

test('a failed draw is asked for again after the timeout, not before', () => {
  const gate = new RenderGate(TIMEOUT);
  assert.ok(gate.want('a', 0));
  // the process died: no arrival is ever reported
  assert.ok(!gate.want('a', TIMEOUT - 1), 'still presumed drawing');
  assert.ok(gate.want('a', TIMEOUT), 'presumed failed: ask again');
  assert.ok(!gate.want('a', TIMEOUT + 1));
  assert.ok(!gate.arrived(TIMEOUT + 2));
  assert.ok(!gate.want('a', 5 * TIMEOUT), 'a picture that arrived is not drawn again');
});

test('the signature is not committed before its picture arrived', () => {
  const gate = new RenderGate(TIMEOUT);
  assert.ok(gate.want('a', 0));
  assert.ok(gate.want('b', TIMEOUT), 'a failed; the pile moved on to b');
  assert.ok(gate.arrived(TIMEOUT + 5) === false);
  assert.ok(gate.want('a', TIMEOUT + 6), 'a was never shown');
});

test('a change while drawing is drawn right after the arrival, once', () => {
  const gate = new RenderGate(TIMEOUT);
  assert.ok(gate.want('a', 0));
  assert.ok(!gate.want('b', 10));
  assert.ok(!gate.want('c', 20));
  assert.ok(gate.arrived(30), 'c is wanted now');
  assert.ok(!gate.want('c', 40), 'c is drawing');
  assert.ok(!gate.arrived(50));
  assert.ok(!gate.want('c', 60));
});

test('a change back to what is shown while another picture draws is drawn again', () => {
  const gate = new RenderGate(TIMEOUT);
  gate.want('a', 0);
  gate.arrived(1);
  assert.ok(gate.want('b', 2));
  assert.ok(!gate.want('a', 3), 'b is drawing');
  assert.ok(gate.arrived(4), 'b arrived but a is wanted: the picture on screen is b');
});

test('reset forgets the shown picture', () => {
  const gate = new RenderGate(TIMEOUT);
  gate.want('a', 0);
  gate.arrived(1);
  gate.reset();
  assert.ok(gate.want('a', 2));
});

run();
