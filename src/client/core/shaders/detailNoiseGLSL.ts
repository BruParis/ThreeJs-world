/**
 * Detail noise — TypeScript side: uniform helpers.
 *
 *   - Producer side: detailNoiseCompute.frag.glsl is the bake-pass fragment
 *     shader (run by TerrainPatchBaker) that fills the detail noise texture.
 *   - Consumer side: terrainMaterial.frag.glsl samples that texture and
 *     perturbs the surface normals.
 *
 * The noise is sampled in 3D (see patchBake.glsl).  The baked texture encodes:
 *   R   = accumulated noise value (FBM, 8 octaves, zero-centred [-1, 1])
 *   GBA = accumulated noise gradient, projected on the surface (3D tangent vector)
 *
 * Exposes:
 *   DetailNoiseUniformState          – TS interface for owned values
 *   createDetailNoiseUniforms(s)     – creates shader.uniforms entries
 *   syncDetailNoiseUniforms(u, s)    – updates existing entries
 */

import * as THREE from 'three';

// ── Uniform helpers ───────────────────────────────────────────────────────────

export interface DetailNoiseUniformState {
  detailNoiseTexture:  THREE.Texture | null;
  detailNoiseEnabled:  boolean;
  detailNoiseStrength: number;
}

export function createDetailNoiseUniforms(s: DetailNoiseUniformState): Record<string, THREE.IUniform> {
  return {
    uDetailNoiseTex:      { value: s.detailNoiseTexture },
    uDetailNoiseEnabled:  { value: s.detailNoiseEnabled ? 1 : 0 },
    uDetailNoiseStrength: { value: s.detailNoiseStrength },
  };
}

export function syncDetailNoiseUniforms(u: Record<string, THREE.IUniform>, s: DetailNoiseUniformState): void {
  u.uDetailNoiseTex.value      = s.detailNoiseTexture;
  u.uDetailNoiseEnabled.value  = s.detailNoiseEnabled ? 1 : 0;
  u.uDetailNoiseStrength.value = s.detailNoiseStrength;
}
