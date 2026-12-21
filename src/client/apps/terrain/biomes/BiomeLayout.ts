/**
 * Biome layout of the Terrain-tab patch — a fan of rays from a centre point.
 *
 * The rays cut the plane into sectors; each sector is assigned a biome (the
 * geology id used by the terrain) and a climate.  A ray between two sectors of
 * different biomes is a biome boundary.  The default layout is a centre at the
 * patch centre, no ray, the standard biome and the default climate.
 *
 * Coordinates are those of the Terrain-tab scene: x east, z south, in terrain
 * units, origin at the patch centre.  Ray angles are measured in that plane,
 * angle = atan2(z, x), kept sorted in (-π, π].
 *
 * Sector i starts at ray i and runs (increasing angle) to the next ray.  With
 * fewer than two rays there is a single sector.
 *
 * Changes are notified as 'preview' while an edit is in progress (dragging)
 * and as 'commit' once it is final; listeners can defer costly work to commits.
 * Climates do not change the terrain and are not notified.
 *
 * One sector can be selected; adding or removing a ray, or clearing the
 * layout, deselects it.  Selection changes have their own listeners.
 */

import * as THREE from 'three';
import {
  BIOME_STANDARD,
  pushBoundaryEdge,
  type BiomeBoundaryEdge,
  type BiomeBoundarySet,
} from '@core/terrain/BiomeBoundaries';
import { tangentPlaneDir, type TangentFrame } from '@core/terrain/PatchDomain';
import { DEFAULT_CLIMATE, type ClimateCode } from '../../../shared/biome/Climate';

/** Minimum angle between two rays (radians). */
const MIN_RAY_SEPARATION = THREE.MathUtils.degToRad(2);

export type BiomeLayoutChange = 'preview' | 'commit';

export class BiomeLayout {
  private _center: THREE.Vector2 | null = new THREE.Vector2(0, 0);
  private _rays: number[] = [];
  private _sectorBiomes: number[] = [BIOME_STANDARD];
  private _sectorClimates: ClimateCode[] = [DEFAULT_CLIMATE];
  private _selectedSector: number | null = null;

  private readonly listeners = new Set<(change: BiomeLayoutChange) => void>();
  private readonly selectionListeners = new Set<() => void>();

  get center(): THREE.Vector2 | null { return this._center; }
  get rays(): readonly number[] { return this._rays; }
  get sectorBiomes(): readonly number[] { return this._sectorBiomes; }
  get sectorClimates(): readonly ClimateCode[] { return this._sectorClimates; }
  get sectorCount(): number { return this._sectorBiomes.length; }
  get selectedSector(): number | null { return this._selectedSector; }

  // ── Queries ─────────────────────────────────────────────────────────────────

  /** Angle of the point (x, z) seen from the centre. */
  angleTo(x: number, z: number): number {
    const c = this._center;
    return c ? Math.atan2(z - c.y, x - c.x) : 0;
  }

  /** Index of the sector containing the given angle. */
  sectorAt(angle: number): number {
    const n = this._rays.length;
    if (n < 2) return 0;
    for (let i = n - 1; i >= 0; i--) {
      if (this._rays[i] <= angle) return i;
    }
    return n - 1; // before the first ray: the last sector, which wraps around
  }

  /** Angular extent [start, end] of a sector (end > start, may exceed π). */
  sectorRange(i: number): [number, number] {
    const n = this._rays.length;
    if (n < 2) {
      const start = n === 1 ? this._rays[0] : -Math.PI;
      return [start, start + 2 * Math.PI];
    }
    const start = this._rays[i];
    let end = this._rays[(i + 1) % n];
    if (end <= start) end += 2 * Math.PI;
    return [start, end];
  }

  /**
   * Position (x, z) of the marker of sector i: on its bisector, at `radius`
   * from the centre.  Null without a centre.
   */
  sectorMarker(i: number, radius: number): THREE.Vector2 | null {
    const c = this._center;
    if (!c) return null;
    const [a0, a1] = this.sectorRange(i);
    const mid = 0.5 * (a0 + a1);
    return new THREE.Vector2(c.x + radius * Math.cos(mid), c.y + radius * Math.sin(mid));
  }

  /** True when ray i separates two sectors of different biomes. */
  isBoundary(i: number): boolean {
    const n = this._rays.length;
    if (n < 2) return false;
    return this._sectorBiomes[(i - 1 + n) % n] !== this._sectorBiomes[i];
  }

  // ── Edits ───────────────────────────────────────────────────────────────────

  setCenter(x: number, z: number, change: BiomeLayoutChange = 'commit'): void {
    if (this._center) this._center.set(x, z);
    else this._center = new THREE.Vector2(x, z);
    this.changed(change);
  }

  /** Adds a ray; the sector it splits keeps its biome on both sides.  Returns its index or -1. */
  addRay(angle: number): number {
    if (!this._center) return -1;
    angle = wrapAngle(angle);
    if (this._rays.some((r) => Math.abs(wrapAngle(r - angle)) < MIN_RAY_SEPARATION)) return -1;

    const n = this._rays.length;
    const sector = this.sectorAt(angle);
    const biome = this._sectorBiomes[sector];
    const climate = this._sectorClimates[sector];
    let k = 0;
    while (k < n && this._rays[k] < angle) k++;
    this._rays.splice(k, 0, angle);
    if (n >= 1) {
      this._sectorBiomes.splice(k, 0, biome);
      this._sectorClimates.splice(k, 0, climate);
    }
    this.select(null);
    this.changed('commit');
    return k;
  }

