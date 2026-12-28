/**
 * Terrain vertex stage — TypeScript side: the per-patch vertex uniforms.
 *
 * The GLSL (displacement, geometry and scale contracts) is in
 * terrainMaterial.vert.glsl.  The shared vertex parameters (elevation offset,
 * sea level, vertical scale, planet radius, smoothing) are in
 * TerrainSharedUniforms.
 */

import * as THREE from 'three';

export const TERRAIN_SEA_LEVEL = 0.35;

export interface TerrainVertexUniformState {
  elevationTexture:    THREE.Texture | null;
  /** Mesh-local length of one terrain unit. */
  unitToLocal:         number;
  /** Mesh-local displacement direction for flat patches; null for sphere patches. */
  flatUp:              THREE.Vector3 | null;
  /** Rotation from the domain (planet) frame to the world frame of the scene. */
  domainToWorld:       THREE.Matrix3;
}

export function createTerrainVertexUniforms(s: TerrainVertexUniformState): Record<string, THREE.IUniform> {
  const u: Record<string, THREE.IUniform> = {
    uElevationTex:    { value: null },
    uUnitToLocal:     { value: 1 },
    uFlatUp:          { value: new THREE.Vector4(0, 1, 0, 0) },
    uDomainToWorld:   { value: new THREE.Matrix3() },
  };
  syncTerrainVertexUniforms(u, s);
  return u;
}

export function syncTerrainVertexUniforms(u: Record<string, THREE.IUniform>, s: TerrainVertexUniformState): void {
  u.uElevationTex.value   = s.elevationTexture;
  u.uUnitToLocal.value    = s.unitToLocal;
  const flatUp = u.uFlatUp.value as THREE.Vector4;
  if (s.flatUp) flatUp.set(s.flatUp.x, s.flatUp.y, s.flatUp.z, 1);
  else          flatUp.set(0, 1, 0, 0);
  (u.uDomainToWorld.value as THREE.Matrix3).copy(s.domainToWorld);
}
