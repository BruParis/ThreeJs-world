import * as THREE from 'three';
import { BoundaryEdge, BoundaryType, ConvergentDominance, TransformSlide, Plate, PlateBoundary, PlateCategory, TectonicSystem, Tile } from '../data/Plate';
import { kmToDistance } from '../../../../shared/world/World';

/**
 * Computes the net rotation vector of all plates in the tectonic system.
 * Net rotation = Σ(axis_i * ω_i * area_i)
 * Returns both the net rotation vector and the total area.
 */
function computeNetRotation(plates: Iterable<Plate>): { netRotation: THREE.Vector3; totalArea: number } {
  const netRotation = new THREE.Vector3(0, 0, 0);
  let totalArea = 0;

  for (const plate of plates) {
    const rotationVec = plate.rotationAxis.clone().multiplyScalar(plate.rotationSpeed * plate.area);
    netRotation.add(rotationVec);
    totalArea += plate.area;
  }

  return { netRotation, totalArea };
}

function computeTileMotionSpeed(tile: Tile): THREE.Vector3 {
  const plate = tile.plate;
  const tileCentroid = tile.centroid;

  // Compute move direction as cross product between
  // plate rotation axis and tile centroid
  const moveDir = new THREE.Vector3().crossVectors(plate.rotationAxis, tileCentroid).normalize();

  // Compute the distance of the tile from the rotation axis
  // (projection of the tile centroid onto the rotation axis)
  const distanceFromAxis = tileCentroid.clone().sub(
    plate.rotationAxis.clone().multiplyScalar(
      tileCentroid.dot(plate.rotationAxis)
    )
  ).length();

  // Compute move speed as proportional to rotation speed and distance from axis
  const speed = Math.abs(plate.rotationSpeed) * distanceFromAxis;

  return moveDir.multiplyScalar(speed);
}

function computeTectonicDynamics(tectonicSystem: TectonicSystem): void {

  // Ensure the plate centroids and areas are computed
  for (const plate of tectonicSystem.plates) {
    plate.updateCentroid();
    plate.computeArea();
  }

  // Randomly assign for each plate a rotation speed (-1, and 1)
  // and a rotation axis (random unit vector)
  for (const plate of tectonicSystem.plates) {
    const rotationSpeed = Math.random() * 2;

    const rotationAxis = new THREE.Vector3(
      Math.random() * 2 - 1,
      Math.random() * 2 - 1,
      Math.random() * 2 - 1
    ).normalize();

    plate.rotationAxis = rotationAxis;
    plate.rotationSpeed = rotationSpeed;
  }

  // Enforce zero net rotation:
  // Net rotation = Σ(axis_i * ω_i * area_i)
  // We subtract the area-weighted average from each plate's rotation vector
  const { netRotation, totalArea } = computeNetRotation(tectonicSystem.plates);

  if (totalArea > 0) {
    // Compute the average rotation vector (to be subtracted)
    const avgRotation = netRotation.divideScalar(totalArea);

    // Subtract from each plate's rotation vector and update axis/speed
    for (const plate of tectonicSystem.plates) {
      const rotationVec = plate.rotationAxis.clone().multiplyScalar(plate.rotationSpeed);
      const correctedVec = rotationVec.sub(avgRotation);

      const newSpeed = correctedVec.length();
      if (newSpeed > 1e-10) {
        plate.rotationAxis = correctedVec.normalize();
        plate.rotationSpeed = newSpeed;
      } else {
        // Plate effectively has no rotation after correction
        plate.rotationAxis = new THREE.Vector3(0, 1, 0);
        plate.rotationSpeed = 0;
      }
    }
  }

  // Compute motion vector for each tile
  for (const plate of tectonicSystem.plates) {
    for (const tile of plate.tiles) {
      tile.motionVec = computeTileMotionSpeed(tile);
    }
  }

  // Compute motion statistics (deciles)
  computeMotionStatistics(tectonicSystem);
}

/**
 * Computes statistics about tile motion vector amplitudes.
 * Calculates min, max, mean, and deciles (10th, 20th, ..., 90th percentiles).
 */
