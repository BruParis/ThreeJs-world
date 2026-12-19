// base: elevation
// Noise + erosion (computeElevation) once, with a fixed base level: no biome query.
void main() {
  vec3 up = patchBakeDir();
  vec3 P  = up * uPlanetRadius;
  float e, ridge, depth, noiseElev;
  computeElevation(P, up, 0.5, vec3(0.0), 1.0, e, ridge, depth, noiseElev);
  fragColor = vec4(e, ridge, depth, noiseElev);
  fragAttr  = vec4(0.0);
  fragBase  = vec4(0.0);
}
