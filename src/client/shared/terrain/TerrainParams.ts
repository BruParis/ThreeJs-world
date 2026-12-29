/**
 * Shared terrain parameters.
 *
 * One store holds every parameter of the terrain shader pipeline (noise,
 * erosion, vegetation, colors) together with the real-world scale.  The
 * Terrain tab edits it; both the Terrain tab (flat patch) and the World tab
 * (sphere LOD patches) render from it, so the two views always describe the
 * same terrain.
 *
 * Scale conventions
 *   Horizontal — positions fed to the noise are in "terrain units":
 *                  P = position_km / kmPerUnit
 *   Vertical   — normalised elevation [0, 1] maps to kilometres above sea level:
 *                  heightKm = (elevation - seaLevel) * elevationAmplitudeKm
 *                and is displayed exaggerated by elevationDisplayScale.
 */

import {
  WORLD_RADIUS_KM,
  DEFAULT_KM_PER_TERRAIN_UNIT,
  ELEVATION_DISPLAY_SCALE,
} from '../world/World';
import {
  DEFAULT_EROSION_OCTAVES,
  DEFAULT_EROSION_SCALE,
  DEFAULT_EROSION_STRENGTH,
  DEFAULT_EROSION_GULLY_WEIGHT,
  DEFAULT_EROSION_DETAIL,
  DEFAULT_EROSION_GAIN,
  DEFAULT_EROSION_LACUNARITY,
  DEFAULT_EROSION_CELL_SCALE,
  DEFAULT_EROSION_NORMALIZATION,
  DEFAULT_EROSION_RIDGE_ROUNDING,
  DEFAULT_EROSION_CREASE_ROUNDING,
  DEFAULT_EROSION_LOWERING,
  DEFAULT_GULLY_MIN_SLOPE_DEG,
} from '@core/shaders/erosion3GLSL';
import {
  DEFAULT_TREE_ELEV_MAX,
  DEFAULT_TREE_ELEV_MIN,
  DEFAULT_TREE_COAST_MARGIN,
  DEFAULT_TREE_SLOPE_MIN,
  DEFAULT_TREE_RIDGE_MIN,
  DEFAULT_TREE_NOISE_FREQ,
  DEFAULT_TREE_NOISE_POW,
  DEFAULT_TREE_DENSITY,
  DEFAULT_TREE_BUMP_STRENGTH,
  DEFAULT_TREE_BUMP_FREQ,
} from '@core/shaders/treeGLSL';
import { DEFAULT_TERRAIN_COLORS, type TerrainColorState } from '@core/shaders/terrainColorGLSL';
import { TERRAIN_SEA_LEVEL } from '@core/shaders/terrainVertexGLSL';
import {
  BIOME_ANCIENT_OROGEN,
  BIOME_BASIN,
  BIOME_EXTENDED_CRUST,
  BIOME_FOLD_AND_THRUST,
  BIOME_IGNEOUS_PROVINCE,
  BIOME_MAGMATIC,
  BIOME_MAX,
  BIOME_NAMES,
  BIOME_OCEAN,
  BIOME_OROGEN_HIGH,
  BIOME_OROGEN_LOW,
  BIOME_OROGEN_MODERATE,
  BIOME_OROGEN_VERY_HIGH,
  BIOME_PLATFORM,
  BIOME_SHIELD,
  BIOME_STANDARD,
} from '@core/terrain/BiomeBoundaries';

// ── Types ──────────────────────────────────────────────────────────────────────

export interface NoiseParams {
  seed:        number;
  scale:       number;
  octaves:     number;
  persistence: number;
  lacunarity:  number;
}

export interface FractalNoiseParams {
  freq:       number;
  octaves:    number;
  lacunarity: number;
  gain:       number;
  amp:        number;
}

export interface GaussianParams {
  sigma:     number;  // [0.05, 2.0] in units of half the reference patch size
  amplitude: number;  // [0.0, 1.0] peak value
}

