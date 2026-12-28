// Noise collection — gabor, worley, curl, stone, rift.
//
// 3D versions of the 2D noises of "Procedural Noise Collection" by @lumiey
// (https://www.shadertoy.com/view/7X2SWW, https://fragcoord.xyz/s/pxmcvnpc):
//   SPDX-License-Identifier: MIT — Copyright (c) 2026 @lumiey
//
// Like FractalNoise3, they are sampled at a 3D position p (terrain units).
// `up` is the unit normal of the surface at p: the noises built on a slope
// (curl, stone, rift) use the slope along the surface.
//
// Rift (the Rift example of the Noise tab): see riftNoise3.  The plateau is 0,
// the trench floor -0.6, plus the relief.
//
// Exposes:
//   vec4 gabor3(vec3 q), worley3(vec3 q)
//     One octave, one lattice cell per unit of q.  Return vec4(value, gradient).
//
//   vec4 octaveNoise3(int type, vec3 p, float freq, int octaves, float lacunarity,
//                     float gain, float texelSize)
//     Normalised, band-limited octave sum of gabor3 or worley3, each
//     octave rotated and shifted.  Returns vec4(value, gradient).
//
//   float riftNoise3(vec3 p, vec3 up, float freq, int octaves, float lacunarity,
//                    float gain, float texelSize)
//     Rift profile: 1 on the plateau, 0 on the rift lines, plus the relief.
//
//   bool collectionHasGradient(int type)
//     Whether collectionNoise3 returns the gradient of the type.
//
//   vec4 collectionNoise3(int type, vec3 p, vec3 up, float freq, int octaves,
//                         float lacunarity, float gain, float texelSize)
//     Noise of the given type, centred on 0 with peaks at about ±0.6 like
//     FractalNoise3.  Returns vec4(value, gradient), the gradient being 0 for
//     the types without one.
//
// Requires in scope:
//   hash33, terrainBandWeight, FractalNoise3 — from fractalNoise3.glsl
//
// Uniforms (rift): uRiftWidth, uRiftSteepness, uRiftRelief, uRiftReliefNoise.

// Keep in sync with TerrainParams.ts.
#define NOISE_GABOR  7
#define NOISE_WORLEY 9
#define NOISE_CURL   10
#define NOISE_STONE  11
#define NOISE_RIFT   13

uniform vec2  uRiftWidth;        // min, max (terrain units)
uniform vec2  uRiftSteepness;    // min, max
uniform float uRiftRelief;
uniform vec4  uRiftReliefNoise;  // freq, octaves, lacunarity, gain of the relief fractal noise

// ── Lattice noises ───────────────────────────────────────────────────────────

// Each lattice corner c holds a plane wave sin(k · q), with its own wave
// vector k in [0, 8]³; the waves of the 8 corners are blended.
vec4 gabor3(vec3 q) {
  const float TAU = 6.28318530718;
  vec3 cell = floor(q);
  vec3 f    = q - cell;
  vec3 u    = f * f * (3.0 - 2.0 * f);
  vec3 du   = 6.0 * f * (1.0 - f);
  vec4 sum  = vec4(0.0);
  for (int i = 0; i < 8; i++) {
    vec3 g  = vec3(float(i & 1), float((i >> 1) & 1), float((i >> 2) & 1));
    vec3 k  = 4.0 + 4.0 * hash33(cell + g);
    vec3 w  = mix(1.0 - u, u, g);
    vec3 dw = mix(-du, du, g);
    // k · q, split at the corner to keep its precision far from the origin.
    float t = dot(k, f - g) + mod(dot(k, cell + g), TAU);
    float s = sin(t);
    float W = w.x * w.y * w.z;
    sum.x   += W * s;
    sum.yzw += s * vec3(dw.x * w.y * w.z, w.x * dw.y * w.z, w.x * w.y * dw.z) + W * cos(t) * k;
  }
  return sum;
}

