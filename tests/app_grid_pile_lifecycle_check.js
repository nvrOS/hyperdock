// gjs -m tests/app_grid_pile_lifecycle_check.js - the apps icon's pile object (appGridPile.js)
// with the Shell and the drawing process replaced: a picture that never arrives is asked for
// again, a setting change keeps the scanned launchers. Exits 1 on failure.
import GLib from 'gi://GLib';
import { importWithStubs, createChecker } from './harness.js';
import { RenderGate } from '../appGridPileRender.js';

const { check, finish } = createChecker();

globalThis.global = { display: { connectObject() {}, disconnectObject() {} } };
globalThis.drawn = [];
const { module } = await importWithStubs('appGridPile.js', {
  real: ['./appGridPileRender.js'],
  stubs: {
    './stackPile.js': `
      export class StackPile {
        constructor(path, onChanged) { this.onChanged = onChanged; this.gicon = null; }
        render(layers) { globalThis.drawn.push({ layers, pile: this }); }
        destroy() { this.gone = true; }
      }`,
    './appGridPileLayout.js': `
      export const layoutPile = (order) => order.map((id) => ({ id }));
      export const PLATE = {};`,
  },
});

function makePile(order) {
  const extension = { app_grid_pile: true, apps_icon: true, path: '/x', animate() {} };
  const pile = new module.AppGridPile(extension);
  pile._select = () => ({
    selection: { frequent: order, recent: [], order },
    iconFiles: new Map(order.map((id) => [id, `/icons/${id}.png`])),
  });
  return pile;
}
const wait = (ms) => GLib.usleep(ms * 1000);

{
  drawn.length = 0;
  const pile = makePile(['a.desktop']);
  pile._gate = new RenderGate(40);
  pile.refresh();
  pile.refresh();
  check(drawn.length === 1, 'one picture is asked for, not one per refresh');
  wait(60);
  pile.refresh();
  check(drawn.length === 2, 'the picture never arrived: the next refresh asks again');
  drawn[1].pile.onChanged();
  pile.refresh();
  wait(60);
  pile.refresh();
  check(drawn.length === 2, 'a picture that arrived is not drawn again');
}

{
  drawn.length = 0;
  const pile = makePile(['a.desktop']);
  pile.refresh();
  drawn[0].pile.onChanged();
  pile._select = makePile(['b.desktop'])._select;
  pile.refresh();
  check(drawn.length === 2 && drawn[1].layers[0].id === 'b.desktop', 'a changed selection is drawn');
}

{
  const pile = makePile(['a.desktop']);
  const scanned = [{ id: 'a.desktop', time: 1 }];
  pile._installed = scanned;
  pile.setup();
  check(pile._installed === scanned, 'a setting change keeps the scanned launchers');
  pile.onInstalledChanged();
  check(pile._installed === null, 'only installed-changed clears them');
}

{
  drawn.length = 0;
  const pile = makePile(['a.desktop']);
  pile.refresh();
  pile.extension.app_grid_pile = false;
  pile.setup();
  pile.extension.app_grid_pile = true;
  pile.setup();
  check(drawn.length === 2, 'turned off and on again: drawn again');
}

finish();