/** Noise type ids — must match terrainNoise.glsl and noiseCollection3.glsl. */
export const NOISE_TYPE_SIMPLEX  = 0;
export const NOISE_TYPE_PERLIN   = 1;
export const NOISE_TYPE_GAUSSIAN = 3;
export const NOISE_TYPE_FRACTAL  = 4;
export const NOISE_TYPE_GABOR    = 7;
export const NOISE_TYPE_WORLEY   = 9;
export const NOISE_TYPE_CURL     = 10;
export const NOISE_TYPE_STONE    = 11;
/** Each biome with its own noise (TerrainParams.biomeNoiseType). */
export const NOISE_TYPE_BIOME    = 12;
export const NOISE_TYPE_RIFT     = 13;
export const NOISE_TYPE_TRAPS    = 14;

/** Noise types of the Terrain panel, by name. */
export const NOISE_TYPE_OPTIONS = {
  Simplex:         NOISE_TYPE_SIMPLEX,
  Perlin:          NOISE_TYPE_PERLIN,
  Gaussian:        NOISE_TYPE_GAUSSIAN,
  FractalNoise:    NOISE_TYPE_FRACTAL,
  Curl:            NOISE_TYPE_CURL,
  Stone:           NOISE_TYPE_STONE,
  Rift:            NOISE_TYPE_RIFT,
  Traps:           NOISE_TYPE_TRAPS,
  Gabor:           NOISE_TYPE_GABOR,
  Worley:          NOISE_TYPE_WORLEY,
  Biome:           NOISE_TYPE_BIOME,
} as const;

/**
 * Noise types a biome can have, by name.  Their order is the slot order of
 * the biome noise in the shader (BIOME_NOISE_TYPES, terrainNoise.glsl).
 */
export const BIOME_NOISE_OPTIONS = {
  FractalNoise: NOISE_TYPE_FRACTAL,
  Gabor:        NOISE_TYPE_GABOR,
  Worley:       NOISE_TYPE_WORLEY,
  Curl:         NOISE_TYPE_CURL,
  Stone:        NOISE_TYPE_STONE,
  Rift:         NOISE_TYPE_RIFT,
  Traps:        NOISE_TYPE_TRAPS,
} as const;

/** Noise types of BIOME_NOISE_OPTIONS, by slot. */
export const BIOME_NOISE_TYPES: number[] = Object.values(BIOME_NOISE_OPTIONS);

/** Ranges of the biome transition parameters (km): sliders, paint, World noise. */
export const BIOME_TRANSITION_KM_RANGE  = { min: 50, max: 300 } as const;
export const BIOME_EDGE_NOISE_KM_RANGE  = { min: 30, max: 200 } as const;
export const BIOME_EDGE_LAMBDA_KM_RANGE = { min: 80, max: 300 } as const;

/** Range of the land biome base levels (raw elevation of the noise mean). */
export const BIOME_BASE_LEVEL_RANGE = { min: 0.35, max: 0.8 } as const;

/** Range of the land biome amp scales (multiplier of the noise amp). */
export const BIOME_AMP_SCALE_RANGE = { min: 0.0, max: 3.0 } as const;

/** One value per biome id. */
export type BiomeValues = Record<number, number>;

/**
 * Per-biome parameters of the land biomes (TerrainParams fields holding
 * BiomeValues).  Each one is packed with biomeArray, blended in the shader with
 * biomeBlend (biome.glsl), and gets one slider per land biome (Biomes panel).
 */
export const BIOME_LAND_PARAMS = [
  { key: 'biomeBaseLevel', label: 'Base level', range: BIOME_BASE_LEVEL_RANGE, step: 0.005 },
  { key: 'biomeAmpScale',  label: 'Amp scale',  range: BIOME_AMP_SCALE_RANGE,  step: 0.05 },
] as const;

/**
 * Packs per-biome values as an array indexed by biome id (BIOME_MAX long): the
 * given land values, the Standard value for the ids without one, and `ocean`
 * for the ocean.
 */
export function biomeArray(values: BiomeValues, ocean: number): number[] {
  const v = new Array<number>(BIOME_MAX).fill(values[BIOME_STANDARD]);
  for (const [id, x] of Object.entries(values)) v[Number(id)] = x;
  v[BIOME_OCEAN] = ocean;
  return v;
}