function computeMotionStatistics(tectonicSystem: TectonicSystem): void {
  // Collect all motion amplitudes
  const amplitudes: number[] = [];
  for (const plate of tectonicSystem.plates) {
    for (const tile of plate.tiles) {
      amplitudes.push(tile.motionVec.length());
    }
  }

  if (amplitudes.length === 0) {
    tectonicSystem.motionStatistics = null;
    return;
  }

  // Sort for percentile computation
  amplitudes.sort((a, b) => a - b);

  const n = amplitudes.length;
  const min = amplitudes[0];
  const max = amplitudes[n - 1];
  const mean = amplitudes.reduce((sum, val) => sum + val, 0) / n;

  // Compute deciles (10th, 20th, ..., 90th percentiles)
  const deciles: number[] = [];
  for (let p = 10; p <= 90; p += 10) {
    const index = Math.floor((p / 100) * n);
    deciles.push(amplitudes[Math.min(index, n - 1)]);
  }

  tectonicSystem.motionStatistics = { min, max, mean, deciles };

  console.log(`Motion statistics: min=${min.toFixed(4)}, max=${max.toFixed(4)}, mean=${mean.toFixed(4)}`);
  console.log(`Deciles: ${deciles.map(d => d.toFixed(4)).join(', ')}`);
}

/** Half length of the window along a boundary used to measure its direction (km) */
const BOUNDARY_DIRECTION_HALF_WINDOW_KM = 300;

/** Relative motion below this fraction of the max tile motion is INACTIVE */
const INACTIVE_THRESHOLD = 0.05;

/**
 * Velocity of a plate at a point on the unit sphere: rotationSpeed * (rotationAxis x point).
 */
function plateVelocityAt(plate: Plate, point: THREE.Vector3): THREE.Vector3 {
  return new THREE.Vector3().crossVectors(plate.rotationAxis, point).multiplyScalar(Math.abs(plate.rotationSpeed));
}

function edgeMidpoint(bEdge: BoundaryEdge): THREE.Vector3 {
  const he = bEdge.halfedge;
  return new THREE.Vector3().addVectors(he.vertex.position, he.twin.vertex.position).multiplyScalar(0.5).normalize();
}

/**
 * Direction of a boundary at each of its edges, measured over a window along the boundary:
 * the chord between the edge midpoints found BOUNDARY_DIRECTION_HALF_WINDOW_KM before and after
 * the edge (clamped at the boundary ends), projected onto the tangent plane at the edge midpoint.
 * The sign of the direction is arbitrary.
 */
function computeBoundaryDirections(boundary: PlateBoundary): Map<BoundaryEdge, THREE.Vector3> {
  const edges = Array.from(boundary.iterateEdges());
  const midpoints = edges.map(edgeMidpoint);

  // Arc length of each edge midpoint along the boundary
  const arcLength: number[] = [0];
  for (let i = 1; i < edges.length; i++) {
    arcLength.push(arcLength[i - 1] + midpoints[i].angleTo(midpoints[i - 1]));
  }

  const halfWindow = kmToDistance(BOUNDARY_DIRECTION_HALF_WINDOW_KM);
  const directions = new Map<BoundaryEdge, THREE.Vector3>();
  let first = 0;
  let last = 0;

  for (let i = 0; i < edges.length; i++) {
    while (arcLength[i] - arcLength[first] > halfWindow) {
      first++;
    }
    while (last + 1 < edges.length && arcLength[last + 1] - arcLength[i] <= halfWindow) {
      last++;
    }

    const mid = midpoints[i];
    let direction = new THREE.Vector3().subVectors(midpoints[last], midpoints[first]);
    if (direction.lengthSq() < 1e-20) {
      const he = edges[i].halfedge;
      direction = new THREE.Vector3().subVectors(he.twin.vertex.position, he.vertex.position);
    }
    direction.projectOnPlane(mid).normalize();
    directions.set(edges[i], direction);
  }

  return directions;
}

/**
 * Classifies a boundary edge from the relative motion of its two plates.
 *
 * The relative velocity v_twin - v_this is evaluated at the edge midpoint from the two
 * plate rotations, then split into its component normal to the boundary direction
 * (positive = plates moving apart) and its component along it:
 * - INACTIVE: relative velocity below INACTIVE_THRESHOLD * max tile motion
 * - CONVERGENT / DIVERGENT: normal component >= tangential component (obliquity <= 45 degrees),
 *   by the sign of the normal component
 * - TRANSFORM: tangential component > normal component
 *
 * @param direction Boundary direction at this edge (see computeBoundaryDirections)
 */
