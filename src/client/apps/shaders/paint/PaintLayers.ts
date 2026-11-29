/**
 * The paintable parameters of the Shaders tab: one painted map per parameter.
 *
 * A parameter is paintable when it only acts on values (amplitudes, gains,
 * weights, roundings) and can therefore vary across the patch without tearing
 * the noise.  The pattern parameters (frequencies, octaves, lacunarities, cell
 * scale, seed, noise type) define where the noise is sampled and stay global,
 * unless the noise samples a fixed frequency ladder and the parameter only
 * weights its rungs (core/noise/noiseLadder.glsl).
 *
 * Each layer is one channel of the paint textures read by
 * core/shaders/paintMaps.glsl — `slot` must match the channel layout there.
 *
 * Every layer holds absolute values: the user paints the value itself.  Where
 * nothing is painted, the unpainted value applies:
 *   parameter — the panel slider value
 *   elevation — the base elevation (pre-erosion) is the noise output itself:
 *               unpainted areas show and keep the noise elevation.
 */

import {
  BIOME_EDGE_LAMBDA_KM_RANGE,
  BIOME_EDGE_NOISE_KM_RANGE,
  BIOME_TRANSITION_KM_RANGE,
  NOISE_TYPE_FRACTAL,
  NOISE_TYPE_GAUSSIAN,
  type TerrainParams,
} from '../../../shared/terrain/TerrainParams';

export type PaintLayerId =
  | 'baseElevation'
  | 'noisePersistence'
  | 'fractalGain'
  | 'fractalAmp'
  | 'gaussAmplitude'
  | 'erosionStrength'
  | 'erosionGullyWeight'
  | 'erosionDetail'
  | 'erosionGain'
  | 'erosionNormalization'
  | 'erosionRidgeRounding'
  | 'erosionCreaseRounding'
  | 'biomeTransitionWidth'
  | 'biomeEdgeNoise'
  | 'biomeEdgeNoiseLambda';

export type PaintLayerKind = 'parameter' | 'elevation';

export interface PaintLayerDef {
  readonly id:    PaintLayerId;
  readonly label: string;
  /** Folders of the Paintable part of the panel holding it, e.g. ['Erosion', 'Advanced']. */
  readonly path:  readonly string[];
  /** Texture (0..3) and channel (0..3) in paintMaps.glsl. */
  readonly slot:  { readonly tex: 0 | 1 | 2 | 3; readonly ch: 0 | 1 | 2 | 3 };
  readonly kind:  PaintLayerKind;
  /** Range of the painted values (same as the panel slider for parameters). */
  readonly min:   number;
  readonly max:   number;
  /**
   * Lowest value the brush may paint, when stricter than `min` (it depends on
   * the settings).  Omitted: `min`.
   */
  lowest?(P: TerrainParams): number;
  /** Current panel value (unused for the elevation: its unpainted value is the noise). */
  panelValue(P: TerrainParams): number;
  /** Whether the layer applies to the current settings (e.g. the noise type). */
  shown(P: TerrainParams): boolean;
  /** Human-readable value. */
  format(v: number, P: TerrainParams): string;
}

const isStdNoise = (P: TerrainParams) => P.noiseType !== NOISE_TYPE_FRACTAL && P.noiseType !== NOISE_TYPE_GAUSSIAN;
const always     = () => true;
const fixed      = (digits: number) => (v: number) => v.toFixed(digits);

/** Lowest painted base elevation, km relative to sea level (unpainted noise may go lower). */
export const PAINTED_ELEVATION_MIN_KM = -0.1;

