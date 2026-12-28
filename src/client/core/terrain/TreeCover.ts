/**
 * Tree cover — a canopy of round crowns over the forested part of a terrain
 * patch, near the camera.  Further away the forest is the tree colour of the
 * terrain material.  Used by the World tab sphere patches (sphereRectCover)
 * and the Terrain tab flat patch (tangentPatchCover).
 *
 * The cover is a grid finer than the patch mesh, drawn in square tiles of
 * TILE_CELLS cells: one tile geometry shared by every cover, one instance per
 * tile.  It is drawn in distance rings around the camera: ring 0 up to
 * FIRST_RING_KM, each next ring twice as far, out to `treeCoverDistanceKm`.
 * Ring k has a grid step of 2^k / VERTS_PER_CROWN crowns, so the vertices stay
 * about as dense on screen; each ring is one draw call per patch and keeps
 * only its own distance range.
 *
 * Each frame, update() takes for each ring the tiles of the patch that lie
 * within the ring's outer distance and in front of the camera, and passes them
 * as a few uniforms; rings without tiles are hidden.  update() hides every
 * ring at once when the camera is beyond the outer distance of the last ring
 * from the whole patch.  The vertex shader (treeCover.vert.glsl) places each vertex on the
 * displaced terrain and raises it by the canopy: the crowns are a function of
 * the 3D planet position (`treeCrownKm` cells, `treeCrownHeightKm` high,
 * present where the baked tree density allows).
 */

import * as THREE from 'three';
import treeCoverVertexShader   from '@core/shaders/treeCover.vert.glsl';
import treeCoverFragmentShader from '@core/shaders/treeCover.frag.glsl';
import { cubeRectDir, type CubeFaceRect } from './PatchDomain';
import type { BakedPatch } from './TerrainPatchBaker';
import type { TerrainSharedUniforms } from './TerrainSharedUniforms';
import type { TerrainParams } from '../../shared/terrain/TerrainParams';

/** Grid cells per side of a tile. */
const TILE_CELLS = 32;
/** Grid cells per crown cell, in ring 0. */
const VERTS_PER_CROWN = 4;
/** Crown radius, in crown cells. */
const CROWN_RADIUS = 0.6;
/** The canopy is cut away below this part of the crown height. */
const COVER_MIN = 0.05;
/** Part of the cover distance over which the canopy fades. */
const FADE_BAND = 0.25;
/** Outer distance of ring 0, km. */
// const FIRST_RING_KM = 12.5;
const FIRST_RING_KM = 50;
/** Rings drawn at most (ring 7 ends at 1600 km). */
const MAX_RINGS = 8;
/** Directions sampled on a ring's outer circle to bound its tiles. */
const RING_SAMPLES = 24;

// ── Placement ──────────────────────────────────────────────────────────────────

/** Where the cover of a patch is: the patch frame. */
export interface TreeCoverPlacement {
  /** Flat patch: vertices are displaced along a fixed up; sphere patch: along the planet direction. */
  flat: boolean;
  /** Mesh-local frame of the patch (see treeCover.vert.glsl). */
  uniforms: Record<string, THREE.IUniform>;
  /**
   * The undisplaced patch as a parallelogram, mesh-local: the point at patch
   * coordinate (s, t) is about origin + s · axisS + t · axisT.
   */
  origin: THREE.Vector3;
  axisS:  THREE.Vector3;
  axisT:  THREE.Vector3;
}

/**
 * Cover of a cube-face rectangle (World tab quadtree cell).  The mesh is
 * centred on `center` (unit direction) on the sphere of radius `surfaceRadius`.
 */
export function sphereRectCover(rect: CubeFaceRect, center: THREE.Vector3, surfaceRadius: number): TreeCoverPlacement {
  const corner = (s: number, t: number) =>
    cubeRectDir(rect, s, t, new THREE.Vector3()).sub(center).multiplyScalar(surfaceRadius);
  const origin = corner(0, 0);
  return {
    flat: false,
    uniforms: {
      uCenter:        { value: center.clone() },
      uSurfaceRadius: { value: surfaceRadius },
    },
    origin,
    axisS: corner(1, 0).sub(origin),
    axisT: corner(0, 1).sub(origin),
  };
}

