import * as THREE from 'three';
import { TerrainPatchBaker, type BakedPatch } from '@core/terrain/TerrainPatchBaker';
import { TerrainMaterial } from '@core/terrain/TerrainMaterial';
import { TerrainSharedUniforms } from '@core/terrain/TerrainSharedUniforms';
import { TreeCover, tangentPatchCover } from '@core/terrain/TreeCover';
import {
  tangentFrameFromLatLon,
  tangentFrameRotation,
  tangentPatchDomain,
  tangentPlaneDir,
  type TangentFrame,
} from '@core/terrain/PatchDomain';
import type { BiomeBoundarySet } from '@core/terrain/BiomeBoundaries';
import { terrainParams, type TerrainParams, type TerrainChange } from '../../../shared/terrain/TerrainParams';
import {
  DEFAULT_SUBDIVISION,
  DEFAULT_NUM_PATCHES,
  DIRECTION_GRID_RES,
  BUMP_TEXTURE_RES,
  DETAIL_TEXTURE_RES,
} from './TerrainConstants';

/**
 * Biome boundaries of the patch, given its tangent frame and the number of
 * planet radii per terrain unit (scene x, z → tangent plane).
 */
export type PatchBiomeSource = (frame: TangentFrame, toRadii: number) => BiomeBoundarySet | null;

/**
 * Painted parameter maps of the patch (see core/shaders/paintMaps.glsl), or
 * null when nothing is painted.  Called right before each elevation bake.
 */
export type PatchPaintSource = () => readonly [THREE.Texture, THREE.Texture, THREE.Texture, THREE.Texture] | null;

/**
 * The flat terrain patch of the Terrain tab.
 *
 * The patch is a square of the plane tangent to the planet at the anchor point
 * of the shared terrain parameters: it shows, flattened, the terrain the planet
 * has around that point.  One scene unit is one terrain unit, so the patch is
 * `params.patchSize` units wide, i.e. `params.patchSizeKm` kilometres.
 *
 * All terrain parameters live in the shared TerrainParams store; this class
 * only owns what is specific to this view (mesh resolution, wireframe…) and
 * reacts to parameter changes.
 */
export class TerrainMesh {
  // ── View-only settings ──────────────────────────────────────────────────────
  subdivisions = DEFAULT_SUBDIVISION;
  numPatches   = DEFAULT_NUM_PATCHES;
  wireframe    = false;
  roughness    = 0.85;

  /**
   * CPU copy of the elevation texture — use for camera collision, pathfinding,
   * physics, or any non-rendering query.
   * RGBA floats, index (row * elevationGridWidth + col) * 4:
   *   R = raw elevation [0, 1] (before the elevation offset), GBA = surface gradient.
   */
  elevationData:       Float32Array | null = null;
  elevationGridWidth   = 0;
  elevationGridHeight  = 0;

  /** Where the biomes are on this patch (null: standard everywhere). */
  biomeSource: PatchBiomeSource | null = null;

  /** Painted parameters of the patch (null: none). */
  paintSource: PatchPaintSource | null = null;

  private readonly baker: TerrainPatchBaker;
  /** Parameters shared by the materials of every sub-patch. */
  private readonly shared: TerrainSharedUniforms;
  private patch:  BakedPatch | null = null;
  private frame:  TangentFrame | null = null;
  private readonly domainToWorld = new THREE.Matrix3();

  private _meshes:    THREE.Mesh[] = [];
  private _materials: TerrainMaterial[] = [];
  private cover: TreeCover | null = null;

  /** Signature of everything that defines the patch grid; a change means a full rebuild. */
  private gridSignature = '';
  private unsubscribe: (() => void) | null = null;
  private readonly bakeListeners = new Set<() => void>();

  constructor(
    private readonly scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    readonly params: TerrainParams = terrainParams,
  ) {
    this.baker = new TerrainPatchBaker(renderer);
    this.shared = new TerrainSharedUniforms(params);
  }

  get meshes(): readonly THREE.Mesh[] { return this._meshes; }

  /**
   * Called after every full elevation bake (not after a region re-bake), once
   * the CPU copy is up to date.
   */
  onElevationBaked(fn: () => void): () => void {
    this.bakeListeners.add(fn);
    return () => this.bakeListeners.delete(fn);
  }

