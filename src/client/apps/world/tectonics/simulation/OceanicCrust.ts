import { Tile, PlateCategory, BoundaryEdge, BoundaryType, GeologicalType, TectonicSystem } from '../data/Plate';
import { MinHeap } from '../../../../shared/utils/MinHeap';
import { WORLD_RADIUS_KM } from '../../../../shared/world/World';
import { PerlinNoise3D } from '@core/noise/PerlinNoise';
import { getNeighborTilesInPlate, hasOceanicCrust, isSeaTile } from './GeologyUtils';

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
 * A section of a plate boundary: consecutive edges with the same refined type.
 */
interface BoundarySection {
  edges: BoundaryEdge[];
  type: BoundaryType;
  endVertexIds: number[];  // Vertices used by a single edge of the section
}

function collectBoundarySections(tectonicSystem: TectonicSystem): BoundarySection[] {
  const sections: BoundarySection[] = [];

  for (const boundary of tectonicSystem.boundaries) {
    let current: BoundaryEdge[] = [];
    for (const bEdge of boundary.iterateEdges()) {
      if (current.length > 0 && current[0].refinedType !== bEdge.refinedType) {
        sections.push(makeSection(current));
        current = [];
      }
      current.push(bEdge);
    }
    if (current.length > 0) {
      sections.push(makeSection(current));
    }
  }

  return sections;
}

function makeSection(edges: BoundaryEdge[]): BoundarySection {
  const vertexUse = new Map<number, number>();
  for (const bEdge of edges) {
    for (const id of [bEdge.halfedge.vertex.id, bEdge.halfedge.twin.vertex.id]) {
      vertexUse.set(id, (vertexUse.get(id) ?? 0) + 1);
    }
  }
  const endVertexIds = Array.from(vertexUse).filter(([, use]) => use === 1).map(([id]) => id);
  return { edges, type: edges[0].refinedType, endVertexIds };
}

function sectionVertexIds(section: BoundarySection): number[] {
  return section.edges.flatMap(bEdge => [bEdge.halfedge.vertex.id, bEdge.halfedge.twin.vertex.id]);
}

/**
 * Groups boundary sections into ridge systems.
 * A ridge system is a connected set (through shared vertices) of divergent sections and of
 * transform sections whose two ends both meet a divergent section.
 * A ridge system is oceanic when one of its vertices is a vertex of a tile on an oceanic plate.
 * Returns the edges of the oceanic ridge systems; when there is none, the edges of all ridge systems.
 */
function collectOceanicRidgeEdges(tectonicSystem: TectonicSystem): BoundaryEdge[] {
  const sections = collectBoundarySections(tectonicSystem);

  const divergentVertexIds = new Set<number>();
  for (const section of sections) {
    if (section.type === BoundaryType.DIVERGENT) {
      sectionVertexIds(section).forEach(id => divergentVertexIds.add(id));
    }
  }

  const isTransformLink = (section: BoundarySection): boolean =>
    section.type === BoundaryType.TRANSFORM &&
    section.endVertexIds.length === 2 &&
    section.endVertexIds.every(id => divergentVertexIds.has(id));

  const ridgeSections = sections.filter(s => s.type === BoundaryType.DIVERGENT || isTransformLink(s));

  // Union-find over ridge sections sharing a vertex
  const parent = ridgeSections.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const vertexToSection = new Map<number, number>();
  ridgeSections.forEach((section, i) => {
    for (const id of sectionVertexIds(section)) {
      const other = vertexToSection.get(id);
      if (other === undefined) {
        vertexToSection.set(id, i);
      } else {
        parent[find(i)] = find(other);
      }
    }
  });

  const oceanicPlateVertexIds = new Set<number>();
  for (const plate of tectonicSystem.plates) {
    if (plate.category !== PlateCategory.OCEANIC) {
      continue;
    }
    for (const tile of plate.tiles) {
      for (const he of tile.loop()) {
        oceanicPlateVertexIds.add(he.vertex.id);
      }
    }
  }

  const oceanicSystems = new Set<number>();
  ridgeSections.forEach((section, i) => {
    if (sectionVertexIds(section).some(id => oceanicPlateVertexIds.has(id))) {
      oceanicSystems.add(find(i));
    }
  });

  const systemCount = new Set(ridgeSections.map((_, i) => find(i))).size;
  console.log(`Ridge systems: ${systemCount}, oceanic: ${oceanicSystems.size}`);

  if (oceanicSystems.size === 0) {
    console.log('No ridge system borders an oceanic plate: all ridge systems spread ocean');
    return ridgeSections.flatMap(section => section.edges);
  }

  return ridgeSections
    .filter((_, i) => oceanicSystems.has(find(i)))
    .flatMap(section => section.edges);
}

/**
 * Collects the edges of the boundaries between plates of different continental super-plates.
 */
function collectContinentSplitEdges(tectonicSystem: TectonicSystem): BoundaryEdge[] {
  const edges: BoundaryEdge[] = [];
  for (const boundary of tectonicSystem.boundaries) {
    const groupA = boundary.plateA.continentGroup;
    const groupB = boundary.plateB.continentGroup;
    if (groupA >= 0 && groupB >= 0 && groupA !== groupB) {
      edges.push(...boundary.boundaryEdges);
    }
  }
  return edges;
}

/**
 * Collects the ridge tiles: tiles on both sides of every edge of the oceanic ridge systems
 * and of the boundaries between continental super-plates, on non-oceanic plates. The spreading rate
 * of a tile is the largest relative motion of the ridge edges it touches.
 */
