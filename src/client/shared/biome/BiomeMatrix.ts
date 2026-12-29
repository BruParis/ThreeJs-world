/**
 * Biome matrix: geology (rows) × climate (columns).
 *
 * Climate columns are the Köppen types (Climate.ts).  Land geology types are
 * the main block of rows; oceanic crust is a block of its own.  Orogen is a
 * single row; its intensities form a separate block of rows spanning the same
 * climate columns.
 */

import { GeologicalIntensity, GeologicalType } from '../../apps/world/tectonics/data/Plate';

export interface GeologyRow {
  type: GeologicalType;
  label: string;
}

export interface OrogenRow {
  intensity: GeologicalIntensity;
  label: string;
}

export const GEOLOGY_ROWS: GeologyRow[] = [
  { type: GeologicalType.SHIELD,           label: 'Shield' },
  { type: GeologicalType.PLATFORM,         label: 'Platform' },
  { type: GeologicalType.OROGEN,           label: 'Orogen' },
  { type: GeologicalType.ANCIENT_OROGEN,   label: 'Ancient orogen' },
  { type: GeologicalType.FOLD_AND_THRUST,  label: 'Fold and thrust' },
  { type: GeologicalType.BASIN,            label: 'Basin' },
  { type: GeologicalType.MAGMATIC,         label: 'Magmatic' },
  { type: GeologicalType.EXTENDED_CRUST,   label: 'Extended crust' },
  { type: GeologicalType.IGNEOUS_PROVINCE, label: 'Igneous province' },
];

export const OCEAN_ROWS: GeologyRow[] = [
  { type: GeologicalType.OCEANIC_CRUST, label: 'Oceanic crust' },
  { type: GeologicalType.ISLAND_ARC,    label: 'Island arc' },
];

export const OROGEN_ROWS: OrogenRow[] = [
  { intensity: GeologicalIntensity.LOW,       label: 'Low' },
  { intensity: GeologicalIntensity.MODERATE,  label: 'Moderate' },
  { intensity: GeologicalIntensity.HIGH,      label: 'High' },
  { intensity: GeologicalIntensity.VERY_HIGH, label: 'Very high' },
];