  init(): void {
    this.rebuild();
    this.unsubscribe = this.params.onChange((change) => this.onParamsChanged(change));
  }

  /** Full rebuild: new patch grid, all textures baked, patch meshes recreated. */
  rebuild(): void {
    this.disposeMeshes();
    this.disposePatch();

    const p = this.params;
    const patchesPerSide = Math.round(Math.sqrt(this.numPatches));
    const totalVerts     = patchesPerSide * this.subdivisions + 1;

    this.frame = tangentFrameFromLatLon(p.anchorLatDeg, p.anchorLonDeg);
    tangentFrameRotation(this.frame, this.domainToWorld);

    // Patch size as a fraction of the planet radius — the unit of the tangent plane.
    const sizeInRadii = p.patchSize / p.planetRadiusUnits;
    const domain = tangentPatchDomain(
      this.frame, sizeInRadii, DIRECTION_GRID_RES, TerrainPatchBaker.domainMargin(DIRECTION_GRID_RES, totalVerts),
    );

    this.patch = this.baker.createPatch(domain, {
      elevation: totalVerts,
      bump:      BUMP_TEXTURE_RES,
      detail:    DETAIL_TEXTURE_RES,
    });
    this.applyBiomes();
    this.applyPaint();
    this.baker.bakeAll(this.patch, p);
    this.readElevationToCpu();

    this.gridSignature = this.computeGridSignature();
    this.rebuildMeshes();
  }

  /**
   * Re-run the elevation pass (and the tree density pass) with the current
   * parameters.  Rebuilds everything instead when the patch grid itself changed.
   *
   * With `region` (patch coordinates, u east / v south in [0, 1]) only the grid
   * points inside it are re-baked and read back: for local edits (painting)
   * whose effect does not reach outside the region.
   */
  recomputeElevation(region?: THREE.Box2): void {
    if (!this.patch || this.computeGridSignature() !== this.gridSignature) {
      this.rebuild();
      return;
    }
    this.applyPaint();
    if (!region || !this.elevationData) {
      this.baker.bakeElevation(this.patch, this.params);
      this.readElevationToCpu();
    } else {
      const n    = this.patch.resolution.elevation;
      const m    = n - 1;
      const pad  = 2;   // grid points: the gradient samples reach one point out
      const x0   = Math.max(0, Math.floor(region.min.x * m) - pad);
      const y0   = Math.max(0, Math.floor(region.min.y * m) - pad);
      const x1   = Math.min(m, Math.ceil(region.max.x * m) + pad);
      const y1   = Math.min(m, Math.ceil(region.max.y * m) + pad);
      if (x0 > x1 || y0 > y1) return;
      const rect = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
      this.baker.bakeElevation(this.patch, this.params, rect);
      const part = this.baker.readElevation(this.patch, rect);
      for (let r = 0; r < rect.h; r++) {
        this.elevationData.set(part.subarray(r * rect.w * 4, (r + 1) * rect.w * 4), ((y0 + r) * n + x0) * 4);
      }
    }
    this.syncMaterials();
  }

  /**
   * Noise elevation alone (before painting and erosion), [0, 1], on the grid of
   * elevationData, one float per grid point.  Read back from the GPU on each
   * call: only when needed.
   */
  readNoiseElevation(): Float32Array | null {
    if (!this.patch) return null;
    const attr  = this.baker.readAttributes(this.patch);
    const noise = new Float32Array(attr.length / 4);
    for (let i = 0; i < noise.length; i++) noise[i] = attr[i * 4 + 3];
    return noise;
  }

  /** Re-reads the biome layout from biomeSource and re-bakes the elevation. */
  refreshBiomes(): void {
    if (!this.patch) return;
    this.applyBiomes();
    this.recomputeElevation();
  }

  /**
   * Re-run the tree density pass with the current elevation offset and tree params.
   * Fast — does not re-run the elevation pass.
   */
  recomputeTreeDensity(): void {
    if (!this.patch) return;
    this.baker.bakeTreeDensity(this.patch, this.params);
    this.syncMaterials();
  }

