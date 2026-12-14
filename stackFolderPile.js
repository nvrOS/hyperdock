'use strict';

// The pile a sub-folder's cell shows in a Grid dropdown instead of a plain
// folder icon: its newest items, drawn by the same renderer as the dock's piles
// (apps/stack-pile.js, docs/STACKS.md, "Folders inside a Grid dropdown").
//
// Each picture is drawn in a gjs process of its own (decoding pictures and
// compositing must not run inside gnome-shell, see stackPile.js), so the cost
// is bounded here: at most LIMIT processes at a time, one picture per folder
// per dropdown however many cells ask, and processes of a dropdown that closed
// are killed. A hundred sub-folders therefore fill in a few at a time while the
// plain folder icons show.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { StackJobQueue } from './stackJobQueue.js';
import { pileCommand } from './stackPile.js';
import { pileLayers } from './stackModel.js';

// the picture's size in px: twice the cell's thumbnail, sharp at a scale of 2
export const PILE_PICTURE = 128;
const LIMIT = 2;

export class FolderPiles {
  constructor(extensionPath) {
    this._argv = pileCommand(extensionPath, PILE_PICTURE);
    this._jobs = new StackJobQueue({
      limit: LIMIT,
      label: 'folder pile',
      run: (path, layers, cancellable) => this._draw(layers, cancellable),
    });
  }

  get limit() {
    return this._jobs.limit;
  }

  // the most processes that ever ran together (what the check looks at)
  get peakRunning() {
    return this._jobs.peakRunning;
  }

  // Calls `done(gicon)` with the pile of `newest` (a peek's items, newest first)
  // for the folder `path`, or `done(null)` when nothing could be drawn. A folder
  // drawn before answers at once; an empty `newest` is not drawn. Returns the
  // function that withdraws the question (a picture nobody waits for that has
  // not been started is skipped).
  request(path, newest, done) {
    if (newest.length === 0) return () => {};
    return this._jobs.ask(path, pileLayers(newest), done);
  }

  // The picture as an icon; null when the renderer failed or was stopped. A
  // cancelled `cancellable` kills the renderer.
  async _draw(layers, cancellable) {
    let proc;
    try {
      proc = Gio.Subprocess.new(
        this._argv,
        Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
      );
    } catch (error) {
      if (!(error instanceof GLib.Error)) throw error;
      console.error('d2da: folder pile', error);
      return null;
    }
    const killed = cancellable.connect(() => proc.force_exit());
    try {
      const input = GLib.Bytes.new(new TextEncoder().encode(JSON.stringify({ layers })));
      const [, png] = await new Promise((resolve, reject) =>
        proc.communicate_async(input, cancellable, (p, res) => {
          try {
            resolve(p.communicate_finish(res));
          } catch (error) {
            reject(error);
          }
        })
      );
      return proc.get_successful() && png && png.get_size() > 0 ? Gio.BytesIcon.new(png) : null;
    } catch (error) {
      if (!(error instanceof GLib.Error)) throw error;
      if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) console.error('d2da: folder pile', error);
      return null;
    } finally {
      cancellable.disconnect(killed);
    }
  }

  // Stops the renderers (killing the processes that run); nothing is
  // delivered afterwards.
  destroy() {
    this._jobs.destroy();
  }
}
