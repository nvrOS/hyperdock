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
import GLib from 'gi://GLib';
import { createChecker, importWithStubs } from './harness.js';

const { check, finish } = createChecker();

// _loadConfig() looks for the user's files for real: a scratch config dir holding all three
const configHome = GLib.dir_make_tmp('d2da-config-XXXXXX');
GLib.setenv('XDG_CONFIG_HOME', configHome, true);
GLib.mkdir_with_parents(GLib.build_filenamev([configHome, 'd2da']), 0o755);
for (const name of ['config.json', 'icons.json', 'style.css']) {
  GLib.file_set_contents(GLib.build_filenamev([configHome, 'd2da', name]), name === 'style.css' ? '' : '{}');
}

globalThis.configReads = [];
globalThis.loadedStylesheets = [];
globalThis.global = { display: { disconnectObject() {} }, stage: { disconnectObject() {} } };

const { module } = await importWithStubs('extension.js', {
  // a real base class: the harness's inert stub would make every property read truthy
  stubs: {
    'resource:///org/gnome/shell/extensions/extension.js':
      'export class Extension {}\nexport const gettext = (s) => s;',
    // a config read the test settles by hand, and a theme that records the stylesheets loaded into it
    './utils.js': `
export function loadFile() {
  return new Promise((resolve, reject) => globalThis.configReads.push({ resolve, reject }));
}`,
    'gi://St': `
const inert = new Proxy(function () {}, {
  get: (_t, key) => (key === 'then' ? undefined : inert),
  apply: () => inert,
  construct: () => inert,
});
const themeContext = { get_for_stage: () => ({ disconnectObject() {}, get_theme: () => ({ load_stylesheet: (f) => globalThis.loadedStylesheets.push(f) }) }) };
export default new Proxy({}, { get: (_t, key) => (key === 'ThemeContext' ? themeContext : inert) });`,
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
const realConfigLoading = Object.fromEntries(
  ['_loadConfig', '_readConfigJson', '_applyIconMaps'].map((name) => [name, HyperdockExt.prototype[name]])
);
// the teardown steps that used to assume a finished setup; the rollback case below runs them for real
const realTeardown = Object.fromEntries(
  ['_disableSettings', '_updateAutohide', '_autohiders'].map((name) => [name, HyperdockExt.prototype[name]])
);
const calls = [];
for (const name of Object.getOwnPropertyNames(HyperdockExt.prototype)) {
  if (['constructor', 'enable', 'disable', '_setUp', '_tearDown'].includes(name)) continue;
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
  check(count('_removeEvents') === 1, 'a failed setup is rolled back through disable()');
  const retry = run(() => ext.enable());
  check(retry === '', `enable() after a failed setup retries and succeeds (${retry})`);
  check(count('_enableSettings') === 2, 'the retry ran the setup again');
  check(count('_addEvents') === 1, 'the retry connected the events');
  check(run(() => ext.disable()) === '', 'disable() after the retry runs clean');
}

{
  // a setup that fails before the settings keys and the dock list exist (the real first-enable case):
  // the rollback must run through the real _disableSettings/_updateAutohide, not stop at them
  const ext = new HyperdockExt();
  calls.length = 0;
  Object.assign(ext, realTeardown);
  ext._enableSettings = function () {
    throw new Error('settings schema unavailable');
  };
  const error = run(() => ext.enable());
  check(error.includes('settings schema unavailable'), `the setup's own error is rethrown (${error})`);
  check(count('_showMainOverviewDash') === 1 && count('_unloadConfig') === 1, 'the rollback reached the end of disable()');
}

// a config read that settles after disable() must not touch the instance or load the user's stylesheet
const settle = () => new Promise((resolve) => GLib.idle_add(GLib.PRIORITY_LOW, () => (resolve(), GLib.SOURCE_REMOVE)));
for (const outcome of ['resolve', 'reject']) {
  const ext = fresh();
  Object.assign(ext, realConfigLoading);
  ext._precomputeConfig = function () {
    calls.push('_precomputeConfig');
  };
  globalThis.configReads.length = 0;
  globalThis.loadedStylesheets.length = 0;
  ext.enable();
  await settle();
  ext.disable();
  globalThis.configReads[0][outcome]('{"icon-size": 64}');
  await settle();
  await settle();
  check(globalThis.configReads.length === 1, `a config read finishing (${outcome}) after disable() starts no further read`);
  check(globalThis.loadedStylesheets.length === 0, `a config read finishing (${outcome}) after disable() loads no stylesheet`);
  check(count('_precomputeConfig') === 0, `a config read finishing (${outcome}) after disable() does not process the config`);
}

{
  // the case a plain enabled flag cannot tell apart: enable, disable, enable again, and only then the
  // first read finishes - the instance is enabled again, but that read belongs to the earlier run
  const ext = fresh();
  Object.assign(ext, realConfigLoading);
  ext._precomputeConfig = function () {
    calls.push('_precomputeConfig');
  };
  globalThis.configReads.length = 0;
  globalThis.loadedStylesheets.length = 0;
  ext.enable();
  await settle();
  ext.disable();
  ext.enable();
  await settle();
  globalThis.configReads[0].resolve('{}');
  await settle();
  await settle();
  check(count('_precomputeConfig') === 0, 'a config read from before a disable()/enable() pair does not process the config');
  check(globalThis.configReads.length === 2, 'only the current run reads icons.json after a disable()/enable() pair');
  ext.disable();
}

{
  // the rollback itself fails on a half-built instance: the setup's error still wins and the half-undone instance is not enabled again on top of itself
  const ext = fresh();
  throwsOnce(ext);
  ext._removeEvents = function () {
    calls.push('_removeEvents');
    throw new Error('nothing to remove');
  };
  const error = run(() => ext.enable());
  check(error.includes('settings schema unavailable'), `a failing rollback does not mask the setup error (${error})`);
  const retry = run(() => ext.enable());
  check(retry.includes('cannot be enabled again'), `enable() refuses to build a second set over a rollback that failed (${retry})`);
  check(count('_addEvents') === 0, 'the refused enable() set nothing up');
}

{
  // a plain disable() whose teardown throws midway gets the same protection
  const ext = fresh();
  ext.enable();
  ext._removeEvents = function () {
    throw new Error('half torn down');
  };
  const failed = run(() => ext.disable());
  check(failed.includes('half torn down'), `disable() still reports the teardown's own error (${failed})`);
  const again = run(() => ext.enable());
  check(again.includes('cannot be enabled again'), `enable() after a throwing disable() builds nothing on top (${again})`);
  check(count('_addEvents') === 1, 'only the first enable() set the events up');
}

{
  // the original failure: _removeEvents() itself ran on an instance whose app system was already released
  const released = { _appSystem: null, _appFavorites: null };
  const error = run(() => realRemoveEvents.call(released));
  check(error === '', `_removeEvents() on an already released instance does not throw (${error})`);
}

// the scratch config dir
for (const name of ['config.json', 'icons.json', 'style.css']) {
  GLib.unlink(GLib.build_filenamev([configHome, 'd2da', name]));
}
GLib.rmdir(GLib.build_filenamev([configHome, 'd2da']));
GLib.rmdir(configHome);

finish();
