// base: elevation
// snoise: one simplex noise evaluation (the building block of biomeParams / biomeWarp).
void main() {
  vec3 up = patchBakeDir();
  fragColor = vec4(snoise(up * uPlanetRadius), 0.0, 0.0, 1.0);
  fragAttr  = vec4(0.0);
  fragBase  = vec4(0.0);
}