  /** Push every parameter to the materials, plus the view-only display settings. */
  updateUniforms(): void {
    this.syncMaterials();
    for (const m of this._materials) {
      m.setWireframe(this.wireframe);
      m.setRoughness(this.roughness);
    }
  }

  /** Set surface roughness (PBR) and apply to all patch materials immediately. */
  setRoughness(v: number): void {
    this.roughness = v;
    for (const m of this._materials) m.setRoughness(v);
  }

  /** Chooses the tree cover tiles for `camera`; call once per frame, before rendering. */
  updateCover(camera: THREE.Camera): void {
    this.cover?.update(camera);
  }

  /**
   * Height of the displayed terrain above the sea-level plane (y = 0) at the
   * given scene XZ, in scene units.  Uses the CPU elevation copy.
   */
  sampleTerrainHeight(wx: number, wz: number): number {
    if (!this.elevationData) return 0;
    const p = this.params;
    const halfSize = p.patchSize / 2;
    const u = (wx + halfSize) / p.patchSize;
    const v = (wz + halfSize) / p.patchSize;
    const w = this.elevationGridWidth;
    const h = this.elevationGridHeight;
    const col  = Math.max(0, Math.min(w - 1, Math.round(u * (w - 1))));
    const row  = Math.max(0, Math.min(h - 1, Math.round(v * (h - 1))));
    const elev = this.elevationData[(row * w + col) * 4] + p.elevationOffset;
    return (Math.max(elev, p.seaLevel) - p.seaLevel) * p.verticalScale;
  }

  /**
   * Baked elevation ([0, 1], before the elevation offset) at patch coordinate
   * (u, v) ∈ [0, 1]², nearest grid point.  Uses the CPU elevation copy.
   */
  elevationAtUV(u: number, v: number): number {
    if (!this.elevationData) return 0;
    const w = this.elevationGridWidth;
    const h = this.elevationGridHeight;
    const col = Math.max(0, Math.min(w - 1, Math.round(u * (w - 1))));
    const row = Math.max(0, Math.min(h - 1, Math.round(v * (h - 1))));
    return this.elevationData[(row * w + col) * 4];
  }

  /** Height of the displayed terrain (scene units) at patch coordinate (u, v). */
  heightAtUV(u: number, v: number): number {
    const p = this.params;
    return this.sampleTerrainHeight((u - 0.5) * p.patchSize, (v - 0.5) * p.patchSize);
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.disposeMeshes();
    this.disposePatch();
    this.baker.dispose();
    this.shared.dispose();
  }

  // ── private ──────────────────────────────────────────────────────────────────

  private onParamsChanged(change: TerrainChange): void {
    if (!this.patch) return;
    switch (change) {
      case 'elevation':
        this.recomputeElevation();
        break;
      case 'trees':
        this.recomputeTreeDensity();
        break;
      case 'bump':
        this.baker.bakeBump(this.patch, this.params);
        this.syncMaterials();
        break;
      case 'detail':
        if (this.params.detailNoiseEnabled) this.baker.bakeDetail(this.patch, this.params);
        this.syncMaterials();
        break;
      case 'display':
        this.syncMaterials();
        break;
    }
  }

  private computeGridSignature(): string {
    const p = this.params;
    return [
      p.patchSize, p.kmPerUnit, p.anchorLatDeg, p.anchorLonDeg,
      this.subdivisions, this.numPatches,
    ].join('|');
  }

  private applyBiomes(): void {
    if (!this.patch || !this.frame) return;
    const set = this.biomeSource?.(this.frame, 1 / this.params.planetRadiusUnits) ?? null;
    this.baker.setBiomes(this.patch, set);
  }

  private applyPaint(): void {
    if (!this.patch || !this.frame) return;
    const textures = this.paintSource?.() ?? null;
    if (!textures) {
      this.baker.setPaint(this.patch, null);
      return;
    }
    const p   = this.params;
    const res = (textures[0].image as { width: number }).width;
    this.baker.setPaint(this.patch, {
      textures,
      frame:     this.frame,
      sizeRadii: p.patchSize / p.planetRadiusUnits,
      stepUnits: p.patchSize / Math.max(res - 1, 1),
    });
  }

  private readElevationToCpu(): void {
    if (!this.patch) return;
    this.elevationData       = this.baker.readElevation(this.patch);
    this.elevationGridWidth  = this.patch.resolution.elevation;
    this.elevationGridHeight = this.patch.resolution.elevation;

    for (const fn of this.bakeListeners) fn();
  }

