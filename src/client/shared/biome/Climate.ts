/**
 * Climate types: the Köppen classification, main groups and their 2nd-order types.
 */

export type ClimateCode =
  | 'Af' | 'Am' | 'Aw'
  | 'BW' | 'BS'
  | 'Cs' | 'Cw' | 'Cf'
  | 'Ds' | 'Dw' | 'Df'
  | 'ET' | 'EF';

/** Climate given to tiles and sectors that have no other. */
export const DEFAULT_CLIMATE: ClimateCode = 'Cf';

export interface ClimateType {
  code: ClimateCode;
  label: string;
  /** Display color (Köppen map convention), RGB in [0, 1]. */
  color: [number, number, number];
}

export interface ClimateGroup {
  code: string;
  label: string;
  color: [number, number, number];
  types: ClimateType[];
}

export const CLIMATE_GROUPS: ClimateGroup[] = [
  {
    code: 'A', label: 'Tropical', color: [0.15, 0.65, 0.25],
    types: [
      { code: 'Af', label: 'Rainforest', color: [0.00, 0.00, 1.00] },
      { code: 'Am', label: 'Monsoon',    color: [0.00, 0.47, 1.00] },
      { code: 'Aw', label: 'Savanna',    color: [0.27, 0.67, 0.98] },
    ],
  },
  {
    code: 'B', label: 'Arid', color: [0.90, 0.70, 0.30],
    types: [
      { code: 'BW', label: 'Desert', color: [1.00, 0.00, 0.00] },
      { code: 'BS', label: 'Steppe', color: [0.96, 0.65, 0.00] },
    ],
  },
  {
    code: 'C', label: 'Temperate', color: [0.45, 0.75, 0.35],
    types: [
      { code: 'Cs', label: 'Dry summer',    color: [1.00, 1.00, 0.00] },
      { code: 'Cw', label: 'Dry winter',    color: [0.59, 1.00, 0.59] },
      { code: 'Cf', label: 'No dry season', color: [0.78, 1.00, 0.31] },
    ],
  },
  {
    code: 'D', label: 'Continental', color: [0.40, 0.55, 0.75],
    types: [
      { code: 'Ds', label: 'Dry summer',    color: [1.00, 0.00, 1.00] },
      { code: 'Dw', label: 'Dry winter',    color: [0.67, 0.69, 1.00] },
      { code: 'Df', label: 'No dry season', color: [0.00, 1.00, 1.00] },
    ],
  },
  {
    code: 'E', label: 'Polar', color: [0.85, 0.90, 0.95],
    types: [
      { code: 'ET', label: 'Tundra',  color: [0.70, 0.70, 0.70] },
      { code: 'EF', label: 'Ice cap', color: [0.40, 0.40, 0.40] },
    ],
  },
];

/** Climate types by code. */
export const CLIMATE_TYPES: Record<ClimateCode, ClimateType> = Object.fromEntries(
  CLIMATE_GROUPS.flatMap((group) => group.types.map((type) => [type.code, type])),
) as Record<ClimateCode, ClimateType>;
