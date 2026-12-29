import { Halfedge } from '@core/halfedge/Halfedge';
import { Tile, BoundaryType, GeologicalType, TectonicSystem } from '../data/Plate';
import { MinHeap } from '../../../../shared/utils/MinHeap';
import { WORLD_RADIUS_KM } from '../../../../shared/world/World';
import { PerlinNoise3D } from '@core/noise/PerlinNoise';
import { hasOceanicCrust, isSeaTile } from './GeologyUtils';

// ============================================================================
// Shared helpers
// ============================================================================

interface Front {
  tile: Tile;
  distance: number;  // Unit sphere
}

function* neighborTiles(tile: Tile, tectonicSystem: TectonicSystem): IterableIterator<[Halfedge, Tile]> {
  for (const he of tile.loop()) {
    const neighbor = tectonicSystem.edge2TileMap.get(he.twin);
    if (neighbor) {
      yield [he, neighbor];
    }
  }
}

function makeNoise(wavelengthKm: number): (tile: Tile) => number {
  const noise = new PerlinNoise3D(Math.floor(Math.random() * 100000));
  const scale = WORLD_RADIUS_KM / wavelengthKm;
  return (tile: Tile) => {
    const p = tile.centroid;
    return noise.noise(p.x * scale, p.y * scale, p.z * scale);
  };
}

function totalPlanetArea(tectonicSystem: TectonicSystem): number {
  let area = 0;
  for (const plate of tectonicSystem.plates) {
    for (const tile of plate.tiles) {
      area += tile.area;
    }
  }
  return area;
}

// ============================================================================
// Extended crust (passive margins)
// ============================================================================

/** Range of the width of the extended crust band along passive margins (km) */
const EXTENDED_CRUST_WIDTH_KM: [number, number] = [50, 1000];
/** Wavelength of the noise varying the extended crust width (km) */
const EXTENDED_CRUST_NOISE_WAVELENGTH_KM = 3000;

/**
 * Halfedges of the convergent plate boundary edges (both directions).
 */
function convergentHalfedges(tectonicSystem: TectonicSystem): Set<Halfedge> {
  const set = new Set<Halfedge>();
  for (const boundary of tectonicSystem.boundaries) {
    for (const bEdge of boundary.boundaryEdges) {
      if (bEdge.refinedType === BoundaryType.CONVERGENT) {
        set.add(bEdge.halfedge);
        set.add(bEdge.halfedge.twin);
      }
    }
  }
  return set;
}

/**
 * Assigns EXTENDED_CRUST along the passive margins: UNKNOWN tiles within a noisy width
 * (EXTENDED_CRUST_WIDTH_KM) of a contact between continental and oceanic crust that is not a
 * convergent plate boundary edge. Grows across plate boundaries, through UNKNOWN tiles only.
 */
export function assignExtendedCrust(tectonicSystem: TectonicSystem): void {
  const convergent = convergentHalfedges(tectonicSystem);
  const widthNoise = makeNoise(EXTENDED_CRUST_NOISE_WAVELENGTH_KM);
  const [minKm, maxKm] = EXTENDED_CRUST_WIDTH_KM;
  const maxDistance = (tile: Tile): number => {
    const t = Math.min(Math.max(0.5 + widthNoise(tile), 0), 1);
    return (minKm + (maxKm - minKm) * t) / WORLD_RADIUS_KM;
  };

  const heap = new MinHeap<Front>();
  for (const plate of tectonicSystem.plates) {
    for (const tile of plate.tiles) {
      if (tile.geologicalType !== GeologicalType.UNKNOWN) {
        continue;
      }
      for (const [he, neighbor] of neighborTiles(tile, tectonicSystem)) {
        if (hasOceanicCrust(neighbor) && !convergent.has(he)) {
          heap.push(0, { tile, distance: 0 });
          break;
        }
      }
    }
  }

  let count = 0;
  while (heap.size > 0) {
    const { tile, distance } = heap.pop()!.item;
    if (tile.geologicalType !== GeologicalType.UNKNOWN) {
      continue;
    }
    tile.geologicalType = GeologicalType.EXTENDED_CRUST;
    count++;

    for (const [, neighbor] of neighborTiles(tile, tectonicSystem)) {
      if (neighbor.geologicalType !== GeologicalType.UNKNOWN) {
        continue;
      }
      const neighborDistance = distance + tile.centroid.distanceTo(neighbor.centroid);
      if (neighborDistance <= maxDistance(neighbor)) {
        heap.push(neighborDistance, { tile: neighbor, distance: neighborDistance });
      }
    }
  }

  console.log(`Assigned EXTENDED_CRUST to ${count} tiles along passive margins`);
}

