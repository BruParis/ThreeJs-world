/**
 * Separate Tweakpane for the terrain controls of the World tab.
 *
 * Positioned on the left side of the screen so it is visually distinct from
 * the main GUIManager pane (which sits on the right and holds global/tectonic
 * controls).
 *
 * The terrain itself (noise, erosion, vegetation, colors) is edited in the
 * Terrain tab: both tabs render from the same shared parameters, so anything
 * tuned there on the flat patch is what the planet shows here.  This pane only
 * exposes the few controls worth having at hand while looking at the planet.
 */

import { Pane } from 'tweakpane';
import { NOISE_TYPE_OPTIONS, type TerrainParams } from '../../../shared/terrain/TerrainParams';
import type { TerrainPatchOutline } from '../visualization/TerrainPatchOutline';

export class TerrainGUIManager {
  private pane: Pane;
  private readonly unsubscribe: () => void;

  constructor(params: TerrainParams, contentArea: HTMLElement, patchOutline: TerrainPatchOutline) {
    this.pane = new Pane({ title: 'Terrain' });
    this.pane.element.style.position = 'absolute';
    this.pane.element.style.top      = '0';
    this.pane.element.style.left     = '0';
    this.pane.element.style.width    = '280px';
    contentArea.appendChild(this.pane.element);

    const state = {
      amplitudeKm:  params.elevationAmplitudeKm,
      exaggeration: params.elevationDisplayScale,
      shownKm:      0,
      offset:       params.elevationOffset,
      kmPerUnit:    params.kmPerUnit,
      more:         'Terrain tab',
    };

    // True while the pane is being refreshed from the store, so that the
    // refresh does not write the same values back and notify again.
    let syncing = false;
    const refreshDerived = () => {
      state.shownKm = (1 - params.seaLevel) * params.elevationAmplitudeApparentKm;
    };
    refreshDerived();

    let reliefTimer: ReturnType<typeof setTimeout> | null = null;
    this.pane.addBinding(state, 'amplitudeKm', {
      label: 'Relief (km)', min: 0.5, max: 30, step: 0.5,
    }).on('change', ({ value }) => {
      if (syncing) return;
      params.elevationAmplitudeKm = value;
      params.notify('display');
      // The erosion depends on the real slope: re-bake once the slider settles.
      if (reliefTimer !== null) clearTimeout(reliefTimer);
      reliefTimer = setTimeout(() => { reliefTimer = null; params.notify('elevation'); }, 300);
    });

    this.pane.addBinding(state, 'exaggeration', {
      label: 'Exaggeration', min: 1, max: 30, step: 0.5,
    }).on('change', ({ value }) => {
      if (syncing) return;
      params.elevationDisplayScale = value;
      params.notify('display');
    });

    this.pane.addBinding(state, 'shownKm', {
      label: 'Shown height (km)', readonly: true, format: (v: number) => v.toFixed(1),
    });

    let offsetTimer: ReturnType<typeof setTimeout> | null = null;
    this.pane.addBinding(state, 'offset', {
      label: 'Elev. Offset', min: -0.4, max: 0.5, step: 0.01,
    }).on('change', ({ value }) => {
      if (syncing) return;
      params.elevationOffset = value;
      params.notify('trees');
      // The ocean floor is baked to stay below sea level whatever the offset:
      // re-bake the elevation once the slider settles.
      if (offsetTimer !== null) clearTimeout(offsetTimer);
      offsetTimer = setTimeout(() => { offsetTimer = null; params.notify('elevation'); }, 300);
    });

    this.pane.addBinding(state, 'kmPerUnit', {
      label: 'km / unit', readonly: true, format: (v: number) => v.toFixed(0),
    });

    const toggles = {
      noiseType:       params.noiseType,
      erosion:         params.erosionEnabled,
      erosionStrength: params.erosionStrength,
      trees:           params.treeEnabled,
      detailNoise:     params.detailNoiseEnabled,
    };

    this.pane.addBinding(toggles, 'noiseType', { label: 'Noise type', options: NOISE_TYPE_OPTIONS })
      .on('change', ({ value }) => { params.noiseType = Number(value); params.notify('elevation'); });

    const erosionFolder = this.pane.addFolder({ title: 'Erosion' });
    erosionFolder.addBinding(toggles, 'erosion', { label: 'Enabled' })
      .on('change', ({ value }) => { params.erosionEnabled = value; params.notify('elevation'); });
    let strengthTimer: ReturnType<typeof setTimeout> | null = null;
    erosionFolder.addBinding(toggles, 'erosionStrength', {
      label: 'Strength', min: 0.0, max: 0.5, step: 0.01,
    }).on('change', ({ value }) => {
      params.erosionStrength = value;
      if (strengthTimer !== null) clearTimeout(strengthTimer);
      strengthTimer = setTimeout(() => { strengthTimer = null; params.notify('elevation'); }, 300);
    });

    const treeFolder = this.pane.addFolder({ title: 'Trees' });
    treeFolder.addBinding(toggles, 'trees', { label: 'Enabled' })
      .on('change', ({ value }) => { params.treeEnabled = value; params.notify('trees'); });
    treeFolder.addBinding(params, 'treeCrownKm', { label: 'Crown size (km)', min: 0.05, max: 3, step: 0.05 })
      .on('change', () => params.notify('display'));
    treeFolder.addBinding(params, 'treeCrownHeightKm', { label: 'Crown height (km)', min: 0.01, max: 1, step: 0.01 })
      .on('change', () => params.notify('display'));
    treeFolder.addBinding(params, 'treeCoverDistanceKm', { label: 'Cover dist. (km)', min: 2, max: 400, step: 1 })
      .on('change', () => params.notify('display'));
    this.pane.addBinding(toggles, 'detailNoise', { label: 'Detail noise' })
      .on('change', ({ value }) => { params.detailNoiseEnabled = value; params.notify('detail'); });

    this.pane.addBinding(state, 'more', { label: 'Other settings', readonly: true });

    // Where the Terrain-tab patch lies on the planet, to compare both tabs.
    this.pane.addBinding(patchOutline, 'visible', { label: 'Terrain patch' });

    // Keep the pane in step with edits made in the Terrain tab.
    this.unsubscribe = params.onChange(() => {
      state.amplitudeKm  = params.elevationAmplitudeKm;
      state.exaggeration = params.elevationDisplayScale;
      state.offset       = params.elevationOffset;
      state.kmPerUnit    = params.kmPerUnit;
      refreshDerived();
      syncing = true;
      this.pane.refresh();
      syncing = false;
    });
  }

  public show(): void {
    this.pane.element.style.display = 'block';
  }

  public hide(): void {
    this.pane.element.style.display = 'none';
  }

  public dispose(): void {
    this.unsubscribe();
    this.pane.dispose();
    this.pane.element.remove();
  }
}
