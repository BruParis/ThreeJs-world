// base: elevation
// Baseline: only the direction lookup of the texel (cost of an empty pass).
void main() {
  vec3 up = patchBakeDir();
  fragColor = vec4(up, 1.0);
  fragAttr  = vec4(0.0);
  fragBase  = vec4(0.0);
}