/** The value `v` for every land biome. */
function landBiomeValues(v: number): BiomeValues {
  const values: BiomeValues = {};
  for (const id of Object.keys(BIOME_NAMES).map(Number)) if (id !== BIOME_OCEAN) values[id] = v;
  return values;
}

/**
 * What a parameter change invalidates.
 *   elevation — the elevation bake (and everything derived from it)
 *   trees     — the tree density bake (cheap; depends on elevation offset)
 *   bump      — the water / canopy bump bake
 *   detail    — the detail noise bake
 *   display   — uniforms only, no bake
 */
export type TerrainChange = 'elevation' | 'trees' | 'bump' | 'detail' | 'display';

export type TerrainChangeListener = (change: TerrainChange) => void;

// ── Store ──────────────────────────────────────────────────────────────────────

export class TerrainParams {
  // ── Real-world scale ────────────────────────────────────────────────────────
  /** Kilometres covered by one terrain unit. */
  kmPerUnit = DEFAULT_KM_PER_TERRAIN_UNIT;
  /** Real kilometres of relief per unit of normalised elevation. */
  elevationAmplitudeKm = 10;
  /** Visual exaggeration applied to the relief. */
  elevationDisplayScale = ELEVATION_DISPLAY_SCALE;

  // ── Reference patch (the region the Terrain tab looks at) ───────────────────
  /** Latitude of the patch centre, degrees. */
  anchorLatDeg = 20;
  /** Longitude of the patch centre, degrees. */
  anchorLonDeg = 30;
  /** Edge length of the reference patch, terrain units. */
  patchSize = 2.0;

  // ── Elevation ───────────────────────────────────────────────────────────────
  gaussianParams: GaussianParams = { sigma: 0.4, amplitude: 1.0 };
  noiseParams: NoiseParams = { seed: 42, scale: 2.0, octaves: 4, persistence: 0.5, lacunarity: 2.0 };
  fractalNoiseParams: FractalNoiseParams = { freq: 3.0, octaves: 3, lacunarity: 2.0, gain: 0.1, amp: 0.33 };
  /**
   * Parameters of the noise collection (noiseCollection3.glsl), by noise type.
   * The Rift and Traps noises are built on the fractal noise: they share fractalNoiseParams.
   */
  collectionNoiseParams: Record<number, FractalNoiseParams> = {
    [NOISE_TYPE_GABOR]:   { freq: 3.0, octaves: 1, lacunarity: 2.0, gain: 0.5, amp: 0.33 },
    [NOISE_TYPE_WORLEY]:  { freq: 3.0, octaves: 1, lacunarity: 2.0, gain: 0.5, amp: 0.33 },
    [NOISE_TYPE_CURL]:    { freq: 3.0, octaves: 1, lacunarity: 2.0, gain: 0.5, amp: 0.33 },
    [NOISE_TYPE_STONE]:   { freq: 1.0, octaves: 6, lacunarity: 2.0, gain: 0.5, amp: 0.33 },
    [NOISE_TYPE_RIFT]:    this.fractalNoiseParams,
    [NOISE_TYPE_TRAPS]:   this.fractalNoiseParams,
  };
  noiseType: number = NOISE_TYPE_BIOME;
  /** Rift noise: size of the rift cells, km. */
  riftSpacingKm = 333;
  /** Rift noise: rift levels (each one finer, branching off the levels before). */
  riftLevels = 1;
  /** Rift noise: distance from the rift line to the plateau, km (varies between min and max). */
  riftWidthMinKm = 10;
  riftWidthMaxKm = 50;
  /** Rift noise: exponent of the trench profile (1 = rounded valley, higher = flat floor and steep walls), min and max. */
  riftSteepnessMin = 1.0;
  riftSteepnessMax = 4.0;
  /** Rift noise: depth of the rift floor below the plateau, km at amp scale 1, min and max. */
  riftDepthMinKm = 0.4;
  riftDepthMaxKm = 1.0;
  /** Rift noise: share of the fractal noise kept on the plateaus and in the rifts. */
  riftPlateauRelief = 0.5;
  /** Traps noise: height of a lava layer, km at amp scale 1. */
  trapsThicknessKm = 0.5;
  /** Traps noise: share of a layer taken by its riser, the rest is its tread. */
  trapsRiserWidth = 0.6;
  /** Traps noise: slope of the treads, times the slope of the fractal noise. */
  trapsTreadSlope = 0.3;
  /** Traps noise: layering (0 = plain fractal noise, 1 = full risers and treads), varies between min and max. */
  trapsStrengthMin = 0.3;
  trapsStrengthMax = 1.0;
  /** Traps noise: distance over which the layering varies, km. */
  trapsVariationKm = 600;
  /** Traps noise: mean tilt of the lava layers at amp scale 1, degrees (0 = the edges of the layers follow the contours). */
  trapsTiltDeg = 1.0;
  /** Traps noise: distance over which the tilt changes direction, km. */
  trapsTiltKm = 200;
  /** Traps noise: displacement that makes the edges of the layers jagged, km (0 = smooth edges). */
  trapsJaggednessKm = 4;
  /** Traps noise: wavelength of the coarsest octave of that displacement, km. */
  trapsJaggednessWavelengthKm = 25;
  /** Traps noise: share of the erosion applied on the treads and on the risers. */
  trapsTreadErosion = 0.2;
  trapsRiserErosion = 0.7;