  private syncMaterials(): void {
    this.shared.sync(this.params);
    for (const m of this._materials) m.sync(this.params);
    this.cover?.sync(this.params);
  }

  private disposePatch(): void {
    if (this.patch) this.baker.disposePatch(this.patch);
    this.patch = null;
    this.elevationData = null;
  }

  private disposeMeshes(): void {
    for (const mesh of this._meshes) {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
    }
    for (const m of this._materials) m.dispose();
    this._meshes    = [];
    this._materials = [];
    if (this.cover) {
      this.scene.remove(this.cover.object);
      this.cover.dispose();
      this.cover = null;
    }
  }

  private rebuildMeshes(): void {
    this.disposeMeshes();
    if (!this.patch || !this.frame) return;

    const patchesPerSide = Math.round(Math.sqrt(this.numPatches));
    const size           = this.params.patchSize;
    const cellSize       = size / patchesPerSide;
    const half           = size / 2;
    this.shared.sync(this.params);

    for (let row = 0; row < patchesPerSide; row++) {
      for (let col = 0; col < patchesPerSide; col++) {
        const originX = -half + col * cellSize;
        const originZ = -half + row * cellSize;

        const material = new TerrainMaterial(
          this.params,
          this.patch,
          {
            unitToLocal:   1,                         // one scene unit = one terrain unit
            flatUp:        new THREE.Vector3(0, 1, 0),
            domainToWorld: this.domainToWorld,
          },
          this.shared,
          { wireframe: this.wireframe, roughness: this.roughness },
        );

        const mesh = new THREE.Mesh(
          this.buildPatchGeometry(originX, originZ, cellSize),
          material.material,
        );
        mesh.position.set(originX, 0, originZ);
        this.scene.add(mesh);
        this._meshes.push(mesh);
        this._materials.push(material);
      }
    }

    const p = this.params;
    this.cover = new TreeCover(
      tangentPatchCover(p.patchSize),
      1 / p.kmPerUnit,                              // one scene unit = one terrain unit
      this._materials[0].uniforms,
      this.shared,
      this.patch,
      p,
    );
    this.scene.add(this.cover.object);
  }

  /**
   * Geometry of one sub-patch.  Follows the terrain geometry contract:
   *   position — flat, on the sea-level plane, relative to the sub-patch origin
   *   normal   — direction on the planet of the point under the vertex
   *   uv       — coordinate in the whole patch, addressing the baked textures
   */
  private buildPatchGeometry(originX: number, originZ: number, cellSize: number): THREE.BufferGeometry {
    const n     = this.subdivisions;
    const size  = this.params.patchSize;
    const half  = size / 2;
    const toRadii = 1 / this.params.planetRadiusUnits;
    const frame = this.frame!;
    const dir   = new THREE.Vector3();

    const count     = (n + 1) * (n + 1);
    const positions = new Float32Array(count * 3);
    const normals   = new Float32Array(count * 3);
    const uvs       = new Float32Array(count * 2);

    let k = 0;
    for (let i = 0; i <= n; i++) {
      const x = cellSize * (i / n);
      for (let j = 0; j <= n; j++) {
        const z  = cellSize * (j / n);
        const wx = originX + x;
        const wz = originZ + z;

        positions[k * 3]     = x;
        positions[k * 3 + 1] = 0;
        positions[k * 3 + 2] = z;

        tangentPlaneDir(frame, wx * toRadii, wz * toRadii, dir);
        normals[k * 3]     = dir.x;
        normals[k * 3 + 1] = dir.y;
        normals[k * 3 + 2] = dir.z;

        uvs[k * 2]     = (wx + half) / size;
        uvs[k * 2 + 1] = (wz + half) / size;
        k++;
      }
    }

    const indices: number[] = [];
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const tl = i * (n + 1) + j;
        const tr = tl + 1;
        const bl = (i + 1) * (n + 1) + j;
        const br = bl + 1;
        indices.push(tl, tr, bl, tr, br, bl);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal',   new THREE.BufferAttribute(normals, 3));
    geo.setAttribute('uv',       new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }
}
