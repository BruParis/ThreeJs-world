// Biome blending — per-texel biome elevation from the boundary arcs of a patch.
//
// The boundaries come from core/terrain/BiomeBoundaries (packed edge texture).
// For a point p on the planet:
//   1. p is displaced by a small band-limited noise (domain warp), so the
//      straight boundary arcs become natural, irregular coastlines.  Each
//      octave fades out with the distance to the boundary (biomeWarp).
//   2. The nearest boundary arc gives the biome p is in (its side of the arc).
//      When the nearest point is an arc end shared by several arcs (a corner),
//      the arc leaving that corner closest in direction to p wins.
//   3. For every other biome b, dist[b] = distance to the nearest arc touching b.
//
// Transitions, over the half-width W:
//   land ↔ land : weights 1 - smoothstep(0, W, dist[b]), normalised.
//   land ↔ ocean: s = distance to the nearest coast arc
//     land  : h = sea + (e - sea)     * smoothstep(0, W, s)   (e: terrain at the land base level)
//     ocean : h = sea - (sea - floor) * shelf(s / W)
//
// W is read on the boundary, at the arc point nearest to p, not at p.
//
// Per-biome parameters (base level, amp scale, …): one float[BIOME_MAX] of
// values per parameter, indexed by biome id, blended by biomeBlend: across land
// boundaries with the land weights above; the ocean takes its own value, with
// no transition.  The base level (elevation of the noise mean) is fed to the
// noise before erosion, so a step between two levels becomes an eroded slope.
//
// Distances are chord lengths on the unit sphere (≈ radians).
//
// Exposes:
//   void  biomeLocate(vec3 dir, float fadeDist, out int own, out float coast, out float W, out float dist[BIOME_MAX])
//   float biomeBlend(float values[BIOME_MAX], int own, float W, float dist[BIOME_MAX])
//   void  biomeNoiseWeights(int own, float W, float dist[BIOME_MAX], out float w[BIOME_NOISE_SLOTS])
//     (with BIOME_NOISE_SLOTS)
//   void  biomeSample(int own, float coast, float W, float e,
//                     out float elev, out float relief, out float oceanWeight)
//
// Requires in scope: snoise, terrainBandWeight, noiseLadder, uPlanetRadius,
// uBandTexel, paintLayer3 (when uBiomeParamNoise == 0) (y = transition width km, z = edge noise km, w = edge noise λ km).
//
// Defines: BIOME_EDGES_PER_ROW, BIOME_MAX, BIOME_OCEAN

uniform highp sampler2D uBiomeEdgeTex;
uniform int   uBiomeEdgeCount;   // 0 → the whole patch is uBiomeDefault
uniform int   uBiomeDefault;
uniform float uBiomeKmToRad;     // 1 / planet radius in km
uniform float uBiomeKmPerUnit;   // km per terrain unit
// 1: transition width, edge noise and λ from a noise over [min, max] (World
// tab), 0: from paintLayer3.  Vectors: (width, edge noise, λ), km.
uniform int   uBiomeParamNoise;
uniform vec3  uBiomeParamMin;
uniform vec3  uBiomeParamMax;

// Ocean floor, raw elevation.
uniform float uBiomeOceanFloor;
// Per-biome parameters fed to computeElevation, blended with biomeBlend:
//   base level — elevation of the noise mean (pivot of the erosion)
//   amp scale  — multiplier of the noise amp (ocean: 0)
uniform float uBiomeBaseLevel[BIOME_MAX];
uniform float uBiomeAmpScale[BIOME_MAX];
// Land biomes: minimum elevation above sea level (raw).
uniform float uBiomeLandFloor;
#ifdef BIOME_NOISE_SLOTS
// Noise slot of each biome (uBiomeNoiseType, elevationCompute.frag.glsl).
uniform int   uBiomeNoiseSlot[BIOME_MAX];
#endif

uniform float uBiomeSeaRaw;      // sea level, raw elevation (seaLevel - offset)
uniform float uBiomeGridSize;    // biome grid points per side over the patch

// Boundary noise: fractal, from Noise λ down to the texel size.  λ is
// paintable, so the octaves follow a noise ladder (noiseLadder.glsl).
const int   BIOME_WARP_OCTAVES = 10;
const float BIOME_WARP_REF_KM  = 300.0;   // ladder anchor: λ = 300 / 2^n is the plain fractal

// Transition width, edge noise and λ (km) at dir.  Each has its own smooth
// noise (distinct offsets), much coarser than λ so it never shows as a pattern.
const float BIOME_PARAM_NOISE_KM = 2000.0;

