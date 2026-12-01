// Biome blending — per-texel biome elevation from the boundary arcs of a patch.
//
// The boundaries come from core/terrain/BiomeBoundaries (packed edge texture).
// For a point p on the planet:
//   1. p is displaced by a small band-limited noise (domain warp), so the
//      straight boundary arcs become natural, irregular coastlines.
//   2. The nearest boundary arc gives the biome p is in (its side of the arc).
//      When the nearest point is an arc end shared by several arcs (a corner),
//      the arc leaving that corner closest in direction to p wins.
//   3. For every other biome b, dist[b] = distance to the nearest arc touching b.
//
// Transitions, over the half-width W:
//   land ↔ land : weights 1 - smoothstep(0, W, dist[b]), normalised.
//   land ↔ ocean: s = distance to the nearest coast arc
//     land  : h = sea + (L - sea)     * smoothstep(0, W, s)
//     ocean : h = sea - (sea - floor) * shelf(s / W)
//
// W is read on the boundary, at the arc point nearest to p, not at p.
//
// Base levels: each land biome has a base level (elevation of the noise mean).
// It is blended with the land weights above and fed to the noise before
// erosion, so a step between two levels becomes an eroded slope.
//
// Distances are chord lengths on the unit sphere (≈ radians).
//
// Exposes:
//   void  biomeLocate(vec3 dir, out int own, out float coast, out float W, out vec4 dist)
//   float biomeBaseLevel(int own, float W, vec4 dist)
//   void  biomeSample(int own, float coast, float W, vec4 dist, float e,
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

// Per-biome elevation parameters: elevation_b = base_b + scale_b * noiseElevation.
uniform vec4 uBiomeElevBase;
uniform vec4 uBiomeElevScale;
// Per-biome base level: elevation of the noise mean, fed to the noise before
// erosion (computeElevation).  Blended across land↔land boundaries.
uniform vec4 uBiomeBaseLevel;

#if BIOME_MAX != 4
#error biome.glsl packs per-biome values in vec4s
#endif

uniform float uBiomeSeaRaw;      // sea level, raw elevation (seaLevel - offset)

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

vec3 biomeWarp(vec3 dir, float warpAmp, float lambdaKm) {
  if (warpAmp <= 0.0) return dir;
  NoiseLadder L = noiseLadder(uBiomeKmPerUnit / BIOME_WARP_REF_KM, 2.0, uBiomeKmPerUnit / max(lambdaKm, 1e-3),
                              0.5, BIOME_WARP_OCTAVES);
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
    vec3 q = P * freq;
    for (int c = 0; c < 3 + uLoopGuard; c++) {
      vec3 off = c == 0 ? vec3(0.0) : (c == 1 ? vec3(31.41, 17.13, 5.93) : vec3(-11.37, 47.29, 23.81));
      w[c] += env * bw * snoise(q + off);
    }
  }
  // Normalised over all octaves, resolved or not: seamless across LOD levels.
  return normalize(dir + w * (warpAmp / noiseLadderNorm(L)));
}

// Boundary query at dir: the biome dir is in (own), the distance to the
// nearest coast arc (coast), the transition half-width W and, per biome, the
// distance to the nearest arc touching it (dist).
void biomeLocate(vec3 dir, out int own, out float coast, out float W, out vec4 dist) {
  vec3  params  = biomeParams(dir);
  float warpAmp = max(params.y, 0.0) * uBiomeKmToRad;

  own   = uBiomeDefault;
  coast = 1e9;
  vec3  footCoast = dir;   // nearest point on the nearest coast arc
  vec3  footBest  = dir;   // nearest point on the nearest arc (any kind)
  dist = vec4(1e9);

  if (uBiomeEdgeCount > 0) {
    vec3 p = biomeWarp(dir, warpAmp, params.z);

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

// Blend weights of the land biomes (ocean excluded), not normalised.
vec4 biomeLandWeights(int own, float W, vec4 dist) {
  vec4 w = vec4(0.0);
  for (int b = 0; b < BIOME_MAX; b++) {
    if (b == BIOME_OCEAN) continue;
    w[b] = (b == own) ? 1.0 : 1.0 - smoothstep(0.0, W, dist[b]);
  }
  return w;
}

// Base level (elevation of the noise mean, before erosion): the land base
// levels blended across land boundaries.  In the ocean, away from any land,
// the level of the own biome (unused: the ocean floor is flat).
float biomeBaseLevel(int own, float W, vec4 dist) {
  vec4  w = biomeLandWeights(own, W, dist);
  float s = w.x + w.y + w.z + w.w;
  return s > 0.0 ? dot(w, uBiomeBaseLevel) / s : uBiomeBaseLevel[own];
}

// Final elevation from the boundary query (biomeLocate) and the terrain
// elevation e (already at the blended base level).
void biomeSample(int own, float coast, float W, vec4 dist, float e,
                 out float elev, out float relief, out float oceanWeight) {
  vec4 elevB = uBiomeElevBase + uBiomeElevScale * e;

  float sea = uBiomeSeaRaw;

  if (own == BIOME_OCEAN) {
    float x = clamp(coast / W, 0.0, 1.0);
    float r = x * (2.0 - x);   // drops right away at the coast, then levels off
    elev        = clamp(sea - (sea - elevB[BIOME_OCEAN]) * r, 0.0, 1.0);
    relief      = 0.0;
    oceanWeight = 0.5 + 0.5 * r;
    return;
  }

  // Land: blend the non-ocean biomes, then apply the coastal profile.
  vec4 w = biomeLandWeights(own, W, dist);
  w /= (w.x + w.y + w.z + w.w);
  float land = dot(w, elevB);

  float r = coast < 1e8 ? smoothstep(0.0, W, coast) : 1.0;
  elev        = clamp(sea + (land - sea) * r, 0.0, 1.0);
  relief      = dot(w, uBiomeElevScale) * r;
  oceanWeight = 0.5 - 0.5 * r;
}