/**
 * Cover of a flat square patch (Terrain tab), `sizeLocal` scene units wide and
 * centred on the origin: s runs along +X, t along +Z, up is +Y.
 */
export function tangentPatchCover(sizeLocal: number): TreeCoverPlacement {
  const origin = new THREE.Vector3(-0.5 * sizeLocal, 0, -0.5 * sizeLocal);
  const axisS  = new THREE.Vector3(sizeLocal, 0, 0);
  const axisT  = new THREE.Vector3(0, 0, sizeLocal);
  return {
    flat: true,
    uniforms: {
      uFlatOrigin: { value: origin },
      uFlatAxisS:  { value: axisS },
      uFlatAxisT:  { value: axisT },
      uFlatUp:     { value: new THREE.Vector3(0, 1, 0) },
    },
    origin, axisS, axisT,
  };
}

// ── Tile geometry ──────────────────────────────────────────────────────────────

/**
 * Grid points (x = s, z = t in [0, 1]) of one tile, shared by every cover.
 * Each ring of each cover sets its instance count right before its own draw.
 */
let tileGeometry: THREE.InstancedBufferGeometry | null = null;

function sharedTileGeometry(): THREE.InstancedBufferGeometry {
  if (tileGeometry) return tileGeometry;
  const n = TILE_CELLS;
  const positions = new Float32Array((n + 1) * (n + 1) * 3);
  let k = 0;
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      positions[k++] = i / n;
      positions[k++] = 0;
      positions[k++] = j / n;
    }
  }
  const indices: number[] = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      indices.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2);
    }
  }
  tileGeometry = new THREE.InstancedBufferGeometry();
  tileGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  tileGeometry.setIndex(indices);
  return tileGeometry;
}

// ── Patch cover ────────────────────────────────────────────────────────────────

/** One distance ring: its mesh and its tile uniforms. */
interface CoverRing {
  mesh:         THREE.Mesh;
  material:     THREE.ShaderMaterial;
  uniforms:     Record<string, THREE.IUniform>;
  tilesPerSide: number;
  /** Distance range of the ring, mesh-local. */
  inner:        number;
  outer:        number;
  /** Tiles drawn, from the last update(). */
  instances:    number;
}

export class TreeCover {
  /** Add this to the patch mesh. */
  readonly object = new THREE.Group();

  private readonly geometry = sharedTileGeometry();
  private readonly shared: Record<string, THREE.IUniform>;
  private readonly rings: CoverRing[] = [];
  /** Distance from the mesh-local origin to the farthest corner of the patch. */
  private readonly cornerRadius: number;
  /** Distance from the mesh-local origin beyond which no ring has tiles. */
  private reach = 0;
  private reliefLocal = 0;
  private enabled = false;
  private readonly camera = new THREE.Vector3();
  private readonly ahead  = new THREE.Vector3();

  /**
   * `placement`: the patch frame (sphereRectCover, tangentPatchCover).
   * `kmToLocal`: mesh-local length of one kilometre.
   * `terrainUniforms`: per-patch uniforms of the patch's terrain material
   * (uElevationTex, uUnitToLocal, uDomainToWorld) and `terrainShared` the
   * shared terrain parameters (uElevOffset, uSeaLevel, uVerticalScale,
   * uTreeColor); the cover uses the same uniform objects, so it follows every sync.
   * `patch`: the baked patch (tree density, direction grid).
   */
  constructor(
    private readonly placement: TreeCoverPlacement,
    private readonly kmToLocal: number,
    terrainUniforms: Record<string, THREE.IUniform>,
    terrainShared: TerrainSharedUniforms,
    patch: BakedPatch,
    params: TerrainParams,
  ) {
    this.shared = {
      ...placement.uniforms,
      uElevationTex:   terrainUniforms.uElevationTex,
      uUnitToLocal:    terrainUniforms.uUnitToLocal,
      uDomainToWorld:  terrainUniforms.uDomainToWorld,
      uElevOffset:     terrainShared.values.uElevOffset,
      uSeaLevel:       terrainShared.values.uSeaLevel,
      uVerticalScale:  terrainShared.values.uVerticalScale,
      uTreeColor:      terrainShared.values.uTreeColor,
      uTreeDensityTex: { value: patch.treeTarget.texture },
      uDirTex:         { value: patch.dirTexture },
      uDirMargin:      { value: patch.domain.margin },
      uPlanetRadiusKm: { value: 1 },
      uCrownKm:        { value: 1 },
      uCrownHeight:    { value: 0 },
      uKmToLocal:      { value: kmToLocal },
      uCoverFade:      { value: new THREE.Vector2() },
    };

    const { origin, axisS, axisT } = placement;
    const far = origin.clone().add(axisS).add(axisT);
    this.cornerRadius = Math.max(
      origin.length(), far.length(),
      origin.clone().add(axisS).length(), origin.clone().add(axisT).length(),
    );

    for (let k = 0; k < MAX_RINGS; k++) {
      const ring = this.createRing();
      ring.mesh.onBeforeRender = () => { this.geometry.instanceCount = ring.instances; };
      this.rings.push(ring);
      this.object.add(ring.mesh);
    }
    this.sync(params);
  }

