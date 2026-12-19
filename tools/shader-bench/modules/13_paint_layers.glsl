// base: elevation
// paintLayer0..3: the four paint map reads of computeElevation.
void main() {
  vec3 up = patchBakeDir();
  vec3 P  = up * uPlanetRadius;
  fragColor = paintLayer0(P) + paintLayer1(P) + paintLayer2(P) + paintLayer3(P);
  fragAttr  = vec4(0.0);
  fragBase  = vec4(0.0);
}
