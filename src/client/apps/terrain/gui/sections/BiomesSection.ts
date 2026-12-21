/**
 * Biomes panel: the layout editor (a centre point with rays cutting the patch
 * into sectors, each with a geology and a climate), the geology types, the
 * transitions between them, and the surface settings (ground, vegetation, water).
 *
 * Transition, biome and surface parameters are shared with the World tab; the
 * layout is specific to this patch.
 */

import { Pane } from 'tweakpane';
import { BIOME_COLORS, BIOME_NAMES, BIOME_OCEAN } from '@core/terrain/BiomeBoundaries';
import { CLIMATE_GROUPS, DEFAULT_CLIMATE, type ClimateCode } from '../../../../shared/biome/Climate';
import type { BiomeLayout } from '../../biomes/BiomeLayout';
import type { BiomeEditor } from '../../biomes/BiomeEditor';
import type { BiomeLayoutOverlay } from '../../biomes/BiomeLayoutOverlay';
import { BiomeGestureHelp, buildMapKey } from '../../biomes/BiomeLegend';
import { accordion, addTitleSwatch, appendToFolder } from '../Panels';
import { addGroundSection, addVegetationSection, addWaterSection } from './SurfaceSections';
import type { GUIContext } from '../GUIContext';
import { attachPaintIcon } from '../PaintIcon';
import {
  BIOME_EDGE_LAMBDA_KM_RANGE,
  BIOME_LAND_PARAMS,
  BIOME_EDGE_NOISE_KM_RANGE,
  BIOME_TRANSITION_KM_RANGE,
} from '../../../../shared/terrain/TerrainParams';

export interface BiomeGUIContext {
  layout:  BiomeLayout;
  editor:  BiomeEditor;
  overlay: BiomeLayoutOverlay;
  /** Called when biome editing starts (other mouse editors turn off). */
  onStartEditing?: () => void;
}

const css = (c: [number, number, number]) =>
  `rgb(${c.map((v) => Math.round(v * 255)).join(',')})`;

