/**
 * TerrainPatchBaker
 *
 * Bakes the textures of a terrain patch on the GPU, using the THREE renderer
 * of the tab that will display them (textures cannot be shared between WebGL
 * contexts, so each tab owns one baker).
 *
 * Every pass is a fullscreen fragment shader rendered into a float render
 * target; the result stays on the GPU and is used directly as a texture by the
 * terrain material.  A CPU copy of the elevation is available on demand
 * (readElevation) for camera collision, physics, etc.
 *
 * Passes
 *   elevation — elevation + surface gradient, erosion attributes, base elevation
 *               (3 targets).  Three shaders: the biome grid (base level and
 *               amp scale, BIOME_GRID_SIZE), the terrain on the patch grid plus
 *               a one-texel ring (scratch target), then the gradient from the
 *               neighbouring texels.
 *   trees     — tree density; depends on the elevation pass and the elevation offset
 *   bump      — water wave gradient and tree canopy tilt (2 targets)
 *   detail    — detail noise value + gradient (only when detail noise is enabled)
 *
 * Biomes: each patch carries the biome boundaries around it (setBiomes); the
 * elevation pass blends the per-biome parameters across them.
 *
 * The patch is located on the planet by a PatchDomain, so the same baker
 * serves the flat Terrain-tab patch and the World-tab sphere LOD patches.
 */

import * as THREE from 'three';
import { PerlinNoise3D } from '@core/noise/PerlinNoise';
import patchBakeVert            from '@core/shaders/patchBake.vert.glsl';
import elevationComputeFrag     from '@core/shaders/elevationCompute.frag.glsl';
import elevationGradientFrag    from '@core/shaders/elevationGradient.frag.glsl';
import treeDensityComputeFrag   from '@core/shaders/treeDensityCompute.frag.glsl';
import bumpComputeFrag          from '@core/shaders/bumpCompute.frag.glsl';
import detailNoiseComputeFrag   from '@core/shaders/detailNoiseCompute.frag.glsl';
import { TERRAIN_GRASS_HEIGHT } from '@core/shaders/treeGLSL';
import {
  PatchDomain,
  patchDomainMargin,
  patchNominalSize,
  tangentFrameFromLatLon,
  type TangentFrame,
} from './PatchDomain';
import {
  BIOME_STANDARD,
  BIOME_OCEAN,
  BIOME_MAX,
  BIOME_EDGES_PER_ROW,
  createBiomeEdgeTexture,
  biomeEdgeCount,
  type BiomeBoundarySet,
} from './BiomeBoundaries';
import {
  BIOME_EDGE_LAMBDA_KM_RANGE,
  BIOME_EDGE_NOISE_KM_RANGE,
  BIOME_NOISE_TYPES,
  BIOME_TRANSITION_KM_RANGE,
  NOISE_TYPE_RIFT,
  NOISE_TYPE_TRAPS,
  type TerrainParams,
} from '../../shared/terrain/TerrainParams';
import { WORLD_RADIUS_KM } from '../../shared/world/World';
import { copySharedValues } from './TerrainSharedUniforms';

/** Shared terrain parameters read by the tree density pass (treeDensityCompute.frag.glsl). */
const TREE_DENSITY_SHARED = [
  'uElevOffset', 'uSeaLevel', 'uTreeEnabled', 'uTreeElevMax', 'uTreeElevMin', 'uTreeCoastMargin',
  'uTreeSlopeMin', 'uTreeRidgeMin', 'uTreeNoiseFreq', 'uTreeNoisePow', 'uTreeDensity',
] as const;

export interface PatchBakeResolution {
  /** Texels per side of the elevation / attribute / tree density textures. */
  elevation: number;
  /** Texels per side of the bump textures. */
  bump: number;
  /** Texels per side of the detail noise texture. */
  detail: number;
}

/**
 * GPU resources of one baked patch.  Create with TerrainPatchBaker.createPatch,
 * release with TerrainPatchBaker.disposePatch.
 */
export interface BakedPatch {
  readonly domain:     PatchDomain;
  readonly resolution: PatchBakeResolution;
  readonly dirTexture: THREE.DataTexture;
  /** Biome grid: r = base level, g = amp scale (BIOME_GRID_SIZE + 2·BIOME_GRID_BORDER per side). */
  readonly biomeGridTarget: THREE.WebGLRenderTarget;
  /** textures[0] = elevation + gradient, textures[1] = erosion attributes, textures[2].r = base elevation. */
  readonly elevationTarget: THREE.WebGLRenderTarget;
  readonly treeTarget:      THREE.WebGLRenderTarget;
  /** textures[0] = water wave gradient, textures[1] = tree canopy tilt. */
  readonly bumpTarget:      THREE.WebGLRenderTarget;
  /** Allocated on the first detail bake. */
  detailTarget: THREE.WebGLRenderTarget | null;
  /** Biome layout of the patch — set with TerrainPatchBaker.setBiomes. */
  biomes: PatchBiomes;
  /** Painted parameter maps — set with TerrainPatchBaker.setPaint (null: none). */
  paint: PatchPaintMaps | null;
}

