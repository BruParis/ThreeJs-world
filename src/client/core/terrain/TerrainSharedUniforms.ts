/**
 * TerrainSharedUniforms
 *
 * The terrain parameters that are the same for every patch of a tab, held once
 * and referenced by every TerrainMaterial and TreeCover of the tab.
 *
 * SHARED_MEMBERS lists them: name, GLSL type, and how the value is read from
 * the parameters.  Everything else follows from the list:
 *   - float and vec3 members form the TerrainShared uniform block (`group`),
 *     uploaded by Three once per frame whatever the number of patches drawn;
 *   - int and sampler2D members are plain uniforms (`plain`), listed by each
 *     material;
 *   - the GLSL declarations of both (TERRAIN_SHARED_DEFINES, used by
 *     terrainShared.glsl);
 *   - sync(), which copies every value from the parameters.
 *
 * `values` gives every shared uniform by name, for the shaders that declare
 * them as plain uniforms (treeCover.vert.glsl).  `biomeTable` is a texture with
 * one row per biome id and one column per biome property (BIOME_TABLE).
 */

import * as THREE from 'three';
import { BIOME_COLORS, BIOME_MAX, BIOME_OCEAN } from '@core/terrain/BiomeBoundaries';
import { biomeArray, type BiomeValues, type TerrainParams } from '../../shared/terrain/TerrainParams';
import { biomeRampView, type BiomeRampView } from './BiomeRampViews';

/**
 * Columns of the biome table.  Each texel: r = value, g = 1 for biomes that
 * have one; the colour column: rgb = colour, a = 1 for biomes that have one.
 */
export const BIOME_TABLE = {
  color:     0,
  /** Base elevation of the biome (raw elevation); the ocean floor for the ocean. */
  baseLevel: 1,
  /** Effective noise amp (Amp × amp scale); 0 for the ocean. */
  noiseAmp:  2,
} as const;

export type BiomeTableColumn = Exclude<keyof typeof BIOME_TABLE, 'color'>;

const BIOME_TABLE_COLUMNS = Object.keys(BIOME_TABLE).length;

/** What the values may depend on besides the parameters. */
interface SharedContext {
  /** Debug view (TERRAIN_DEBUG_*), override applied. */
  debugMode:  number;
  /** Per-biome parameter view of the debug mode. */
  view:       BiomeRampView | null;
  biomeTable: THREE.Texture | null;
}

type SharedValue = number | [number, number, number] | THREE.Texture | null;

interface SharedMember {
  name: string;
  type: 'float' | 'vec3' | 'int' | 'sampler2D';
  get:  (p: TerrainParams, c: SharedContext) => SharedValue;
}

