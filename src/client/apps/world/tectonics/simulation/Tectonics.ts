import * as THREE from 'three';
import { Vertex } from '@core/halfedge/Vertex';
import { Halfedge } from '@core/halfedge/Halfedge';
import { HalfedgeGraph } from '@core/halfedge/HalfedgeGraph';
import { Tile, Plate, PlateCategory, GeologicalType, GeologicalIntensity, TectonicSystem, makePlateBoundary } from '../data/Plate';
import {
  buildAllTiles,
  floodFill,
  plateAbsorbedByPlate,
  splitPlateFromTile,
  transferTileToPlate,
  refineBoundaryType
} from '../data/PlateOperations';
import { computeNetRotation, computeTectonicDynamics, caracterizeBoundary, computeConvergentDominance, computeTransformSlide } from '../dynamics/dynamics';
import { assignGeologicalTypes } from './Geology';
import { createMicroplates } from './Microplates';

function _splitPlateAtBridgeTiles(tectonicSystem: TectonicSystem): void {

  const bridgeTiles: Set<Tile> = new Set<Tile>();
  for (const plate of tectonicSystem.plates) {
    const visitedTiles: Set<Tile> = new Set<Tile>();
    for (const borderTile of plate.borderEdge2TileMap.values()) {
      if (visitedTiles.has(borderTile)) {
        continue;
      }

      visitedTiles.add(borderTile);

      const tileIsABridge = borderTile.isABridge();
      if (tileIsABridge) {
        bridgeTiles.add(borderTile);
      }

      // Just one tile per plate
      break;
    }
  }

  console.log("Number of bridgeTiles =", bridgeTiles.size);
  console.log("Number of plates before:", tectonicSystem.plates.size);

  for (const bridgeTile of bridgeTiles) {
    console.log("Splitting plate at tile:", bridgeTile.id);
    splitPlateFromTile(tectonicSystem, bridgeTile);
  }

  console.log("Number of plates after splitting plates:", tectonicSystem.plates.size);
}

interface TileTransferEligibility {
  isEligible: boolean;
  isBorderTile: boolean;
  internalEdgeCount: number;
  dominantPlate: Plate | null;
  dominantPlateEdgeCount: number;
  adjacentPlateCounts: Map<Plate, number>;
}

function checkTileTransferEligibility(tile: Tile, tectonicSystem: TectonicSystem): TileTransferEligibility {
  const plate = tile.plate;
  const result: TileTransferEligibility = {
    isEligible: false,
    isBorderTile: false,
    internalEdgeCount: 0,
    dominantPlate: null,
    dominantPlateEdgeCount: 0,
    adjacentPlateCounts: new Map<Plate, number>()
  };

  // Check if tile is a border tile
  const borderEdgeCount = tile.countBorderEdges();
  if (borderEdgeCount === 0) {
    return result;
  }
  result.isBorderTile = true;

  // Count internal edges (non-border edges = edges shared with same plate)
  result.internalEdgeCount = tile.countEdges() - borderEdgeCount;

  // Count how many edges this tile shares with each adjacent plate
  for (const he of tile.loop()) {
    if (!plate.borderEdge2TileMap.has(he)) {
      continue;
    }

    const twinHe = he.twin;
    const otherTile = tectonicSystem.edge2TileMap.get(twinHe);
    const otherPlate = otherTile?.plate;
    if (!otherPlate || otherPlate === plate || otherPlate.continentGroup !== plate.continentGroup) {
      continue;
    }

    const plateCount = result.adjacentPlateCounts.get(otherPlate) || 0;
    result.adjacentPlateCounts.set(otherPlate, plateCount + 1);
  }

  if (result.adjacentPlateCounts.size === 0) {
    return result;
  }

  // Find the plate with the most shared borders
  const [dominantPlate, dominantEdgeCount] = Array.from(result.adjacentPlateCounts.entries())
    .sort((a, b) => b[1] - a[1])[0];

  result.dominantPlate = dominantPlate;
  result.dominantPlateEdgeCount = dominantEdgeCount;

  // Eligible if dominant plate shares more edges than internal edges
  result.isEligible = dominantEdgeCount > result.internalEdgeCount;

  return result;
}