/**
 * Rectangle of texels of the elevation-sized targets: x = column, y = row (the
 * row of the CPU copies returned by readElevation).  Every texel is baked
 * independently, so baking a rectangle gives the same texels as a full bake.
 */
export interface TexelRect { x: number; y: number; w: number; h: number }

/**
 * Painted parameter maps of a patch (see core/shaders/paintMaps.glsl): four
 * RGBA float textures holding the painted values of the paintable parameters,
 * laid over the patch through its tangent frame.
 */
export interface PatchPaintMaps {
  textures:  readonly [THREE.Texture, THREE.Texture, THREE.Texture, THREE.Texture];
  frame:     TangentFrame;
  /** Edge length of the painted square, planet radii (tangent plane). */
  sizeRadii: number;
  /** One map texel, terrain units. */
  stepUnits: number;
}

export interface PatchBiomes {
  defaultBiome: number;
  edgeCount:    number;
  /** Packed boundary edges (see BiomeBoundaries); null when there are none. */
  edgeTexture:  THREE.DataTexture | null;
}

export class TerrainPatchBaker {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene  = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: THREE.Mesh;

  private readonly elevationMaterial: THREE.ShaderMaterial;
  private readonly biomeGridMaterial: THREE.ShaderMaterial;
  private readonly gradientMaterial:  THREE.ShaderMaterial;
  private readonly treeMaterial:      THREE.ShaderMaterial;
  private readonly bumpMaterial:      THREE.ShaderMaterial;
  private readonly detailMaterial:    THREE.ShaderMaterial;

  /** Bound in place of the biome edge / paint textures when a patch has none. */
  private readonly emptyFloatTexture: THREE.DataTexture;

  private permTexture: THREE.DataTexture | null = null;
  private permSeed = NaN;

  /** Released render targets, reused by later patches of the same size. */
  private readonly targetPool = new Map<string, THREE.WebGLRenderTarget[]>();

  /**
   * Biome transition width, edge noise and λ sampled from a noise over their
   * ranges (World tab) instead of the panel / painted values.
   */
  biomeParamsFromNoise = false;

  /** Points per side of the biome grid of a patch, over the patch. */
  static readonly BIOME_GRID_SIZE = 17;
  /** Biome grid points beyond each patch edge (BIOME_GRID_BORDER in elevationCompute.frag.glsl). */
  private static readonly BIOME_GRID_BORDER = 2;

  /**
   * Direction samples a patch domain of `res` samples needs beyond each edge
   * (PatchDomain.margin): one elevation texel, and the border of the biome grid.
   */
  static domainMargin(res: number, elevationTexels: number): number {
    return Math.max(
      patchDomainMargin(res, elevationTexels),
      TerrainPatchBaker.BIOME_GRID_BORDER * patchDomainMargin(res, TerrainPatchBaker.BIOME_GRID_SIZE),
    );
  }

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer;

    const common = (): Record<string, THREE.IUniform> => ({
      uDirTex:       { value: null },
      uDirMargin:    { value: 0 },
      uBakeSize:     { value: new THREE.Vector2(1, 1) },
      uBakeBorder:   { value: 0 },
      uPlanetRadius: { value: 1 },
      uTexelSize:    { value: 1 },
      uBandTexel:    { value: 0 },
    });