/** The shared parameters; float and vec3 members go in the block, in this order. */
const SHARED_MEMBERS: readonly SharedMember[] = [
  // Colours.
  { name: 'uCliffColor',      type: 'vec3', get: (p) => p.terrainColors.cliffColor },
  { name: 'uDirtColor',       type: 'vec3', get: (p) => p.terrainColors.dirtColor },
  { name: 'uGrassColor1',     type: 'vec3', get: (p) => p.terrainColors.grassColor1 },
  { name: 'uGrassColor2',     type: 'vec3', get: (p) => p.terrainColors.grassColor2 },
  { name: 'uTreeColor',       type: 'vec3', get: (p) => p.terrainColors.treeColor },
  { name: 'uSandColor',       type: 'vec3', get: (p) => p.terrainColors.sandColor },
  { name: 'uDrainageColor',   type: 'vec3', get: (p) => p.terrainColors.drainageColor },
  { name: 'uWaterDeepColor',  type: 'vec3', get: (p) => p.terrainColors.waterDeepColor },
  { name: 'uWaterShoreColor', type: 'vec3', get: (p) => p.terrainColors.waterShoreColor },
  // Elevation and display scale.
  { name: 'uElevOffset',    type: 'float', get: (p) => p.elevationOffset },
  { name: 'uSeaLevel',      type: 'float', get: (p) => p.seaLevel },
  // Displayed relief, terrain units per unit of elevation.
  { name: 'uVerticalScale', type: 'float', get: (p) => p.verticalScale },
  // World radius, terrain units.
  { name: 'uPlanetRadius',  type: 'float', get: (p) => p.planetRadiusUnits },
  // 0 = raw texel, 1 = 3x3 [1 2 1] average (geometry only).
  { name: 'uDisplacementSmoothing', type: 'float', get: (p) => p.displacementSmoothing },
  // Water.
  { name: 'uWaterNormalStrength', type: 'float', get: (p) => p.terrainColors.waterNormalStrength },
  { name: 'uWaterRoughness',      type: 'float', get: (p) => p.terrainColors.waterRoughness },
  // Trees.
  { name: 'uTreeElevMax',      type: 'float', get: (p) => p.treeElevMax },
  { name: 'uTreeElevMin',      type: 'float', get: (p) => p.treeElevMin },
  { name: 'uTreeCoastMargin',  type: 'float', get: (p) => p.treeCoastMargin },
  { name: 'uTreeSlopeMin',     type: 'float', get: (p) => p.treeSlopeMin },
  { name: 'uTreeRidgeMin',     type: 'float', get: (p) => p.treeRidgeMin },
  { name: 'uTreeNoiseFreq',    type: 'float', get: (p) => p.treeNoiseFreq },
  { name: 'uTreeNoisePow',     type: 'float', get: (p) => p.treeNoisePow },
  { name: 'uTreeDensity',      type: 'float', get: (p) => p.treeDensity },
  { name: 'uTreeBumpStrength', type: 'float', get: (p) => p.treeBumpStrength },
  { name: 'uTreeEnabled',      type: 'int',   get: (p) => p.treeEnabled ? 1 : 0 },
  // Detail noise.
  { name: 'uDetailNoiseStrength', type: 'float', get: (p) => p.detailNoiseStrength },
  // Debug views.
  { name: 'uDebugMode',       type: 'int',   get: (_p, c) => c.debugMode },
  // Per-biome parameter view: channel of the biome parameter texture (-1 = off)
  // and biome table column of its ramp stops (BiomeRampViews).
  { name: 'uRampChannel',     type: 'int',   get: (_p, c) => c.view ? c.view.channel : -1 },
  { name: 'uRampColumn',      type: 'int',   get: (_p, c) => c.view ? BIOME_TABLE[c.view.column] : 0 },
  { name: 'uRampContourStep', type: 'float', get: (_p, c) => c.view ? c.view.contourStep : 1 },
  { name: 'uBaseSeaRaw',      type: 'float', get: (p) => p.seaLevel - p.elevationOffset },
  // Biome table.
  { name: 'uBiomeTable', type: 'sampler2D', get: (_p, c) => c.biomeTable },
];

const inBlock = (m: SharedMember) => m.type === 'float' || m.type === 'vec3';

/** Defines of the shaders using the shared parameters (see terrainShared.glsl). */
export const TERRAIN_SHARED_DEFINES: Record<string, string> = {
  TERRAIN_SHARED_UNIFORMS: [
    `layout(std140) uniform TerrainShared { ${
      SHARED_MEMBERS.filter(inBlock).map((m) => `${m.type} ${m.name};`).join(' ')
    } };`,
    ...SHARED_MEMBERS.filter((m) => !inBlock(m)).map((m) => `uniform highp ${m.type} ${m.name};`),
  ].join(' '),
  BIOME_TABLE_COLOR: String(BIOME_TABLE.color),
};

function contextOf(params: TerrainParams, debugOverride: number | null, biomeTable: THREE.Texture | null): SharedContext {
  const debugMode = debugOverride ?? params.terrainColors.debugMode;
  return { debugMode, view: biomeRampView(debugMode, params), biomeTable };
}

