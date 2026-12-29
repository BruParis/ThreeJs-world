// Prelude of the shaders generated from the noise graph (NoiseGraphCompiler):
// the noise library, the view varyings, the dual-number operations used by
// the nodes and the display.  The generated uniforms and main() follow it.
//
// Every value carries its gradient with respect to the view position (x, y):
//   float value:  vec3   (v, dv/dx, dv/dy)
//   vec2 value:   mat3x2 (value, d value/dx, d value/dy), one column each
// Each operation computes the value and applies the chain rule to the
// gradient.

#include "../../../core/noise/fractalNoise3.glsl"
#include "../../../core/noise/noiseCollection3.glsl"

in vec2 vUv;
out vec4 fragColor;

uniform float uShowGradient;
uniform float uGradientScale;
uniform float uRawOutput;

const float SLICE_Z = 0.37;

// ── Conversions ──────────────────────────────────────────────────────────────

vec3 d_const(float c) { return vec3(c, 0.0, 0.0); }

mat3x2 d_position(vec2 uv) { return mat3x2(uv, vec2(1.0, 0.0), vec2(0.0, 1.0)); }

vec3 d_x(mat3x2 a) { return vec3(a[0].x, a[1].x, a[2].x); }
vec3 d_y(mat3x2 a) { return vec3(a[0].y, a[1].y, a[2].y); }

mat3x2 d_vec2(vec3 x, vec3 y) {
  return mat3x2(vec2(x.x, y.x), vec2(x.y, y.y), vec2(x.z, y.z));
}

mat3x2 d_splat(vec3 a) { return d_vec2(a, a); }

// ── Operations on float values ───────────────────────────────────────────────

vec3 d_mul(vec3 a, vec3 b) { return vec3(a.x * b.x, a.x * b.yz + b.x * a.yz); }

vec3 d_scaleOffset(vec3 a, float scale, float offset) {
  return vec3(a.x * scale + offset, a.yz * scale);
}

vec3 d_abs(vec3 a) { return a * sign(a.x); }

vec3 d_min(vec3 a, vec3 b) { return a.x <= b.x ? a : b; }
vec3 d_max(vec3 a, vec3 b) { return a.x >= b.x ? a : b; }

// a + (b - a) t
vec3 d_mix(vec3 a, vec3 b, vec3 t) {
  return vec3(mix(a.x, b.x, t.x), mix(a.yz, b.yz, t.x) + (b.x - a.x) * t.yz);
}

vec3 d_smoothstep(float e0, float e1, vec3 a) {
  float w = e1 - e0;
  float t = clamp((a.x - e0) / w, 0.0, 1.0);
  return vec3(t * t * (3.0 - 2.0 * t), 6.0 * t * (1.0 - t) / w * a.yz);
}

vec3 d_sin(vec3 a) { return vec3(sin(a.x), cos(a.x) * a.yz); }

// sign(a) |a|^k
// sign(a) |a|^k
vec3 d_pow(vec3 a, vec3 k) {
  float m = max(abs(a.x), 1e-6);
  float v = pow(m, k.x);
  return vec3(sign(a.x) * v, k.x * pow(m, k.x - 1.0) * a.yz + sign(a.x) * v * log(m) * k.yz);
}

vec3 d_div(vec3 a, vec3 b) {
  return vec3(a.x / b.x, (a.yz * b.x - a.x * b.yz) / (b.x * b.x));
}

vec3 d_clamp(vec3 a, float lo, float hi) {
  if (a.x < lo) return d_const(lo);
  if (a.x > hi) return d_const(hi);
  return a;
}

// Whole part and remainder in [0, 1)
vec3 d_floor(vec3 a) { return d_const(floor(a.x)); }
vec3 d_fract(vec3 a) { return vec3(fract(a.x), a.yz); }

vec3 d_sign(vec3 a) { return d_const(sign(a.x)); }

// (e^(k a) - 1) / (e^k - 1)
vec3 d_expCurve(vec3 a, float k) {
  if (abs(k) < 1e-4) return a;
  float d = exp(k) - 1.0;
  float e = exp(k * a.x);
  return vec3((e - 1.0) / d, k * e / d * a.yz);
}

