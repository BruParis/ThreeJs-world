/**
 * Biome boundaries of World-tab LOD patches, derived from the tectonic tiles.
 *
 * A tile's biome comes from its geological type (oceanic crust → ocean biome,
 * orogens → one biome per intensity).  For a
 * patch, the boundaries are the tile edges separating two biomes, taken from
 * the tiles overlapping the patch plus enough rings of neighbours to cover the
 * transition width and the boundary noise: every boundary that can influence
 * a texel of the patch is included, so neighbouring patches blend identically
 * and show no seam.
 */

import * as THREE from 'three';
import { QuadrantSpec } from '@core/quadtree';
import { CubeFace } from '@core/geometry/SphereProjection';
import {
  BIOME_ANCIENT_OROGEN,
  BIOME_BASIN,
  BIOME_EXTENDED_CRUST,
  BIOME_FOLD_AND_THRUST,
  BIOME_IGNEOUS_PROVINCE,
  BIOME_MAGMATIC,
  BIOME_OCEAN,
  BIOME_OROGEN_HIGH,
  BIOME_OROGEN_LOW,
  BIOME_OROGEN_MODERATE,
  BIOME_OROGEN_VERY_HIGH,
  BIOME_PLATFORM,
  BIOME_SHIELD,
  BIOME_STANDARD,
  type BiomeBoundaryEdge,
  type BiomeBoundarySet,
} from '@core/terrain/BiomeBoundaries';
import { BIOME_EDGE_NOISE_KM_RANGE, BIOME_TRANSITION_KM_RANGE } from '../../../shared/terrain/TerrainParams';
import { WORLD_RADIUS_KM } from '../../../shared/world/World';
import { TileQuadTree } from '../tectonics/TileQuadTree';
import { GeologicalIntensity, GeologicalType, Tile, TectonicSystem } from '../tectonics/data/Plate';
import { isSeaTile } from '../tectonics/simulation/GeologyUtils';

/** Upper bound on the neighbour rings added around a patch. */
const MAX_RINGS = 6;

/** Biome of each geological type (orogens: see OROGEN_BIOMES). */
export const GEOLOGY_BIOMES: Record<GeologicalType, number> = {
  [GeologicalType.UNKNOWN]:          BIOME_STANDARD,
  [GeologicalType.SHIELD]:           BIOME_SHIELD,
  [GeologicalType.PLATFORM]:         BIOME_PLATFORM,
  [GeologicalType.OROGEN]:           BIOME_OROGEN_LOW,
  [GeologicalType.ANCIENT_OROGEN]:   BIOME_ANCIENT_OROGEN,
  [GeologicalType.FOLD_AND_THRUST]:  BIOME_FOLD_AND_THRUST,
  [GeologicalType.BASIN]:            BIOME_BASIN,
  [GeologicalType.MAGMATIC]:         BIOME_MAGMATIC,
  [GeologicalType.EXTENDED_CRUST]:   BIOME_EXTENDED_CRUST,
  [GeologicalType.IGNEOUS_PROVINCE]: BIOME_IGNEOUS_PROVINCE,
  [GeologicalType.OCEANIC_CRUST]:    BIOME_OCEAN,
  [GeologicalType.ISLAND_ARC]:       BIOME_OCEAN,
};

/** Biome of an orogen tile, by the intensity assigned to it. */
export const OROGEN_BIOMES: Record<GeologicalIntensity, number> = {
  [GeologicalIntensity.NONE]:      BIOME_OROGEN_LOW,
  [GeologicalIntensity.VERY_LOW]:  BIOME_OROGEN_LOW,
  [GeologicalIntensity.LOW]:       BIOME_OROGEN_LOW,
  [GeologicalIntensity.MODERATE]:  BIOME_OROGEN_MODERATE,
  [GeologicalIntensity.HIGH]:      BIOME_OROGEN_HIGH,
  [GeologicalIntensity.VERY_HIGH]: BIOME_OROGEN_VERY_HIGH,
};

/**
 * Biome of a tile: its geological type. Ocean: submerged tiles, oceanic crust and island arcs,
 * except the VERY_HIGH island arc tiles, which are islands (see isSeaTile).
 */
export function tileBiome(tile: Tile): number {
  if (tile.submerged) return BIOME_OCEAN;
  if (tile.geologicalType === GeologicalType.OROGEN) return OROGEN_BIOMES[tile.geologicalIntensity];
  if (tile.geologicalType === GeologicalType.ISLAND_ARC && !isSeaTile(tile)) return BIOME_OROGEN_HIGH;
  return GEOLOGY_BIOMES[tile.geologicalType];
}

/**
 * Tiles overlapping a quadtree quadrant (may include a few just outside it).
 */
export function collectQuadrantTiles(tree: TileQuadTree, spec: QuadrantSpec): Tile[] {
  const tileLevel = tree.level;
  const gridSize  = 1 << tileLevel;

  const xMin = Math.max(0,            Math.floor((spec.u0 + 1) * gridSize / 2) - 1);
  const xMax = Math.min(gridSize - 1, Math.floor((spec.u1 + 1) * gridSize / 2));
  const yMin = Math.max(0,            Math.floor((spec.v0 + 1) * gridSize / 2) - 1);
  const yMax = Math.min(gridSize - 1, Math.floor((spec.v1 + 1) * gridSize / 2));

  const face = spec.face as CubeFace;
  const seen  = new Set<number>();
  const tiles: Tile[] = [];
  for (let x = xMin; x <= xMax; x++) {
    for (let y = yMin; y <= yMax; y++) {
      for (const tile of tree.queryCell({ face, level: tileLevel, x, y })) {
        if (!seen.has(tile.id)) {
          seen.add(tile.id);
          tiles.push(tile);
        }
      }
    }
  }
  return tiles;
}

