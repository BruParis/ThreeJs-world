// Elevation gradient pass — GPU bake pass (GLSL ES 3.0 fragment).
//
// Second half of the elevation bake.  The elevation pass (elevationCompute)
// evaluates the terrain once per texel, on the patch grid plus a ring of one
// texel around it.  This pass takes the surface gradient of each patch texel
// from its four neighbours and writes the final elevation textures.
//
// The gradient comes from the elevation differences between the neighbours
// (patchBakeGradient, patchBake.glsl).
//
// Inputs (uBakeSize + 2 texels per side, see elevationCompute.frag.glsl):
//   uRawTex  — R = rawElev
//   uAttrIn  — attribute texture (copied)
//   uBaseIn  — base elevation texture (copied)
//
// MRT output (uBakeSize texels per side):
//   location 0 — R = rawElev [0,1]   GBA = surface gradient (per terrain unit)
//   location 1 — attribute texture
//   location 2 — base elevation texture
//
// Used as the fragment shader of a GLSL3 THREE.ShaderMaterial (TerrainPatchBaker).

#include "terrainSample.glsl"
#include "patchBake.glsl"

uniform sampler2D uRawTex;
uniform sampler2D uAttrIn;
uniform sampler2D uBaseIn;

layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 fragAttr;
layout(location = 2) out vec4 fragBase;

void main() {
  vec2  texel = gl_FragCoord.xy - 0.5;           // patch grid point
  ivec2 c     = ivec2(gl_FragCoord.xy) + 1;      // same point in the input textures

  float eR = texelFetch(uRawTex, c + ivec2( 1, 0), 0).r;
  float eL = texelFetch(uRawTex, c + ivec2(-1, 0), 0).r;
  float eU = texelFetch(uRawTex, c + ivec2( 0, 1), 0).r;
  float eD = texelFetch(uRawTex, c + ivec2( 0,-1), 0).r;

  vec3 grad = patchBakeGradient(texel, 1.0, eR - eL, eU - eD);

  fragColor = packElevationChannel(texelFetch(uRawTex, c, 0).r, grad);
  fragAttr  = texelFetch(uAttrIn, c, 0);
  fragBase  = texelFetch(uBaseIn, c, 0);
}