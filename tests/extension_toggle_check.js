// gjs -m tests/extension_toggle_check.js - the extension object must survive the Shell calling
// disable() twice (or before enable()) and enable() on a running instance. Exits 1 on failure.
//
// Why: GNOME Shell's extensionSystem._callExtensionDisable "rebases" the extensions loaded after the
// one it disables (disable, then await enable) while a second enabled-extensions change can disable
// the same instance again. A second disable() used to throw "this._appSystem is null", which puts the
// extension into the Shell's sticky ERROR state (the Shell ignores enable requests until the next login).
//
// Every helper enable()/disable() delegate to is replaced by a recorder: the check is about how often
// the setup and teardown run, not about what they do.
import { createChecker, importWithStubs } from './harness.js';

const { check, finish } = createChecker();

globalThis.global = { display: { disconnectObject() {} }, stage: { disconnectObject() {} } };

const { module } = await importWithStubs('extension.js', {
  // a real base class: the harness's inert stub would make every property read truthy
  stubs: {
    'resource:///org/gnome/shell/extensions/extension.js':
      'export class Extension {}\nexport const gettext = (s) => s;',
    // what _removeEvents() reaches for; each object only has to accept disconnectObject()
    'resource:///org/gnome/shell/ui/main.js': `
const hub = { disconnectObject() {} };
export const wm = { removeKeybinding() {} };
export const extensionManager = hub;
export const overview = hub;
export const layoutManager = hub;
export const sessionMode = hub;`,
  },
});
const HyperdockExt = module.default;

const realRemoveEvents = HyperdockExt.prototype._removeEvents;
const calls = [];
for (const name of Object.getOwnPropertyNames(HyperdockExt.prototype)) {
  if (['constructor', 'enable', 'disable', '_setUp'].includes(name)) continue;
  const { value } = Object.getOwnPropertyDescriptor(HyperdockExt.prototype, name);
  if (typeof value !== 'function') continue;
  HyperdockExt.prototype[name] = function () {
    calls.push(name);
    return Promise.resolve(); // enable() chains .catch() on _loadConfig()
  };
}

function fresh() {
  calls.length = 0;
  const ext = new HyperdockExt();
  // read by enable() before any helper that would set it has run
  ext._settingsKeys = { getValue: () => true, setValue() {} };
  return ext;
}
const count = (name) => calls.filter((c) => c === name).length;

// returns the thrown error message, or '' when the sequence ran clean
function run(steps) {
  try {
    steps();
    return '';
  } catch (err) {
    return String(err);
  }
}

{
  const ext = fresh();
  const error = run(() => {
    ext.enable();
    ext.disable();
    ext.disable();
  });
  check(error === '', `a second disable() does not throw (${error})`);
  check(count('_addEvents') === 1, 'enable() set the events up once');
  check(count('_removeEvents') === 1, 'the second disable() did not tear the events down again');
}

{
  const ext = fresh();
  const error = run(() => ext.disable());
  check(error === '', `disable() before enable() does not throw (${error})`);
  check(calls.length === 0, `disable() before enable() runs no teardown (ran: ${calls.join(',')})`);
}

{
  const ext = fresh();
  const error = run(() => {
    ext.enable();
    ext.enable();
  });
  check(error === '', `a second enable() does not throw (${error})`);
  check(count('_enableSettings') === 1, 'a second enable() does not build a second set of settings and docks');
  check(count('_addEvents') === 1, 'a second enable() does not connect the events again');
}

{
  const ext = fresh();
  const error = run(() => {
    ext.enable();
    ext.disable();
    ext.enable();
    ext.disable();
  });
  check(error === '', `enable, disable, enable, disable runs clean (${error})`);
  check(count('_addEvents') === 2, 'the Shell can re-enable after a disable');
  check(count('_removeEvents') === 2, 'every enable is matched by one teardown');
}

// _enableSettings() throws on its first call only (schema missing, then fixed)
function throwsOnce(ext) {
  let attempts = 0;
  ext._enableSettings = function () {
    calls.push('_enableSettings');
    if (++attempts === 1) throw new Error('settings schema unavailable');
    return Promise.resolve();
  };
}

{
  const ext = fresh();
  throwsOnce(ext);
  const error = run(() => ext.enable());
  check(error.includes('settings schema unavailable'), `a failed setup rethrows its own error (${error})`);
  check(ext._enabled === false, 'a failed setup leaves the instance not enabled');
  check(count('_removeEvents') === 1, 'a failed setup is rolled back through disable()');
  const retry = run(() => ext.enable());
  check(retry === '', `enable() after a failed setup retries and succeeds (${retry})`);
  check(count('_enableSettings') === 2, 'the retry ran the setup again');
  check(count('_addEvents') === 1, 'the retry connected the events');
  check(run(() => ext.disable()) === '', 'disable() after the retry runs clean');
}

{
  // the rollback itself fails on a half-built instance: the setup's error still wins and enable() stays retryable
  const ext = fresh();
  throwsOnce(ext);
  ext._removeEvents = function () {
    calls.push('_removeEvents');
    throw new Error('nothing to remove');
  };
  const error = run(() => ext.enable());
  check(error.includes('settings schema unavailable'), `a failing rollback does not mask the setup error (${error})`);
  check(ext._enabled === false, 'a failing rollback still clears the enabled flag');
  check(run(() => ext.enable()) === '', 'enable() retries after a failing rollback');
}

{
  // the original failure: _removeEvents() itself ran on an instance whose app system was already released
  const released = { _appSystem: null, _appFavorites: null };
  const error = run(() => realRemoveEvents.call(released));
  check(error === '', `_removeEvents() on an already released instance does not throw (${error})`);
}

finish();