function logTileTransferEligibility(tile: Tile, tectonicSystem: TectonicSystem): void {

  const plate = tile.plate;
  let isBorderTile = false;
  for (const borderTile of plate.iterBorderTiles()) {
    if (borderTile === tile) {
      isBorderTile = true;
      break;
    }
  }

  if (!isBorderTile) {
    console.log("Tile", tile.id, "is not a border tile of its plate", plate.id);
    return;
  }

  const result = checkTileTransferEligibility(tile, tectonicSystem);

  console.log("=== Tile Transfer Eligibility Check ===");
  console.log("Tile ID:", tile.id, "| Plate ID:", tile.plate.id);
  console.log("Is border tile:", result.isBorderTile);

  if (!result.isBorderTile) {
    console.log("Not a border tile - not eligible for transfer.");
    return;
  }

  console.log("Internal edges (with same plate):", result.internalEdgeCount);
  console.log("Adjacent plates:");
  for (const [plate, count] of result.adjacentPlateCounts.entries()) {
    console.log("  - Plate", plate.id, ":", count, "edges");
  }

  if (result.dominantPlate) {
    console.log("Dominant adjacent plate:", result.dominantPlate.id, "with", result.dominantPlateEdgeCount, "edges");
  }

  console.log("ELIGIBLE FOR TRANSFER:", result.isEligible);
  if (result.isEligible) {
    console.log("  -> Would transfer to plate", result.dominantPlate?.id);
  } else {
    console.log("  -> Dominant plate edges (", result.dominantPlateEdgeCount, ") <= internal edges (", result.internalEdgeCount, ")");
  }
  console.log("========================================");
}

function _transferBorderTilesToDominantPlate(tectonicSystem: TectonicSystem): Set<number> {
  // Transfer border tiles to adjacent plate only if that plate shares more edges
  // with the tile than the tile has internal edges with its current plate
  const borderTilePlateTransferMap: Map<Tile, Plate> = new Map<Tile, Plate>();

  for (const plate of tectonicSystem.plates) {
    if (plate.tiles.size <= 1) {
      continue;
    }

    for (const borderTile of plate.iterBorderTiles()) {
      const eligibility = checkTileTransferEligibility(borderTile, tectonicSystem);

      if (eligibility.isEligible && eligibility.dominantPlate) {
        borderTilePlateTransferMap.set(borderTile, eligibility.dominantPlate);
      }
    }
  }

  // among all the candidate tiles, remove the one sharing edges with tiles
  // from other plates that are also being transferre to the tile's original plate
  const tilesToRemoveFromTransfer: Set<Tile> = new Set<Tile>();
  for (const [borderTile, targetPlate] of borderTilePlateTransferMap.entries()) {
    for (const he of borderTile.loop()) {
      if (!borderTile.plate.borderEdge2TileMap.has(he)) {
        continue;
      }

      const twinHe = he.twin;
      const otherTile = tectonicSystem.edge2TileMap.get(twinHe);
      const otherPlate = otherTile?.plate;
      if (!otherPlate || otherPlate === borderTile.plate) {
        continue;
      }

      // if other tile has been marked for removal, skip
      if (tilesToRemoveFromTransfer.has(otherTile!)) {
        continue;
      }

      // Check if the other tile is also being transferred to the border tile's plate
      const otherTileTargetPlate = borderTilePlateTransferMap.get(otherTile!);
      if (otherTileTargetPlate === borderTile.plate) {
        tilesToRemoveFromTransfer.add(borderTile);
        break;
      }
    }
  }

  // remove the tiles marked for removal
  for (const tileToRemove of tilesToRemoveFromTransfer) {
    borderTilePlateTransferMap.delete(tileToRemove);
  }

  // Transfer all tiles
  const transferredTilesIds: Set<number> = new Set<number>();
  for (const [borderTile, targetPlate] of borderTilePlateTransferMap.entries()) {

    transferTileToPlate(borderTile, targetPlate);

    transferredTilesIds.add(borderTile.id);
  }

  return transferredTilesIds;
}

