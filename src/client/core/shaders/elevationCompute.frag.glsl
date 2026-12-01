// Elevation compute shader body — GPU bake pass (GLSL ES 3.0 fragment).
//
// Static pass: elevation data only — no classification, no tree density.
//
// Each texel is evaluated at a 3D position on the planet (see patchBake.glsl),
// so the result does not depend on the shape of the patch grid.
//
// MRT output:
//   location 0 — elevation texture
//     R = rawElev [0,1]   GBA = surface gradient (3D tangent vector, per terrain unit)
//   location 1 — attribute texture
//     R = ridgeMap [-1,1]  G = erosionDepth packed (×0.5+0.5)
//     B = ocean weight [0,1]
//     A = noise elevation alone, before painting and erosion [0,1] (shown by the
//         Shaders-tab paint layer of the base elevation)
//   location 2 — base elevation texture
//     R = effective base elevation: the blended base level through the biome
//         profile (coast ramp, ocean floor), i.e. the terrain without noise
//     G = effective noise amp: Amp (painted or panel) × blended biome amp scale
//
// Biomes (see biome.glsl): the noise elevation is blended with the per-biome
// parameters across the biome boundaries of the patch.
// The gradient is taken on the blended elevation, so transitions shade correctly.
//
// Paintable parameters (see paintMaps.glsl): on the Shaders tab the user can
// paint per-location values of the elevation and erosion parameters.
//
// Used as the fragment shader of a GLSL3 THREE.ShaderMaterial (TerrainPatchBaker).
//
// Defines (TerrainPatchBaker): BIOME_EDGES_PER_ROW, BIOME_MAX, BIOME_OCEAN.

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
#include "../noise/noiseLadder.glsl"
#include "erosion3.glsl"
#include "terrain.glsl"
#include "paintMaps.glsl"
#include "terrainNoise.glsl"
#include "biome.glsl"

void main() {
  vec3 up = patchBakeDir();
  vec3 P  = up * uPlanetRadius;

  // Sample 0 is the texel itself; samples 1..4 are the central differences of
  // the surface gradient, along an orthonormal tangent basis, taken on the
  // biome-blended elevation so transitions shade correctly.  The step is the
  // texel footprint, so the gradient matches what the grid resolves.
  vec3 t1, t2;
  terrainTangentBasis(up, t1, t2);
  float h = max(uTexelSize, 1e-6);

  // Biome boundary query first: the blended base level and amp scale feed the noise.
  int   own[5];
  float coast[5], W[5], level[5], ampScale[5];
  for (int k = 0; k < 5 + uLoopGuard; k++) {
    float s   = (k == 1 || k == 3) ? -1.0 : 1.0;
    vec3  off = k == 0 ? vec3(0.0) : (k < 3 ? t1 : t2) * (s * h);
    int bo; float bc, bw; float bd[BIOME_MAX];
    biomeLocate(normalize(P + off), bo, bc, bw, bd);
    own[k] = bo; coast[k] = bc; W[k] = bw;
    level[k]    = biomeBlend(uBiomeBaseLevel, bo, bw, bd);
    ampScale[k] = biomeBlend(uBiomeAmpScale,  bo, bw, bd);
  }
  vec3 levelSlope = (t1 * (level[2] - level[1]) + t2 * (level[4] - level[3])) / (2.0 * h);

  float rawElev = 0.0, ridge = 0.0, erosionDepth = 0.0, baseNoise = 0.0;
  float relief = 0.0, oceanWeight = 0.0;
  float d1 = 0.0, d2 = 0.0;   // (right - left), (up - down)
  for (int k = 0; k < 5 + uLoopGuard; k++) {
    float s   = (k == 1 || k == 3) ? -1.0 : 1.0;
    vec3  off = k == 0 ? vec3(0.0) : (k < 3 ? t1 : t2) * (s * h);
    float e, r, ed, bn, b, rl, ow;
    computeElevation(P + off, up, level[k], levelSlope, ampScale[k], e, r, ed, bn);
    biomeSample(own[k], coast[k], W[k], e, b, rl, ow);
    if (k == 0) {
      rawElev = b; ridge = r; erosionDepth = ed; baseNoise = bn;
      relief = rl; oceanWeight = ow;
    } else if (k < 3) {
      d1 += s * b;
    } else {
      d2 += s * b;
    }
  }
  vec3 grad = (t1 * d1 + t2 * d2) / (2.0 * h);

  fragColor = packElevationChannel(rawElev, grad);
  fragAttr  = vec4(ridge * relief, erosionDepth * relief * 0.5 + 0.5, oceanWeight, baseNoise);

  float baseElev, baseRelief, baseOcean;
  biomeSample(own[0], coast[0], W[0], level[0], baseElev, baseRelief, baseOcean);
  fragBase = vec4(baseElev, paintLayer0(P).w * ampScale[0], 0.0, 1.0);
}
