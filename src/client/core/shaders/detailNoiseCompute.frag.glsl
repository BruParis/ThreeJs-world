// Detail noise — bake-pass fragment shader (run by TerrainPatchBaker).
//
// Fills the detail noise texture sampled by terrainMaterial.frag.glsl to
// perturb the surface normals.  Uniform helpers: detailNoiseGLSL.ts.
//
// The noise is sampled in 3D (see patchBake.glsl).  The baked texture encodes:
//   R   = accumulated noise value (FBM, 8 octaves, zero-centred [-1, 1])
//   GBA = accumulated noise gradient, projected on the surface (3D tangent vector)

#include "patchBake.glsl"
#include "../noise/fractalNoise3.glsl"

layout(location = 0) out vec4 fragColor;

void main() {
  vec3 up = patchBakeDir();
  vec3 P  = up * uPlanetRadius;

  vec4 acc = vec4(0.0);
  float a = 0.5;
  float f = 2.0;
  for (int i = 0; i < 8; i++) {
    float w = terrainBandWeight(1.0 / f, uBandTexel);
    if (w > 0.0) acc += noised3(P * f) * (a * w);
    a *= 0.95;
    f *= 2.0;
  }

  vec3 grad = acc.yzw - up * dot(acc.yzw, up);
  fragColor = vec4(acc.x, grad);
}