function caracterizeBoundaryEdge(tectonicSystem: TectonicSystem, bEdge: BoundaryEdge, direction: THREE.Vector3): void {
  const he = bEdge.halfedge;
  const tile = tectonicSystem.edge2TileMap.get(he);
  const twinTile = tectonicSystem.edge2TileMap.get(he.twin);

  if (!tile || !twinTile) {
    console.warn("Could not find tiles for boundary halfedge", he.id);
    bEdge.rawType = BoundaryType.INACTIVE;
    return;
  }

  const mid = edgeMidpoint(bEdge);

  // Normal in the tangent plane, pointing from tile toward twinTile
  const normalDir = new THREE.Vector3().crossVectors(mid, direction).normalize();
  const tileToTwin = new THREE.Vector3().subVectors(twinTile.centroid, tile.centroid);
  if (normalDir.dot(tileToTwin) < 0) {
    normalDir.negate();
  }

  const relativeVelocity = plateVelocityAt(twinTile.plate, mid).sub(plateVelocityAt(tile.plate, mid));

  const maxMotion = tectonicSystem.motionStatistics?.max ?? 1;
  if (relativeVelocity.length() < INACTIVE_THRESHOLD * maxMotion) {
    bEdge.rawType = BoundaryType.INACTIVE;
    return;
  }

  const normalComponent = relativeVelocity.dot(normalDir);
  const tangentialComponent = relativeVelocity.dot(direction);

  if (Math.abs(normalComponent) >= Math.abs(tangentialComponent)) {
    bEdge.rawType = normalComponent < 0 ? BoundaryType.CONVERGENT : BoundaryType.DIVERGENT;
  } else {
    bEdge.rawType = BoundaryType.TRANSFORM;
  }
}

/**
 * Classifies all edges of a boundary (see caracterizeBoundaryEdge).
 */
function caracterizeBoundary(tectonicSystem: TectonicSystem, boundary: PlateBoundary): void {
  const directions = computeBoundaryDirections(boundary);
  for (const [bEdge, direction] of directions) {
    caracterizeBoundaryEdge(tectonicSystem, bEdge, direction);
  }
}

/**
 * Computes the convergent dominance for a boundary edge based on plate categories.
 *
 * Geological rules for subduction/collision:
 *
 * 1. OCEANIC vs CONTINENTAL:
 *    - Continental plate ALWAYS dominates (oceanic lithosphere is denser, subducts)
 *    - Creates volcanic arcs on continental side (Andes, Cascades)
 *
 * 2. OCEANIC vs OCEANIC:
 *    - Older oceanic crust is denser and subducts
 *    - Since we don't track age, use plate area as proxy (smaller plate subducts)
 *    - Creates island arcs (Japan, Philippines, Aleutians)
 *
 * 3. CONTINENTAL vs CONTINENTAL:
 *    - Neither subducts cleanly - too buoyant
 *    - Creates collision orogens affecting both plates (Himalayas, Alps)
 *    - Returns NEITHER - orogeny propagates into both plates
 *
 * 4. Microplate interactions (plates with isMicroplate=true):
 *    - Microplates typically subduct under larger plates
 *    - Treated as less dominant than major plates
 *
 * @param tectonicSystem The tectonic system context
 * @param bEdge The boundary edge to compute dominance for
 */
