// base: elevation
// erosion3_ErosionFilter alone, with the rounding / onset of applyErosion3 and a one-octave noise slope.
void main() {
  vec3 up = patchBakeDir();
  vec3 P  = up * uPlanetRadius;
  vec4 n  = noised3(P * uFractalFreq);
  vec3 slope = n.yzw * uFractalFreq;
  slope -= up * dot(slope, up);
  float ridge;
  vec2 hd = erosion3_ErosionFilter(
    P, up, slope, n.x,
    uErosionStrength, uErosionGullyWeight, uErosionDetail,
    vec4(uErosionRidgeRounding, uErosionCreaseRounding, 0.1, 2.0), vec4(1.25, 1.25, 2.8, 1.5), vec2(0.7, 1.0),
    uErosionScale, uErosionOctaves, uErosionLacunarity,
    uErosionGain, uErosionCellScale, uErosionNormalization, uBandTexel,
    ridge
  );
  fragColor = vec4(hd, ridge, 1.0);
  fragAttr  = vec4(0.0);
  fragBase  = vec4(0.0);
}
