// base: elevation
// The base noise and its slope (baseNoiseAndSlope), as the elevation pass computes them.
void main() {
  vec3 up = patchBakeDir();
  vec3 P  = up * uPlanetRadius;
  float rawN; vec3 slope;
  baseNoiseAndSlope(P, up, true, rawN, slope);
  fragColor = vec4(rawN, slope);
  fragAttr  = vec4(0.0);
  fragBase  = vec4(0.0);
}
