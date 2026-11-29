// Paintable parameters — per-location values of the elevation, erosion and
// biome transition parameters, painted by the user on the Shaders-tab patch.
//
// Four RGBA float maps cover the patch (vertex-centred, like the baked
// textures).  Each parameter channel holds the effective value of that
// parameter: the panel value where nothing is painted, the painted value
// elsewhere.  The composition happens on the CPU (apps/shaders/paint).
//
// The base elevation (pre-erosion) is absolute too, but its unpainted value is
// the noise, only known here: it is stored as the painted elevation v and its
// coverage c, and the shader computes  elevation = mix(noise, v, c)
// = noise * (1 - c) + v * c.
//
//   uPaintTex0   x = v * c (painted base elevation × coverage, [0, 1] elevation units)
//                y = noise persistence   z = fractal gain   w = fractal amp
//   uPaintTex1   x = gaussian amplitude  y = erosion strength
//                z = erosion gully weight  w = erosion detail
//   uPaintTex2   x = erosion gain  y = erosion normalization
//                z = erosion ridge rounding  w = erosion crease rounding
//   uPaintTex3   x = c (coverage of the painted base elevation)
//                y = biome transition width (km)  z = biome edge noise (km)
//                w = biome edge noise wavelength λ (km)
//
// When uPaintEnabled == 0 (World tab, or no paint) the accessors return the
// panel uniforms and a zero coverage, so the terrain is exactly the unpainted one.
//
// Exposes:
//   vec4 paintLayer0(vec3 P), paintLayer1(vec3 P), paintLayer2(vec3 P), paintLayer3(vec3 P)
//     Values at the 3D position P (terrain units), channels as above.
//   void paintLayer0Grad(vec3 P, vec3 up, out vec4 d1, out vec4 d2)
//     Derivatives of the layer-0 channels along the tangent basis of `up`
//     (terrainTangentBasis): the surface gradient of channel c is t1*d1.c + t2*d2.c.
//   void paintLayer3Grad(vec3 P, vec3 up, out vec4 d1, out vec4 d2)
//     Same for layer 3.
//
// Requires in scope:
//   terrainTangentBasis — from terrainSample.glsl
//   uLoopGuard          — always 0 (elevationCompute.frag.glsl)
//   uNoisePersistence, uFractalGain, uFractalAmp, uGaussAmplitude,
//   uErosionStrength, uErosionGullyWeight, uErosionDetail, uErosionGain,
//   uErosionNormalization, uErosionRidgeRounding, uErosionCreaseRounding,
//   uBiomeTransitionKm, uBiomeEdgeNoiseKm, uBiomeEdgeNoiseLambdaKm

uniform int             uPaintEnabled;
uniform highp sampler2D uPaintTex0;
uniform highp sampler2D uPaintTex1;
uniform highp sampler2D uPaintTex2;
uniform highp sampler2D uPaintTex3;
// Tangent frame of the painted patch and its edge length (planet radii, on the
// tangent plane): the same gnomonic mapping as the patch grid (PatchDomain).
uniform vec3            uPaintCenter;
uniform vec3            uPaintEast;
uniform vec3            uPaintSouth;
uniform float           uPaintSize;
// One map texel, terrain units (finite-difference step of paintLayer0Grad).
uniform float           uPaintStep;

// Patch coordinate of P: s runs east, t south, [0, 1] over the patch.
vec2 paintUV(vec3 P) {
  vec3  d = normalize(P);
  float c = max(dot(d, uPaintCenter), 1e-6);
  return vec2(dot(d, uPaintEast), dot(d, uPaintSouth)) / (c * uPaintSize) + 0.5;
}

// Bilinear sample of a float map (manual: float textures need not be filterable).
// Outside the patch the edge value is used.
vec4 paintFetch(highp sampler2D tex, vec3 P) {
  ivec2 size = textureSize(tex, 0);
  vec2  g    = clamp(paintUV(P), 0.0, 1.0) * vec2(size - 1);
  ivec2 i0   = ivec2(floor(g));
  ivec2 i1   = min(i0 + 1, size - 1);
  vec2  f    = g - vec2(i0);
  vec4 a = texelFetch(tex, i0, 0);
  vec4 b = texelFetch(tex, ivec2(i1.x, i0.y), 0);
  vec4 c = texelFetch(tex, ivec2(i0.x, i1.y), 0);
  vec4 d = texelFetch(tex, i1, 0);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

vec4 paintLayer0(vec3 P) {
  if (uPaintEnabled == 0) return vec4(0.0, uNoisePersistence, uFractalGain, uFractalAmp);
  return paintFetch(uPaintTex0, P);
}

vec4 paintLayer1(vec3 P) {
  if (uPaintEnabled == 0) return vec4(uGaussAmplitude, uErosionStrength, uErosionGullyWeight, uErosionDetail);
  return paintFetch(uPaintTex1, P);
}

vec4 paintLayer2(vec3 P) {
  if (uPaintEnabled == 0) {
    return vec4(uErosionGain, uErosionNormalization, uErosionRidgeRounding, uErosionCreaseRounding);
  }
  return paintFetch(uPaintTex2, P);
}

vec4 paintLayer3(vec3 P) {
  if (uPaintEnabled == 0) return vec4(0.0, uBiomeTransitionKm, uBiomeEdgeNoiseKm, uBiomeEdgeNoiseLambdaKm);
  return paintFetch(uPaintTex3, P);
}

void paintLayer0Grad(vec3 P, vec3 up, out vec4 d1, out vec4 d2) {
  d1 = vec4(0.0);
  d2 = vec4(0.0);
  if (uPaintEnabled == 0) return;
  vec3 t1, t2;
  terrainTangentBasis(up, t1, t2);
  float h = max(uPaintStep, 1e-6);
  for (int k = 0; k < 4 + uLoopGuard; k++) {   // not unrolled: one copy of paintFetch
    float s = (k == 0 || k == 2) ? -1.0 : 1.0;
    vec4  f = s * paintFetch(uPaintTex0, P + (k < 2 ? t1 : t2) * (s * h));
    if (k < 2) d1 += f;
    else       d2 += f;
  }
  d1 /= 2.0 * h;
  d2 /= 2.0 * h;
}

void paintLayer3Grad(vec3 P, vec3 up, out vec4 d1, out vec4 d2) {
  d1 = vec4(0.0);
  d2 = vec4(0.0);
  if (uPaintEnabled == 0) return;
  vec3 t1, t2;
  terrainTangentBasis(up, t1, t2);
  float h = max(uPaintStep, 1e-6);
  for (int k = 0; k < 4 + uLoopGuard; k++) {   // not unrolled: one copy of paintFetch
    float s = (k == 0 || k == 2) ? -1.0 : 1.0;
    vec4  f = s * paintFetch(uPaintTex3, P + (k < 2 ? t1 : t2) * (s * h));
    if (k < 2) d1 += f;
    else       d2 += f;
  }
  d1 /= 2.0 * h;
  d2 /= 2.0 * h;
}
