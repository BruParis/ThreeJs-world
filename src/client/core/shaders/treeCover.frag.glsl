// Tree cover — fragment shader.
//
// Three's MeshStandardMaterial fragment shader (r168, meshphysical.glsl.js with
// STANDARD only) with the canopy written in place of the color and normal
// stages.  The canopy is cut away where it is lower than COVER_MIN of the crown
// height, which shows the terrain between the crowns and outside the forest,
// and outside the distance range of its ring (uRingRange, mesh-local).
// Lighting, tone mapping and color space are Three's chunks, unchanged.
//
// Defines (TreeCover): COVER_MIN.

#define STANDARD

// ── Three: material uniforms (ShaderLib.standard) ─────────────────────────────
uniform vec3  diffuse;
uniform vec3  emissive;
uniform float roughness;
uniform float metalness;
uniform float opacity;

varying vec3 vViewPosition;

#include <common>
#include <packing>
#include <dithering_pars_fragment>
#include <color_pars_fragment>
#include <uv_pars_fragment>
#include <map_pars_fragment>
#include <alphamap_pars_fragment>
#include <alphatest_pars_fragment>
#include <alphahash_pars_fragment>
#include <aomap_pars_fragment>
#include <lightmap_pars_fragment>
#include <emissivemap_pars_fragment>
#include <iridescence_fragment>
#include <cube_uv_reflection_fragment>
#include <envmap_common_pars_fragment>
#include <envmap_physical_pars_fragment>
#include <fog_pars_fragment>
#include <lights_pars_begin>
#include <normal_pars_fragment>
#include <lights_physical_pars_fragment>
#include <transmission_pars_fragment>
#include <shadowmap_pars_fragment>
#include <bumpmap_pars_fragment>
#include <normalmap_pars_fragment>
#include <clearcoat_pars_fragment>
#include <iridescence_pars_fragment>
#include <roughnessmap_pars_fragment>
#include <metalnessmap_pars_fragment>
#include <logdepthbuf_pars_fragment>
#include <clipping_planes_pars_fragment>

// ── Canopy ────────────────────────────────────────────────────────────────────
uniform vec2  uRingRange;

varying vec3  vCoverColor;
varying float vCover;

void main() {

  if (vCover < COVER_MIN) discard;
  float ringDist = length(vViewPosition);
  if (ringDist < uRingRange.x || ringDist >= uRingRange.y) discard;

  vec4 diffuseColor = vec4( vCoverColor, opacity );
  #include <clipping_planes_fragment>

  ReflectedLight reflectedLight = ReflectedLight( vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ) );
  vec3 totalEmissiveRadiance = emissive;

  #include <logdepthbuf_fragment>

  float roughnessFactor = roughness;
  float metalnessFactor = metalness;

  // ── Canopy: normal, view space (vNormal, from the crown shape) ─────────────
  vec3 normal = normalize( vNormal );
  vec3 nonPerturbedNormal = normal;

  // ── Three: lighting ────────────────────────────────────────────────────────
  #include <lights_physical_fragment>
  #include <lights_fragment_begin>
  #include <lights_fragment_maps>
  #include <lights_fragment_end>

  vec3 totalDiffuse  = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
  vec3 totalSpecular = reflectedLight.directSpecular + reflectedLight.indirectSpecular;
  vec3 outgoingLight = totalDiffuse + totalSpecular + totalEmissiveRadiance;

  // ── Three: output ──────────────────────────────────────────────────────────
  #include <opaque_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
  #include <premultiplied_alpha_fragment>
  #include <dithering_fragment>
}