    const make = (
      fragmentShader: string,
      uniforms: Record<string, THREE.IUniform>,
      defines: Record<string, string | number> = {},
    ) =>
      new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3,
        defines,
        uniforms: { ...common(), ...uniforms },
        vertexShader:   patchBakeVert,
        fragmentShader,
        depthTest:  false,
        depthWrite: false,
      });

    this.elevationMaterial = make(elevationComputeFrag, {
      uPermTex:               { value: null },
      uNoiseType:             { value: 0 },
      uNoiseScale:            { value: 1 },
      uNoiseOctaves:          { value: 1 },
      uNoisePersistence:      { value: 0.5 },
      uNoiseLacunarity:       { value: 2 },
      uGaussCenter:           { value: new THREE.Vector3() },
      uGaussSigma:            { value: 1 },
      uGaussAmplitude:        { value: 1 },
      uFractalFreq:           { value: 1 },
      uFractalOctaves:        { value: 1 },
      uFractalLacunarity:     { value: 2 },
      uFractalGain:           { value: 0.5 },
      uFractalAmp:            { value: 1 },
      uErosionEnabled:        { value: 0 },
      uErosionOctaves:        { value: 1 },
      uErosionScale:          { value: 1 },
      uErosionStrength:       { value: 0 },
      uErosionGullyWeight:    { value: 0 },
      uErosionDetail:         { value: 1 },
      uErosionGain:           { value: 0.5 },
      uErosionLacunarity:     { value: 2 },
      uErosionCellScale:      { value: 1 },
      uErosionNormalization:  { value: 0 },
      uErosionRidgeRounding:  { value: 0 },
      uErosionCreaseRounding: { value: 0 },
      uErosionLowering:       { value: 0 },
      uRealSlopeScale:        { value: 0 },
      uGullyMinSlope:         { value: 0 },
      uBiomeEdgeTex:          { value: null },
      uBiomeEdgeCount:        { value: 0 },
      uBiomeDefault:          { value: BIOME_STANDARD },
      uBiomeTransitionKm:     { value: 0 },
      uBiomeEdgeNoiseKm:      { value: 0 },
      uBiomeEdgeNoiseLambdaKm:{ value: 0 },
      uBiomeKmToRad:          { value: 1 / WORLD_RADIUS_KM },
      uBiomeKmPerUnit:        { value: 1 },
      uBiomeParamNoise:       { value: 0 },
      uBiomeParamMin:         { value: new THREE.Vector3(
        BIOME_TRANSITION_KM_RANGE.min, BIOME_EDGE_NOISE_KM_RANGE.min, BIOME_EDGE_LAMBDA_KM_RANGE.min) },
      uBiomeParamMax:         { value: new THREE.Vector3(
        BIOME_TRANSITION_KM_RANGE.max, BIOME_EDGE_NOISE_KM_RANGE.max, BIOME_EDGE_LAMBDA_KM_RANGE.max) },
      uBiomeOceanFloor:       { value: 0 },
      uBiomeBaseLevel:        { value: new Array<number>(BIOME_MAX).fill(0) },
      uBiomeAmpScale:         { value: new Array<number>(BIOME_MAX).fill(1) },
      uBiomeNoiseSlot:        { value: new Array<number>(BIOME_MAX).fill(0) },
      uBiomeNoiseType:        { value: BIOME_NOISE_TYPES },
      uBiomeNoiseFreq:        { value: new Array<number>(BIOME_NOISE_TYPES.length).fill(1) },
      uBiomeNoiseOctaves:     { value: new Array<number>(BIOME_NOISE_TYPES.length).fill(1) },
      uBiomeNoiseLacunarity:  { value: new Array<number>(BIOME_NOISE_TYPES.length).fill(2) },
      uBiomeNoiseGain:        { value: new Array<number>(BIOME_NOISE_TYPES.length).fill(0.5) },
      uBiomeNoiseAmp:         { value: new Array<number>(BIOME_NOISE_TYPES.length).fill(1) },
      uRiftWidth:             { value: new THREE.Vector2(0.1, 0.1) },
      uRiftSteepness:         { value: new THREE.Vector2(1, 1) },
      uRiftDepth:             { value: new THREE.Vector2(1, 1) },
      uRiftCellFreq:          { value: 1 },
      uRiftLevels:            { value: 1 },
      uRiftRelief:            { value: 1 },
      uTrapsThickness:        { value: 1 },
      uTrapsRiserWidth:       { value: 0.5 },
      uTrapsTread:            { value: 0.5 },
      uTrapsStrength:         { value: new THREE.Vector2(1, 1) },
      uTrapsVaryFreq:         { value: 1 },
      uTrapsTilt:             { value: 0 },
      uTrapsTiltFreq:         { value: 1 },
      uTrapsOutline:          { value: 0 },
      uTrapsOutlineFreq:      { value: 1 },
      uTrapsErosion:          { value: new THREE.Vector2(1, 1) },
      uBiomeLandFloor:        { value: 0 },
      uBiomeSeaRaw:           { value: 0 },
      uPaintEnabled:          { value: 0 },
      uPaintTex0:             { value: null },
      uPaintTex1:             { value: null },
      uPaintTex2:             { value: null },
      uPaintTex3:             { value: null },
      uPaintCenter:           { value: new THREE.Vector3(0, 1, 0) },
      uPaintEast:             { value: new THREE.Vector3(1, 0, 0) },
      uPaintSouth:            { value: new THREE.Vector3(0, 0, 1) },
      uPaintSize:             { value: 1 },
      uPaintStep:             { value: 1 },
      uLoopGuard:             { value: 0 },
      uBiomeGridTex:          { value: null },
      uBiomeGridSize:         { value: TerrainPatchBaker.BIOME_GRID_SIZE },
    }, { BIOME_EDGES_PER_ROW, BIOME_MAX, BIOME_OCEAN });

    // Same shader and uniforms as the elevation pass, other main (BIOME_GRID_PASS).
    this.biomeGridMaterial = new THREE.ShaderMaterial({
      glslVersion:    THREE.GLSL3,
      defines:        { BIOME_EDGES_PER_ROW, BIOME_MAX, BIOME_OCEAN, BIOME_GRID_PASS: 1 },
      uniforms:       this.elevationMaterial.uniforms,
      vertexShader:   patchBakeVert,
      fragmentShader: elevationComputeFrag,
      depthTest:      false,
      depthWrite:     false,
    });

    this.gradientMaterial = make(elevationGradientFrag, {
      uRawTex: { value: null },
      uAttrIn: { value: null },
      uBaseIn: { value: null },
    });

    this.emptyFloatTexture = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
    this.emptyFloatTexture.needsUpdate = true;

    this.treeMaterial = make(treeDensityComputeFrag, {
      uElevTex:       { value: null },
      uAttrTex:       { value: null },
      ...Object.fromEntries(TREE_DENSITY_SHARED.map((name) => [name, { value: 0 }])),
    }, { GRASS_HEIGHT: TERRAIN_GRASS_HEIGHT.toFixed(2) });

    this.bumpMaterial = make(bumpComputeFrag, {
      uWaterNormalFreq: { value: 1 },
      uTreeBumpFreq:    { value: 1 },
    });

    this.detailMaterial = make(detailNoiseComputeFrag, {});

    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.elevationMaterial);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  // ── Patch lifecycle ─────────────────────────────────────────────────────────

  /**
   * Allocates the GPU resources of a patch.  Nothing is baked yet — call
   * bakeAll (or the individual passes) afterwards.
   */
  createPatch(domain: PatchDomain, resolution: PatchBakeResolution): BakedPatch {
    // The elevation bake reaches one texel beyond the patch edges.
    if (domain.margin < TerrainPatchBaker.domainMargin(domain.res, resolution.elevation)) {
      throw new Error('TerrainPatchBaker: the patch domain margin is too small for the elevation resolution');
    }
    const dirSide = domain.res + 2 * domain.margin;
    const dirTexture = new THREE.DataTexture(
      domain.dirs as Float32Array<ArrayBuffer>, dirSide, dirSide,
      THREE.RGBAFormat, THREE.FloatType,
    );
    dirTexture.minFilter = THREE.LinearFilter;
    dirTexture.magFilter = THREE.LinearFilter;
    dirTexture.generateMipmaps = false;
    dirTexture.needsUpdate = true;

    return {
      domain,
      resolution: { ...resolution },
      dirTexture,
      biomeGridTarget: this.acquireTarget(
        TerrainPatchBaker.BIOME_GRID_SIZE + 2 * TerrainPatchBaker.BIOME_GRID_BORDER, 1, THREE.FloatType),
      elevationTarget: this.acquireTarget(resolution.elevation, 3, THREE.FloatType),
      treeTarget:      this.acquireTarget(resolution.elevation, 1, THREE.HalfFloatType),
      bumpTarget:      this.acquireTarget(resolution.bump, 2, THREE.HalfFloatType),
      detailTarget:    null,
      biomes:          { defaultBiome: BIOME_STANDARD, edgeCount: 0, edgeTexture: null },
      paint:           null,
    };
  }

  /**
   * Sets the painted parameter maps of a patch (null = none).  The textures stay
   * owned by the caller.  Takes effect at the next elevation bake.
   */
  setPaint(patch: BakedPatch, paint: PatchPaintMaps | null): void {
    patch.paint = paint;
  }

  /**
   * Sets the biome layout of a patch (null = all standard).  Takes effect at
   * the next elevation bake.
   */
  setBiomes(patch: BakedPatch, set: BiomeBoundarySet | null): void {
    patch.biomes.edgeTexture?.dispose();
    patch.biomes = {
      defaultBiome: set?.defaultBiome ?? BIOME_STANDARD,
      edgeCount:    set ? biomeEdgeCount(set) : 0,
      edgeTexture:  set ? createBiomeEdgeTexture(set) : null,
    };
  }

  /** Releases the GPU resources of a patch.  Render targets go back to the pool. */
  disposePatch(patch: BakedPatch): void {
    patch.dirTexture.dispose();
    patch.biomes.edgeTexture?.dispose();
    patch.biomes = { defaultBiome: BIOME_STANDARD, edgeCount: 0, edgeTexture: null };
    patch.paint  = null;
    this.releaseTarget(patch.biomeGridTarget);
    this.releaseTarget(patch.elevationTarget);
    this.releaseTarget(patch.treeTarget);
    this.releaseTarget(patch.bumpTarget);
    if (patch.detailTarget) {
      this.releaseTarget(patch.detailTarget);
      patch.detailTarget = null;
    }
  }

  dispose(): void {
    for (const targets of this.targetPool.values()) {
      for (const target of targets) target.dispose();
    }
    this.targetPool.clear();
    this.permTexture?.dispose();
    this.permTexture = null;
    this.emptyFloatTexture.dispose();
    this.elevationMaterial.dispose();
    this.biomeGridMaterial.dispose();
    this.gradientMaterial.dispose();
    this.treeMaterial.dispose();
    this.bumpMaterial.dispose();
    this.detailMaterial.dispose();
    this.quad.geometry.dispose();
  }

  // ── Bake passes ─────────────────────────────────────────────────────────────

  /** Runs every pass the current parameters require. */
  bakeAll(patch: BakedPatch, params: TerrainParams): void {
    this.bakeElevation(patch, params);
    this.bakeBump(patch, params);
    if (params.detailNoiseEnabled) this.bakeDetail(patch, params);
  }

  /**
   * Compiles the noise into the elevation pass: the active noise of the
   * collection (COLLECTION_NOISE), or every biome noise type (BIOME_NOISE_SLOTS).
   */
  private setNoiseDefines(params: TerrainParams): void {
    const collection = params.noiseType in params.collectionNoiseParams ? params.noiseType : undefined;
    const biome      = params.isBiomeNoise ? BIOME_NOISE_TYPES.length : undefined;
    const defines = this.elevationMaterial.defines;
    if (defines.COLLECTION_NOISE === collection && defines.BIOME_NOISE_SLOTS === biome) return;
    if (collection === undefined) delete defines.COLLECTION_NOISE;
    else defines.COLLECTION_NOISE = collection;
    if (biome === undefined) delete defines.BIOME_NOISE_SLOTS;
    else defines.BIOME_NOISE_SLOTS = biome;
    this.elevationMaterial.needsUpdate = true;
  }

  /**
   * Elevation pass, followed by the tree density pass that depends on it.
   * With `rect`, only those texels are re-baked; the rest is kept.
   */
  bakeElevation(patch: BakedPatch, params: TerrainParams, rect?: TexelRect): void {
    const n = patch.resolution.elevation;
    const u = this.elevationMaterial.uniforms;
    this.setCommonUniforms(u, patch, n, params);
    u.uBakeBorder.value = 1;

    this.setNoiseDefines(params);
    u.uPermTex.value          = this.getPermTexture(params.noiseParams.seed);
    u.uNoiseType.value        = params.noiseType;
    u.uNoiseScale.value       = params.noiseParams.scale;
    u.uNoiseOctaves.value     = params.noiseParams.octaves;
    u.uNoisePersistence.value = params.noiseParams.persistence;
    u.uNoiseLacunarity.value  = params.noiseParams.lacunarity;

    // The Gaussian bump is centred on the reference patch anchor; its sigma is
    // expressed relative to half the reference patch size.
    const anchor = tangentFrameFromLatLon(params.anchorLatDeg, params.anchorLonDeg).center;
    (u.uGaussCenter.value as THREE.Vector3).copy(anchor).multiplyScalar(params.planetRadiusUnits);
    u.uGaussSigma.value     = params.gaussianParams.sigma * params.patchSize * 0.5;
    u.uGaussAmplitude.value = params.gaussianParams.amplitude;

    u.uFractalFreq.value       = params.octaveNoiseParams.freq;
    u.uFractalOctaves.value    = params.octaveNoiseParams.octaves;
    u.uFractalLacunarity.value = params.octaveNoiseParams.lacunarity;
    u.uFractalGain.value       = params.octaveNoiseParams.gain;
    u.uFractalAmp.value        = params.octaveNoiseParams.amp;

    const slotParams = BIOME_NOISE_TYPES.map((type) => params.collectionNoiseParams[type] ?? params.fractalNoiseParams);
    u.uBiomeNoiseSlot.value       = params.biomeNoiseSlots();
    u.uBiomeNoiseFreq.value       = slotParams.map((p) => p.freq);
    u.uBiomeNoiseOctaves.value    = slotParams.map((p) => p.octaves);
    u.uBiomeNoiseLacunarity.value = slotParams.map((p) => p.lacunarity);
    u.uBiomeNoiseGain.value       = slotParams.map((p) => p.gain);
    u.uBiomeNoiseAmp.value        = slotParams.map((p) => p.amp);
    (u.uRiftWidth.value as THREE.Vector2).set(params.riftWidthMinKm, params.riftWidthMaxKm).divideScalar(params.kmPerUnit);
    (u.uRiftSteepness.value as THREE.Vector2).set(params.riftSteepnessMin, params.riftSteepnessMax);
    // km → noise units: elevation = 0.5 · amp · noise.
    const riftKmPerUnit = params.elevationAmplitudeKm * 0.5 * params.collectionNoiseParams[NOISE_TYPE_RIFT].amp;
    (u.uRiftDepth.value as THREE.Vector2).set(params.riftDepthMinKm, params.riftDepthMaxKm).divideScalar(riftKmPerUnit);
    u.uRiftCellFreq.value = params.kmPerUnit / params.riftSpacingKm;
    u.uRiftLevels.value = params.riftLevels;
    u.uRiftRelief.value = params.riftPlateauRelief;

    const trapsKmPerUnit = params.elevationAmplitudeKm * 0.5 * params.collectionNoiseParams[NOISE_TYPE_TRAPS].amp;
    u.uTrapsThickness.value = params.trapsThicknessKm / trapsKmPerUnit;
    u.uTrapsRiserWidth.value = params.trapsRiserWidth;
    u.uTrapsTread.value = params.trapsTreadSlope;
    (u.uTrapsStrength.value as THREE.Vector2).set(params.trapsStrengthMin, params.trapsStrengthMax);
    u.uTrapsVaryFreq.value = params.kmPerUnit / params.trapsVariationKm;
    u.uTrapsTilt.value = Math.tan(params.trapsTiltDeg * Math.PI / 180) * params.kmPerUnit / trapsKmPerUnit;
    u.uTrapsTiltFreq.value = params.kmPerUnit / params.trapsTiltKm;
    u.uTrapsOutline.value = params.trapsJaggednessKm / params.kmPerUnit;
    u.uTrapsOutlineFreq.value = params.kmPerUnit / params.trapsJaggednessWavelengthKm;
    (u.uTrapsErosion.value as THREE.Vector2).set(params.trapsTreadErosion, params.trapsRiserErosion);

    u.uErosionEnabled.value        = params.erosionEnabled ? 1 : 0;
    u.uErosionOctaves.value        = params.erosionOctaves;
    u.uErosionScale.value          = params.erosionScale;
    u.uErosionStrength.value       = params.erosionStrength;
    u.uErosionGullyWeight.value    = params.erosionGullyWeight;
    u.uErosionDetail.value         = params.erosionDetail;
    u.uErosionGain.value           = params.erosionGain;
    u.uErosionLacunarity.value     = params.erosionLacunarity;
    u.uErosionCellScale.value      = params.erosionCellScale;
    u.uErosionNormalization.value  = params.erosionNormalization;
    u.uErosionRidgeRounding.value  = params.erosionRidgeRounding;
    u.uErosionCreaseRounding.value = params.erosionCreaseRounding;
    u.uErosionLowering.value       = params.erosionLowering;
    // tan(real slope) per unit of raw noise slope: elevation = raw / 2, relief in km.
    u.uRealSlopeScale.value        = 0.5 * params.elevationAmplitudeKm / params.kmPerUnit;
    u.uGullyMinSlope.value         = Math.tan(params.gullyMinSlopeDeg * Math.PI / 180);

    const biomes = patch.biomes;
    u.uBiomeEdgeTex.value   = biomes.edgeTexture ?? this.emptyFloatTexture;
    u.uBiomeEdgeCount.value = biomes.edgeTexture ? biomes.edgeCount : 0;
    u.uBiomeDefault.value   = biomes.defaultBiome;
    u.uBiomeTransitionKm.value = params.biomeTransitionKm;
    u.uBiomeEdgeNoiseKm.value  = params.biomeBoundaryNoiseKm;
    u.uBiomeEdgeNoiseLambdaKm.value = params.biomeBoundaryNoiseWavelengthKm;
    u.uBiomeKmPerUnit.value = params.kmPerUnit;
    u.uBiomeParamNoise.value = this.biomeParamsFromNoise ? 1 : 0;
    const elev = params.biomeElevationParams();
    u.uBiomeOceanFloor.value = elev.oceanFloor;
    u.uBiomeBaseLevel.value  = elev.level;
    u.uBiomeAmpScale.value   = elev.ampScale;
    u.uBiomeLandFloor.value  = elev.landFloor;
    u.uBiomeSeaRaw.value    = params.seaLevel - params.elevationOffset;

    const paint = patch.paint;
    u.uPaintEnabled.value = paint ? 1 : 0;
    u.uPaintTex0.value    = paint?.textures[0] ?? this.emptyFloatTexture;
    u.uPaintTex1.value    = paint?.textures[1] ?? this.emptyFloatTexture;
    u.uPaintTex2.value    = paint?.textures[2] ?? this.emptyFloatTexture;
    u.uPaintTex3.value    = paint?.textures[3] ?? this.emptyFloatTexture;
    if (paint) {
      (u.uPaintCenter.value as THREE.Vector3).copy(paint.frame.center);
      (u.uPaintEast.value   as THREE.Vector3).copy(paint.frame.east);
      (u.uPaintSouth.value  as THREE.Vector3).copy(paint.frame.south);
      u.uPaintSize.value = paint.sizeRadii;
      u.uPaintStep.value = paint.stepUnits;
    }

    // Biome grid (always the whole patch), then the terrain on the patch grid
    // + a one-texel ring, into a scratch target; the rect grows by that ring
    // (scratch texel = patch texel + 1).
    this.setCommonUniforms(u, patch, TerrainPatchBaker.BIOME_GRID_SIZE, params);
    u.uBakeBorder.value = TerrainPatchBaker.BIOME_GRID_BORDER;
    this.render(this.biomeGridMaterial, patch.biomeGridTarget);

    this.setCommonUniforms(u, patch, n, params);
    u.uBakeBorder.value = 1;
    u.uBiomeGridTex.value = patch.biomeGridTarget.texture;
    const scratch = this.acquireTarget(n + 2, 3, THREE.FloatType);
    const scratchRect = rect && { x: rect.x, y: rect.y, w: rect.w + 2, h: rect.h + 2 };
    this.render(this.elevationMaterial, scratch, scratchRect);

    // Gradient from the neighbouring texels, and the final textures.
    const g = this.gradientMaterial.uniforms;
    this.setCommonUniforms(g, patch, n, params);
    g.uRawTex.value = scratch.textures[0];
    g.uAttrIn.value = scratch.textures[1];
    g.uBaseIn.value = scratch.textures[2];
    this.render(this.gradientMaterial, patch.elevationTarget, rect);
    this.releaseTarget(scratch);

    this.bakeTreeDensity(patch, params, rect);
  }

  /** Tree density pass.  Cheap: reads the elevation textures, no terrain noise. */
  bakeTreeDensity(patch: BakedPatch, params: TerrainParams, rect?: TexelRect): void {
    const u = this.treeMaterial.uniforms;
    this.setCommonUniforms(u, patch, patch.resolution.elevation, params);

    u.uElevTex.value       = patch.elevationTarget.textures[0];
    u.uAttrTex.value       = patch.elevationTarget.textures[1];
    copySharedValues(u, TREE_DENSITY_SHARED, params);

    this.render(this.treeMaterial, patch.treeTarget, rect);
  }

  /** Water wave gradient + tree canopy tilt. */
  bakeBump(patch: BakedPatch, params: TerrainParams): void {
    const u = this.bumpMaterial.uniforms;
    this.setCommonUniforms(u, patch, patch.resolution.bump, params);
    u.uWaterNormalFreq.value = params.terrainColors.waterNormalFreq;
    u.uTreeBumpFreq.value    = params.treeBumpFreq;
    this.render(this.bumpMaterial, patch.bumpTarget);
  }

  /** Detail noise.  Allocates the target on first use. */
  bakeDetail(patch: BakedPatch, params: TerrainParams): void {
    if (!patch.detailTarget) {
      patch.detailTarget = this.acquireTarget(patch.resolution.detail, 1, THREE.HalfFloatType);
    }
    const u = this.detailMaterial.uniforms;
    this.setCommonUniforms(u, patch, patch.resolution.detail, params);
    this.render(this.detailMaterial, patch.detailTarget);
  }

  // ── CPU access ──────────────────────────────────────────────────────────────

  /**
   * Reads the elevation texture back to the CPU.
   * Returns RGBA floats, row-major, `resolution.elevation` texels per side
   * (or the texels of `rect`, rect.w per row):
   *   R = raw elevation [0, 1] (before the elevation offset), GBA = surface gradient.
   * This stalls the GPU pipeline — call it sparingly, not every frame.
   */
  readElevation(patch: BakedPatch, rect?: TexelRect): Float32Array {
    const n = patch.resolution.elevation;
    const r = rect ?? { x: 0, y: 0, w: n, h: n };
    const buffer = new Float32Array(r.w * r.h * 4);
    this.renderer.readRenderTargetPixels(patch.elevationTarget, r.x, r.y, r.w, r.h, buffer);
    return buffer;
  }

  /**
   * CPU copy of the attribute texture (the elevation pass's second target):
   * R = ridge map, G = erosion depth (packed), B = ocean biome weight,
   * A = noise elevation before painting and erosion.  RGBA floats, n × n.
   */
  readAttributes(patch: BakedPatch): Float32Array {
    const n = patch.resolution.elevation;
    const buffer = new Float32Array(n * n * 4);
    // readRenderTargetPixels reads the first target only: select the second.
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const previous = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(patch.elevationTarget);
    gl.readBuffer(gl.COLOR_ATTACHMENT1);
    gl.readPixels(0, 0, n, n, gl.RGBA, gl.FLOAT, buffer);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    this.renderer.setRenderTarget(previous);
    return buffer;
  }

  /**
   * Nominal spacing of the baked samples of a texture of the given size, terrain units.
   * Derived from the nominal patch size, so it is the same for every patch of a
   * quadtree level (see PatchDomain.nominalArc).
   */
  static texelSize(patch: BakedPatch, texels: number, params: TerrainParams): number {
    return patchNominalSize(patch.domain, params.planetRadiusUnits) / Math.max(texels - 1, 1);
  }

  // ── private ─────────────────────────────────────────────────────────────────

  private setCommonUniforms(
    u: Record<string, THREE.IUniform>, patch: BakedPatch, texels: number, params: TerrainParams,
  ): void {
    const texel = TerrainPatchBaker.texelSize(patch, texels, params);
    u.uDirTex.value = patch.dirTexture;
    u.uDirMargin.value = patch.domain.margin;
    (u.uBakeSize.value as THREE.Vector2).set(texels, texels);
    u.uBakeBorder.value = 0;
    u.uPlanetRadius.value = params.planetRadiusUnits;
    u.uTexelSize.value    = texel;
    u.uBandTexel.value    = params.bandLimit ? texel : 0;
  }

  /** Renders the full-target quad; with `rect`, only those texels (scissor, clear included). */
  private render(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget, rect?: TexelRect): void {
    const renderer = this.renderer;
    const prevTarget    = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;

    this.quad.material = material;
    renderer.autoClear = true;
    if (rect) target.scissor.set(rect.x, rect.y, rect.w, rect.h);
    target.scissorTest = !!rect;
    renderer.setRenderTarget(target);
    renderer.render(this.scene, this.camera);
    target.scissorTest = false;
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
  }

  /**
   * Elevation needs full float precision; the shading signals (tree density,
   * bump, detail) are stored as half floats to halve their memory.
   */
  private acquireTarget(size: number, count: number, type: THREE.TextureDataType): THREE.WebGLRenderTarget {
    const pooled = this.targetPool.get(`${size}:${count}:${type}`)?.pop();
    if (pooled) return pooled;

    return new THREE.WebGLRenderTarget(size, size, {
      count,
      type,
      format:          THREE.RGBAFormat,
      minFilter:       THREE.LinearFilter,
      magFilter:       THREE.LinearFilter,
      wrapS:           THREE.ClampToEdgeWrapping,
      wrapT:           THREE.ClampToEdgeWrapping,
      generateMipmaps: false,
      depthBuffer:     false,
      stencilBuffer:   false,
    });
  }

  private releaseTarget(target: THREE.WebGLRenderTarget): void {
    const key = `${target.width}:${target.textures.length}:${target.texture.type}`;
    let list = this.targetPool.get(key);
    if (!list) {
      list = [];
      this.targetPool.set(key, list);
    }
    // Keep the pool bounded; anything beyond is freed.
    if (list.length < TerrainPatchBaker.MAX_POOLED_TARGETS) list.push(target);
    else target.dispose();
  }

  private static readonly MAX_POOLED_TARGETS = 64;

  private getPermTexture(seed: number): THREE.DataTexture {
    if (this.permTexture && this.permSeed === seed) return this.permTexture;

    this.permTexture?.dispose();
    const data = new Float32Array(new PerlinNoise3D(seed).getPermutation256());
    const tex = new THREE.DataTexture(data, 256, 1, THREE.RedFormat, THREE.FloatType);
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;

    this.permTexture = tex;
    this.permSeed    = seed;
    return tex;
  }
}
