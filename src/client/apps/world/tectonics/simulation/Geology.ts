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
import { assignExtendedCrust, floodShelfSeas } from './ShelfSea';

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
 * 5. Extended crust along the passive margins
 * 6. Transform boundary geology (pull-apart basins at releasing bends)
 * 7. Foreland basins behind orogeny at convergent boundaries
 * 8. Rift basins at continental/continental divergent boundaries
 * 9. Ancient orogeny zones (remnants of former mountain belts)
 * 10. Shield zones (ancient cratonic cores)
 * 11. Intracratonic basins within shield/platform regions
 * 12. Shelf seas: land tiles flooded (Tile.submerged) until the sea reaches seaAreaFraction
 * @param oceanAreaFraction Target fraction of the planet area covered by oceanic crust
 * @param seaAreaFraction Target fraction of the planet area covered by the sea
 */
function assignGeologicalTypes(tectonicSystem: TectonicSystem, oceanAreaFraction: number, seaAreaFraction: number): void {
  // Reset all tiles
  for (const plate of tectonicSystem.plates) {
    for (const tile of plate.tiles) {
      tile.geologicalType = GeologicalType.UNKNOWN;
      tile.geologicalIntensity = GeologicalIntensity.NONE;
      tile.submerged = false;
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

  // Assign extended crust along the passive margins
  assignExtendedCrust(tectonicSystem);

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

  // Flood the shelf seas
  floodShelfSeas(tectonicSystem, seaAreaFraction);
}

// Re-export for backward compatibility
export {
  assignGeologicalTypes,
  assignOrogenyType,
  PROPAGATION_CONFIG
};