/**
 * One side of a tile edge: the neighbour across it and the edge as an arc.
 * `centroidLeft`: the tile's centroid lies on the left of the arc a → b.
 */
interface TileSide {
  neighbour: number;
  a: THREE.Vector3;
  b: THREE.Vector3;
  centroidLeft: boolean;
}

export class TileBiomeBoundaries {
  /** Typical angular diameter of a tile, radians. */
  private readonly tileDiameter: number;

  /** Tiles by index, and the index of each tile. */
  private readonly tiles: Tile[] = [];
  private readonly tileIndex = new Map<Tile, number>();

  /** Sides of each tile in loop order, filled on first use (neighbour -1 when there is no tile across). */
  private readonly sides: (TileSide[] | undefined)[];

  /** Per tile: the forQuadrant call that last reached it, and its rank in that call. */
  private readonly visitedBy: Int32Array;
  private readonly rank: Int32Array;
  private call = 0;

  constructor(
    private readonly tree: TileQuadTree,
    private readonly system: TectonicSystem,
  ) {
    this.tileDiameter = estimateTileDiameter(system);
    for (const plate of system.plates) {
      for (const tile of plate.tiles) {
        this.tileIndex.set(tile, this.tiles.length);
        this.tiles.push(tile);
      }
    }
    this.sides = new Array(this.tiles.length);
    this.visitedBy = new Int32Array(this.tiles.length);
    this.rank = new Int32Array(this.tiles.length);
  }

  forQuadrant(spec: QuadrantSpec): BiomeBoundarySet {
    const tiles = collectQuadrantTiles(this.tree, spec);
    if (tiles.length === 0) return { defaultBiome: BIOME_STANDARD, edges: [] };

    // ── Grow by neighbour rings to cover the reach of the boundaries ─────────
    // The transition parameters vary over the planet (biome.glsl, biomeParams): use their maxima.
    const reach = (0.5 * BIOME_TRANSITION_KM_RANGE.max + BIOME_EDGE_NOISE_KM_RANGE.max) / WORLD_RADIUS_KM;
    const rings = Math.min(MAX_RINGS, 1 + Math.ceil(reach / Math.max(this.tileDiameter, 1e-6)));

    const call = ++this.call;
    const reached: number[] = [];
    for (const tile of tiles) this.visit(this.tileIndex.get(tile)!, call, reached);

    let start = 0;
    for (let r = 0; r < rings; r++) {
      const end = reached.length;
      for (let k = start; k < end; k++) {
        for (const side of this.tileSides(reached[k])) {
          if (side.neighbour >= 0) this.visit(side.neighbour, call, reached);
        }
      }
      start = end;
    }

    // ── Edges between tiles of different biomes ──────────────────────────────
    // An edge between two reached tiles is added from the one reached first.
    const edges: BiomeBoundaryEdge[] = [];
    for (const t of reached) {
      const biome = tileBiome(this.tiles[t]);
      for (const side of this.tileSides(t)) {
        const n = side.neighbour;
        if (n < 0) continue;
        if (this.visitedBy[n] === call && this.rank[n] < this.rank[t]) continue;
        const otherBiome = tileBiome(this.tiles[n]);
        if (otherBiome === biome) continue;
        edges.push({
          a: side.a,
          b: side.b,
          left:  side.centroidLeft ? biome : otherBiome,
          right: side.centroidLeft ? otherBiome : biome,
        });
      }
    }

    return { defaultBiome: tileBiome(tiles[0]), edges };
  }

  /** Adds tile `t` to `reached` unless this call already reached it. */
  private visit(t: number, call: number, reached: number[]): void {
    if (this.visitedBy[t] === call) return;
    this.visitedBy[t] = call;
    this.rank[t] = reached.length;
    reached.push(t);
  }

  private tileSides(t: number): TileSide[] {
    const cached = this.sides[t];
    if (cached) return cached;
    const tile = this.tiles[t];
    const map = this.system.edge2TileMap;
    const sides: TileSide[] = [];
    for (const he of tile.loop()) {
      const other = map.get(he.twin);
      const a = he.vertex.position;
      const b = he.twin.vertex.position;
      sides.push({
        neighbour: other ? this.tileIndex.get(other) ?? -1 : -1,
        a: a.clone().normalize(),
        b: b.clone().normalize(),
        centroidLeft: new THREE.Vector3().crossVectors(a, b).dot(tile.centroid) > 0,
      });
    }
    this.sides[t] = sides;
    return sides;
  }
}

function estimateTileDiameter(system: TectonicSystem): number {
  for (const plate of system.plates) {
    for (const tile of plate.tiles) {
      let max = 0;
      const c = tile.centroid;
      const v = new THREE.Vector3();
      for (const he of tile.loop()) max = Math.max(max, c.angleTo(v.copy(he.vertex.position).normalize()));
      return 2 * max;
    }
  }
  return 0;
}
