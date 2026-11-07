'use strict';

// A Wayland test client for the nested-shell scenarios, run through
// Meta.WaylandClient so the Shell knows its window: a dev-only app under apps/
// (drag-sink.js, clipboard-reader.js) whose stdout lines are JSON events,
// recorded in order. `rect` places its window once it is shown.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

export class TestClient {
  constructor(path, rect = null) {
    this.events = [];
    this.window = null;
    this._rect = rect;
    const launcher = new Gio.SubprocessLauncher({
      flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE,
    });
    const gjs = GLib.find_program_in_path('gjs') ?? '/usr/bin/gjs';
    this.client = Meta.WaylandClient.new_subprocess(global.context, launcher, [gjs, '-m', path]);
    this.proc = this.client.get_subprocess();
    this._read(new Gio.DataInputStream({ base_stream: this.proc.get_stdout_pipe() }));
    global.display.connectObject(
      'window-created',
      (_d, window) => {
        if (!this.client.owns_window(window)) return;
        this.window = window;
        if (!this._rect) return;
        window.move_resize_frame(false, ...this._rect);
        window.connectObject('shown', () => window.move_resize_frame(false, ...this._rect), this);
      },
      this
    );
  }

  _read(stream) {
    stream.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
      let line = null;
      try {
        [line] = s.read_line_finish_utf8(res);
      } catch {
        return;
      }
      if (line === null) return;
      try {
        this.events.push(JSON.parse(line));
      } catch {
        console.log(`d2da: test client said: ${line}`);
      }
      this._read(s);
    });
  }

  send(line) {
    this.proc.get_stdin_pipe().write_all(new TextEncoder().encode(`${line}\n`), null);
  }

  mark() {
    return this.events.length;
  }

  since(mark) {
    return this.events.slice(mark);
  }

  stop() {
    global.display.disconnectObject(this);
    try {
      this.send('quit');
    } catch {
      // already gone
    }
    this.proc.force_exit();
  }
}
