// Noise collection — gabor, worley, curl, stone, rift, traps.
//
// 3D versions of the 2D noises of "Procedural Noise Collection" by @lumiey
// (https://www.shadertoy.com/view/7X2SWW, https://fragcoord.xyz/s/pxmcvnpc):
//   SPDX-License-Identifier: MIT — Copyright (c) 2026 @lumiey
//
// Like FractalNoise3, they are sampled at a 3D position p (terrain units).
// `up` is the unit normal of the surface at p: the noises built on a slope
// (curl, stone, rift, traps) use the slope along the surface.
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
//   vec4 riftNoise3(vec3 p, vec3 up, float freq, int octaves, float lacunarity,
//                   float gain, float texelSize)
//     Fractal noise cut by rift trenches.  Returns vec4(value, gradient).
//
//   vec4 trapsNoise3(vec3 p, vec3 up, float freq, int octaves, float lacunarity,
//                    float gain, float texelSize)
//     Fractal noise cut into lava layers.  Returns vec4(value, gradient).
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
// Uniforms (rift): uRiftCellFreq, uRiftLevels, uRiftWidth, uRiftSteepness, uRiftDepth, uRiftRelief.
// Uniforms (traps): uTrapsThickness, uTrapsRiserWidth, uTrapsTread, uTrapsStrength, uTrapsVaryFreq,
//   uTrapsTilt, uTrapsTiltFreq, uTrapsOutline, uTrapsOutlineFreq, uTrapsErosion.

// Keep in sync with TerrainParams.ts.
#define NOISE_GABOR  7
#define NOISE_WORLEY 9
#define NOISE_CURL   10
#define NOISE_STONE  11
#define NOISE_RIFT   13
#define NOISE_TRAPS  14

uniform float uRiftCellFreq;     // 1 / rift cell size (terrain units)
uniform int   uRiftLevels;       // rift levels (branches)
uniform vec2  uRiftWidth;        // min, max (terrain units)
uniform vec2  uRiftSteepness;    // min, max
uniform vec2  uRiftDepth;        // min, max (noise units)
uniform float uRiftRelief;       // share of the fractal noise kept on the plateaus and in the rifts

uniform float uTrapsThickness;   // height of a layer (noise units)
uniform float uTrapsRiserWidth;  // share of a layer taken by its riser, 0 to 1
uniform float uTrapsTread;       // slope of the treads, times the slope of the fractal noise (< 1)
uniform vec2  uTrapsStrength;    // layering: min, max (0 = the fractal noise, 1 = full risers and treads)
uniform float uTrapsVaryFreq;    // 1 / distance over which the layering varies (terrain units)
uniform float uTrapsTilt;        // mean tilt of the layers (noise units per terrain unit)
uniform float uTrapsTiltFreq;    // 1 / distance over which the tilt changes direction (terrain units)
uniform float uTrapsOutline;     // displacement of the outline noise (terrain units)
uniform float uTrapsOutlineFreq; // 1 / wavelength of its coarsest octave (terrain units)
uniform vec2  uTrapsErosion;     // share of the erosion applied: on the treads, on the risers

// Share of the erosion to apply at the last point evaluated, 0 to 1.
// Written by trapsNoise3.
float noiseErosion = 1.0;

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
// Each rift level: cells and width ÷ RIFT_LEVEL_LACUNARITY, depth × RIFT_LEVEL_GAIN.
#define RIFT_LEVEL_LACUNARITY 2.0
#define RIFT_LEVEL_GAIN 0.5

// Jitter of the Voronoi points in their lattice cell.
#define RIFT_JITTER 0.5

// Distance from q (cell units) to the nearest edge of the Voronoi cells of
// one jittered point per lattice cell, estimated as (F2 - F1) / 2 (distances
// to the two nearest points), and its gradient with respect to q along the
// surface of normal `up`.
vec4 _riftCellEdge(vec3 q, vec3 up) {
  vec3  cell = floor(q);
  vec3  f    = q - cell;
  float d1 = 1e6, d2 = 1e6;
  vec3  r1 = vec3(1.0), r2 = vec3(1.0);
  for (int i = 0; i < 27; i++) {
    vec3  g = vec3(float(i % 3 - 1), float((i / 3) % 3 - 1), float(i / 9 - 1));
    vec3  r = g + 0.5 + RIFT_JITTER * hash33(cell + g) - f;
    float d = dot(r, r);
    if (d < d1)      { d2 = d1; r2 = r1; d1 = d; r1 = r; }
    else if (d < d2) { d2 = d; r2 = r; }
  }
  float l1   = sqrt(d1);
  float l2   = sqrt(d2);
  vec3  grad = 0.5 * (r1 / l1 - r2 / l2);
  return vec4(0.5 * (l2 - l1), grad - up * dot(grad, up));
}