function _absorbEnclavedPlates(tectonicSystem: TectonicSystem): void {
  const plateTransferMap: Map<Plate, Plate> = new Map<Plate, Plate>();
  // by construction by the following algorithm, the plateTransferMap
  // keys and values should be disjoint sets of plates
  for (const plate of tectonicSystem.plates) {
    let surroundingPlate: Plate | null = null;
    let isSurrounded = true;

    for (const borderTile of plate.iterBorderTiles()) {
      for (const he of borderTile.loop()) {
        if (!plate.borderEdge2TileMap.has(he)) {
          continue;
        }

        const twinHe = he.twin;
        const otherPlate = tectonicSystem.edge2TileMap.get(twinHe)?.plate;
        if (!otherPlate || otherPlate === plate) {
          console.warn("Could not find other plate for halfedge during plate absorption.");
          continue;
        }

        if (!surroundingPlate) {
          surroundingPlate = otherPlate;
        } else if (surroundingPlate !== otherPlate) {
          isSurrounded = false;
          break;
        }
      }

      if (!isSurrounded) {
        break;
      }
    }

    if (isSurrounded && surroundingPlate && surroundingPlate.continentGroup === plate.continentGroup) {
      plateTransferMap.set(plate, surroundingPlate);
    }
  }
  console.log("Number of plates to be absorbed:", plateTransferMap.size);

  for (const [plateToAbsorb, targetPlate] of plateTransferMap.entries()) {
    console.log("Absorbing plate", plateToAbsorb.id, "into plate", targetPlate.id);
    plateAbsorbedByPlate(plateToAbsorb, targetPlate);
  }
}

function _absorbSmallPlates(tectonicSystem: TectonicSystem, sizeThreshold: number): void {
  const smallThreshold = 1;
  const smallTilePlateTransferMap: Map<Plate, Plate> = new Map<Plate, Plate>();
  for (const plate of tectonicSystem.plates) {
    if (plate.tiles.size !== smallThreshold) {
      continue;
    }

    const smallTile = plate.tiles.values().next().value as Tile;

    let otherPlateCounter = new Map<Plate, number>();
    for (const he of smallTile.loop()) {
      const twinHe = he.twin;
      const otherPlate = tectonicSystem.edge2TileMap.get(twinHe)?.plate;
      if (!otherPlate || otherPlate === plate) {
        console.warn("Could not find other plate for halfedge during small tile plate absorption.");
        continue;
      }
      if (otherPlate.continentGroup !== plate.continentGroup) {
        continue;
      }

      const plateCount = otherPlateCounter.get(otherPlate) || 0;
      otherPlateCounter.set(otherPlate, plateCount + 1);
    }

    if (otherPlateCounter.size === 0) {
      continue;
    }

    // Transfer to the most frequent neighboring plate of the same super-plate
    const targetPlate = Array.from(otherPlateCounter.entries()).sort((a, b) => b[1] - a[1])[0][0];
    smallTilePlateTransferMap.set(plate, targetPlate);
  }

  console.log("Number of small-tile plates to be absorbed:", smallTilePlateTransferMap.size);
  for (const [plateToAbsorb, targetPlate] of smallTilePlateTransferMap.entries()) {
    console.log("Absorbing small-tile plate", plateToAbsorb.id, "into plate", targetPlate.id);
    plateAbsorbedByPlate(plateToAbsorb, targetPlate);
  }
}

function _transferBorderTilesToDominantPlateLoop(tectonicSystem: TectonicSystem, iterations: number): void {
  const setsAreEqual = (a: Set<number>, b: Set<number>): boolean =>
    a.size === b.size && [...a].every(id => b.has(id));

  const start_time = performance.now();
  const history: Set<number>[] = [];

  for (let i = 0; i < iterations; i++) {
    const tilesTransferredIds = _transferBorderTilesToDominantPlate(tectonicSystem);

    // Stop if no transfers or alternating state detected (matches 2 iterations ago)
    if (tilesTransferredIds.size === 0 ||
      (history.length >= 2 && setsAreEqual(tilesTransferredIds, history[history.length - 2]))) {
      break;
    }

    history.push(tilesTransferredIds);
  }

  const end_time = performance.now();
  console.log("Time taken for border tile transfers:", (end_time - start_time), "ms - iterations:", history.length);

}

/** Fraction of the planet area targeted by the oceanic super-plate */
const OCEANIC_SUPERPLATE_AREA_FRACTION = 0.2;

/**
 * Target area fractions of the super-plates, summing to 1, oceanic first.
 * The oceanic super-plate gets OCEANIC_SUPERPLATE_AREA_FRACTION; continental super-plate i
 * (i = 2..n) gets a share of the rest proportional to 1/i.
 */
