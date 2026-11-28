/**
 * Paint panel: paint mode on / off, the layer on the workbench, the brush, and
 * undo / clear.  The layers themselves are picked in the 3D drawer or with the
 * ◆ of a paintable parameter in the Terrain panel.
 */

import { Pane, type BladeApi, type ListBladeApi } from 'tweakpane';
import type { PaintController, PaintView } from '../../paint/PaintController';
import { paintLayer, paintLayerTitle, paintLowest } from '../../paint/PaintLayers';
import type { PaintTool } from '../../paint/PaintMaps';
import { appendToFolder, infoBlock } from '../Panels';

const TOOL_LABELS: Record<PaintTool, string> = {
  set:     'Set value',
  raise:   'Raise (Shift: lower)',
  lower:   'Lower (Shift: raise)',
  smooth:  'Smooth',
  flatten: 'Flatten',
  erase:   'Erase (back to unpainted)',
};

const VIEW_LABELS: Record<PaintView, string> = {
  drawer:  'Drawer',
  bench:   'Workbench',
  terrain: 'Terrain',
};

const GESTURES = [
  'Click a card in the drawer: pull it onto the workbench',
  'Left-drag on the workbench or on the terrain: paint',
  'Shift + drag: raise ↔ lower',
  'Alt + click on the workbench: pick the value under the cursor',
  'Drag elsewhere: move the camera',
  '← / →: camera to the drawer / workbench / terrain',
  'Esc: put the layer back (camera to the terrain) · Esc again: stop painting',
  'Ctrl+Z: undo · [ ]: brush size',
  'Values are absolute; unpainted areas keep the slider value',
  '(base elevation: the noise elevation, before erosion)',
];

/** Fills the Paint panel.  Returns a function that turns paint mode off. */
export function addPaintSection(pane: Pane, paint: PaintController): () => void {
  const brush = paint.brush;

  const toggle = pane.addButton({ title: '' });
  toggle.on('click', () => paint.setEnabled(!paint.enabled));

  const info = { layer: '', cursor: '' };
  const layerBinding  = pane.addBinding(info, 'layer',  { label: 'Layer', readonly: true });
  const cursorBinding = pane.addBinding(info, 'cursor', { label: 'Under cursor', readonly: true });
  const viewOptions = () => paint.views.map((v) => ({ text: VIEW_LABELS[v], value: v }));
  const viewBinding = pane.addBlade({
    view: 'list', label: 'Camera (← →)', options: viewOptions(), value: paint.view,
  }) as ListBladeApi<PaintView>;
  viewBinding.on('change', ({ value }) => paint.setView(value));
  let shownViews = paint.views.join();

  // ── Brush ─────────────────────────────────────────────────────────────────
  const brushFolder = pane.addFolder({ title: 'Brush', expanded: true });
  const sizes = { radius: brush.radius * 100 };
  let toolBinding:  BladeApi | null = null;
  let valueBinding: BladeApi | null = null;
  brushFolder.addBinding(sizes, 'radius', { label: 'Radius (%)', min: 1, max: 50, step: 0.5 })
    .on('change', ({ value }) => { brush.radius = value / 100; });
  brushFolder.addBinding(brush, 'strength', { label: 'Strength', min: 0.02, max: 1, step: 0.01 });
  brushFolder.addBinding(brush, 'hardness', { label: 'Hardness', min: 0, max: 1, step: 0.05 });

  /** Tool list and target value depend on the layer: rebuilt on selection change. */
  const rebuildLayerControls = () => {
    toolBinding?.dispose();
    valueBinding?.dispose();
    toolBinding = valueBinding = null;
    const id = paint.selected;
    if (!id) return;
    const def = paintLayer(id);

    const options: Record<string, string> = {};
    for (const t of paint.tools) options[TOOL_LABELS[t]] = t;
    toolBinding = brushFolder.addBinding(brush, 'tool', { label: 'Tool', options, index: 0 })
      .on('change', updateValueVisibility);
    // Target of "Set value" (Alt + click on the workbench picks it).
    const step = def.kind === 'elevation' ? 0.0005 : (def.max - def.min) / 100;
    brush.value = Math.max(brush.value, paintLowest(def, paint.params));
    valueBinding = brushFolder.addBinding(brush, 'value', {
      label: 'Value', min: paintLowest(def, paint.params), max: def.max, step, index: 1,
      format: (v: number) => def.format(v, paint.params),
    });
    updateValueVisibility();
  };
  const updateValueVisibility = () => {
    if (valueBinding) valueBinding.hidden = brush.tool !== 'set';
  };

  // ── Actions ───────────────────────────────────────────────────────────────
  const undo    = pane.addButton({ title: 'Undo (Ctrl+Z)' }).on('click', () => paint.undo());
  const clear   = pane.addButton({ title: 'Clear this layer' }).on('click', () => paint.clearSelected());
  const putBack = pane.addButton({ title: 'Put back in the drawer (Esc)' }).on('click', () => {
    paint.select(null);
    paint.setView('terrain');
  });

  const help = pane.addFolder({ title: 'Mouse gestures', expanded: false });
  const block = infoBlock();
  block.replaceChildren(...GESTURES.map((t) => {
    const d = document.createElement('div');
    d.textContent = '• ' + t;
    return d;
  }));
  appendToFolder(help, block);

  // ── State → panel ─────────────────────────────────────────────────────────
  const refresh = () => {
    const on  = paint.enabled;
    const id  = paint.selected;
    toggle.title = !on ? 'Paint layers (click to start)'
      : paint.paused ? '⏸ Paused in fly camera (click to stop)'
      : '● Painting (click to stop)';
    info.layer  = id ? paintLayerTitle(paintLayer(id)) : 'click a card or a ◆';
    info.cursor = paint.cursorValue ?? '';
    for (const c of [layerBinding, cursorBinding, viewBinding, brushFolder, undo, clear, putBack, help]) c.hidden = !on;
    // Options first: the workbench is only offered with a layer on it.
    const views = paint.views.join();
    if (views !== shownViews) {
      shownViews = views;
      viewBinding.options = viewOptions();
    }
    if (viewBinding.value !== paint.view) viewBinding.value = paint.view;
    brushFolder.hidden = !on || !id;
    clear.hidden   = !on || !id;
    putBack.hidden = !on || !id;
    undo.disabled  = !paint.maps.canUndo;
    clear.disabled = !id || !paint.maps.isPainted(id);
    layerBinding.refresh();
    cursorBinding.refresh();
  };

  paint.onState((c) => {
    if (c === 'selection') rebuildLayerControls();
    if (c === 'brush') {
      sizes.radius = brush.radius * 100;
      brushFolder.refresh();
    }
    refresh();
  });
  rebuildLayerControls();
  refresh();

  return () => paint.setEnabled(false);
}