vec3 biomeParams(vec3 dir) {
  if (uBiomeParamNoise == 0) return paintLayer3(dir * uPlanetRadius).yzw;
  vec3 q = dir * uPlanetRadius * (uBiomeKmPerUnit / BIOME_PARAM_NOISE_KM);
  vec3 t;
  // uLoopGuard: not unrolled, snoise compiled once (shader size).
  for (int c = 0; c < 3 + uLoopGuard; c++) {
    vec3  off = c == 0 ? vec3(71.3, -23.9, 45.1) : (c == 1 ? vec3(-37.7, 59.2, 13.4) : vec3(18.6, 33.1, -64.8));
    float n   = (snoise(q + off) + 0.5 * snoise(2.0 * q + off)) / 1.5;
    t[c] = smoothstep(-0.6, 0.6, n);   // full range reached
  }
  return mix(uBiomeParamMin, uBiomeParamMax, t);
}

// Domain warp of dir.  Each octave fades with fadeDist, the distance to the
// nearest boundary (radians, < 0: no fade): full up to reach·λ, gone at
// 2·reach·λ, λ being the octave wavelength (at least one biome grid step).
// reach·λ bounds how far the octave and the finer ones move the point, plus λ:
// √3 bounds the length of the 3-component noise, 2 = 1 / (1 - gain), and
// amp / λ is the same for every octave since gain · lacunarity = 1.
// TODO: make the lacunarity (2) and gain (0.5) tunable parameters from the GUI.
vec3 biomeWarp(vec3 dir, float warpAmp, float lambdaKm, float fadeDist) {
  if (warpAmp <= 0.0) return dir;
  NoiseLadder L = noiseLadder(uBiomeKmPerUnit / BIOME_WARP_REF_KM, 2.0, uBiomeKmPerUnit / max(lambdaKm, 1e-3),
                              0.5, BIOME_WARP_OCTAVES);
  float norm     = noiseLadderNorm(L);
  float reach    = 1.0 + 2.0 * sqrt(3.0) * warpAmp / (norm * max(lambdaKm, 1e-3) * uBiomeKmToRad);
  float gridStep = uTexelSize * (uBakeSize.x - 1.0) / max(uBiomeGridSize - 1.0, 1.0) / uPlanetRadius;
  vec3 P = dir * uPlanetRadius;
  vec3 w = vec3(0.0);
  // uLoopGuard: loops not unrolled, snoise compiled once (shader size).
  for (int i = 0; i < NOISE_LADDER_RUNGS(L) + uLoopGuard; i++) {
    int   k    = L.first + i;
    float freq = noiseLadderFreq(L, k);
    float bw   = terrainBandWeight(1.0 / freq, uBandTexel);
    if (bw <= 0.0) break;   // finer rungs are not resolved either
    float env  = noiseLadderWeight(L, k);
    if (env <= 0.0) continue;
    float lambda = max(1.0 / (freq * uPlanetRadius), gridStep);
    float fade   = 1.0 - smoothstep(reach * lambda, 2.0 * reach * lambda, fadeDist);
    if (fade <= 0.0) break;   // finer rungs fade out closer to the boundary
    vec3 q = P * freq;
    for (int c = 0; c < 3 + uLoopGuard; c++) {
      vec3 off = c == 0 ? vec3(0.0) : (c == 1 ? vec3(31.41, 17.13, 5.93) : vec3(-11.37, 47.29, 23.81));
      w[c] += fade * env * bw * snoise(q + off);
    }
  }
  // Normalised over all octaves, resolved or not: seamless across LOD levels.
  return normalize(dir + w * (warpAmp / norm));
}

