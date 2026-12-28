// Tree density compute shader (GLSL ES 3.0 fragment).
//
// Dynamic pass — runs when elevation offset or tree parameters change.
// Reads the baked elevation and attribute textures (from the static elevation
// pass), applies uElevOffset, and calls ComputeTreeMap per texel.
//
// Input textures (same size as the texture being baked):
//   uElevTex  — R=rawElev, GBA=surface gradient
//   uAttrTex  — R=ridgeMap
//
// Output:
//   R = treeDensity [0,1]
//
// Used as the fragment shader of a GLSL3 THREE.ShaderMaterial (TerrainPatchBaker).
//
// Defines (TerrainPatchBaker): GRASS_HEIGHT.

#include "patchBake.glsl"

uniform sampler2D uElevTex;
uniform sampler2D uAttrTex;
uniform float uElevOffset;
uniform float uSeaLevel;

// Tree parameters (tree.glsl).
uniform int   uTreeEnabled;
uniform float uTreeElevMax;
uniform float uTreeElevMin;
uniform float uTreeCoastMargin;
uniform float uTreeSlopeMin;
uniform float uTreeRidgeMin;
uniform float uTreeNoiseFreq;
uniform float uTreeNoisePow;
uniform float uTreeDensity;

layout(location = 0) out vec4 fragColor;  // R = treeDensity

#include "shaderUtils.glsl"
#include "tree.glsl"

void main() {
  // Baked elevation data at this texel.
  ivec2 coord = ivec2(gl_FragCoord.xy);
  vec4  elev  = texelFetch(uElevTex, coord, 0);
  float rawElev  = elev.r;
  vec3  grad     = elev.gba;
  float ridgeMap = texelFetch(uAttrTex, coord, 0).r;

  // 3D position of this texel — same mapping as the elevation pass.
  vec3 P = patchBakeDir() * uPlanetRadius;

  // Apply elevation offset — same as the vertex shader does at runtime.
  float elev_shifted = clamp(rawElev + uElevOffset, 0.0, 1.0);
  float normalY      = inversesqrt(1.0 + dot(grad, grad));

  bool isWater   = elev_shifted < uSeaLevel;
  bool grassZone = !isWater
                 && elev_shifted < GRASS_HEIGHT + 0.04
                 && normalY > 0.85;

  // The per-texel noise is not band-limited: the tree instances read this
  // density at their own position.
  float density = clamp01(
    ComputeTreeMap(elev_shifted, ridgeMap, normalY, P, isWater, grassZone, 1.0)
  );

  fragColor = vec4(density, 0.0, 0.0, 1.0);
}