function _superPlateTargetAreas(count: number): number[] {
  if (count === 1) {
    return [1];
  }

  let harmonicSum = 0;
  for (let i = 2; i <= count; i++) {
    harmonicSum += 1 / i;
  }

  const targets = [OCEANIC_SUPERPLATE_AREA_FRACTION];
  for (let i = 2; i <= count; i++) {
    targets.push((1 - OCEANIC_SUPERPLATE_AREA_FRACTION) * (1 / i) / harmonicSum);
  }
  return targets;
}

/** Number of random candidate tiles tried per seed */
const SEED_CANDIDATES = 30;

/**
 * Selects one seed tile per target area fraction, in the order of the targets.
 * A fraction f maps to a spherical cap of angular radius acos(1 - 2f). For each seed,
 * among SEED_CANDIDATES random tiles, keeps the one maximizing the smallest
 * (angular distance / (cap radius + cap radius of the placed seed)) over the placed seeds.
 */
function _selectSeeds(allTiles: Tile[], targetAreas: number[]): Tile[] {
  const seeds: Tile[] = [];
  const seedRadii: number[] = [];

  for (const target of targetAreas) {
    const radius = Math.acos(1 - 2 * target);
    let bestTile = allTiles[Math.floor(Math.random() * allTiles.length)];
    let bestScore = -Infinity;

    for (let c = 0; c < SEED_CANDIDATES && seeds.length > 0; c++) {
      const candidate = allTiles[Math.floor(Math.random() * allTiles.length)];
      if (seeds.includes(candidate)) {
        continue;
      }

      let score = Infinity;
      seeds.forEach((seed, i) => {
        score = Math.min(score, candidate.centroid.angleTo(seed.centroid) / (radius + seedRadii[i]));
      });

      if (score > bestScore) {
        bestScore = score;
        bestTile = candidate;
      }
    }

    seeds.push(bestTile);
    seedRadii.push(radius);
  }

  return seeds;
}

/** Share of the oceanic super-plate area targeted by its main plate, when it has several plates */
const OCEANIC_MAIN_PLATE_SHARE = 0.8;
/** Maximum number of small plates in the oceanic super-plate besides its main plate */
const MAX_SMALL_OCEANIC_PLATES = 2;

/** Target area fractions proportional to 1/i (i = 1..n), summing to 1 */
function _harmonicTargets(n: number): number[] {
  const weights = Array.from({ length: n }, (_, i) => 1 / (i + 1));
  const sum = weights.reduce((a, b) => a + b, 0);
  return weights.map(w => w / sum);
}

/** Target area fractions of the plates of the oceanic super-plate, summing to 1, main plate first */
function _oceanicPlateTargets(n: number): number[] {
  if (n === 1) {
    return [1];
  }
  const smallShare = (1 - OCEANIC_MAIN_PLATE_SHARE) / (n - 1);
  return [OCEANIC_MAIN_PLATE_SHARE, ...Array(n - 1).fill(smallShare)];
}

/**
 * Splits plateCount plates between super-plates in proportion to their areas
 * (largest remainder), with at least one plate each.
 */
function _distributePlateCounts(areas: number[], plateCount: number): number[] {
  const totalArea = areas.reduce((a, b) => a + b, 0);
  const extra = Math.max(plateCount - areas.length, 0);
  const exact = areas.map(a => (a / totalArea) * extra);
  const counts = exact.map(x => 1 + Math.floor(x));
  let remaining = Math.max(plateCount, areas.length) - counts.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => i).sort((a, b) => (exact[b] % 1) - (exact[a] % 1));
  for (let k = 0; k < remaining; k++) {
    counts[order[k % order.length]]++;
  }
  return counts;
}

function _restrictedEdge2TileMap(tiles: Iterable<Tile>): Map<Halfedge, Tile> {
  const map = new Map<Halfedge, Tile>();
  for (const tile of tiles) {
    for (const he of tile.loop()) {
      map.set(he, tile);
    }
  }
  return map;
}

/**
 * Builds the plates in two levels.
 * 1) Super-plates: one oceanic super-plate and continentCount continental super-plates, by a
 *    target flood fill over all tiles (targets from _superPlateTargetAreas, the oceanic one first).
 * 2) Plates: each super-plate is split by a target flood fill restricted to its tiles. The
 *    oceanic super-plate gets 1 to 1 + MAX_SMALL_OCEANIC_PLATES plates; the remaining plates are
 *    split between the continental super-plates in proportion to their areas.
 * Plates take the category of their super-plate; continental plates get Plate.continentGroup =
 * index of their continental super-plate (oceanic plates keep -1). The clean-up steps only move
 * tiles between plates of the same super-plate.
 */