  /** Uniform shift applied to the elevation before the sea-level test. */
  elevationOffset = 0.0;
  seaLevel        = TERRAIN_SEA_LEVEL;

  /**
   * Fade out noise octaves that are too fine for the texel grid of the patch
   * being baked.  Keeps coarse LOD patches free of aliasing.
   */
  bandLimit = true;

  /**
   * Blend of the mesh displacement towards the 3x3 average of the neighbouring
   * elevation texels, [0, 1].  Softens the sawtooth of ridges finer than the
   * mesh, at the cost of some height on the thinnest crests.  Geometry only.
   */
  displacementSmoothing = 1.0;

  // ── Detail noise ────────────────────────────────────────────────────────────
  detailNoiseEnabled  = true;
  detailNoiseStrength = 0.3;

  // ── Erosion ─────────────────────────────────────────────────────────────────
  erosionEnabled        = true;
  erosionOctaves        = DEFAULT_EROSION_OCTAVES;
  erosionScale          = DEFAULT_EROSION_SCALE;
  erosionStrength       = DEFAULT_EROSION_STRENGTH;
  erosionGullyWeight    = DEFAULT_EROSION_GULLY_WEIGHT;
  erosionDetail         = DEFAULT_EROSION_DETAIL;
  erosionGain           = DEFAULT_EROSION_GAIN;
  erosionLacunarity     = DEFAULT_EROSION_LACUNARITY;
  erosionCellScale      = DEFAULT_EROSION_CELL_SCALE;
  erosionNormalization  = DEFAULT_EROSION_NORMALIZATION;
  erosionRidgeRounding  = DEFAULT_EROSION_RIDGE_ROUNDING;
  erosionCreaseRounding = DEFAULT_EROSION_CREASE_ROUNDING;
  erosionLowering       = DEFAULT_EROSION_LOWERING;
  /** Real terrain slope (degrees, unexaggerated) from which the gullies are full. */
  gullyMinSlopeDeg      = DEFAULT_GULLY_MIN_SLOPE_DEG;

  // ── Colors ──────────────────────────────────────────────────────────────────
  terrainColors: TerrainColorState = { ...DEFAULT_TERRAIN_COLORS };

