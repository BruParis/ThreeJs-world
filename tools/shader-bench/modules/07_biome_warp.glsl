// base: elevation
// biomeWarp: the boundary domain warp, with the max edge noise and λ of the planet.
void main() {
  vec3 up = patchBakeDir();
  float warpAmp = max(uBiomeParamMax.y, 0.0) * uBiomeKmToRad;
  fragColor = vec4(biomeWarp(up, warpAmp, uBiomeParamMax.z, -1.0), 1.0);
  fragAttr  = vec4(0.0);
  fragBase  = vec4(0.0);
}