function buildTectonicSystem(halfedgeGraph: HalfedgeGraph, numPlates: number, continentCount: number): TectonicSystem {
  console.log("Building tectonic system with", numPlates, "plates and", continentCount, "continents.");

  const tectonicSystem = new TectonicSystem();

  const edge2TileMap = buildAllTiles(halfedgeGraph);
  const allTiles = Array.from(new Set(edge2TileMap.values()));
  console.log(`Total tiles created: ${allTiles.length}`);

  // 1) Super-plates
  const superTargets = _superPlateTargetAreas(1 + continentCount);
  const superSeeds = _selectSeeds(allTiles, superTargets);
  const superPlates = floodFill(tectonicSystem, superSeeds, edge2TileMap, superTargets);
  superPlates.forEach(plate => tectonicSystem.plates.add(plate));
  tectonicSystem.update();
  _transferBorderTilesToDominantPlateLoop(tectonicSystem, 50);

  const superTiles = superPlates.map(plate => Array.from(plate.tiles));
  const superAreas = superTiles.map(tiles => tiles.reduce((sum, tile) => sum + tile.area, 0));
  const totalArea = superAreas.reduce((a, b) => a + b, 0);
  tectonicSystem.plates.clear();

  // 2) Plates inside each super-plate
  const oceanicPlateCount = 1 + Math.floor(Math.random() * (MAX_SMALL_OCEANIC_PLATES + 1));
  const continentalPlateCounts = _distributePlateCounts(superAreas.slice(1), numPlates - oceanicPlateCount);
  const plateCounts = [oceanicPlateCount, ...continentalPlateCounts];

  superTiles.forEach((tiles, s) => {
    const isOceanic = s === 0;
    const targets = isOceanic ? _oceanicPlateTargets(plateCounts[s]) : _harmonicTargets(plateCounts[s]);
    const planetFraction = superAreas[s] / totalArea;
    const seeds = _selectSeeds(tiles, targets.map(t => t * planetFraction));
    const plates = floodFill(tectonicSystem, seeds, _restrictedEdge2TileMap(tiles), targets);
    for (const plate of plates) {
      plate.category = isOceanic ? PlateCategory.OCEANIC : PlateCategory.CONTINENTAL;
      plate.continentGroup = isOceanic ? -1 : s - 1;
      tectonicSystem.plates.add(plate);
    }
  });

  console.log(`Super-plates: ${superAreas.map(a => (a / totalArea * 100).toFixed(1) + '%').join(', ')} (oceanic first); plates: ${plateCounts.join(', ')}`);

  tectonicSystem.update();

  // Tiles that are only linked to a plate by a single edge are transferred
  // to the neighboring plate
  _transferBorderTilesToDominantPlateLoop(tectonicSystem, 50);

  // 5) Plates with narrow shape (1 tile large, bridge tile) are split into plates
  _splitPlateAtBridgeTiles(tectonicSystem);

  // 6) Each plate completely surrounded by the same plate gets absorbed
  _absorbEnclavedPlates(tectonicSystem);

  // 7) Each small tile plate gets absorbed by the neighboring plate
  _absorbSmallPlates(tectonicSystem, 5);

  // 8) Update edge2TileMap after all tile modifications
  tectonicSystem.update();

  // 9) Compute plate areas now that all modifications are complete
  for (const plate of tectonicSystem.plates) {
    plate.computeArea();
  }

  // 10) Compute plate area statistics
  tectonicSystem.computePlateAreaStatistics();

  return tectonicSystem;
}

function computeTectonicMotion(tectonicSystem: TectonicSystem): void {
  computeTectonicDynamics(tectonicSystem);
}