// 1 - distance to the nearest feature point (one per cell).
vec4 worley3(vec3 q) {
  vec3  cell = floor(q);
  vec3  f    = q - cell;
  float d2   = 1e6;
  vec3  near = vec3(0.0);
  for (int i = -1; i <= 1; i++) {
    for (int j = -1; j <= 1; j++) {
      for (int k = -1; k <= 1; k++) {
        vec3  g = vec3(float(i), float(j), float(k));
        vec3  c = f - g - 0.5 - 0.5 * hash33(cell + g);
        float l = dot(c, c);
        if (l < d2) { d2 = l; near = c; }
      }
    }
  }
  float d = sqrt(d2);
  return vec4(1.0 - d, -near / max(d, 1e-6));
}

// ── Octave sums ──────────────────────────────────────────────────────────────

vec4 octaveNoise3(int type, vec3 p, float freq, int octaves, float lacunarity, float gain, float texelSize) {
  const mat3 ROTATION = mat3(0.0, 0.8, 0.6, -0.8, 0.36, -0.48, -0.6, -0.48, 0.64);
  mat3  m     = mat3(1.0);
  vec4  sum   = vec4(0.0);
  float total = 0.0;
  float a     = 1.0;
  float nf    = freq;
  for (int i = 0; i < octaves; i++) {
    float w = terrainBandWeight(1.0 / nf, texelSize);
    if (w > 0.0) {
      vec3 q = m * p * nf + float(i) * vec3(17.3, 31.7, 11.9);
      vec4 n;
      if (type == NOISE_GABOR) n = gabor3(q);
      else                     n = worley3(q);
      sum += a * w * vec4(n.x, n.yzw * m * nf);
    }
    total += a;
    a     *= gain;
    nf    *= lacunarity;
    m      = ROTATION * m;
  }
  return sum / total;
}

// ── Rift ─────────────────────────────────────────────────────────────────────

// Displacement of the rift cells by the warp noise, in rift cells.
#define RIFT_WARP 0.3

// Distance from q (cell units) to the nearest edge of the Voronoi cells of
// one jittered point per lattice cell, along the surface of normal `up`.
float _riftCellEdge(vec3 q, vec3 up) {
  vec3  cell = floor(q);
  vec3  f    = q - cell;
  vec3  mr   = vec3(0.0);
  float md   = 1e6;
  for (int i = 0; i < 27; i++) {
    vec3  g = vec3(float(i % 3 - 1), float((i / 3) % 3 - 1), float(i / 9 - 1));
    vec3  r = g + 0.5 + 0.4 * hash33(cell + g) - f;
    float d = dot(r, r);
    if (d < md) { md = d; mr = r; }
  }
  float edge = 1e6;
  for (int i = 0; i < 27; i++) {
    vec3 g  = vec3(float(i % 3 - 1), float((i / 3) % 3 - 1), float(i / 9 - 1));
    vec3 r  = g + 0.5 + 0.4 * hash33(cell + g) - f;
    vec3 dr = r - mr;
    if (dot(dr, dr) < 1e-6) continue;
    vec3  n     = normalize(dr);
    float along = length(n - up * dot(n, up));
    edge = min(edge, dot(0.5 * (mr + r), n) / max(along, 0.2));
  }
  return edge;
}

