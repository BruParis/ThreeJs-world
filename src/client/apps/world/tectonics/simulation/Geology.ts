import { GeologicalType, GeologicalIntensity, TectonicSystem } from '../data/Plate';
import {
  assignOrogenyType,
  assignAncientOrogenyZones,
  assignFoldAndThrustBelts,
  PROPAGATION_CONFIG
} from './Orogeny';
import { assignShieldZones } from './Shield';
import { assignOceanicCrustType } from './OceanicCrust';
import { assignForelandBasins, assignRiftBasins, assignIntracratonicBasins } from './Basin';
import { assignIgneousProvinces } from './IgneousProvince';
import { assignTransformGeology } from './TransformGeology';

// ============================================================================
// Main Entry Point
// ============================================================================

/**
 * Assigns geological types to all tiles in the tectonic system.
 * Order matters - earlier types block later propagation.
 * Handles:
 * 1. Oceanic crust at:
 *    - All oceanic plate tiles
 *    - Spreading from the oceanic ridge systems until the oceanic area reaches oceanAreaFraction
 * 2. Active orogeny (outside oceanic crust) and island arcs (on oceanic crust) at convergent boundaries
 * 3. Fold-and-thrust belts at the periphery of orogeny zones
 * 4. Igneous provinces (LIPs)
 * 5. Transform boundary geology (pull-apart basins at releasing bends)
 * 6. Foreland basins behind orogeny at convergent boundaries
 * 7. Rift basins at continental/continental divergent boundaries
 * 8. Ancient orogeny zones (remnants of former mountain belts)
 * 9. Shield zones (ancient cratonic cores)
 * 10. Intracratonic basins within shield/platform regions
 * @param oceanAreaFraction Target fraction of the planet area covered by oceanic crust
 */
function assignGeologicalTypes(tectonicSystem: TectonicSystem, oceanAreaFraction: number): void {
  // Reset all tiles
  for (const plate of tectonicSystem.plates) {
    for (const tile of plate.tiles) {
      tile.geologicalType = GeologicalType.UNKNOWN;
      tile.geologicalIntensity = GeologicalIntensity.NONE;
    }
  }

  // Assign oceanic crust on oceanic plates and spreading from the oceanic ridge systems
  assignOceanicCrustType(tectonicSystem, oceanAreaFraction);

  // Assign active orogeny and island arcs at convergent boundaries, by the crust on each side
  assignOrogenyType(tectonicSystem);

  // Assign fold-and-thrust belts at the periphery of orogeny zones
  // Must be called right after orogeny so peripheral tiles are still UNKNOWN
  assignFoldAndThrustBelts(tectonicSystem);

  // Assign igneous provinces (LIPs) on unassigned tiles
  assignIgneousProvinces(tectonicSystem);

  // Assign transform boundary geology (pull-apart basins at releasing bends)
  assignTransformGeology(tectonicSystem);

  // Assign foreland basins behind orogeny at convergent boundaries (Case 1)
  assignForelandBasins(tectonicSystem);

  // Assign rift basins at continental/continental divergent boundaries (Case 2)
  assignRiftBasins(tectonicSystem);

  // Assign ancient orogeny zones
  assignAncientOrogenyZones(tectonicSystem);

  // Assign shield zones (ancient cratonic cores)
  assignShieldZones(tectonicSystem);

  // Assign intracratonic basins within shield/platform regions (Case 3)
  assignIntracratonicBasins(tectonicSystem);
}

// Re-export for backward compatibility
export {
  assignGeologicalTypes,
  assignOrogenyType,
  PROPAGATION_CONFIG
};