function computeConvergentDominance(tectonicSystem: TectonicSystem, bEdge: BoundaryEdge): void {

  // Only compute for convergent boundaries
  if (bEdge.refinedType !== BoundaryType.CONVERGENT) {
    bEdge.dominance = ConvergentDominance.NOT_APPLICABLE;
    return;
  }

  const he = bEdge.halfedge;
  const tile = tectonicSystem.edge2TileMap.get(he);
  const twinTile = tectonicSystem.edge2TileMap.get(he.twin);

  if (!tile || !twinTile) {
    console.warn("Could not find tiles for boundary halfedge", he.id);
    bEdge.dominance = ConvergentDominance.UNDETERMINED;
    return;
  }

  const thisPlate = tile.plate;
  const twinPlate = twinTile.plate;
  const thisCat = thisPlate.category;
  const twinCat = twinPlate.category;
  const thisIsMicro = thisPlate.isMicroplate;
  const twinIsMicro = twinPlate.isMicroplate;

  // Helper to determine dominance
  // Returns: 1 if thisPlate dominates, -1 if twinPlate dominates, 0 if neither
  const computeDominanceResult = (): number => {
    // Microplate interactions: microplates subduct under non-microplates
    if (thisIsMicro && !twinIsMicro) {
      return -1; // Microplate subducts under major plate
    }
    if (twinIsMicro && !thisIsMicro) {
      return 1; // Major plate dominates over microplate
    }

    // Microplate vs Microplate: use area
    if (thisIsMicro && twinIsMicro) {
      const area1 = thisPlate.area;
      const area2 = twinPlate.area;
      if (area1 > area2 * 1.2) return 1;
      if (area2 > area1 * 1.2) return -1;
      return 0;
    }

    // Non-microplate interactions based on category
    // Continental vs Oceanic: Continental always dominates
    if (thisCat === PlateCategory.CONTINENTAL && twinCat === PlateCategory.OCEANIC) {
      return 1;
    }
    if (thisCat === PlateCategory.OCEANIC && twinCat === PlateCategory.CONTINENTAL) {
      return -1;
    }

    // Continental vs Continental: Neither dominates (collision)
    if (thisCat === PlateCategory.CONTINENTAL && twinCat === PlateCategory.CONTINENTAL) {
      return 0;
    }

    // Oceanic vs Oceanic: Neither dominates
    // In reality, the older/denser plate subducts, but without age tracking
    // we treat this as a symmetric case where orogeny can propagate to both sides
    if (thisCat === PlateCategory.OCEANIC && twinCat === PlateCategory.OCEANIC) {
      return 0;
    }

    // Unknown categories
    return 0;
  };

  const dominanceResult = computeDominanceResult();

  if (dominanceResult > 0) {
    bEdge.dominance = ConvergentDominance.THIS_SIDE;
  } else if (dominanceResult < 0) {
    bEdge.dominance = ConvergentDominance.TWIN_SIDE;
  } else {
    bEdge.dominance = ConvergentDominance.NEITHER;
  }
}

/**
 * Computes the transform slide directions for a boundary edge.
 *
 * For transform boundaries, each plate slides past the other. The slide direction
 * is determined by the tangential component of each plate's motion relative to the edge:
 * - FORWARD: Plate is moving in the direction of the edge vector (vertex -> twin.vertex)
 * - BACKWARD: Plate is moving opposite to the edge vector
 *
 * This information is used to visualize the relative motion with arrows parallel to the edge.
 *
 * @param tectonicSystem The tectonic system context
 * @param bEdge The boundary edge to compute slide directions for
 */