function collectRidgeTiles(tectonicSystem: TectonicSystem): Map<Tile, number> {
  const ridgeRates = new Map<Tile, number>();
  const ridgeEdges = [...collectOceanicRidgeEdges(tectonicSystem), ...collectContinentSplitEdges(tectonicSystem)];

  for (const bEdge of ridgeEdges) {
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

  return ridgeRates;
}

/** Wavelength of the noise varying the spreading step cost (km) */
const SPREADING_NOISE_WAVELENGTH_KM = 1000;
/** Amplitude of the spreading step cost variation (step cost x [1 - a, 1 + a]) */
const SPREADING_NOISE_AMPLITUDE = 0.5;

/**
 * Spreads oceanic crust from the oceanic ridge systems and the boundaries between continental
 * super-plates, inside each plate, until the oceanic area reaches oceanAreaFraction of the planet.
 * A tile is reached at time = noisy distance from its ridge / spreading rate of that ridge,
 * where each step between neighbours costs its length x (1 + SPREADING_NOISE_AMPLITUDE * noise);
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

  const noise = new PerlinNoise3D(Math.floor(Math.random() * 100000));
  const noiseScale = WORLD_RADIUS_KM / SPREADING_NOISE_WAVELENGTH_KM;
  const stepCostFactor = (tile: Tile): number => {
    const p = tile.centroid;
    return 1 + SPREADING_NOISE_AMPLITUDE * noise.noise(p.x * noiseScale, p.y * noiseScale, p.z * noiseScale);
  };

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
      const step = tile.centroid.distanceTo(neighbor.centroid) * stepCostFactor(neighbor);
      const neighborDistance = distance + step;
      heap.push(neighborDistance / rate, { tile: neighbor, distance: neighborDistance, rate });
    }
  }

  console.log(`Oceanic area: ${(oceanArea / totalArea * 100).toFixed(1)}% (target ${(oceanAreaFraction * 100).toFixed(1)}%)`);
  return count;
}

// ============================================================================
// Statistics
// ============================================================================

/** Land masses smaller than this fraction of the planet area are not counted as continents */
const MIN_CONTINENT_AREA_FRACTION = 0.01;

/**
 * Fraction of the planet area covered by oceanic crust (hasOceanicCrust).
 */
export function computeOceanicCrustAreaFraction(tectonicSystem: TectonicSystem): number {
  let totalArea = 0;
  let oceanArea = 0;
  for (const plate of tectonicSystem.plates) {
    for (const tile of plate.tiles) {
      totalArea += tile.area;
      if (hasOceanicCrust(tile)) {
        oceanArea += tile.area;
      }
    }
  }
  return totalArea > 0 ? oceanArea / totalArea : 0;
}

/**
 * Fraction of the planet area covered by sea tiles (isSeaTile).
 */
export function computeSeaAreaFraction(tectonicSystem: TectonicSystem): number {
  let totalArea = 0;
  let oceanArea = 0;
  for (const plate of tectonicSystem.plates) {
    for (const tile of plate.tiles) {
      totalArea += tile.area;
      if (isSeaTile(tile)) {
        oceanArea += tile.area;
      }
    }
  }
  return totalArea > 0 ? oceanArea / totalArea : 0;
}

/**
 * Number of land masses: connected sets of adjacent land tiles (not isSeaTile, across plates)
 * covering at least MIN_CONTINENT_AREA_FRACTION of the planet.
 */
export function countLandMasses(tectonicSystem: TectonicSystem): number {
  const landTiles: Tile[] = [];
  let totalArea = 0;
  for (const plate of tectonicSystem.plates) {
    for (const tile of plate.tiles) {
      totalArea += tile.area;
      if (!isSeaTile(tile)) {
        landTiles.push(tile);
      }
    }
  }

  const visited = new Set<Tile>();
  let count = 0;
  for (const start of landTiles) {
    if (visited.has(start)) {
      continue;
    }
    visited.add(start);
    const stack = [start];
    let area = 0;
    while (stack.length > 0) {
      const tile = stack.pop()!;
      area += tile.area;
      for (const he of tile.loop()) {
        const neighbor = tectonicSystem.edge2TileMap.get(he.twin);
        if (neighbor && !visited.has(neighbor) && !isSeaTile(neighbor)) {
          visited.add(neighbor);
          stack.push(neighbor);
        }
      }
    }
    if (area >= MIN_CONTINENT_AREA_FRACTION * totalArea) {
      count++;
    }
  }
  return count;
}

// ============================================================================
// Main Entry Point
// ============================================================================

/**
 * Assigns oceanic crust type:
 * 1. To all tiles on oceanic plates
 * 2. Spreading from the oceanic ridge systems and the boundaries between continental super-plates
 *    into non-oceanic plates, until the oceanic area reaches oceanAreaFraction of the planet
 */
export function assignOceanicCrustType(tectonicSystem: TectonicSystem, oceanAreaFraction: number): void {
  const oceanicPlateCount = assignAllOceanicPlateTiles(tectonicSystem);
  console.log(`Assigned OCEANIC_CRUST to ${oceanicPlateCount} tiles on oceanic plates`);

  const spreadCount = spreadOceanFromRidges(tectonicSystem, oceanAreaFraction);
  console.log(`Spread OCEANIC_CRUST to ${spreadCount} tiles from the oceanic ridge systems`);
}