// 1 / (1 + e^(-k (a - c))), rescaled so that 0 → 0 and 1 → 1
vec3 d_sigmoid(vec3 a, float k, float c) {
  float s0 = 1.0 / (1.0 + exp(k * c));
  float s1 = 1.0 / (1.0 + exp(-k * (1.0 - c)));
  float s  = 1.0 / (1.0 + exp(-k * (a.x - c)));
  float range = s1 - s0;
  return vec3((s - s0) / range, k * s * (1.0 - s) / range * a.yz);
}

// 1 - (1 - clamp(a, 0, 1))^p  (pow_inv of erosion3.glsl)
vec3 d_powInv(vec3 a, float p) {
  float t = clamp(a.x, 0.0, 1.0);
  float d = (a.x > 0.0 && a.x < 1.0) ? p * pow(1.0 - t, p - 1.0) : 0.0;
  return vec3(1.0 - pow(1.0 - t, p), d * a.yz);
}

// t - s/2 from t = s, t² / (2 s) below  (smooth_start of erosion3.glsl)
vec3 d_smoothStart(vec3 t, vec3 s) {
  if (t.x >= s.x) return vec3(t.x - 0.5 * s.x, t.yz - 0.5 * s.yz);
  float m = max(s.x, 1e-6);
  return vec3(0.5 * t.x * t.x / m, t.x * t.yz / m - 0.5 * t.x * t.x * s.yz / (m * m));
}

// ── Operations on vec2 values ────────────────────────────────────────────────

vec3 d_length(mat3x2 a) {
  float l = length(a[0]);
  if (l <= 0.0) return vec3(0.0);
  return vec3(l, dot(a[0], a[1]) / l, dot(a[0], a[2]) / l);
}

mat3x2 d_normalize(mat3x2 a) {
  float l = length(a[0]);
  if (l <= 0.0) return mat3x2(0.0);
  vec2 n = a[0] / l;
  return mat3x2(n, (a[1] - n * dot(n, a[1])) / l, (a[2] - n * dot(n, a[2])) / l);
}

// Gradient (dv/dx, dv/dy) of a float value, as a vec2 value whose own
// gradient (second derivatives) is not tracked: 0.
mat3x2 d_gradient(vec3 a) { return mat3x2(a.yz, vec2(0.0), vec2(0.0)); }

// ── Noise ────────────────────────────────────────────────────────────────────

// Offset of the noise domain for a seed: 0 for seed 0, else a pseudo-random
// vector in [-16, 16]³ (a constant shift, so gradients are unchanged).
vec3 seedOffset(float seed) {
  return seed == 0.0 ? vec3(0.0) : 16.0 * hash33(vec3(seed, 7.0, 13.0));
}

// Gradient n.yz of a noise at position p (n.x, n.yz with respect to p),
// taken with respect to the view position.
vec3 d_noise(vec4 n, mat3x2 p) {
  return vec3(n.x, dot(n.yz, p[1]), dot(n.yz, p[2]));
}

// Fractal noise on the flat slice z = SLICE_Z.
vec3 d_fbm(mat3x2 p, float seed, float freq, float octaves, float lacunarity, float gain) {
  vec3 q = vec3(p[0], SLICE_Z) + seedOffset(seed);
  return d_noise(FractalNoise3(q, freq, int(octaves), lacunarity, gain, 0.0), p);
}

// Ridged noise: sum of amplitude * (2 (1 - |n|)^2 - 1) over the octaves.
vec4 ridgedNoise3(vec3 p, float freq, int octaves, float lacunarity, float gain) {
  vec4  sum = vec4(0.0);
  float f = freq;
  float a = 1.0;
  for (int i = 0; i < octaves; i++) {
    vec4  n = noised3(p * f);
    float r = 1.0 - abs(n.x);
    sum += a * vec4(2.0 * r * r - 1.0, -4.0 * r * sign(n.x) * n.yzw * f);
    a *= gain;
    f *= lacunarity;
  }
  return sum;
}

