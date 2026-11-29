// Terrain elevation layer — coordinates the noise-to-elevation pipeline.
//
// Steps:
//   1. Range normalisation: raw noise [-1, 1] → elevation, around meanElev
//   2. Optional hydraulic erosion (applyErosion3 from erosion3.glsl), rescaled so
//      that the eroded terrain keeps the range of the noise
//
// Exposes:
//   void applyTerrain(p, up, rawNoise, rawSlope, meanElev, fadeRange, heightScale, erosionWeight,
//                     erosion params…,
//                     texelSize, out outElev, out outRidge, out outErosionDepth)
//
// The position p is 3D (a point on the planet, in terrain units) and rawSlope is
// the surface gradient of rawNoise at p (a vec3 tangent to the surface).
// meanElev:    elevation of rawNoise = 0; the erosion pivots around it.
// fadeRange:   rawNoise at which the erosion fade target reaches ±1 (≈ noise peaks).
// heightScale: factor bringing the noise to the height scale the filter is tuned for.
// erosionWeight: [0, 1] share of the erosion applied (fades it out on flat land).
//
// Note: TerrainSample is NOT used as a function parameter type — many WebGL2
// drivers reject struct types in `in`/`out`/`inout` parameter positions.
// Callers assemble the struct from the out values after the call.
//
// Requires in scope:
//   applyErosion3() — from erosion3.glsl

void applyTerrain(
  vec3  p,
  vec3  up,
  float rawNoise,
  vec3  rawSlope,
  float meanElev,
  float fadeRange,
  float heightScale,
  float erosionWeight,
  int   erosionEnabled,
  int   erosionOctaves,
  float erosionScale,
  float erosionStrength,
  float erosionGullyWeight,
  float erosionDetail,
  float erosionLacunarity,
  float erosionGain,
  float erosionCellScale,
  float erosionNormalization,
  float erosionRidgeRounding,
  float erosionCreaseRounding,
  float erosionLowering,
  float texelSize,
  out float outElev,
  out float outRidge,
  out float outErosionDepth
) {
  outRidge        = 0.0;
  outErosionDepth = 0.0;

  // Step 1: normalise [-1, 1] → elevation.
  float elev = rawNoise * 0.5 + meanElev;

  // Step 2: hydraulic erosion (optional).
  if (erosionEnabled == 1) {
    // The filter runs on the relief scaled by k (it has fixed slope thresholds).
    float k = heightScale;
    float r = rawNoise * 0.5 * k;            // height above meanElev
    float fadeTarget = clamp(rawNoise / fadeRange, -1.0, 1.0);
    float w = erosionWeight;                 // the erosion fades out on flat land
    float magnitude;
    float delta = w * applyErosion3(
      p, up, r + meanElev, rawSlope * 0.5 * k, fadeTarget,
      erosionOctaves, erosionScale, erosionStrength,
      erosionGullyWeight, erosionDetail, erosionLacunarity,
      erosionGain, erosionCellScale, erosionNormalization,
      erosionRidgeRounding, erosionCreaseRounding, erosionLowering,
      texelSize,
      outRidge, outErosionDepth, magnitude
    );
    outRidge        *= w;
    outErosionDepth *= w;
    // On flat ground the filter adds fadeTarget * magnitude, which stretches the
    // relief by 1 + magnitude / H (H = height where fadeTarget reaches 1).
    // Undo that stretch so the result keeps the noise range, then undo k.
    float H = 0.5 * fadeRange * k;
    float s = H / (H + w * magnitude);
    elev = clamp(meanElev + (r + delta) * s / k, 0.0, 1.0);
  }

  outElev = elev;
}