  // ── Trees ───────────────────────────────────────────────────────────────────
  treeEnabled      = true;
  treeElevMax      = DEFAULT_TREE_ELEV_MAX;
  treeElevMin      = DEFAULT_TREE_ELEV_MIN;
  treeCoastMargin  = DEFAULT_TREE_COAST_MARGIN;
  treeSlopeMin     = DEFAULT_TREE_SLOPE_MIN;
  treeRidgeMin     = DEFAULT_TREE_RIDGE_MIN;
  treeNoiseFreq    = DEFAULT_TREE_NOISE_FREQ;
  treeNoisePow     = DEFAULT_TREE_NOISE_POW;
  treeDensity      = DEFAULT_TREE_DENSITY;
  treeBumpStrength = DEFAULT_TREE_BUMP_STRENGTH;
  treeBumpFreq     = DEFAULT_TREE_BUMP_FREQ;
  /** Crown cell of the tree cover, km (about one crown per cell). */
  treeCrownKm         = 0.4;
  /** Crown height of the tree cover, km. */
  treeCrownHeightKm   = 0.15;
  /** Distance from the camera within which the tree cover is drawn, km. */
  treeCoverDistanceKm = 100;

  // ── Biomes ──────────────────────────────────────────────────────────────────
  // Where each biome lies is given per patch (biome boundaries); these are the
  // parameters of the transitions and of each biome.
  /** Full width of the transition between two biomes, km. */
  biomeTransitionKm = 170;
  /** Amplitude of the noise that makes boundaries irregular (coastlines), km. */
  biomeBoundaryNoiseKm = 120;
  /** Wavelength of the coarsest octave of that noise, km. */
  biomeBoundaryNoiseWavelengthKm = 150;
  /**
   * Ocean biome: depth of the flat ocean floor below sea level, normalised
   * elevation.  The floor stays at this depth whatever the elevation offset.
   */
  oceanFloorDepth = 0.05;
  /**
   * Land biomes (one per geological type, orogens per intensity): base level,
   * i.e. the raw elevation of the noise mean (the erosion pivots around it).
   * Blended across land boundaries before the noise and erosion.  Sea level is
   * 0.35; with the default amp, 0.43 puts the terrain just above sea level at
   * Elev. Offset 0 (km above sea ≈ (level - 0.35) × Relief km).
   */
  biomeBaseLevel: BiomeValues = {
    [BIOME_STANDARD]:         0.43,
    [BIOME_BASIN]:            0.45,   // sedimentary lowlands
    [BIOME_EXTENDED_CRUST]:   0.40,   // thinned, rifted crust
    [BIOME_PLATFORM]:         0.42,
    [BIOME_SHIELD]:           0.43,   // old, flat cratons
    [BIOME_IGNEOUS_PROVINCE]: 0.45,   // flood-basalt plateaus
    [BIOME_ANCIENT_OROGEN]:   0.47,   // worn-down mountains
    [BIOME_MAGMATIC]:         0.48,
    [BIOME_FOLD_AND_THRUST]:  0.49,   // foothills of the orogens
    [BIOME_OROGEN_LOW]:       0.52,
    [BIOME_OROGEN_MODERATE]:  0.57,
    [BIOME_OROGEN_HIGH]:      0.63,
    [BIOME_OROGEN_VERY_HIGH]: 0.70,
  };
  /**
   * Land biomes: multiplier of the noise amp (fractal noise).  Blended across
   * land boundaries like the base level.
   */
  biomeAmpScale: BiomeValues = landBiomeValues(1.0);
  /**
   * Land biomes: noise type (BIOME_NOISE_OPTIONS), used with the Biome noise
   * type.  Blended across land boundaries like the base level.
   */
  biomeNoiseType: BiomeValues = {
    ...landBiomeValues(NOISE_TYPE_FRACTAL),
    [BIOME_ANCIENT_OROGEN]:   NOISE_TYPE_GABOR,
    [BIOME_OROGEN_LOW]:       NOISE_TYPE_GABOR,
    [BIOME_OROGEN_MODERATE]:  NOISE_TYPE_GABOR,
    [BIOME_OROGEN_HIGH]:      NOISE_TYPE_GABOR,
    [BIOME_OROGEN_VERY_HIGH]: NOISE_TYPE_GABOR,
    [BIOME_BASIN]:            NOISE_TYPE_RIFT,
    [BIOME_MAGMATIC]:         NOISE_TYPE_RIFT,
    [BIOME_IGNEOUS_PROVINCE]: NOISE_TYPE_TRAPS,
  };
  /**
   * Land biomes: minimum elevation above sea level, km.  The terrain
   * below twice this height is damped towards it (biomeSample).
   */
  landMinElevationKm = 0.02;

