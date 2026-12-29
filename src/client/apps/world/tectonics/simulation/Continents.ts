import * as THREE from 'three';
import { Plate, PlateCategory, TectonicSystem } from '../data/Plate';
import { computeNetRotation, recomputeAllTileMotionVectors } from '../dynamics/dynamics';

/** Range of the rotation speed shared by the plates of a continent */
const CONTINENT_ROTATION_SPEED_RANGE: [number, number] = [1.0, 2.0];
/** Random perturbation of each plate rotation, as a fraction of its continent rotation speed */
const CONTINENT_ROTATION_PERTURBATION = 0.1;

/**
 * Continental plates grouped by continental super-plate (Plate.continentGroup, set by buildTectonicSystem).
 */
function continentGroups(tectonicSystem: TectonicSystem): Plate[][] {
  const groups = new Map<number, Plate[]>();
  for (const plate of tectonicSystem.plates) {
    if (plate.category !== PlateCategory.CONTINENTAL || plate.continentGroup < 0) {
      continue;
    }
    if (!groups.has(plate.continentGroup)) {
      groups.set(plate.continentGroup, []);
    }
    groups.get(plate.continentGroup)!.push(plate);
  }
  return Array.from(groups.values());
}

function _areaWeightedCentroid(plates: Plate[]): THREE.Vector3 {
  const c = new THREE.Vector3();
  for (const plate of plates) {
    c.addScaledVector(plate.centroid, plate.area);
  }
  return c;
}

function _setRotation(plate: Plate, rotation: THREE.Vector3): void {
  const speed = rotation.length();
  plate.rotationSpeed = speed;
  plate.rotationAxis = speed > 1e-10 ? rotation.clone().divideScalar(speed) : new THREE.Vector3(0, 1, 0);
}

/**
 * Sets the plate motions so that the continents (continental super-plates, Plate.continentGroup)
 * move apart from each other.
 * C = area-weighted centroid of all continental plates, g = centroid of a continent.
 * Each continent rotates about the pole normalize(C x g), so it moves away from C; each of
 * its plates gets that rotation plus a random perturbation. Oceanic plates keep their motion.
 * A common rotation is then removed from all plates so that the net rotation is zero.
 * With a single continent, the motions are left unchanged.
 * Recomputes the tile motion vectors.
 */
function applyContinentalBreakup(tectonicSystem: TectonicSystem): void {
  const groups = continentGroups(tectonicSystem);
  const center = _areaWeightedCentroid(groups.flat());
  if (groups.length <= 1 || center.lengthSq() < 1e-12) {
    console.log(`[Continents] No breakup applied (${groups.length} continents)`);
    return;
  }
  center.normalize();

  const [minSpeed, maxSpeed] = CONTINENT_ROTATION_SPEED_RANGE;
  for (const group of groups) {
    const g = _areaWeightedCentroid(group).normalize();
    const pole = new THREE.Vector3().crossVectors(center, g);
    if (pole.lengthSq() < 1e-12) {
      pole.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5);
    }
    const speed = minSpeed + Math.random() * (maxSpeed - minSpeed);
    const groupRotation = pole.normalize().multiplyScalar(speed);

    for (const plate of group) {
      const perturbation = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5)
        .normalize()
        .multiplyScalar(CONTINENT_ROTATION_PERTURBATION * speed * Math.random());
      _setRotation(plate, groupRotation.clone().add(perturbation));
    }
  }

  const { netRotation, totalArea } = computeNetRotation(tectonicSystem.plates);
  const commonRotation = netRotation.divideScalar(totalArea);
  for (const plate of tectonicSystem.plates) {
    _setRotation(plate, plate.rotationAxis.clone().multiplyScalar(plate.rotationSpeed).sub(commonRotation));
  }

  recomputeAllTileMotionVectors(tectonicSystem);
  console.log(`[Continents] Breakup of ${groups.length} continents: ${groups.map(g => g.length).join(', ')} plates`);
}

export { applyContinentalBreakup };