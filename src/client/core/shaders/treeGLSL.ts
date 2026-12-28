/**
 * Tree coverage — TypeScript side: defaults.
 *
 * The GLSL (ComputeTreeMap) is in tree.glsl.  The parameters reach the shaders
 * through TerrainSharedUniforms (copySharedValues for the tree density bake).
 */

export const TERRAIN_GRASS_HEIGHT = 0.465;

export const DEFAULT_TREE_ELEV_MAX   = TERRAIN_GRASS_HEIGHT + 0.05;  // 0.515
export const DEFAULT_TREE_ELEV_MIN   = TERRAIN_GRASS_HEIGHT + 0.01;  // 0.475
export const DEFAULT_TREE_COAST_MARGIN = 0.005;  // trees start this far above sea level
export const DEFAULT_TREE_SLOPE_MIN  = 0.90;
export const DEFAULT_TREE_RIDGE_MIN  = -1.4;
export const DEFAULT_TREE_NOISE_FREQ = 200.0;
export const DEFAULT_TREE_NOISE_POW  = 2.0;
export const DEFAULT_TREE_DENSITY      = 1.5;
export const DEFAULT_TREE_BUMP_STRENGTH = 0.4;
export const DEFAULT_TREE_BUMP_FREQ     = 80.0;
