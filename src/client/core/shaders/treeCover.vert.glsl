// Tree cover — vertex shader.
//
// A canopy over the forested part of a terrain patch near the camera
// (TreeCover): a fine grid drawn in tiles, one instance per tile.  Each vertex
// stands on the displaced terrain and is raised by the canopy: the union of
// round crowns, one per cell of a 3D grid of `crown` km on the planet, at a
// jittered point (hash of the cell).  A crown is a half-ellipsoid of radius
// CROWN_RADIUS crown cells and height uCrownHeight around the point projected
// on the surface; it exists when its random number is below the tree density.
// The canopy is a function of the 3D planet position only, so it is seamless
// across tiles, patches and LOD levels.
//
// Tiles: instance k is the tile uTileStart + (k mod uTileCountX,
// k div uTileCountX); the grid point g ∈ [0, 1]² of a tile lies at the patch
// coordinate (tile + g) · uTileSize.
//
// Rings: the cover is drawn in distance rings, each with its own tile grid;
// uGridStep is the ring's grid step in crown cells.  Where the step is too
// coarse to sample the crowns (from 1/4 to 1 crown cell), the crown profile is
// replaced by its mean, CROWN_MEAN × density, so coarse rings show the canopy
// as a smooth layer instead of sampling the crowns at random.
//
// The canopy height fades to 0 between uCoverFade.x and uCoverFade.y (distance
// to the camera, mesh-local).
//
// Patch frame (mesh-local)
//   sphere patch: position = (direction − uCenter) · uSurfaceRadius, up = direction
//   flat patch (FLAT_PATCH): position = uFlatOrigin + s · uFlatAxisS + t · uFlatAxisT,
//                 up = uFlatUp
//   direction: the patch's direction grid (uDirTex), used for the crowns on both;
//   the crown normals are in the planet frame, turned into the mesh frame by
//   uDomainToWorld (identity for sphere patches)
//
// Geometry attributes
//   position     – grid point of the tile: x = g.s, z = g.t
//
// Defines (TreeCover): CROWN_RADIUS, FLAT_PATCH.

#define CROWN_MEAN 0.55

#include <common>
#include <logdepthbuf_pars_vertex>
#include <clipping_planes_pars_vertex>
#include "../noise/fractalNoise3.glsl"

// Tiles
uniform ivec2 uTileStart;
uniform int   uTileCountX;
uniform float uTileSize;           // tile edge, patch coordinate
uniform float uGridStep;           // grid step of the ring, crown cells

// Patch frame
uniform sampler2D uDirTex;         // direction grid of the patch (PatchDomain.dirs)
uniform float     uDirMargin;      // samples of the direction grid beyond each patch edge
uniform mat3      uDomainToWorld;  // planet frame → mesh frame
#ifdef FLAT_PATCH
uniform vec3 uFlatOrigin;
uniform vec3 uFlatAxisS;
uniform vec3 uFlatAxisT;
uniform vec3 uFlatUp;
#else
uniform vec3  uCenter;             // unit direction of the mesh origin
uniform float uSurfaceRadius;      // radius of the undisplaced sphere, mesh-local
#endif

// Baked patch textures and terrain scale
uniform sampler2D uElevationTex;
uniform sampler2D uTreeDensityTex;
uniform float uElevOffset;
uniform float uSeaLevel;
uniform float uVerticalScale;      // displayed relief, terrain units per unit of elevation
uniform float uUnitToLocal;        // mesh-local length of one terrain unit

// Canopy
uniform float uPlanetRadiusKm;
uniform float uCrownKm;            // crown cell, km
uniform float uCrownHeight;        // crown height, mesh-local
uniform float uKmToLocal;          // mesh-local length of one km
uniform vec2  uCoverFade;          // distances where the canopy starts and ends fading, mesh-local
uniform vec3  uTreeColor;

varying vec3  vViewPosition;
varying vec3  vNormal;
varying vec3  vCoverColor;
varying float vCover;              // canopy height / crown height

vec2 coverTexelUv(vec2 st, vec2 texSize) {
  return (st * (texSize - 1.0) + 0.5) / texSize;
}

