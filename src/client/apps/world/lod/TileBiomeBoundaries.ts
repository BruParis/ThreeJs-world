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
  BIOME_OCEANIC_PLATEAU,
  BIOME_OCEANIC_RIDGE,
  BIOME_OROGEN_HIGH,
  BIOME_OROGEN_LOW,
  BIOME_OROGEN_MODERATE,
  BIOME_OROGEN_VERY_HIGH,
  BIOME_PLATFORM,
  BIOME_SHIELD,
  BIOME_STANDARD,
  pushBoundaryEdge,
  type BiomeBoundaryEdge,
  type BiomeBoundarySet,
} from '@core/terrain/BiomeBoundaries';
import { BIOME_EDGE_NOISE_KM_RANGE, BIOME_TRANSITION_KM_RANGE } from '../../../shared/terrain/TerrainParams';
import { WORLD_RADIUS_KM } from '../../../shared/world/World';
import { TileQuadTree } from '../tectonics/TileQuadTree';
import { GeologicalIntensity, GeologicalType, Tile, TectonicSystem } from '../tectonics/data/Plate';
import type { Halfedge } from '@core/halfedge/Halfedge';

/** Upper bound on the neighbour rings added around a patch. */
const MAX_RINGS = 6;

/** Biome of each geological type (orogens: see OROGEN_BIOMES). */
const GEOLOGY_BIOMES: Record<GeologicalType, number> = {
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
  [GeologicalType.OCEANIC_RIDGE]:    BIOME_OCEANIC_RIDGE,
  [GeologicalType.OCEANIC_PLATEAU]:  BIOME_OCEANIC_PLATEAU,
};

/** Biome of an orogen tile, by the intensity assigned to it. */
const OROGEN_BIOMES: Record<GeologicalIntensity, number> = {
  [GeologicalIntensity.NONE]:      BIOME_OROGEN_LOW,
  [GeologicalIntensity.VERY_LOW]:  BIOME_OROGEN_LOW,
  [GeologicalIntensity.LOW]:       BIOME_OROGEN_LOW,
  [GeologicalIntensity.MODERATE]:  BIOME_OROGEN_MODERATE,
  [GeologicalIntensity.HIGH]:      BIOME_OROGEN_HIGH,
  [GeologicalIntensity.VERY_HIGH]: BIOME_OROGEN_VERY_HIGH,
};

/** Biome of a tile: its geological type (only oceanic crust is ocean). */
export function tileBiome(tile: Tile): number {
  if (tile.geologicalType === GeologicalType.OROGEN) return OROGEN_BIOMES[tile.geologicalIntensity];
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

export class TileBiomeBoundaries {
  /** Typical angular diameter of a tile, radians. */
  private readonly tileDiameter: number;

  constructor(
    private readonly tree: TileQuadTree,
    private readonly system: TectonicSystem,
  ) {
    this.tileDiameter = estimateTileDiameter(system);
  }

  forQuadrant(spec: QuadrantSpec): BiomeBoundarySet {
    const tiles = collectQuadrantTiles(this.tree, spec);
    if (tiles.length === 0) return { defaultBiome: BIOME_STANDARD, edges: [] };

    // ── Grow by neighbour rings to cover the reach of the boundaries ─────────
    // The transition parameters vary over the planet (biome.glsl, biomeParams): use their maxima.
    const reach = (0.5 * BIOME_TRANSITION_KM_RANGE.max + BIOME_EDGE_NOISE_KM_RANGE.max) / WORLD_RADIUS_KM;
    const rings = Math.min(MAX_RINGS, 1 + Math.ceil(reach / Math.max(this.tileDiameter, 1e-6)));

    const map = this.system.edge2TileMap;
    const set = new Set<Tile>(tiles);
    let frontier = tiles;
    for (let r = 0; r < rings; r++) {
      const next: Tile[] = [];
      for (const tile of frontier) {
        for (const he of tile.loop()) {
          const other = map.get(he.twin);
          if (other && !set.has(other)) {
            set.add(other);
            next.push(other);
          }
        }
      }
      frontier = next;
    }

    // ── Edges between tiles of different biomes ──────────────────────────────
    const edges: BiomeBoundaryEdge[] = [];
    const done = new Set<Halfedge>();
    for (const tile of set) {
      const biome = tileBiome(tile);
      for (const he of tile.loop()) {
        const other = map.get(he.twin);
        if (!other || done.has(he.twin)) continue;
        const otherBiome = tileBiome(other);
        if (otherBiome === biome) continue;
        done.add(he);
        pushBoundaryEdge(edges, he.vertex.position, he.twin.vertex.position, tile.centroid, biome, otherBiome);
      }
    }

    return { defaultBiome: tileBiome(tiles[0]), edges };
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
