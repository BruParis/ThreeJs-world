// base: elevation
// FractalNoise3: the base terrain noise with its analytic derivative.
void main() {
  vec3 up = patchBakeDir();
  vec3 P  = up * uPlanetRadius;
  fragColor = FractalNoise3(P, uFractalFreq, uFractalOctaves, uFractalLacunarity, uFractalGain, uBandTexel);
  fragAttr  = vec4(0.0);
  fragBase  = vec4(0.0);
}