// The fractal noise f times uRiftRelief, cut by trenches along the edges of Voronoi cells
// of size 1 / uRiftCellFreq, warped by a fractal noise at half the cell size.
// Each of the uRiftLevels levels has its own lattice orientation; the next
// level has cells and rifts smaller by RIFT_LEVEL_LACUNARITY, shallower by
// RIFT_LEVEL_GAIN, present only near the rifts of the levels before.  The
// levels stop once the rift width is below the texel.
// Trench: depth · (1 - h), h = smoothstep(0, 1, t^steepness),
// t = distance to the edge / width.  Width varies between its min and max
// with the first warp noise; steepness and depth with two slope components of
// one single-octave noise at the cell frequency.
// Returns vec4(value, gradient); the gradient of the trenches leaves out the
// warp and the variations.
vec4 riftNoise3(vec3 p, vec3 up, float freq, int octaves, float lacunarity, float gain, float texelSize) {
  vec4 base = FractalNoise3(p, freq, octaves, lacunarity, gain, texelSize);

  float cf        = uRiftCellFreq;
  vec3 warp = vec3(FractalNoise3(p + vec3(5.3, 47.1, 29.7), 2.0 * cf, 3, 2.0, 0.5, texelSize).x,
                   FractalNoise3(p + vec3(41.2, 3.7, 17.9), 2.0 * cf, 3, 2.0, 0.5, texelSize).x,
                   FractalNoise3(p + vec3(11.6, 29.3, 53.1), 2.0 * cf, 3, 2.0, 0.5, texelSize).x);

  vec4  vn        = FractalNoise3(p + vec3(19.1, 7.3, 43.7), cf, 1, 2.0, 0.5, texelSize);
  float width     = mix(uRiftWidth.x, uRiftWidth.y, smoothstep(-0.5, 0.5, warp.x));
  float steepness = mix(uRiftSteepness.x, uRiftSteepness.y, smoothstep(-1.0, 1.0, vn.y / cf));
  float depth     = mix(uRiftDepth.x, uRiftDepth.y, smoothstep(-1.0, 1.0, vn.z / cf));

  warp -= up * dot(warp, up);
  vec3 pw = p + RIFT_WARP * warp / cf;

  const mat3 ROTATION = mat3(0.0, 0.8, 0.6, -0.8, 0.36, -0.48, -0.6, -0.48, 0.64);
  mat3  m    = mat3(1.0);
  vec4  rift = vec4(0.0);
  float near = 1.0;
  float nf   = cf;
  float wd   = width;
  for (int i = 0; i < uRiftLevels; i++) {
    float band = terrainBandWeight(2.0 * wd, texelSize);
    if (band <= 0.0) break;
    vec4  e  = _riftCellEdge(m * pw * nf, m * up);
    float d  = e.x / nf;
    float t  = clamp(d / wd, 0.0, 1.0);
    float ts = pow(t, steepness);
    float h  = ts * ts * (3.0 - 2.0 * ts);
    float dh = (t > 0.0 && t < 1.0) ? 6.0 * ts * (1.0 - ts) * steepness * ts / t / wd : 0.0;
    float k  = depth * near * band;
    float level = -k * (1.0 - h);
    if (level < rift.x) rift = vec4(level, k * dh * (transpose(m) * e.yzw));
    near  *= 1.0 - smoothstep(0.0, 1.0 / (nf * RIFT_LEVEL_LACUNARITY), d);
    nf    *= RIFT_LEVEL_LACUNARITY;
    wd    /= RIFT_LEVEL_LACUNARITY;
    depth *= RIFT_LEVEL_GAIN;
    m      = ROTATION * m;
  }
  return uRiftRelief * base + rift;
}

// ── Traps ────────────────────────────────────────────────────────────────────

// Vertical shift of the layers by the variation noise, in layers.
#define TRAPS_SHIFT 2.0
// Mean slope of a noise octave of frequency 1 along the surface.
#define TRAPS_NOISE_SLOPE 0.6
// Octaves of the outline noise.
#define TRAPS_OUTLINE_OCTAVES 4

