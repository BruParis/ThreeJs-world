// base: elevation
// The erosion alone (applyTerrain), fed with a cheap one-octave noise and its slope.
void main() {
  vec3 up = patchBakeDir();
  vec3 P  = up * uPlanetRadius;
  vec4 n  = noised3(P * uFractalFreq);
  vec3 slope = n.yzw * uFractalFreq;
  slope -= up * dot(slope, up);
  float e, ridge, depth;
  applyTerrain(
    P, up, n.x, slope, 0.5, 1.0, 1.0, 1.0,
    1, uErosionOctaves, uErosionScale, uErosionStrength,
    uErosionGullyWeight, uErosionDetail, uErosionLacunarity,
    uErosionGain, uErosionCellScale, uErosionNormalization,
    uErosionRidgeRounding, uErosionCreaseRounding, uErosionLowering,
    uBandTexel, e, ridge, depth
  );
  fragColor = vec4(e, ridge, depth, 1.0);
  fragAttr  = vec4(0.0);
  fragBase  = vec4(0.0);
}