// Boundary query at dir: the biome dir is in (own), the distance to the
// nearest coast arc (coast), the transition half-width W and, per biome, the
// distance to the nearest arc touching it (dist; dist[own] is the distance to
// the nearest boundary).  fadeDist: see biomeWarp.
void biomeLocate(vec3 dir, float fadeDist, out int own, out float coast, out float W, out float dist[BIOME_MAX]) {
  vec3  params  = biomeParams(dir);
  float warpAmp = max(params.y, 0.0) * uBiomeKmToRad;

  own   = uBiomeDefault;
  coast = 1e9;
  vec3  footCoast = dir;   // nearest point on the nearest coast arc
  vec3  footBest  = dir;   // nearest point on the nearest arc (any kind)
  for (int b = 0; b < BIOME_MAX; b++) dist[b] = 1e9;

  if (uBiomeEdgeCount > 0) {
    vec3 p = biomeWarp(dir, warpAmp, params.z, fadeDist);

    float best    = 1e9;
    float bestKey = -2.0;
    for (int i = 0; i < uBiomeEdgeCount; i++) {
      ivec2 ca = ivec2(i % BIOME_EDGES_PER_ROW, 2 * (i / BIOME_EDGES_PER_ROW));
      vec4 A = texelFetch(uBiomeEdgeTex, ca, 0);
      vec4 B = texelFetch(uBiomeEdgeTex, ca + ivec2(0, 1), 0);
      vec3 a = A.xyz;
      vec3 b = B.xyz;
      int  left  = int(A.w + 0.5);
      int  right = int(B.w + 0.5);

      vec3  n    = normalize(cross(a, b));
      float side = dot(n, p);
      vec3  ta   = cross(n, a);   // tangent at a, towards b
      vec3  tb   = cross(b, n);   // tangent at b, towards a

      float d;
      vec3  foot;
      float key = 2.0;            // interior point: never tied in practice
      if (dot(p, ta) < 0.0) {
        d    = length(p - a);
        foot = a;
        vec3 t = p - a * dot(p, a);
        key = dot(t, ta) / max(length(t), 1e-12);
      } else if (dot(p, tb) < 0.0) {
        d    = length(p - b);
        foot = b;
        vec3 t = p - b * dot(p, b);
        key = dot(t, tb) / max(length(t), 1e-12);
      } else {
        d    = abs(side);
        foot = normalize(p - n * side);
      }

      if (d < best - 1e-9 || (d <= best + 1e-9 && key > bestKey)) {
        best     = d;
        bestKey  = key;
        own      = side >= 0.0 ? left : right;
        footBest = foot;
      }
      dist[left]  = min(dist[left],  d);
      dist[right] = min(dist[right], d);
      if ((left == BIOME_OCEAN) != (right == BIOME_OCEAN) && d < coast) {
        coast     = d;
        footCoast = foot;
      }
    }
  }

  // Half-width, read on the boundary: on the coast if there is one.
  vec3 foot = coast < 1e8 ? footCoast : footBest;
  W = max(0.5 * biomeParams(foot).x * uBiomeKmToRad, 1e-9);
}

// Value of a per-biome parameter at the point located by biomeLocate: the
// land values blended across land boundaries (weight 1 for the own biome,
// 1 - smoothstep(0, W, dist[b]) for the others); in the ocean, the ocean value.
float biomeBlend(float values[BIOME_MAX], int own, float W, float dist[BIOME_MAX]) {
  if (own == BIOME_OCEAN) return values[BIOME_OCEAN];
  float sum = 0.0, wsum = 0.0;
  for (int b = 0; b < BIOME_MAX; b++) {
    if (b == BIOME_OCEAN) continue;
    float w = (b == own) ? 1.0 : 1.0 - smoothstep(0.0, W, dist[b]);
    sum  += w * values[b];
    wsum += w;
  }
  return sum / wsum;
}

#ifdef BIOME_NOISE_SLOTS
// Weight of each noise slot at the point located by biomeLocate: the land
// weights of biomeBlend summed per slot of the biomes, normalised; in the
// ocean, 1 for the ocean's slot.
void biomeNoiseWeights(int own, float W, float dist[BIOME_MAX], out float w[BIOME_NOISE_SLOTS]) {
  for (int k = 0; k < BIOME_NOISE_SLOTS; k++) w[k] = 0.0;
  if (own == BIOME_OCEAN) {
    w[uBiomeNoiseSlot[BIOME_OCEAN]] = 1.0;
    return;
  }
  float wsum = 0.0;
  for (int b = 0; b < BIOME_MAX; b++) {
    if (b == BIOME_OCEAN) continue;
    float wb = (b == own) ? 1.0 : 1.0 - smoothstep(0.0, W, dist[b]);
    w[uBiomeNoiseSlot[b]] += wb;
    wsum += wb;
  }
  for (int k = 0; k < BIOME_NOISE_SLOTS; k++) w[k] /= wsum;
}
#endif

// Final elevation from the boundary query (biomeLocate) and the terrain
// elevation e (already at the blended base level).
//   ocean: from sea level at the coast down to the ocean floor
//   land : from sea level at the coast up to e
// On land, e is first damped towards the floor f = sea + uBiomeLandFloor:
// unchanged above f + k, and f + k·exp((e - f - k) / k) below (k = uBiomeLandFloor).
void biomeSample(int own, float coast, float W, float e,
                 out float elev, out float relief, out float oceanWeight) {
  float sea = uBiomeSeaRaw;

  if (own == BIOME_OCEAN) {
    float x = clamp(coast / W, 0.0, 1.0);
    float r = x * (2.0 - x);   // drops right away at the coast, then levels off
    elev        = clamp(sea - (sea - uBiomeOceanFloor) * r, 0.0, 1.0);
    relief      = 0.0;
    oceanWeight = 0.5 + 0.5 * r;
    return;
  }

  float k = uBiomeLandFloor;
  float t = sea + 2.0 * k;
  if (k > 0.0 && e < t) e = sea + k + k * exp((e - t) / k);

  float r = coast < 1e8 ? smoothstep(0.0, W, coast) : 1.0;
  elev        = clamp(sea + (e - sea) * r, 0.0, 1.0);
  relief      = r;
  oceanWeight = 0.5 - 0.5 * r;
}