void main() {
  // ── Grid point ─────────────────────────────────────────────────────────────
  ivec2 tile = uTileStart + ivec2(gl_InstanceID % uTileCountX, gl_InstanceID / uTileCountX);
  vec2  st   = (vec2(tile) + position.xz) * uTileSize;

  vec2 dirSize = vec2(textureSize(uDirTex, 0));
  vec2 dirUv   = (st * (dirSize - 2.0 * uDirMargin - 1.0) + uDirMargin + 0.5) / dirSize;
  vec3 dir     = normalize(texture2D(uDirTex, dirUv).xyz);

#ifdef FLAT_PATCH
  vec3 up   = normalize(uFlatUp);
  vec3 base = uFlatOrigin + st.x * uFlatAxisS + st.y * uFlatAxisT;
#else
  vec3 up   = dir;
  vec3 base = (dir - uCenter) * uSurfaceRadius;
#endif

  float density = texture2D(uTreeDensityTex, coverTexelUv(st, vec2(textureSize(uTreeDensityTex, 0)))).r;
  float elev    = texture2D(uElevationTex,   coverTexelUv(st, vec2(textureSize(uElevationTex, 0)))).r + uElevOffset;
  vec3  ground  = base + up * ((max(elev, uSeaLevel) - uSeaLevel) * uVerticalScale * uUnitToLocal);

  // ── Canopy: the highest crown over this point ──────────────────────────────
  // q: point on the planet in crown cells; crowns are compared in the tangent plane.
  vec3  q     = dir * (uPlanetRadiusKm / uCrownKm);
  vec3  cell  = floor(q);
  float best  = 0.0;               // crown profile, [0, 1]
  vec3  bestD = vec3(0.0);         // tangent offset from that crown's centre, crown cells
  float bestR = 0.0;               // that crown's random number
  for (int i = -1; i <= 1; i++) {
    for (int j = -1; j <= 1; j++) {
      for (int k = -1; k <= 1; k++) {
        vec3  c      = cell + vec3(float(i), float(j), float(k));
        vec3  h      = hash33(c);
        vec3  d      = q - (c + 0.5 + 0.5 * h);
        float radial = dot(d, dir);
        vec3  tang   = d - radial * dir;
        float r2     = dot(tang, tang) / (CROWN_RADIUS * CROWN_RADIUS);
        float alive  = step(abs(radial), 0.5) * step(fract(h.x * 13.17 + h.y * 7.31), density);
        float prof   = alive * sqrt(max(1.0 - r2, 0.0));
        if (prof > best) { best = prof; bestD = tang; bestR = fract(h.z * 5.73 + h.x * 3.11); }
      }
    }
  }

  // Coarse rings: the mean canopy instead of the crowns.
  float coarse = smoothstep(0.25, 1.0, uGridStep);
  best = mix(best, CROWN_MEAN * density, coarse);

  vec4  mvGround = modelViewMatrix * vec4(ground, 1.0);
  float fade     = 1.0 - smoothstep(uCoverFade.x, uCoverFade.y, length(mvGround.xyz));
  float height   = uCrownHeight * fade;

  // Normal of the winning crown: up minus the gradient of its height in the tangent plane.
  // dh/d(offset in mesh-local) = −height · offset / (radius² · profile).
  float radiusLocal = CROWN_RADIUS * uCrownKm * uKmToLocal;
  vec3  offset      = bestD * uCrownKm * uKmToLocal;
  vec3  grad        = -(1.0 - coarse) * height * offset / (radiusLocal * radiusLocal * max(best, 0.2));
  vec3  objectNormal = normalize(uDomainToWorld * (dir - grad));

  vec3 transformed = ground + up * (height * best);
  vec4 mvPosition  = modelViewMatrix * vec4(transformed, 1.0);
  gl_Position      = projectionMatrix * mvPosition;

  vViewPosition = -mvPosition.xyz;
  vNormal       = normalize(normalMatrix * objectNormal);
  vCover        = best * fade;
  vCoverColor   = uTreeColor * mix(0.75, 1.15, bestR);

  #include <logdepthbuf_vertex>
  #include <clipping_planes_vertex>
}