  /** Chooses the tiles of each ring for `camera`; call once per frame, before rendering. */
  update(camera: THREE.Camera): void {
    // Camera position and view direction, mesh-local.
    camera.updateMatrixWorld();
    const cam = this.camera.setFromMatrixPosition(camera.matrixWorld);
    camera.getWorldDirection(this.ahead).add(cam);
    this.object.worldToLocal(cam);
    this.object.worldToLocal(this.ahead).sub(cam);

    const inReach = this.enabled && cam.length() < this.reach;
    for (const ring of this.rings) {
      ring.instances = inReach ? this.setTiles(ring, cam, this.ahead) : 0;
      ring.mesh.visible = ring.instances > 0;
    }
  }

  /** Copies the cover parameters. */
  sync(params: TerrainParams): void {
    const u = this.shared;
    u.uPlanetRadiusKm.value = params.planetRadiusUnits * params.kmPerUnit;
    u.uCrownKm.value        = params.treeCrownKm;
    u.uCrownHeight.value    = params.treeCrownHeightKm * this.kmToLocal;
    const distance = params.treeCoverDistanceKm * this.kmToLocal;
    (u.uCoverFade.value as THREE.Vector2).set((1 - FADE_BAND) * distance, distance);
    this.enabled     = params.treeEnabled;
    this.reliefLocal = (1 - params.seaLevel) * params.elevationAmplitudeApparentKm * this.kmToLocal;
    this.reach       = this.cornerRadius + this.reliefLocal + u.uCrownHeight.value + distance;

    const { axisS, axisT } = this.placement;
    const patchKm = Math.max(axisS.length(), axisT.length()) / this.kmToLocal;
    this.rings.forEach((ring, k) => {
      const scale = 2 ** k;
      ring.inner = k === 0 ? 0 : Math.min(FIRST_RING_KM * 2 ** (k - 1) * this.kmToLocal, distance);
      ring.outer = Math.min(FIRST_RING_KM * scale * this.kmToLocal, distance);

      // Tiles of TILE_CELLS grid steps, 2^k / VERTS_PER_CROWN crowns per step, fitted to the patch.
      const tileKm = TILE_CELLS * scale * params.treeCrownKm / VERTS_PER_CROWN;
      ring.tilesPerSide = Math.max(1, Math.ceil(patchKm / tileKm));
      const stepKm = patchKm / (ring.tilesPerSide * TILE_CELLS);
      ring.uniforms.uTileSize.value  = 1 / ring.tilesPerSide;
      ring.uniforms.uGridStep.value  = stepKm / params.treeCrownKm;
      (ring.uniforms.uRingRange.value as THREE.Vector2).set(ring.inner, ring.outer);
    });
  }

  /**
   * The geometry is shared by every cover and stays alive; only the
   * materials are disposed.
   */
  dispose(): void {
    for (const ring of this.rings) ring.material.dispose();
  }