  /**
   * Pivots ray i around the centre towards `angle`, without crossing its
   * neighbours (the sectors keep their biomes, climates and selection).  Returns the new index of the
   * ray (it changes when the ray crosses the ±π direction).
   */
  setRayAngle(i: number, angle: number, change: BiomeLayoutChange = 'commit'): number {
    const n = this._rays.length;
    if (i < 0 || i >= n) return i;

    let target = wrapAngle(angle);
    if (n >= 2) {
      const prev = this._rays[(i - 1 + n) % n];
      const next = this._rays[(i + 1) % n];
      const span = n === 2 ? 2 * Math.PI : positiveAngle(next - prev);
      const d = THREE.MathUtils.clamp(positiveAngle(target - prev), MIN_RAY_SEPARATION, span - MIN_RAY_SEPARATION);
      target = wrapAngle(prev + d);
    }

    // Re-sort (a cyclic rotation at most), carrying each sector with its starting ray.
    const pairs = this._rays.map((r, k) => ({
      r: k === i ? target : r,
      b: this._sectorBiomes[k] ?? this._sectorBiomes[0],
      c: this._sectorClimates[k] ?? this._sectorClimates[0],
      moved: k === i,
      selected: k === this._selectedSector,
    }));
    pairs.sort((p, q) => p.r - q.r);
    this._rays = pairs.map((p) => p.r);
    if (n >= 2) {
      this._sectorBiomes = pairs.map((p) => p.b);
      this._sectorClimates = pairs.map((p) => p.c);
      const selected = pairs.findIndex((p) => p.selected);
      if (selected >= 0) this._selectedSector = selected;
    }
    this.changed(change);
    return pairs.findIndex((p) => p.moved);
  }

  /** Removes ray i; the sector it started merges into the previous one. */
  removeRay(i: number): void {
    const n = this._rays.length;
    if (i < 0 || i >= n) return;
    this._rays.splice(i, 1);
    if (n >= 2) {
      this._sectorBiomes.splice(i, 1);
      this._sectorClimates.splice(i, 1);
    }
    this.select(null);
    this.changed('commit');
  }

  setSectorBiome(i: number, biome: number): void {
    if (i < 0 || i >= this._sectorBiomes.length || this._sectorBiomes[i] === biome) return;
    this._sectorBiomes[i] = biome;
    this.changed('commit');
  }

  setSectorClimate(i: number, climate: ClimateCode): void {
    if (i < 0 || i >= this._sectorClimates.length) return;
    this._sectorClimates[i] = climate;
  }

  /** Selects sector i (null: no selection). */
  select(i: number | null): void {
    const next = i !== null && i >= 0 && i < this._sectorBiomes.length ? i : null;
    if (next === this._selectedSector) return;
    this._selectedSector = next;
    for (const l of this.selectionListeners) l();
  }

  /** Back to the default layout: centre at the patch centre, no ray, standard biome, default climate. */
  clear(): void {
    this._center = new THREE.Vector2(0, 0);
    this._rays = [];
    this._sectorBiomes = [BIOME_STANDARD];
    this._sectorClimates = [DEFAULT_CLIMATE];
    this.select(null);
    this.changed('commit');
  }

  /** Signals the end of a series of 'preview' edits. */
  commit(): void {
    this.changed('commit');
  }

  // ── Conversion ──────────────────────────────────────────────────────────────

  /**
   * Biome boundaries on the planet.  The tangent plane is a gnomonic
   * projection, so each ray is exactly a great-circle arc.
   *
   * @param frame   tangent frame of the patch
   * @param toRadii planet radii per terrain unit
   * @param reach   length of the rays, terrain units (beyond the patch)
   */
  toBoundarySet(frame: TangentFrame, toRadii: number, reach: number): BiomeBoundarySet {
    const edges: BiomeBoundaryEdge[] = [];
    const c = this._center;
    const n = this._rays.length;
    if (!c) return { defaultBiome: this._sectorBiomes[0], edges };

    const a = tangentPlaneDir(frame, c.x * toRadii, c.y * toRadii, new THREE.Vector3());
    const b = new THREE.Vector3();
    const sample = new THREE.Vector3();

    for (let i = 0; i < n; i++) {
      if (!this.isBoundary(i)) continue;
      const angle = this._rays[i];
      tangentPlaneDir(
        frame,
        (c.x + reach * Math.cos(angle)) * toRadii,
        (c.y + reach * Math.sin(angle)) * toRadii,
        b,
      );
      // A point just past the ray, inside sector i.
      const sa = angle + 1e-3;
      tangentPlaneDir(
        frame,
        (c.x + 0.5 * reach * Math.cos(sa)) * toRadii,
        (c.y + 0.5 * reach * Math.sin(sa)) * toRadii,
        sample,
      );
      const after  = this._sectorBiomes[i];
      const before = this._sectorBiomes[(i - 1 + n) % n];
      pushBoundaryEdge(edges, a, b, sample, after, before);
    }

    return { defaultBiome: this._sectorBiomes[0], edges };
  }

  // ── Change notification ─────────────────────────────────────────────────────

  onChange(listener: (change: BiomeLayoutChange) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  onSelectionChange(listener: () => void): () => void {
    this.selectionListeners.add(listener);
    return () => { this.selectionListeners.delete(listener); };
  }

  private changed(change: BiomeLayoutChange): void {
    for (const l of this.listeners) l(change);
  }
}

/** Wraps an angle to (-π, π]. */
function wrapAngle(a: number): number {
  const r = positiveAngle(a + Math.PI) - Math.PI;
  return r === -Math.PI ? Math.PI : r;
}

/** Wraps an angle to [0, 2π). */
function positiveAngle(a: number): number {
  const r = a % (2 * Math.PI);
  return r < 0 ? r + 2 * Math.PI : r;
}