/** Fills the Biomes panel.  Returns a function that turns editing off. */
export function addBiomesSection(pane: Pane, ctx: GUIContext, biomes: BiomeGUIContext): () => void {
  const { P, upd } = ctx;
  const { layout, editor, overlay } = biomes;

  // ── Edit toggle + gesture help (visible while editing only) ───────────────

  const editButton = pane.addButton({ title: '' });
  const helpFolder = pane.addFolder({ title: 'Mouse gestures', expanded: true });
  const help = new BiomeGestureHelp(layout.center !== null);
  appendToFolder(helpFolder, help.element);

  // ── Layout ────────────────────────────────────────────────────────────────

  const layoutState = { overlay: overlay.visible, rays: layout.rays.length };
  const layoutFolder = pane.addFolder({ title: 'Layout (this patch)', expanded: true });
  layoutFolder.addBinding(layoutState, 'overlay', { label: 'Show layout' })
    .on('change', ({ value }) => { overlay.visible = value; });
  layoutFolder.addBinding(layoutState, 'rays', { label: 'Rays', readonly: true, format: (v: number) => v.toFixed(0) });
  layoutFolder.addButton({ title: 'Clear layout' }).on('click', () => layout.clear());
  const keyFolder = layoutFolder.addFolder({ title: 'Map key', expanded: false });
  appendToFolder(keyFolder, buildMapKey());

  // ── Selected sector: its geology and climate ──────────────────────────────

  const geologyOptions: Record<string, number> = {};
  for (const [idStr, name] of Object.entries(BIOME_NAMES)) geologyOptions[name] = Number(idStr);
  const climateOptions: Record<string, ClimateCode> = {};
  for (const type of CLIMATE_GROUPS.flatMap((g) => g.types)) climateOptions[`${type.code} ${type.label}`] = type.code;

  const sectorState: { geology: number; climate: ClimateCode } = { geology: layout.sectorBiomes[0], climate: DEFAULT_CLIMATE };
  const sectorFolder = layoutFolder.addFolder({ title: 'Selected sector', expanded: true });
  sectorFolder.addBinding(sectorState, 'geology', { label: 'Geology', options: geologyOptions })
    .on('change', ({ value }) => {
      const i = layout.selectedSector;
      if (i !== null) layout.setSectorBiome(i, value);
    });
  sectorFolder.addBinding(sectorState, 'climate', { label: 'Climate', options: climateOptions })
    .on('change', ({ value }) => {
      const i = layout.selectedSector;
      if (i !== null) layout.setSectorClimate(i, value);
    });

  const refreshSector = () => {
    const i = layout.selectedSector;
    sectorFolder.hidden = i === null;
    if (i === null) return;
    sectorFolder.title = `Selected sector (${i + 1} of ${layout.sectorCount})`;
    sectorState.geology = layout.sectorBiomes[i];
    sectorState.climate = layout.sectorClimates[i];
    sectorFolder.refresh();
  };
  layout.onSelectionChange(refreshSector);
  refreshSector();

  layout.onChange(() => {
    layoutState.rays = layout.rays.length;
    help.setHasCenter(layout.center !== null);
    layoutFolder.refresh();
  });

  const setEditing = (on: boolean) => {
    if (on) biomes.onStartEditing?.();
    editor.setEnabled(on);
    editButton.title = on ? '● Editing biomes (click to stop)' : 'Edit biomes (click to start)';
    helpFolder.hidden = !on;
    if (on && !overlay.visible) {
      layoutState.overlay = true;
      overlay.visible = true;
      layoutFolder.refresh();
    }
  };
  editButton.on('click', () => setEditing(!editor.enabled));

  // ── Geology types ─────────────────────────────────────────────────────────
  //
  // One folder per geology type, holding the parameters specific to it.

  const typesFolder = pane.addFolder({ title: 'Geology types', expanded: false });
  const biomeState: Record<string, number> = { oceanDepth: P.oceanFloorDepth, landMinKm: P.landMinElevationKm };
  typesFolder.addBinding(biomeState, 'landMinKm', { label: 'Land min elevation (km)', min: 0.0, max: 0.5, step: 0.005 })
    .on('change', ({ value }) => { P.landMinElevationKm = value; upd.elevation(); });
  for (const [idStr, name] of Object.entries(BIOME_NAMES)) {
    const id = Number(idStr);
    const f = typesFolder.addFolder({ title: name, expanded: id === BIOME_OCEAN });
    addTitleSwatch(f, css(BIOME_COLORS[id]));
    if (id === BIOME_OCEAN) {
      f.addBinding(biomeState, 'oceanDepth', { label: 'Floor depth', min: 0.0, max: 0.35, step: 0.005 })
        .on('change', ({ value }) => { P.oceanFloorDepth = value; upd.elevation(); });
    } else {
      for (const param of BIOME_LAND_PARAMS) {
        const key = `${param.key}${id}`;
        biomeState[key] = P[param.key][id];
        f.addBinding(biomeState, key, { label: param.label, ...param.range, step: param.step })
          .on('change', ({ value }) => { P[param.key][id] = value; upd.elevation(); });
      }
    }
  }

  // ── Transitions ───────────────────────────────────────────────────────────

  const transState = {
    transitionKm: P.biomeTransitionKm,
    noiseKm:      P.biomeBoundaryNoiseKm,
    wavelengthKm: P.biomeBoundaryNoiseWavelengthKm,
  };
  const transFolder = pane.addFolder({ title: 'Transitions', expanded: false });
  const transPaint = transFolder.addFolder({ title: 'Paintable', expanded: true });
  const width = transPaint.addBinding(transState, 'transitionKm', { label: 'Width (km)', ...BIOME_TRANSITION_KM_RANGE, step: 1 })
    .on('change', ({ value }) => { P.biomeTransitionKm = value; upd.elevation(); });
  attachPaintIcon(width.element, 'biomeTransitionWidth', ctx.paint);
  const edgeNoise = transPaint.addBinding(transState, 'noiseKm', { label: 'Edge noise (km)', ...BIOME_EDGE_NOISE_KM_RANGE, step: 1 })
    .on('change', ({ value }) => { P.biomeBoundaryNoiseKm = value; upd.elevation(); });
  attachPaintIcon(edgeNoise.element, 'biomeEdgeNoise', ctx.paint);
  const lambda = transPaint.addBinding(transState, 'wavelengthKm', { label: 'Noise λ (km)', ...BIOME_EDGE_LAMBDA_KM_RANGE, step: 1 })
    .on('change', ({ value }) => { P.biomeBoundaryNoiseWavelengthKm = value; upd.elevation(); });
  attachPaintIcon(lambda.element, 'biomeEdgeNoiseLambda', ctx.paint);

  // ── Surface (single set, applied to every biome for now) ──────────────────

  const surfaceFolder = pane.addFolder({ title: 'Surface (all biomes)', expanded: false });
  const ground     = surfaceFolder.addFolder({ title: 'Ground',     expanded: false });
  const vegetation = surfaceFolder.addFolder({ title: 'Vegetation', expanded: false });
  const water      = surfaceFolder.addFolder({ title: 'Water',      expanded: false });
  addGroundSection(ground, ctx);
  addVegetationSection(vegetation, ctx);
  addWaterSection(water, ctx);
  accordion([ground, vegetation, water]);

  accordion([layoutFolder, typesFolder, transFolder, surfaceFolder]);

  setEditing(false);
  return () => { if (editor.enabled) setEditing(false); };
}