  private createRing(): CoverRing {
    const uniforms: Record<string, THREE.IUniform> = {
      uTileStart:  { value: new THREE.Vector2() },
      uTileCountX: { value: 1 },
      uTileSize:   { value: 1 },
      uGridStep:   { value: 1 },
      uRingRange:  { value: new THREE.Vector2() },
    };

    const defines: Record<string, string> = {
      CROWN_RADIUS: CROWN_RADIUS.toFixed(2),
      COVER_MIN:    COVER_MIN.toFixed(2),
    };
    if (this.placement.flat) defines.FLAT_PATCH = '';

    const material = new THREE.ShaderMaterial({
      vertexShader:   treeCoverVertexShader,
      fragmentShader: treeCoverFragmentShader,
      defines,
      // Three's standard-material uniforms (diffuse, roughness, lights…) plus ours.
      uniforms: {
        ...THREE.UniformsUtils.clone(THREE.ShaderLib.standard.uniforms),
        ...this.shared,
        ...uniforms,
      },
      lights: true,
      // The tile grid winds either way depending on the patch frame.
      side: THREE.DoubleSide,
    });
    material.uniforms.roughness.value = 0.9;
    material.uniforms.metalness.value = 0.0;

    const mesh = new THREE.Mesh(this.geometry, material);
    // Vertices are placed on the GPU, so the geometry has no useful bounds.
    mesh.frustumCulled = false;
    // Shown by update() when the ring has tiles.
    mesh.visible = false;
    // Drawn after the terrain patches, so the covers of all patches are drawn in sequence.
    mesh.renderOrder = 1;
    return { mesh, material, uniforms, tilesPerSide: 1, inner: 0, outer: 0, instances: 0 };
  }

  /**
   * Sets the tiles of the patch that may hold points of the ring and returns
   * their number: the tiles within its outer distance of `camera` and in front
   * of it (`ahead`: view direction), both mesh-local.  The tiles are the bounding rectangle, in
   * patch coordinates, of the outer circle around the camera's patch
   * coordinate, sampled in RING_SAMPLES directions and kept where in front.
   */
  private setTiles(ring: CoverRing, camera: THREE.Vector3, ahead: THREE.Vector3): number {
    if (ring.outer <= ring.inner) return 0;

    // Patch coordinate of the camera: least-squares solve on the parallelogram.
    const { origin, axisS, axisT } = this.placement;
    const dx = camera.x - origin.x, dy = camera.y - origin.y, dz = camera.z - origin.z;
    const ss = axisS.lengthSq(), tt = axisT.lengthSq(), st = axisS.dot(axisT);
    const ds = dx * axisS.x + dy * axisS.y + dz * axisS.z;
    const dt = dx * axisT.x + dy * axisT.y + dz * axisT.z;
    const det = ss * tt - st * st;
    const s = (tt * ds - st * dt) / det;
    const t = (ss * dt - st * ds) / det;
    const rs = ring.outer / Math.sqrt(ss);
    const rt = ring.outer / Math.sqrt(tt);

    // Bounding rectangle of the circle's points in front of the camera (the
    // camera's own patch coordinate included); points up to the highest relief
    // behind the camera plane are kept, since the relief raises them.
    const aheadS = ahead.dot(axisS), aheadT = ahead.dot(axisT);
    const camAhead = ahead.x * dx + ahead.y * dy + ahead.z * dz;   // (camera − origin) · ahead
    let s0 = s, s1 = s, t0 = t, t1 = t;
    for (let k = 0; k < RING_SAMPLES; k++) {
      const a  = (2 * Math.PI * k) / RING_SAMPLES;
      const ps = s + rs * Math.cos(a);
      const pt = t + rt * Math.sin(a);
      if (ps * aheadS + pt * aheadT - camAhead < -this.reliefLocal) continue;
      s0 = Math.min(s0, ps); s1 = Math.max(s1, ps);
      t0 = Math.min(t0, pt); t1 = Math.max(t1, pt);
    }

    // One tile of margin for the parts of the circle between the samples.
    const n  = ring.tilesPerSide;
    const i0 = Math.max(0, Math.floor(s0 * n) - 1);
    const i1 = Math.min(n - 1, Math.floor(s1 * n) + 1);
    const j0 = Math.max(0, Math.floor(t0 * n) - 1);
    const j1 = Math.min(n - 1, Math.floor(t1 * n) + 1);
    if (i0 > i1 || j0 > j1) return 0;

    (ring.uniforms.uTileStart.value as THREE.Vector2).set(i0, j0);
    ring.uniforms.uTileCountX.value = i1 - i0 + 1;
    return (i1 - i0 + 1) * (j1 - j0 + 1);
  }
}