function assign(uniform: THREE.IUniform, value: SharedValue): void {
  if (!Array.isArray(value)) {
    uniform.value = value;
  } else if ((uniform.value as THREE.Color | null)?.isColor) {
    (uniform.value as THREE.Color).setRGB(...value);
  } else {
    uniform.value = new THREE.Color(...value);
  }
}

/**
 * Copies the shared values `names` from the parameters into `uniforms`, for
 * programs that declare some of them as plain uniforms (TerrainPatchBaker).
 */
export function copySharedValues(
  uniforms: Record<string, THREE.IUniform>,
  names: readonly string[],
  params: TerrainParams,
): void {
  const context = contextOf(params, null, null);
  for (const m of SHARED_MEMBERS) {
    if (names.includes(m.name)) assign(uniforms[m.name], m.get(params, context));
  }
}

export class TerrainSharedUniforms {
  readonly group = new THREE.UniformsGroup();
  readonly biomeTable: THREE.DataTexture;
  readonly values: Record<string, THREE.Uniform>;
  readonly plain: Record<string, THREE.Uniform>;

  private readonly biomeData = new Float32Array(BIOME_TABLE_COLUMNS * BIOME_MAX * 4);
  private debugMode: number | null = null;

  constructor(params: TerrainParams) {
    this.biomeTable = new THREE.DataTexture(
      this.biomeData,
      BIOME_TABLE_COLUMNS, BIOME_MAX, THREE.RGBAFormat, THREE.FloatType,
    );

    this.values = Object.fromEntries(SHARED_MEMBERS.map((m) => [m.name, new THREE.Uniform(null)]));
    this.plain  = Object.fromEntries(SHARED_MEMBERS.filter((m) => !inBlock(m)).map((m) => [m.name, this.values[m.name]]));
    this.sync(params);

    this.group.setName('TerrainShared');
    for (const m of SHARED_MEMBERS.filter(inBlock)) this.group.add(this.values[m.name]);
  }

  /** Overrides the debug view (TERRAIN_DEBUG_*); null follows the parameters. */
  setDebugMode(mode: number | null, params: TerrainParams): void {
    this.debugMode = mode;
    this.sync(params);
  }

  /** Copies every shared parameter into the uniforms and the biome table. */
  sync(params: TerrainParams): void {
    const context = contextOf(params, this.debugMode, this.biomeTable);
    for (const m of SHARED_MEMBERS) assign(this.values[m.name], m.get(params, context));
    this.fillBiomeTable(params);
  }

  dispose(): void {
    this.group.dispose();
    this.biomeTable.dispose();
  }

  // ── private ─────────────────────────────────────────────────────────────────

  private fillBiomeTable(params: TerrainParams): void {
    const columns: Record<BiomeTableColumn, BiomeValues> = {
      baseLevel: { ...params.biomeBaseLevel, [BIOME_OCEAN]: params.biomeElevationParams().oceanFloor },
      noiseAmp:  Object.fromEntries(
        biomeArray(params.biomeAmpScale, 0).map((s, id) => [id, params.biomeNoiseParams(id).amp * s]),
      ),
    };

    const data  = this.biomeData;
    const texel = (column: number, id: number) => (id * BIOME_TABLE_COLUMNS + column) * 4;
    for (let id = 0; id < BIOME_MAX; id++) {
      const color = BIOME_COLORS[id];
      const c = texel(BIOME_TABLE.color, id);
      data[c]     = color?.[0] ?? 0;
      data[c + 1] = color?.[1] ?? 0;
      data[c + 2] = color?.[2] ?? 0;
      data[c + 3] = color ? 1 : 0;

      for (const [name, values] of Object.entries(columns) as [BiomeTableColumn, BiomeValues][]) {
        const value = values[id];
        const t = texel(BIOME_TABLE[name], id);
        data[t]     = value ?? 0;
        data[t + 1] = value !== undefined ? 1 : 0;
      }
    }
    this.biomeTable.needsUpdate = true;
  }
}
