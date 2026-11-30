/**
 * Erosion filter on a 3D domain — TypeScript side: parameter defaults.
 *
 * The GLSL is in erosion3.glsl.
 */

// ── TypeScript defaults ────────────────────────────────────────────────────────

export const DEFAULT_EROSION_OCTAVES          = 5;
export const DEFAULT_EROSION_SCALE            = 0.15;
export const DEFAULT_EROSION_STRENGTH         = 0.22;
export const DEFAULT_EROSION_GULLY_WEIGHT     = 0.5;
export const DEFAULT_EROSION_DETAIL           = 1.5;
export const DEFAULT_EROSION_LACUNARITY       = 2.0;
export const DEFAULT_EROSION_GAIN             = 0.5;
export const DEFAULT_EROSION_CELL_SCALE       = 0.7;
export const DEFAULT_EROSION_NORMALIZATION    = 0.5;
export const DEFAULT_EROSION_RIDGE_ROUNDING   = 0.1;
export const DEFAULT_EROSION_CREASE_ROUNDING  = 0.0;
export const DEFAULT_EROSION_LOWERING         = 0.0;   // 0.65 in the original filter
// Real terrain slope (degrees) from which the gullies are full.
export const DEFAULT_GULLY_MIN_SLOPE_DEG      = 0.7;