// The fractal noise f cut into layers of height uTrapsThickness.  In each
// layer, f is reshaped into a riser (the first uTrapsRiserWidth of the layer)
// then a tread (uTrapsTread times the slope of f), with a continuous slope:
//   f + strength * thickness * (profile(r) - r),   r = position in the layer, 0 to 1
// A slow noise varies the strength and shifts the layers.  A second one tilts
// them (uTrapsTilt), so their edges cross the contours of f.  Layers narrower
// than the texel fade to f.  f is sampled at a position displaced by the outline
// noise, which makes the edges of the layers jagged.  noiseErosion receives
// uTrapsErosion.
// Returns vec4(value, gradient); the gradient leaves out the derivative of the
// displacement, so the gullies of the erosion follow the slope of f.
vec4 trapsNoise3(vec3 p, vec3 up, float freq, int octaves, float lacunarity, float gain, float texelSize) {
  vec4 vary = FractalNoise3(p + vec3(7.9, 31.3, 13.1), uTrapsVaryFreq, 1, 2.0, 0.5, texelSize);

  float t        = clamp(vary.x / 0.6 + 0.5, 0.0, 1.0);
  float strength = mix(uTrapsStrength.x, uTrapsStrength.y, t);
  vec3  dStrength = (t > 0.0 && t < 1.0) ? (uTrapsStrength.y - uTrapsStrength.x) / 0.6 * vary.yzw : vec3(0.0);

  // Slope of a noise, each octave displacing half as far as the one before.
  vec3 shift = FractalNoise3(p + vec3(3.1, 17.7, 41.9), uTrapsOutlineFreq, TRAPS_OUTLINE_OCTAVES,
                             2.0, 0.25, texelSize).yzw / uTrapsOutlineFreq;
  shift -= up * dot(shift, up);
  vec4 f = FractalNoise3(p + strength * uTrapsOutline * shift, freq, octaves, lacunarity, gain, texelSize);

  vec4 tilt = FractalNoise3(p + vec3(29.3, 11.9, 5.7), uTrapsTiltFreq, 1, 2.0, 0.5, texelSize)
            * uTrapsTilt / (TRAPS_NOISE_SLOPE * uTrapsTiltFreq);

  vec4  layer = (f + tilt) / uTrapsThickness + TRAPS_SHIFT * vary;
  float r     = fract(layer.x);

  // profile(r) = tread · r + (1 - tread) · smoothstep(0, w, r).
  // d = profile(r) - r, centred on 0.
  float rise  = 1.0 - uTrapsTread;
  float w     = uTrapsRiserWidth;
  float s     = min(r / w, 1.0);
  float d     = rise * (s * s * (3.0 - 2.0 * s) - r - 0.5 * (1.0 - w));
  float slope = rise * (6.0 * s * (1.0 - s) / w - 1.0);

  vec3  along = layer.yzw - up * dot(layer.yzw, up);
  float fade  = terrainBandWeight(1.0 / max(length(along), 1e-6), texelSize);
  float h     = uTrapsThickness * fade;
  noiseErosion = mix(1.0, mix(uTrapsErosion.x, uTrapsErosion.y, 4.0 * s * (1.0 - s)), strength * fade);
  return f + h * vec4(strength * d, strength * slope * layer.yzw + d * dStrength);
}

// ── Terrain noise types ──────────────────────────────────────────────────────

bool collectionHasGradient(int type) {
  return type < NOISE_CURL || type == NOISE_RIFT || type == NOISE_TRAPS;
}

vec4 _collectionRaw3(int type, vec3 p, vec3 up, float freq, int octaves, float lacunarity,
                     float gain, float texelSize) {
  if (type == NOISE_RIFT) {
    return riftNoise3(p, up, freq, octaves, lacunarity, gain, texelSize);
  }
  if (type == NOISE_TRAPS) {
    return trapsNoise3(p, up, freq, octaves, lacunarity, gain, texelSize);
  }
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
  if (type == NOISE_RIFT)          return vec2(0.0,  1.0);
  if (type == NOISE_TRAPS)         return vec2(0.0,  1.0);
  return vec2(0.07, 1.8);   // stone
}

vec4 collectionNoise3(int type, vec3 p, vec3 up, float freq, int octaves, float lacunarity,
                      float gain, float texelSize) {
  vec4 n     = _collectionRaw3(type, p, up, freq, octaves, lacunarity, gain, texelSize);
  vec2 range = _collectionRange(type);
  return vec4(n.x - range.x, n.yzw) * range.y;
}
