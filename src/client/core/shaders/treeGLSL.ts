/**
 * Tree coverage — TypeScript side: defaults and uniform helpers.
 *
 * The GLSL (ComputeTreeMap) is in tree.glsl.
 */

import * as THREE from 'three';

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

// ── Uniform helpers ───────────────────────────────────────────────────────────

export interface TreeUniformState {
  treeEnabled:      boolean;
  treeElevMax:      number;
  treeElevMin:      number;
  treeCoastMargin:  number;
  treeSlopeMin:     number;
  treeRidgeMin:     number;
  treeNoiseFreq:    number;
  treeNoisePow:     number;
  treeDensity:      number;
  treeBumpStrength: number;
  treeBumpFreq:     number;
}

export function createTreeUniforms(s: TreeUniformState): Record<string, THREE.IUniform> {
  return {
    uTreeEnabled:      { value: s.treeEnabled ? 1 : 0 },
    uTreeElevMax:      { value: s.treeElevMax },
    uTreeElevMin:      { value: s.treeElevMin },
    uTreeCoastMargin:  { value: s.treeCoastMargin },
    uTreeSlopeMin:     { value: s.treeSlopeMin },
    uTreeRidgeMin:     { value: s.treeRidgeMin },
    uTreeNoiseFreq:    { value: s.treeNoiseFreq },
    uTreeNoisePow:     { value: s.treeNoisePow },
    uTreeDensity:      { value: s.treeDensity },
    uTreeBumpStrength: { value: s.treeBumpStrength },
    uTreeBumpFreq:     { value: s.treeBumpFreq },
  };
}

export function syncTreeUniforms(u: Record<string, THREE.IUniform>, s: TreeUniformState): void {
  u.uTreeEnabled.value      = s.treeEnabled ? 1 : 0;
  u.uTreeElevMax.value      = s.treeElevMax;
  u.uTreeElevMin.value      = s.treeElevMin;
  u.uTreeCoastMargin.value  = s.treeCoastMargin;
  u.uTreeSlopeMin.value     = s.treeSlopeMin;
  u.uTreeRidgeMin.value     = s.treeRidgeMin;
  u.uTreeNoiseFreq.value    = s.treeNoiseFreq;
  u.uTreeNoisePow.value     = s.treeNoisePow;
  u.uTreeDensity.value      = s.treeDensity;
  u.uTreeBumpStrength.value = s.treeBumpStrength;
  u.uTreeBumpFreq.value     = s.treeBumpFreq;
}