vec3 d_ridged(mat3x2 p, float seed, float freq, float octaves, float lacunarity, float gain) {
  vec3 q = vec3(p[0], SLICE_Z) + seedOffset(seed);
  return d_noise(ridgedNoise3(q, freq, int(octaves), lacunarity, gain), p);
}

// Gabor and Worley noise of the terrain (noiseCollection3.glsl).
vec3 d_gabor(mat3x2 p, float seed, float freq, float octaves, float lacunarity, float gain) {
  vec3 q = vec3(p[0], SLICE_Z) + seedOffset(seed);
  return d_noise(octaveNoise3(NOISE_GABOR, q, freq, int(octaves), lacunarity, gain, 0.0), p);
}

vec3 d_worley(mat3x2 p, float seed, float freq, float octaves, float lacunarity, float gain) {
  vec3 q = vec3(p[0], SLICE_Z) + seedOffset(seed);
  return d_noise(octaveNoise3(NOISE_WORLEY, q, freq, int(octaves), lacunarity, gain, 0.0), p);
}

// Voronoi distances F1 and F2 (nearest and second nearest feature point, in
// cells), each with its gradient: returns mat2x3(F1, F2).  One feature point
// per cell, jittered over the whole cell; the seed selects the jitters.
mat2x3 d_voronoi(mat3x2 p, float seed, float freq) {
  vec2 q    = p[0] * freq;
  vec2 cell = floor(q);
  float d1 = 1e9, d2 = 1e9;
  vec2  g1 = vec2(0.0), g2 = vec2(0.0);
  for (int j = -2; j <= 2; j++) {
    for (int i = -2; i <= 2; i++) {
      vec2 c = cell + vec2(float(i), float(j));
      vec2 r = q - (c + 0.5 + 0.5 * hash33(vec3(c, seed)).xy);
      float d = length(r);
      vec2  g = r / max(d, 1e-6);
      if (d < d1) {
        d2 = d1; g2 = g1;
        d1 = d;  g1 = g;
      } else if (d < d2) {
        d2 = d;  g2 = g;
      }
    }
  }
  g1 *= freq;
  g2 *= freq;
  return mat2x3(
    vec3(d1, dot(g1, p[1]), dot(g1, p[2])),
    vec3(d2, dot(g2, p[1]), dot(g2, p[2]))
  );
}

// Phacelle noise (the stripe noise of the erosion filter, erosion3.glsl):
// stripes running along the direction `dir` (unit length taken), `stripes`
// stripes per lattice cell, on the lattice
//   q = (vec3(p, SLICE_Z) + seedOffset(seed)) · freq,   up = +z,
// as erosion3_PhacelleNoise(q, dir, up, stripes, offset, normalization).
//   c, s   cos and sin of the stripe phase, normalised to length 1 where
//          the phasor magnitude is above 1 - normalization; exact gradients
//          (through p, freq and dir)
//   wave   gradient of the phase for a fixed direction (sideDir · freq of
//          the erosion filter); its gradient holds the turning of dir, and
//          is exact when q is linear in the view position
// Adapted from Phacelle Noise, Copyright (c) 2025 Rune Skovbo Johansen — MPL 2.0
struct PhacelleSample {
  vec3 c;
  vec3 s;
  mat3x2 wave;
};

