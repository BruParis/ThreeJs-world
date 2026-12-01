/**
 * Terrain pipeline data carrier — TypeScript side: debug mode constants.
 *
 * The GLSL (TerrainSample struct, texture channel contract) is in
 * terrainSample.glsl, which defines the same values as `#define`s, so the TS
 * side can drive the uniform without a separate lookup table.
 */

// ── TypeScript debug mode constants ───────────────────────────────────────────

export const TERRAIN_DEBUG_COLOR          = 0; // full shaded output (default)
export const TERRAIN_DEBUG_ELEVATION      = 1; // grayscale elevation
export const TERRAIN_DEBUG_RIDGEMAP       = 2; // red = ridge, blue = gully
export const TERRAIN_DEBUG_TREES          = 3; // tree coverage mask
export const TERRAIN_DEBUG_NORMALS        = 4; // world-space normal as RGB
export const TERRAIN_DEBUG_STEEPNESS      = 5; // 1 - normal.y  (slope angle proxy)
export const TERRAIN_DEBUG_EXPOSURE       = 6; // erosion-derived surface exposure [0,1]
export const TERRAIN_DEBUG_BREAKUP        = 7; // detail noise breakup [-1,1] remapped to [0,1]
export const TERRAIN_DEBUG_CLASSIFICATION = 8; // terrain type: water/grass/tree/rock
export const TERRAIN_DEBUG_BIOME          = 9; // biome weights (standard ↔ ocean)
export const TERRAIN_DEBUG_BASE_ELEVATION = 10; // grayscale base elevation (terrain without noise)
export const TERRAIN_DEBUG_BASE_AMPLITUDE = 11; // effective noise amp (Amp × biome amp scale)
