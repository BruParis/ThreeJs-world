// Elevation compute shader body — GPU bake pass (GLSL ES 3.0 fragment).
//
// Static pass: elevation data only — no classification, no tree density.
//
// Each texel is evaluated at a 3D position on the planet (see patchBake.glsl),
// so the result does not depend on the shape of the patch grid.
//
// The terrain is evaluated on the patch grid plus a ring of one texel around
// it (uBakeBorder = 1).  The surface gradient is then taken
// from the neighbouring texels by the gradient pass (elevationGradient.frag.glsl),
// which also writes the final textures.
//
// MRT output (texture of uBakeSize + 2 texels per side):
//   location 0 — R = rawElev [0,1] (GBA unused)
//   location 1 — attribute texture
//     R = ridgeMap [-1,1]  G = erosionDepth packed (×0.5+0.5)
//     B = ocean weight [0,1]
//     A = noise elevation alone, before painting and erosion [0,1] (shown by the
//         Terrain-tab paint layer of the base elevation)
//   location 2 — base elevation texture
//     R = effective base elevation: the blended base level through the biome
//         profile (coast ramp, ocean floor), i.e. the terrain without noise
//     G = effective noise amp: Amp (painted or panel) × blended biome amp scale
//
// Biomes (see biome.glsl): the noise elevation is blended with the per-biome
// parameters across the biome boundaries of the patch.
//
// Paintable parameters (see paintMaps.glsl): on the Terrain tab the user can
// paint per-location values of the elevation and erosion parameters.
//
// Used as the fragment shader of a GLSL3 THREE.ShaderMaterial (TerrainPatchBaker).
//
// With BIOME_GRID_PASS defined, the shader is the biome grid pass instead
// (location 0: R = blended base level, G = blended amp scale, B = distance to
// the nearest boundary, radians).
//
// Defines (TerrainPatchBaker): BIOME_EDGES_PER_ROW, BIOME_MAX, BIOME_OCEAN, BIOME_GRID_PASS,
// COLLECTION_NOISE (the noise type, when it belongs to noiseCollection3.glsl),
// BIOME_NOISE_SLOTS (number of biome noise types, with the Biome noise type).

#include "terrainSample.glsl"
#include "patchBake.glsl"

uniform int   uNoiseType;
uniform float uNoiseScale;
uniform int   uNoiseOctaves;
uniform float uNoisePersistence;
uniform float uNoiseLacunarity;
uniform vec3  uGaussCenter;
uniform float uGaussSigma;
uniform float uGaussAmplitude;
uniform float uFractalFreq;
uniform int   uFractalOctaves;
uniform float uFractalLacunarity;
uniform float uFractalGain;
uniform float uFractalAmp;
// Biome noise (BIOME_NOISE_SLOTS): noise type and parameters of each slot.
#ifdef BIOME_NOISE_SLOTS
uniform int   uBiomeNoiseType[BIOME_NOISE_SLOTS];
uniform float uBiomeNoiseFreq[BIOME_NOISE_SLOTS];
uniform int   uBiomeNoiseOctaves[BIOME_NOISE_SLOTS];
uniform float uBiomeNoiseLacunarity[BIOME_NOISE_SLOTS];
uniform float uBiomeNoiseGain[BIOME_NOISE_SLOTS];
uniform float uBiomeNoiseAmp[BIOME_NOISE_SLOTS];
#endif
uniform int   uErosionEnabled;
uniform int   uErosionOctaves;
uniform float uErosionScale;
uniform float uErosionStrength;
uniform float uErosionGullyWeight;
uniform float uErosionDetail;
uniform float uErosionGain;
uniform float uErosionLacunarity;
uniform float uErosionCellScale;
uniform float uErosionNormalization;
uniform float uErosionRidgeRounding;
uniform float uErosionCreaseRounding;
uniform float uErosionLowering;
uniform float uRealSlopeScale;      // tan(real slope) per unit of raw noise slope
uniform float uGullyMinSlope;       // tan(real slope) from which the gullies are full
// Biome transitions (km), read through paintLayer3.
uniform float uBiomeTransitionKm;
uniform float uBiomeEdgeNoiseKm;
uniform float uBiomeEdgeNoiseLambdaKm;
// Always 0.  Added to the bound of loops that repeat the whole terrain pipeline
// (finite differences) so the compiler cannot unroll them: unrolled, the
// pipeline is inlined once per sample and the program gets too big for some
// drivers (link fails with an empty info log).
uniform int   uLoopGuard;

layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 fragAttr;
layout(location = 2) out vec4 fragBase;

#include "../noise/simplex.glsl"
#include "../noise/perlin.glsl"
#include "../noise/fractalNoise3.glsl"
#if defined(COLLECTION_NOISE) || defined(BIOME_NOISE_SLOTS)
#include "../noise/noiseCollection3.glsl"
#endif
#include "../noise/noiseLadder.glsl"
#include "erosion3.glsl"
#include "terrain.glsl"
#include "paintMaps.glsl"
#include "terrainNoise.glsl"
#include "biome.glsl"

// Biome grid (see TerrainPatchBaker): blended base level, amp scale and
// distance to the nearest boundary on a coarse grid of the patch, read
// bilinearly.  The base level slope is the
// central difference of the grid over one grid step.
uniform sampler2D uBiomeGridTex;    // r = base level, g = amp scale, b = boundary distance

// Grid points beyond each patch edge: reaches one grid step beyond the ring
// texel of the elevation pass.  Keep in sync with TerrainPatchBaker.
const float BIOME_GRID_BORDER = 2.0;

#ifdef BIOME_GRID_PASS

void main() {
  int own; float coast, W; float dist[BIOME_MAX];
  biomeLocate(patchBakeDir(), -1.0, own, coast, W, dist);
  fragColor = vec4(biomeBlend(uBiomeBaseLevel, own, W, dist), biomeBlend(uBiomeAmpScale, own, W, dist), dist[own], 1.0);
  fragAttr  = vec4(0.0);
  fragBase  = vec4(0.0);
}

#else

// Biome grid at the patch grid point `texel` of the elevation pass.
vec3 biomeGridAt(vec2 texel) {
  vec2 g = texel / max(uBakeSize - 1.0, vec2(1.0)) * (uBiomeGridSize - 1.0) + BIOME_GRID_BORDER;
  return texture(uBiomeGridTex, (g + 0.5) / (uBiomeGridSize + 2.0 * BIOME_GRID_BORDER)).rgb;
}

void main() {
  vec3 up = patchBakeDir();
  vec3 P  = up * uPlanetRadius;

  // Base level, its slope and the amp scale, from the biome grid.
  vec2  texel = gl_FragCoord.xy - 0.5 - uBakeBorder;
  float step  = (uBakeSize.x - 1.0) / max(uBiomeGridSize - 1.0, 1.0);   // one grid step, texels
  vec3  grid  = biomeGridAt(texel);
  float dA = biomeGridAt(texel + vec2(step, 0.0)).r - biomeGridAt(texel - vec2(step, 0.0)).r;
  float dB = biomeGridAt(texel + vec2(0.0, step)).r - biomeGridAt(texel - vec2(0.0, step)).r;
  float level      = grid.r;
  float ampScale   = grid.g;
  vec3  levelSlope = patchBakeGradient(texel, step, dA, dB);

  // Coastline.
  int own; float coast, W; float dist[BIOME_MAX];
  biomeLocate(up, grid.b, own, coast, W, dist);
#ifdef BIOME_NOISE_SLOTS
  biomeNoiseWeights(own, W, dist, biomeNoiseWeight);
#endif

  // Terrain.
  float e, ridge, erosionDepth, baseNoise, rawElev, relief, oceanWeight;
  computeElevation(P, up, level, levelSlope, ampScale, e, ridge, erosionDepth, baseNoise);
  biomeSample(own, coast, W, e, rawElev, relief, oceanWeight);

  fragColor = vec4(rawElev, 0.0, 0.0, 1.0);
  fragAttr  = vec4(ridge * relief, erosionDepth * relief * 0.5 + 0.5, oceanWeight, baseNoise);

  float baseElev, baseRelief, baseOcean;
  biomeSample(own, coast, W, level, baseElev, baseRelief, baseOcean);
  fragBase = vec4(baseElev, noiseAmp(P) * ampScale, 0.0, 1.0);
}

#endif