  // ── Active noise ────────────────────────────────────────────────────────────

  /** Whether the noise type is the fractal noise or one of the noise collection. */
  get isOctaveNoise(): boolean {
    return this.noiseType === NOISE_TYPE_FRACTAL || this.noiseType in this.collectionNoiseParams;
  }

  /** Parameters of the active octave noise (the fractal noise's for the other types). */
  get octaveNoiseParams(): FractalNoiseParams {
    return this.collectionNoiseParams[this.noiseType] ?? this.fractalNoiseParams;
  }

  /** Whether each biome has its own noise (biomeNoiseType). */
  get isBiomeNoise(): boolean {
    return this.noiseType === NOISE_TYPE_BIOME;
  }

  /** Parameters of the noise of a biome: its own noise type's with the Biome noise type. */
  biomeNoiseParams(biome: number): FractalNoiseParams {
    if (!this.isBiomeNoise) return this.octaveNoiseParams;
    const type = this.biomeNoiseType[biome] ?? this.biomeNoiseType[BIOME_STANDARD];
    return this.collectionNoiseParams[type] ?? this.fractalNoiseParams;
  }

  /** Slot of each biome's noise type in BIOME_NOISE_TYPES, indexed by biome id (ocean: FractalNoise). */
  biomeNoiseSlots(): number[] {
    return biomeArray(this.biomeNoiseType, NOISE_TYPE_FRACTAL).map((type) => BIOME_NOISE_TYPES.indexOf(type));
  }

  // ── Derived scale values ────────────────────────────────────────────────────

  /** World radius in terrain units. */
  get planetRadiusUnits(): number {
    return WORLD_RADIUS_KM / this.kmPerUnit;
  }

  /** Displayed (exaggerated) kilometres of relief per unit of elevation. */
  get elevationAmplitudeApparentKm(): number {
    return this.elevationAmplitudeKm * this.elevationDisplayScale;
  }

  /**
   * Displayed relief, in terrain units, per unit of normalised elevation.
   * This is the rise-over-run factor that turns the baked elevation gradient
   * into the slope of the displayed surface.
   */
  get verticalScale(): number {
    return this.elevationAmplitudeApparentKm / this.kmPerUnit;
  }

  /** Edge length of the reference patch in kilometres. */
  get patchSizeKm(): number {
    return this.patchSize * this.kmPerUnit;
  }

  /**
   * Biome elevation parameters (arrays indexed by biome id):
   *   oceanFloor  = raw elevation of the ocean floor
   *   level[b]    = base level of the noise (land biomes; ocean: Standard, unused)
   *   ampScale[b] = multiplier of the noise amp (land biomes; ocean: 0)
   *   landFloor   = minimum elevation above sea level of the land biomes, raw
   * The raw elevation is shifted by elevationOffset at render time, so the
   * ocean floor compensates for it.
   */
  biomeElevationParams(): { oceanFloor: number; level: number[]; ampScale: number[]; landFloor: number } {
    return {
      oceanFloor: this.seaLevel - this.oceanFloorDepth - this.elevationOffset,
      level:      biomeArray(this.biomeBaseLevel, this.biomeBaseLevel[BIOME_STANDARD]),
      ampScale:   biomeArray(this.biomeAmpScale, 0),   // no noise amplitude in the ocean
      landFloor:  this.landMinElevationKm / this.elevationAmplitudeKm,
    };
  }

  // ── Change notification ─────────────────────────────────────────────────────

  private readonly listeners = new Set<TerrainChangeListener>();

  /** Registers a listener. Returns the unsubscribe function. */
  onChange(listener: TerrainChangeListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Tells every listener that parameters of the given kind changed. */
  notify(change: TerrainChange): void {
    for (const listener of this.listeners) listener(change);
  }
}

/** The single terrain parameter set shared by every tab. */
export const terrainParams = new TerrainParams();
