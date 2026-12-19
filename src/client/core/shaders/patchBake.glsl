// Patch bake support — shared by every terrain bake pass.
//
// A bake pass is a fullscreen fragment shader that fills one texture of a
// terrain patch.  Where the patch lies on the planet is given by a small
// "direction texture": a grid of unit vectors, computed on the CPU, that maps
// the patch square onto the sphere (see core/terrain/PatchDomain).  The same
// code therefore bakes a World-tab quadtree cell and the flat Shaders-tab patch.
// The direction grid extends uDirMargin samples beyond each patch edge.
//
// Baked textures are vertex-centred: the first / last texel lie exactly on the
// patch edges, so neighbouring patches hold identical samples on shared edges.
//
// A pass may bake a ring of uBakeBorder extra texels around the patch (texture
// of uBakeSize + 2·uBakeBorder texels): texel uBakeBorder is then the patch edge.
//
// Exposes (fragment):
//   uniform sampler2D uDirTex        direction grid (xyz = unit direction)
//   uniform float     uDirMargin     direction samples beyond each patch edge
//   uniform vec2      uBakeSize      texels per side over the patch (edge to edge)
//   uniform float     uBakeBorder    extra texels baked beyond each patch edge
//   uniform float     uPlanetRadius  world radius, terrain units
//   uniform float     uTexelSize     spacing of the baked samples, terrain units
//   uniform float     uBandTexel     uTexelSize when band-limiting is on, else 0
//
//   vec3 patchBakeDirAt(vec2 texel)
//     Unit direction of the patch grid point `texel` (0 = patch edge; may lie
//     beyond the patch edges, within the margin of the direction grid).
//   vec3 patchBakeGradient(vec2 texel, float step, float dA, float dB)
//     Surface gradient (3D tangent vector, per terrain unit) at the patch grid
//     point `texel` of a field whose differences between the grid points
//     ±step texels away are dA (along s) and dB (along t).
//   vec3 patchBakeDir()
//     Unit direction of the texel being shaded.  The 3D sampling position is
//     patchBakeDir() * uPlanetRadius.

uniform sampler2D uDirTex;
uniform float     uDirMargin;
uniform vec2      uBakeSize;
uniform float     uBakeBorder;
uniform float     uPlanetRadius;
uniform float     uTexelSize;
uniform float     uBandTexel;

vec3 patchBakeDirAt(vec2 texel) {
  vec2 st      = texel / max(uBakeSize - 1.0, vec2(1.0));
  vec2 dirSize = vec2(textureSize(uDirTex, 0));
  vec2 dirUv   = (st * (dirSize - 2.0 * uDirMargin - 1.0) + uDirMargin + 0.5) / dirSize;
  return normalize(texture(uDirTex, dirUv).xyz);
}

// The gradient g is the tangent vector matching the differences along the two
// grid directions: with a = P(+s) - P(-s), b = P(+t) - P(-t) projected on the
// tangent plane, g = α a + β b where g·a = dA and g·b = dB.  It does not depend
// on the shape of the grid (neither square nor evenly spaced on a sphere).
vec3 patchBakeGradient(vec2 texel, float step, float dA, float dB) {
  vec3 up = patchBakeDirAt(texel);
  vec3 a  = (patchBakeDirAt(texel + vec2(step, 0.0)) - patchBakeDirAt(texel - vec2(step, 0.0))) * uPlanetRadius;
  vec3 b  = (patchBakeDirAt(texel + vec2(0.0, step)) - patchBakeDirAt(texel - vec2(0.0, step))) * uPlanetRadius;
  a -= up * dot(a, up);
  b -= up * dot(b, up);

  float aa = dot(a, a), ab = dot(a, b), bb = dot(b, b);
  float det   = max(aa * bb - ab * ab, 1e-30);
  float alpha = (bb * dA - ab * dB) / det;
  float beta  = (aa * dB - ab * dA) / det;
  return alpha * a + beta * b;
}

vec3 patchBakeDir() {
  return patchBakeDirAt(gl_FragCoord.xy - 0.5 - uBakeBorder);
}