PhacelleSample d_phacelle(mat3x2 p, vec3 freq, mat3x2 dir, float seed, float stripes,
                          float offset, float normalization) {
  // Lattice position q and its derivatives with respect to x, y.
  vec3 p0 = vec3(p[0], SLICE_Z) + seedOffset(seed);
  vec3 q  = p0 * freq.x;
  vec3 qx = vec3(p[1], 0.0) * freq.x + p0 * freq.y;
  vec3 qy = vec3(p[2], 0.0) * freq.x + p0 * freq.z;

  // Unit stripe direction n and its derivatives.
  float len = length(dir[0]);
  vec2 n  = len > 1e-9 ? dir[0] / len : vec2(1.0, 0.0);
  vec2 nx = len > 1e-9 ? (dir[1] - n * dot(n, dir[1])) / len : vec2(0.0);
  vec2 ny = len > 1e-9 ? (dir[2] - n * dot(n, dir[2])) / len : vec2(0.0);

  // Phase gradient across the stripes in the lattice: cross(n, up) * stripes * TAU.
  float k = stripes * 6.28318530718;
  vec2 side  = k * vec2(n.y, -n.x);
  vec2 sidex = k * vec2(nx.y, -nx.x);
  vec2 sidey = k * vec2(ny.y, -ny.x);
  float phase0 = offset * 6.28318530718;

  vec3 cell = floor(q);
  vec3 f    = fract(q);
  vec2  P = vec2(0.0), Px = vec2(0.0), Py = vec2(0.0);
  float W = 0.0, Wx = 0.0, Wy = 0.0;
  for (int i = -1; i <= 2; i++) {
    for (int j = -1; j <= 2; j++) {
      for (int l = -1; l <= 2; l++) {
        vec3 g = vec3(float(i), float(j), float(l));
        vec3 v = f - g - hash33(cell + g) * 0.5;
        float e = exp(-2.0 * dot(v, v));
        float w = max(0.0, e - 0.01111);
        float wx = w > 0.0 ? -4.0 * e * dot(v, qx) : 0.0;
        float wy = w > 0.0 ? -4.0 * e * dot(v, qy) : 0.0;
        float phase  = dot(v.xy, side) + phase0;
        float phasex = dot(qx.xy, side) + dot(v.xy, sidex);
        float phasey = dot(qy.xy, side) + dot(v.xy, sidey);
        vec2 c  = vec2(cos(phase), sin(phase));
        vec2 dc = vec2(-c.y, c.x);
        P  += w * c;
        Px += wx * c + w * phasex * dc;
        Py += wy * c + w * phasey * dc;
        W  += w;
        Wx += wx;
        Wy += wy;
      }
    }
  }

  W = max(W, 1e-6);
  vec2 I  = P / W;
  vec2 Ix = (Px - I * Wx) / W;
  vec2 Iy = (Py - I * Wy) / W;

  float mag = length(I);
  float low = 1.0 - normalization;
  vec2 o, ox, oy;
  if (mag > low && mag > 1e-6) {
    o  = I / mag;
    ox = (Ix - o * dot(o, Ix)) / mag;
    oy = (Iy - o * dot(o, Iy)) / mag;
  } else {
    float m = max(low, 1e-6);
    o  = I / m;
    ox = Ix / m;
    oy = Iy / m;
  }

  PhacelleSample r;
  r.c = vec3(o.x, ox.x, oy.x);
  r.s = vec3(o.y, ox.y, oy.y);
  r.wave = mat3x2(
    vec2(dot(qx.xy, side),  dot(qy.xy, side)),
    vec2(dot(qx.xy, sidex), dot(qy.xy, sidex)),
    vec2(dot(qx.xy, sidey), dot(qy.xy, sidey))
  );
  return r;
}

// ── Display ──────────────────────────────────────────────────────────────────

vec3 hueColor(float h) {
  return clamp(abs(fract(h + vec3(0.0, 2.0, 1.0) / 3.0) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
}

// Value: grey, -1 black, +1 white.  Gradient: direction as hue (east red,
// north yellow-green, west cyan, south blue-violet), steepness as brightness.
vec3 display(vec3 v) {
  if (uShowGradient < 0.5) return vec3(clamp(0.5 + 0.5 * v.x, 0.0, 1.0));
  float steepness = length(v.yz);
  float hue = atan(v.z, v.y) / 6.28318530718;
  return hueColor(hue) * clamp(steepness * uGradientScale, 0.0, 1.0);
}

// Value: (x, y) in red and green.
vec3 display(mat3x2 v) {
  return vec3(clamp(0.5 + 0.5 * v[0], 0.0, 1.0), 0.5);
}

// Output color: display(v), or with uRawOutput the float value and its
// gradient (v, dv/dx, dv/dy) unchanged.
vec4 viewColor(vec3 v) {
  return uRawOutput > 0.5 ? vec4(v, 1.0) : vec4(display(v), 1.0);
}

vec4 viewColor(mat3x2 v) {
  return uRawOutput > 0.5 ? vec4(0.0) : vec4(display(v), 1.0);
}