export const PAINT_LAYERS: readonly PaintLayerDef[] = [
  // ── Elevation ──────────────────────────────────────────────────────────────
  {
    // Base elevation, [0, 1] elevation units; shown as km above sea level.
    // Stored as value × coverage in tex 0 .x and coverage in tex 3 .x.
    id: 'baseElevation', label: 'Base elevation', path: ['Elevation'], slot: { tex: 0, ch: 0 }, kind: 'elevation',
    min: 0, max: 1,
    // Shown height = (v + offset - seaLevel) * amplitude  >=  PAINTED_ELEVATION_MIN_KM
    lowest: (P) => Math.max(0, P.seaLevel - P.elevationOffset + PAINTED_ELEVATION_MIN_KM / P.elevationAmplitudeKm),
    panelValue: () => 0,
    shown: always,
    format: (v, P) => `${((v + P.elevationOffset - P.seaLevel) * P.elevationAmplitudeKm).toFixed(2)} km`,
  },
  {
    id: 'noisePersistence', label: 'Persistence', path: ['Elevation'], slot: { tex: 0, ch: 1 }, kind: 'parameter',
    min: 0.1, max: 1.0,
    panelValue: (P) => P.noiseParams.persistence,
    shown: isStdNoise,
    format: fixed(2),
  },
  {
    id: 'fractalGain', label: 'Gain', path: ['Elevation'], slot: { tex: 0, ch: 2 }, kind: 'parameter',
    min: 0.01, max: 1.0,
    panelValue: (P) => P.fractalNoiseParams.gain,
    shown: (P) => P.noiseType === NOISE_TYPE_FRACTAL,
    format: fixed(2),
  },
  {
    id: 'fractalAmp', label: 'Amp', path: ['Elevation'], slot: { tex: 0, ch: 3 }, kind: 'parameter',
    min: 0.001, max: 0.6,
    panelValue: (P) => P.fractalNoiseParams.amp,
    shown: (P) => P.noiseType === NOISE_TYPE_FRACTAL,
    format: fixed(3),
  },
  {
    id: 'gaussAmplitude', label: 'Amplitude', path: ['Elevation'], slot: { tex: 1, ch: 0 }, kind: 'parameter',
    min: 0.0, max: 1.0,
    panelValue: (P) => P.gaussianParams.amplitude,
    shown: (P) => P.noiseType === NOISE_TYPE_GAUSSIAN,
    format: fixed(2),
  },

  // ── Erosion ────────────────────────────────────────────────────────────────
  {
    id: 'erosionStrength', label: 'Strength', path: ['Erosion'], slot: { tex: 1, ch: 1 }, kind: 'parameter',
    min: 0.0, max: 0.5,
    panelValue: (P) => P.erosionStrength,
    shown: always,
    format: fixed(2),
  },
  {
    id: 'erosionGullyWeight', label: 'Gully Weight', path: ['Erosion'], slot: { tex: 1, ch: 2 }, kind: 'parameter',
    min: 0.0, max: 1.0,
    panelValue: (P) => P.erosionGullyWeight,
    shown: always,
    format: fixed(2),
  },
  {
    id: 'erosionDetail', label: 'Detail', path: ['Erosion'], slot: { tex: 1, ch: 3 }, kind: 'parameter',
    min: 0.3, max: 3.0,
    panelValue: (P) => P.erosionDetail,
    shown: always,
    format: fixed(2),
  },
  {
    id: 'erosionGain', label: 'Gain', path: ['Erosion'], slot: { tex: 2, ch: 0 }, kind: 'parameter',
    min: 0.1, max: 1.0,
    panelValue: (P) => P.erosionGain,
    shown: always,
    format: fixed(2),
  },
  {
    id: 'erosionNormalization', label: 'Normalization', path: ['Erosion', 'Advanced'], slot: { tex: 2, ch: 1 }, kind: 'parameter',
    min: 0.0, max: 1.0,
    panelValue: (P) => P.erosionNormalization,
    shown: always,
    format: fixed(2),
  },
  {
    id: 'erosionRidgeRounding', label: 'Ridge Rounding', path: ['Erosion', 'Advanced'], slot: { tex: 2, ch: 2 }, kind: 'parameter',
    min: 0.0, max: 1.0,
    panelValue: (P) => P.erosionRidgeRounding,
    shown: always,
    format: fixed(2),
  },
  {
    id: 'erosionCreaseRounding', label: 'Crease Rounding', path: ['Erosion', 'Advanced'], slot: { tex: 2, ch: 3 }, kind: 'parameter',
    min: 0.0, max: 1.0,
    panelValue: (P) => P.erosionCreaseRounding,
    shown: always,
    format: fixed(2),
  },

  // ── Biome transitions ──────────────────────────────────────────────────────
  {
    id: 'biomeTransitionWidth', label: 'Width', path: ['Transitions'], slot: { tex: 3, ch: 1 }, kind: 'parameter',
    ...BIOME_TRANSITION_KM_RANGE,
    panelValue: (P) => P.biomeTransitionKm,
    shown: always,
    format: (v) => `${v.toFixed(0)} km`,
  },
  {
    id: 'biomeEdgeNoise', label: 'Edge noise', path: ['Transitions'], slot: { tex: 3, ch: 2 }, kind: 'parameter',
    ...BIOME_EDGE_NOISE_KM_RANGE,
    panelValue: (P) => P.biomeBoundaryNoiseKm,
    shown: always,
    format: (v) => `${v.toFixed(1)} km`,
  },
  {
    id: 'biomeEdgeNoiseLambda', label: 'Noise λ', path: ['Transitions'], slot: { tex: 3, ch: 3 }, kind: 'parameter',
    ...BIOME_EDGE_LAMBDA_KM_RANGE,
    panelValue: (P) => P.biomeBoundaryNoiseWavelengthKm,
    shown: always,
    format: (v) => `${v.toFixed(0)} km`,
  },
];

const BY_ID = new Map(PAINT_LAYERS.map((d) => [d.id, d]));

export function paintLayer(id: PaintLayerId): PaintLayerDef {
  return BY_ID.get(id)!;
}

/** Lowest value the brush may paint on a layer with the current settings. */
export function paintLowest(def: PaintLayerDef, P: TerrainParams): number {
  return def.lowest ? Math.min(def.max, Math.max(def.min, def.lowest(P))) : def.min;
}

/** "Erosion ▸ Advanced ▸ Ridge Rounding" */
export function paintLayerTitle(def: PaintLayerDef): string {
  return [...def.path, def.label].join(' ▸ ');
}