// ============================================================================
// Shelf seas (second flooding)
// ============================================================================

/**
 * Flooding height of a land tile per geological type: base height and noise amplitude.
 * Types not listed are never flooded.
 */
const SHELF_HEIGHT: Partial<Record<GeologicalType, { base: number; roughness: number }>> = {
  [GeologicalType.EXTENDED_CRUST]:   { base: 0.0,  roughness: 1.0 },
  [GeologicalType.BASIN]:            { base: 0.05, roughness: 0.8 },
  [GeologicalType.PLATFORM]:         { base: 0.1,  roughness: 1.0 },
  [GeologicalType.UNKNOWN]:          { base: 0.2,  roughness: 1.0 },
  [GeologicalType.IGNEOUS_PROVINCE]: { base: 0.25, roughness: 1.0 },
  [GeologicalType.ANCIENT_OROGEN]:   { base: 0.35, roughness: 1.2 },
  [GeologicalType.SHIELD]:           { base: 0.3,  roughness: 1.6 },
  [GeologicalType.FOLD_AND_THRUST]:  { base: 0.6,  roughness: 1.2 },
};
/** Wavelength of the largest octave of the local height noise (km) */
const SHELF_LOCAL_NOISE_WAVELENGTH_KM = 1500;
/** Octaves of the local height noise */
const SHELF_LOCAL_NOISE_OCTAVES = 5;
/** Wavelength and amplitude of the regional height offset, shared by all types (km) */
const SHELF_REGIONAL_NOISE_WAVELENGTH_KM = 4000;
const SHELF_REGIONAL_NOISE_AMPLITUDE = 0.3;

/**
 * Floods land tiles from the sea (sets Tile.submerged), across plate boundaries, until the sea
 * (isSeaTile) covers seaAreaFraction of the planet.
 * Each floodable tile gets a height = SHELF_HEIGHT base + roughness x local fBm noise
 * + regional noise. The water level rises from the sea: a tile is flooded at level
 * max(its height, level of the flooded neighbour it is reached from), by increasing level.
 * Island tiles (VERY_HIGH island arcs) are not flooded.
 */
export function floodShelfSeas(tectonicSystem: TectonicSystem, seaAreaFraction: number): void {
  const totalArea = totalPlanetArea(tectonicSystem);
  let seaArea = 0;

  const local = new PerlinNoise3D(Math.floor(Math.random() * 100000));
  const localScale = WORLD_RADIUS_KM / SHELF_LOCAL_NOISE_WAVELENGTH_KM;
  const regional = makeNoise(SHELF_REGIONAL_NOISE_WAVELENGTH_KM);
  const height = (tile: Tile): number | null => {
    const params = SHELF_HEIGHT[tile.geologicalType];
    if (params === undefined) {
      return null;
    }
    const p = tile.centroid;
    const n = local.fbm(p.x * localScale, p.y * localScale, p.z * localScale, SHELF_LOCAL_NOISE_OCTAVES);
    return params.base + params.roughness * n + SHELF_REGIONAL_NOISE_AMPLITUDE * regional(tile);
  };

  const heap = new MinHeap<Tile>();
  const pushNeighbors = (tile: Tile, level: number): void => {
    for (const [, neighbor] of neighborTiles(tile, tectonicSystem)) {
      if (isSeaTile(neighbor) || hasOceanicCrust(neighbor)) {
        continue;
      }
      const h = height(neighbor);
      if (h !== null) {
        heap.push(Math.max(level, h), neighbor);
      }
    }
  };

  for (const plate of tectonicSystem.plates) {
    for (const tile of plate.tiles) {
      if (isSeaTile(tile)) {
        seaArea += tile.area;
        pushNeighbors(tile, -Infinity);
      }
    }
  }

  const targetArea = seaAreaFraction * totalArea;
  let count = 0;
  while (heap.size > 0 && seaArea < targetArea) {
    const { key: level, item: tile } = heap.pop()!;
    if (tile.submerged) {
      continue;
    }
    tile.submerged = true;
    seaArea += tile.area;
    count++;
    pushNeighbors(tile, level);
  }

  console.log(`Sea area: ${(seaArea / totalArea * 100).toFixed(1)}% (target ${(seaAreaFraction * 100).toFixed(1)}%), ${count} tiles submerged`);
}
