// A helper client of the extension (apps/*.js) run as a Wayland client of the
// Shell, with the policy every one of them needs: the stdout lines are
// events, the stdin lines are commands, a helper that dies is started again
// after a growing delay, and one that keeps dying right after its start is
// left alone. Why a Wayland client at all (Meta.WaylandClient): the Shell can
// then type, stack and place its windows (stackDragOut.js, stackClipboardHelper.js).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

// a helper that dies within this time of its start counts as a crash
const CRASH_WINDOW_US = 30 * GLib.USEC_PER_SEC;
const MAX_CRASHES = 5;
const RESTART_BASE_MS = 1000;

export class HelperProcess {
  // `parse(line)` turns a stdout line into an event or null (a line nobody
  // understands is logged); `onEvent(event)` gets the events; `onExit()` runs
  // whenever the process is gone, before a restart is scheduled.
  constructor(extension, script, { name, parse, onEvent, onExit }) {
    this._path = `${extension.path}/${script}`;
    this._name = name;
    this._parse = parse;
    this._onEvent = onEvent;
    this._onExit = onExit;
    this._client = null;
    this._proc = null;
    this._stdin = null;
    this._cancellable = null;
    this._startedAt = 0;
    this._crashes = 0;
    this._restartId = 0;
  }

  start() {
    const gjs = GLib.find_program_in_path('gjs') ?? '/usr/bin/gjs';
    try {
      const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE,
      });
      this._client = Meta.WaylandClient.new_subprocess(
        global.context,
        launcher,
        [gjs, '-m', this._path]
      );
    } catch (e) {
      console.error(`d2da: ${this._name} helper`, e);
      return;
    }
    this._proc = this._client.get_subprocess();
    this._startedAt = GLib.get_monotonic_time();
    this._stdin = this._proc.get_stdin_pipe();
    this._cancellable = new Gio.Cancellable();
    this._readLines(
      new Gio.DataInputStream({ base_stream: this._proc.get_stdout_pipe() }),
      this._cancellable
    );
    this._proc.wait_async(this._cancellable, (p, res) => {
      try {
        p.wait_finish(res);
      } catch {
        return; // cancelled: stopped on purpose
      }
      if (this._proc === p) this._exited();
    });
  }

  // no restart afterwards
  stop() {
    if (this._restartId) {
      GLib.source_remove(this._restartId);
      this._restartId = 0;
    }
    this._kill();
  }

  ownsWindow(window) {
    return !!this._client?.owns_window(window);
  }

  send(line) {
    if (!this._stdin) return;
    try {
      this._stdin.write_all(new TextEncoder().encode(`${line}\n`), null);
    } catch (e) {
      console.error(`d2da: ${this._name} helper write`, e);
    }
  }

  _kill() {
    this._cancellable?.cancel();
    this._cancellable = null;
    // EOF on stdin ends the helper; SIGTERM covers a wedged one
    try {
      this._stdin?.close(null);
    } catch {
      // already closed
    }
    this._proc?.send_signal(15);
    this._stdin = null;
    this._proc = null;
    this._client = null;
  }

  _exited() {
    const quick = GLib.get_monotonic_time() - this._startedAt < CRASH_WINDOW_US;
    this._crashes = quick ? this._crashes + 1 : 1;
    this._kill();
    this._onExit();
    if (this._crashes > MAX_CRASHES) {
      console.error(`d2da: ${this._name} helper keeps exiting; giving up`);
      return;
    }
    const delay = RESTART_BASE_MS * 2 ** (this._crashes - 1);
    console.warn(`d2da: ${this._name} helper exited; restarting in ${delay} ms`);
    this._restartId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
      this._restartId = 0;
      this.start();
      return GLib.SOURCE_REMOVE;
    });
  }

  _readLines(stream, cancellable) {
    stream.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (s, res) => {
      let line;
      try {
        [line] = s.read_line_finish_utf8(res);
      } catch {
        return; // cancelled
      }
      if (line === null) return; // helper exited; wait_async restarts it
      const event = this._parse(line);
      if (event) this._onEvent(event);
      else console.warn(`d2da: ${this._name} helper said: ${line}`);
      this._readLines(stream, cancellable);
    });
  }
}