function computeTransformSlide(tectonicSystem: TectonicSystem, bEdge: BoundaryEdge): void {
  // Only compute for transform boundaries
  if (bEdge.refinedType !== BoundaryType.TRANSFORM) {
    bEdge.thisSideSlide = TransformSlide.NOT_APPLICABLE;
    bEdge.twinSideSlide = TransformSlide.NOT_APPLICABLE;
    return;
  }

  const he = bEdge.halfedge;
  const tile = tectonicSystem.edge2TileMap.get(he);
  const twinTile = tectonicSystem.edge2TileMap.get(he.twin);

  if (!tile || !twinTile) {
    console.warn("Could not find tiles for boundary halfedge", he.id);
    bEdge.thisSideSlide = TransformSlide.UNDETERMINED;
    bEdge.twinSideSlide = TransformSlide.UNDETERMINED;
    return;
  }

  // Get edge midpoint on the sphere surface
  const edgeMidpoint = new THREE.Vector3()
    .addVectors(he.vertex.position, he.twin.vertex.position)
    .multiplyScalar(0.5)
    .normalize();

  // Compute edge direction (tangent to sphere at midpoint)
  // This is the direction from vertex to twin.vertex
  const edgeVec = new THREE.Vector3().subVectors(he.twin.vertex.position, he.vertex.position);
  const edgeDir = edgeVec.clone()
    .sub(edgeMidpoint.clone().multiplyScalar(edgeVec.dot(edgeMidpoint)))
    .normalize();

  // Project each tile's motion onto the edge direction (tangential component)
  // Positive = moving in edge direction (FORWARD)
  // Negative = moving opposite to edge direction (BACKWARD)

  // This side's motion projected onto tangent plane at midpoint
  const thisSideMotion = tile.motionVec.clone()
    .sub(edgeMidpoint.clone().multiplyScalar(tile.motionVec.dot(edgeMidpoint)));
  const thisSideTangent = thisSideMotion.dot(edgeDir);

  // Twin side's motion projected onto tangent plane at midpoint
  const twinSideMotion = twinTile.motionVec.clone()
    .sub(edgeMidpoint.clone().multiplyScalar(twinTile.motionVec.dot(edgeMidpoint)));
  const twinSideTangent = twinSideMotion.dot(edgeDir);

  // Determine slide directions
  // Use a small threshold to avoid noise
  const threshold = 0.0001;

  if (thisSideTangent > threshold) {
    bEdge.thisSideSlide = TransformSlide.FORWARD;
  } else if (thisSideTangent < -threshold) {
    bEdge.thisSideSlide = TransformSlide.BACKWARD;
  } else {
    // Very small motion - default to forward (arbitrary choice)
    bEdge.thisSideSlide = TransformSlide.FORWARD;
  }

  if (twinSideTangent > threshold) {
    bEdge.twinSideSlide = TransformSlide.FORWARD;
  } else if (twinSideTangent < -threshold) {
    bEdge.twinSideSlide = TransformSlide.BACKWARD;
  } else {
    bEdge.twinSideSlide = TransformSlide.FORWARD;
  }
}

/**
 * Enforces zero net rotation by only adjusting the motion of specified plates.
 * Major plates remain unchanged; only the specified plates (typically microplates) are adjusted.
 *
 * @param platesToAdjust The plates whose motion can be modified (typically microplates)
 * @param tectonicSystem The full tectonic system
 */
function enforceZeroNetRotationOnPlates(
  platesToAdjust: Plate[],
  tectonicSystem: TectonicSystem
): void {
  if (platesToAdjust.length === 0) return;

  // Compute current net rotation of ALL plates
  const { netRotation } = computeNetRotation(tectonicSystem.plates);

  // Compute total area of plates to adjust
  let adjustableArea = 0;
  for (const plate of platesToAdjust) {
    adjustableArea += plate.area;
  }

  if (adjustableArea <= 0) return;

  // Distribute the correction only among the adjustable plates
  // Each adjustable plate gets a correction proportional to its area
  const correctionPerUnitArea = netRotation.clone().divideScalar(adjustableArea);

  for (const plate of platesToAdjust) {
    const plateCorrection = correctionPerUnitArea.clone().multiplyScalar(plate.area);
    const rotationVec = plate.rotationAxis.clone().multiplyScalar(plate.rotationSpeed);
    const correctedVec = rotationVec.sub(plateCorrection);

    const newSpeed = correctedVec.length();
    if (newSpeed > 1e-10) {
      plate.rotationAxis = correctedVec.normalize();
      plate.rotationSpeed = newSpeed;
    } else {
      plate.rotationAxis = new THREE.Vector3(0, 1, 0);
      plate.rotationSpeed = 0;
    }
  }
}

/**
 * Recomputes tile motion vectors for all plates in the system.
 */
function recomputeAllTileMotionVectors(tectonicSystem: TectonicSystem): void {
  for (const plate of tectonicSystem.plates) {
    for (const tile of plate.tiles) {
      tile.motionVec = computeTileMotionSpeed(tile);
    }
  }
  computeMotionStatistics(tectonicSystem);
}

export {
  computeNetRotation,
  computeTectonicDynamics,
  caracterizeBoundaryEdge,
  caracterizeBoundary,
  computeBoundaryDirections,
  computeConvergentDominance,
  computeTransformSlide,
  enforceZeroNetRotationOnPlates,
  recomputeAllTileMotionVectors
};