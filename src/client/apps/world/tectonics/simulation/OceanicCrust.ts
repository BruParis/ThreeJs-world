import { Tile, PlateCategory, BoundaryType, GeologicalType, TectonicSystem } from '../data/Plate';
import { MinHeap } from '../../../../shared/utils/MinHeap';
import { getNeighborTilesInPlate } from './GeologyUtils';

// ============================================================================
// Oceanic Plate Tiles
// ============================================================================

/**
 * Assigns OCEANIC_CRUST to all tiles on oceanic plates.
 */
function assignAllOceanicPlateTiles(tectonicSystem: TectonicSystem): number {
  let count = 0;

  for (const plate of tectonicSystem.plates) {
    if (plate.category !== PlateCategory.OCEANIC) {
      continue;
    }

    for (const tile of plate.tiles) {
      if (tile.geologicalType === GeologicalType.UNKNOWN) {
        tile.geologicalType = GeologicalType.OCEANIC_CRUST;
        count++;
      }
    }
  }

  return count;
}

// ============================================================================
// Ocean Spreading from Divergent Boundaries
// ============================================================================

interface SpreadingFront {
  tile: Tile;
  distance: number;  // Distance from the ridge (unit sphere)
  rate: number;      // Spreading rate of the ridge the front comes from
}

/**
 * Collects the ridge tiles: tiles on both sides of every divergent boundary edge,
 * on non-oceanic plates. The spreading rate of a tile is the largest relative motion
 * of the divergent edges it touches.
 */
function collectRidgeTiles(tectonicSystem: TectonicSystem): Map<Tile, number> {
  const ridgeRates = new Map<Tile, number>();

  for (const boundary of tectonicSystem.boundaries) {
    for (const bEdge of boundary.boundaryEdges) {
      if (bEdge.refinedType !== BoundaryType.DIVERGENT) {
        continue;
      }

      const tileA = tectonicSystem.edge2TileMap.get(bEdge.halfedge);
      const tileB = tectonicSystem.edge2TileMap.get(bEdge.halfedge.twin);
      if (!tileA || !tileB) {
        continue;
      }

      const rate = tileA.motionVec.clone().sub(tileB.motionVec).length();
      for (const tile of [tileA, tileB]) {
        if (tile.plate.category === PlateCategory.OCEANIC) {
          continue;
        }
        ridgeRates.set(tile, Math.max(ridgeRates.get(tile) ?? 0, rate));
      }
    }
  }

  return ridgeRates;
}

/**
 * Spreads oceanic crust from all ridges at once, inside each plate, until the
 * oceanic area reaches oceanAreaFraction of the planet.
 * A tile is reached at time = distance from its ridge / spreading rate of that ridge;
 * tiles are assigned by increasing time. Only UNKNOWN tiles are assigned.
 */
function spreadOceanFromRidges(tectonicSystem: TectonicSystem, oceanAreaFraction: number): number {
  let totalArea = 0;
  let oceanArea = 0;
  for (const plate of tectonicSystem.plates) {
    for (const tile of plate.tiles) {
      totalArea += tile.area;
      if (tile.geologicalType === GeologicalType.OCEANIC_CRUST) {
        oceanArea += tile.area;
      }
    }
  }
  const targetArea = oceanAreaFraction * totalArea;

  const heap = new MinHeap<SpreadingFront>();
  for (const [tile, rate] of collectRidgeTiles(tectonicSystem)) {
    if (rate > 0) {
      heap.push(0, { tile, distance: 0, rate });
    }
  }

  const reached = new Set<Tile>();
  let count = 0;

  while (heap.size > 0 && oceanArea < targetArea) {
    const { tile, distance, rate } = heap.pop()!.item;
    if (reached.has(tile) || tile.geologicalType !== GeologicalType.UNKNOWN) {
      continue;
    }

    reached.add(tile);
    tile.geologicalType = GeologicalType.OCEANIC_CRUST;
    oceanArea += tile.area;
    count++;

    for (const neighbor of getNeighborTilesInPlate(tile, tectonicSystem)) {
      if (reached.has(neighbor) || neighbor.geologicalType !== GeologicalType.UNKNOWN) {
        continue;
      }
      const neighborDistance = distance + tile.centroid.distanceTo(neighbor.centroid);
      heap.push(neighborDistance / rate, { tile: neighbor, distance: neighborDistance, rate });
    }
  }

  console.log(`Oceanic area: ${(oceanArea / totalArea * 100).toFixed(1)}% (target ${(oceanAreaFraction * 100).toFixed(1)}%)`);
  return count;
}

// ============================================================================
// Main Entry Point
// ============================================================================

/**
 * Assigns oceanic crust type:
 * 1. To all tiles on oceanic plates
 * 2. Spreading from every divergent boundary into non-oceanic plates, until the
 *    oceanic area reaches oceanAreaFraction of the planet
 */
export function assignOceanicCrustType(tectonicSystem: TectonicSystem, oceanAreaFraction: number): void {
  const oceanicPlateCount = assignAllOceanicPlateTiles(tectonicSystem);
  console.log(`Assigned OCEANIC_CRUST to ${oceanicPlateCount} tiles on oceanic plates`);

  const spreadCount = spreadOceanFromRidges(tectonicSystem, oceanAreaFraction);
  console.log(`Spread OCEANIC_CRUST to ${spreadCount} tiles from divergent boundaries`);
}
