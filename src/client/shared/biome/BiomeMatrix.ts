/**
 * Biome matrix: geology (rows) × climate (columns).
 *
 * Climate columns follow the Köppen classification: main groups, each with
 * its 2nd-order types.  Orogen is a single row; its intensities form a
 * separate block of rows spanning the same climate columns.
 */

import { GeologicalIntensity, GeologicalType } from '../../apps/world/tectonics/data/Plate';

export interface ClimateType {
  code: string;
  label: string;
}

export interface ClimateGroup {
  code: string;
  label: string;
  color: [number, number, number];
  types: ClimateType[];
}

export interface GeologyRow {
  type: GeologicalType;
  label: string;
}

export interface OrogenRow {
  intensity: GeologicalIntensity;
  label: string;
}

/** Köppen main groups and their 2nd-order types. */
export const CLIMATE_GROUPS: ClimateGroup[] = [
  {
    code: 'A', label: 'Tropical', color: [0.15, 0.65, 0.25],
    types: [
      { code: 'Af', label: 'Rainforest' },
      { code: 'Am', label: 'Monsoon' },
      { code: 'Aw', label: 'Savanna' },
    ],
  },
  {
    code: 'B', label: 'Arid', color: [0.90, 0.70, 0.30],
    types: [
      { code: 'BW', label: 'Desert' },
      { code: 'BS', label: 'Steppe' },
    ],
  },
  {
    code: 'C', label: 'Temperate', color: [0.45, 0.75, 0.35],
    types: [
      { code: 'Cs', label: 'Dry summer' },
      { code: 'Cw', label: 'Dry winter' },
      { code: 'Cf', label: 'No dry season' },
    ],
  },
  {
    code: 'D', label: 'Continental', color: [0.40, 0.55, 0.75],
    types: [
      { code: 'Ds', label: 'Dry summer' },
      { code: 'Dw', label: 'Dry winter' },
      { code: 'Df', label: 'No dry season' },
    ],
  },
  {
    code: 'E', label: 'Polar', color: [0.85, 0.90, 0.95],
    types: [
      { code: 'ET', label: 'Tundra' },
      { code: 'EF', label: 'Ice cap' },
    ],
  },
];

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
  { type: GeologicalType.OCEANIC_CRUST,    label: 'Oceanic crust' },
];

export const OROGEN_ROWS: OrogenRow[] = [
  { intensity: GeologicalIntensity.LOW,       label: 'Low' },
  { intensity: GeologicalIntensity.MODERATE,  label: 'Moderate' },
  { intensity: GeologicalIntensity.HIGH,      label: 'High' },
  { intensity: GeologicalIntensity.VERY_HIGH, label: 'Very high' },
];
