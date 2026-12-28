/**
 * Per-biome parameter views — the debug views that show one per-biome value.
 *
 * A view shows one channel of the biome parameter texture
 * (elevationTarget.textures[2]) as a colour ramp whose stops are the values of
 * one column of the biome table, each in its biome colour, with a contour every
 * contourStep (terrainMaterial.frag.glsl, biomeRampColor).
 */

import { TERRAIN_DEBUG_BASE_AMPLITUDE, TERRAIN_DEBUG_BASE_ELEVATION } from '@core/shaders/terrainSampleGLSL';
import type { TerrainParams } from '../../shared/terrain/TerrainParams';
import type { BiomeTableColumn } from './TerrainSharedUniforms';

export interface BiomeRampView {
  /** Channel of the biome parameter texture. */
  channel:     number;
  /** Column of the biome table holding the ramp stops. */
  column:      BiomeTableColumn;
  contourStep: number;
}

/** The per-biome parameter views, by debug mode (TERRAIN_DEBUG_*). */
const BIOME_RAMP_VIEWS: Record<number, (p: TerrainParams) => BiomeRampView> = {
  // Base elevation (raw elevation, as baked), contour every 100 m.
  [TERRAIN_DEBUG_BASE_ELEVATION]: (p) => ({
    channel:     0,
    column:      'baseLevel',
    contourStep: 0.1 / p.elevationAmplitudeKm,
  }),
  // Effective noise amp, contour every 0.05.
  [TERRAIN_DEBUG_BASE_AMPLITUDE]: () => ({
    channel:     1,
    column:      'noiseAmp',
    contourStep: 0.05,
  }),
};

/** The per-biome parameter view of a debug mode; null for the other modes. */
export function biomeRampView(debugMode: number, params: TerrainParams): BiomeRampView | null {
  return BIOME_RAMP_VIEWS[debugMode]?.(params) ?? null;
}