// Rifts along the edges of Voronoi cells of size 1 / freq, warped by a
// fractal noise.  Each octave adds cells smaller by `lacunarity`, rifts
// narrower by `lacunarity` and shallower by `gain`, present only near the
// rifts of the octaves before.  Trench profile: smoothstep(0, 1, t^steepness),
// t = distance to the edge / width.  Width and steepness vary between their
// min and max with two single-octave noises at the rift frequency, at shifted
// positions.  The relief is the fractal noise uRiftReliefNoise times uRiftRelief.
float riftNoise3(vec3 p, vec3 up, float freq, int octaves, float lacunarity, float gain, float texelSize) {
  float tw        = smoothstep(-0.5, 0.5, FractalNoise3(p + vec3(19.1, 7.3, 43.7), freq, 1, 2.0, 0.5, texelSize).x);
  float ts        = smoothstep(-0.5, 0.5, FractalNoise3(p + vec3(37.9, 23.5, 5.1), freq, 1, 2.0, 0.5, texelSize).x);
  float width     = mix(uRiftWidth.x, uRiftWidth.y, tw);
  float steepness = mix(uRiftSteepness.x, uRiftSteepness.y, ts);

  vec3 warp = vec3(FractalNoise3(p + vec3(5.3, 47.1, 29.7), 2.0 * freq, 3, 2.0, 0.5, texelSize).x,
                   FractalNoise3(p + vec3(41.2, 3.7, 17.9), 2.0 * freq, 3, 2.0, 0.5, texelSize).x,
                   FractalNoise3(p + vec3(11.6, 29.3, 53.1), 2.0 * freq, 3, 2.0, 0.5, texelSize).x);
  warp -= up * dot(warp, up);
  vec3 pw = p + RIFT_WARP * warp / freq;

  float rift  = 1.0;
  float near  = 1.0;
  float nf    = freq;
  float wd    = width;
  float depth = 1.0;
  for (int i = 0; i < octaves; i++) {
    float d = _riftCellEdge(pw * nf, up) / nf;
    float h = smoothstep(0.0, 1.0, pow(clamp(d / wd, 0.0, 1.0), steepness));
    float band = terrainBandWeight(2.0 * wd, texelSize);
    rift  = min(rift, 1.0 - depth * near * band * (1.0 - h));
    near *= 1.0 - smoothstep(0.0, 1.0 / (nf * lacunarity), d);
    nf    *= lacunarity;
    wd    /= lacunarity;
    depth *= gain;
  }

  vec4  rn     = uRiftReliefNoise;
  float relief = FractalNoise3(p, rn.x, int(rn.y), rn.z, rn.w, texelSize).x;
  return rift + uRiftRelief * relief;
}

// ── Terrain noise types ──────────────────────────────────────────────────────

bool collectionHasGradient(int type) {
  return type < NOISE_CURL;
}

vec4 _collectionRaw3(int type, vec3 p, vec3 up, float freq, int octaves, float lacunarity,
                     float gain, float texelSize) {
  if (collectionHasGradient(type)) {
    return octaveNoise3(type, p, freq, octaves, lacunarity, gain, texelSize);
  }

  if (type == NOISE_RIFT) {
    return vec4(riftNoise3(p, up, freq, octaves, lacunarity, gain, texelSize), 0.0, 0.0, 0.0);
  }

  // Slopes of the octaves summed with the weights gain^i, along the surface.
  vec3 slope = FractalNoise3(p, freq, octaves, lacunarity, gain / lacunarity, texelSize).yzw / freq;
  slope -= up * dot(slope, up);

  float total = 0.0;
  float a     = 1.0;
  for (int i = 0; i < octaves; i++) { total += a; a *= gain; }

  float v;
  if (type == NOISE_CURL) {
    v = length(slope) / total;
  } else {
    v = FractalNoise3(p + 0.4 * slope / freq, freq, octaves, lacunarity, gain, texelSize).x / total;
  }
  return vec4(v, 0.0, 0.0, 0.0);
}

// Mean of _collectionRaw3 over the planet, and the factor that brings its
// peaks to those of FractalNoise3 (measured with the default octaves).
vec2 _collectionRange(int type) {
  if (type == NOISE_GABOR)         return vec2(0.0,  0.5);
  if (type == NOISE_WORLEY)        return vec2(0.48, 1.15);
  if (type == NOISE_CURL)          return vec2(0.63, 0.6);
  if (type == NOISE_RIFT)          return vec2(1.0,  0.6);
  return vec2(0.07, 1.8);   // stone
}

vec4 collectionNoise3(int type, vec3 p, vec3 up, float freq, int octaves, float lacunarity,
                      float gain, float texelSize) {
  vec4 n     = _collectionRaw3(type, p, up, freq, octaves, lacunarity, gain, texelSize);
  vec2 range = _collectionRange(type);
  return vec4(n.x - range.x, n.yzw) * range.y;
}
