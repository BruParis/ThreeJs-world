// Noise collection — gabor, worley, curl, stone.
//
// 3D versions of the 2D noises of "Procedural Noise Collection" by @lumiey
// (https://www.shadertoy.com/view/7X2SWW, https://fragcoord.xyz/s/pxmcvnpc):
//   SPDX-License-Identifier: MIT — Copyright (c) 2026 @lumiey
//
// Like FractalNoise3, they are sampled at a 3D position p (terrain units).
// `up` is the unit normal of the surface at p: the noises built on a slope
// (curl, stone) use the slope along the surface.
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

// Keep in sync with TerrainParams.ts.
#define NOISE_GABOR  7
#define NOISE_WORLEY 9
#define NOISE_CURL   10
#define NOISE_STONE  11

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

// ── Terrain noise types ──────────────────────────────────────────────────────

bool collectionHasGradient(int type) {
  return type < NOISE_CURL;
}

vec4 _collectionRaw3(int type, vec3 p, vec3 up, float freq, int octaves, float lacunarity,
                     float gain, float texelSize) {
  if (collectionHasGradient(type)) {
    return octaveNoise3(type, p, freq, octaves, lacunarity, gain, texelSize);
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
  return vec2(0.07, 1.8);   // stone
}

vec4 collectionNoise3(int type, vec3 p, vec3 up, float freq, int octaves, float lacunarity,
                      float gain, float texelSize) {
  vec4 n     = _collectionRaw3(type, p, up, freq, octaves, lacunarity, gain, texelSize);
  vec2 range = _collectionRange(type);
  return vec4(n.x - range.x, n.yzw) * range.y;
}