function computePlateBoundaries(tectonicSystem: TectonicSystem): void {

  tectonicSystem.clearBoundaries();

  const borderHeVisitedSet: Set<Halfedge> = new Set<Halfedge>();
  for (const plateA of tectonicSystem.plates) {

    // Collect all border edges
    const startVertext2BorderEdgeMap = new Map<Vertex, Halfedge>();
    const endVertex2BorderEdgeMap = new Map<Vertex, Halfedge>();
    for (const borderHe of plateA.borderEdge2TileMap.keys()) {
      startVertext2BorderEdgeMap.set(borderHe.vertex, borderHe);
      // Do not take 'next', as the next halfedge might not be a border edge
      // -> take the twin vertex instead
      endVertex2BorderEdgeMap.set(borderHe.twin.vertex, borderHe);
    }

    for (const borderHe of plateA.borderEdge2TileMap.keys()) {
      if (borderHeVisitedSet.has(borderHe)) {
        continue;
      }

      borderHeVisitedSet.add(borderHe);

      const borderTwinHe = borderHe.twin;
      const plateB = tectonicSystem.edge2TileMap.get(borderTwinHe)?.plate;
      if (!plateB || plateB === plateA) {
        continue;
      }

      const newBoundaryEdges = new Set<Halfedge>();

      let auxHe = borderHe;
      let auxHeValid = auxHe !== undefined;
      let twinInPlateB = tectonicSystem.edge2TileMap.get(auxHe.twin)?.plate === plateB;
      let auxHeNotVisited = !borderHeVisitedSet.has(auxHe);

      // Traverse the boundary in one direction (going from 
      // as long as the twin tile belongs to the same plate)
      do {
        borderHeVisitedSet.add(auxHe);
        newBoundaryEdges.add(auxHe);

        auxHe = startVertext2BorderEdgeMap.get(auxHe.next.vertex)!;

        auxHeValid = auxHe !== undefined;
        twinInPlateB = tectonicSystem.edge2TileMap.get(auxHe.twin)?.plate === plateB;
        auxHeNotVisited = !borderHeVisitedSet.has(auxHe);

      } while (auxHeValid && twinInPlateB && auxHeNotVisited);

      // Now traverse in the other direction
      let auxHeReverse = borderHe;
      let auxHeReverseValid = auxHeReverse !== undefined;
      twinInPlateB = tectonicSystem.edge2TileMap.get(auxHeReverse.twin)?.plate === plateB;
      let auxHeReverseNotVisited = !borderHeVisitedSet.has(auxHeReverse);

      do {

        borderHeVisitedSet.add(auxHeReverse);
        newBoundaryEdges.add(auxHeReverse);

        auxHeReverse = endVertex2BorderEdgeMap.get(auxHeReverse.vertex)!;

        auxHeReverseValid = auxHeReverse !== undefined;
        twinInPlateB = tectonicSystem.edge2TileMap.get(auxHeReverse.twin)?.plate === plateB;
        auxHeReverseNotVisited = !borderHeVisitedSet.has(auxHeReverse);
      } while (auxHeReverseValid && twinInPlateB && auxHeReverseNotVisited);

      // Create plate boundary
      const plateBoundary = makePlateBoundary(tectonicSystem, newBoundaryEdges);
      tectonicSystem.addBoundary(plateBoundary);

    }
  }

  console.log("Number of plate boundaries computed:", tectonicSystem.boundaries.size);
  console.log("Number of boundary edges computed:", tectonicSystem.edge2BoundaryMap.size);
}

function caracterizePlateBoundaries(tectonicSystem: TectonicSystem): void {
  for (const boundary of tectonicSystem.boundaries) {
    caracterizeBoundary(tectonicSystem, boundary);
  }

  // for all boundaries: call the refineBoundaryType from plate operations
  for (const boundary of tectonicSystem.boundaries) {
    refineBoundaryType(boundary);
  }
}

/**
 * Computes convergent dominance and transform slide for all boundary edges.
 * - Convergent dominance: which plate is the overriding plate at convergent boundaries
 * - Transform slide: direction each plate is sliding at transform boundaries
 * Must be called after boundary types are refined and plate categories are assigned.
 */
function computeBoundaryDominance(tectonicSystem: TectonicSystem): void {
  for (const boundary of tectonicSystem.boundaries) {
    for (const bEdge of boundary.boundaryEdges) {
      computeConvergentDominance(tectonicSystem, bEdge);
      computeTransformSlide(tectonicSystem, bEdge);
    }
  }
}

export { buildTectonicSystem, computeTectonicMotion, computeNetRotation, computePlateBoundaries, caracterizePlateBoundaries, computeBoundaryDominance, logTileTransferEligibility, assignGeologicalTypes, createMicroplates };