// Terrain noise routing — 3D position → elevation + ridgeMap.
//
// Every function takes a 3D position P in terrain units (a point on the planet)
// and the unit vector `up` normal to the undisplaced surface at P.  Sampling the
// noise in 3D makes the terrain continuous over the whole sphere and independent
// of the patch grid it is baked on.
//
// Exposes:
//   float baseNoise(vec3 P)
//     Raw noise in [-1, 1] for the active noise type.
//
//   void baseNoiseAndSlope(vec3 P, vec3 up, bool needSlope,
//                          out float rawN, out vec3 slope)
//     Raw noise plus its surface gradient (tangent vec3, per terrain unit).
//
//   void computeElevation(vec3 P, vec3 up, float baseLevel, vec3 baseSlope, float ampScale,
//                         out float outElev, out float outRidge,
//                         out float outErosionDepth, out float outNoiseElev)
//     Full pipeline: baseNoise → painted base elevation → applyTerrain (with
//     optional erosion).  outNoiseElev is the noise elevation alone, [0, 1].
//     baseLevel is the elevation of the noise mean (the erosion pivots around
//     it); baseSlope its surface gradient, so the erosion follows a varying level.
//     ampScale multiplies the noise amp (octave noise types only).
//
// Note: TerrainSample is NOT used as a function parameter type — many WebGL2
// drivers reject struct types in parameter positions.
//
// Requires in scope:
//   terrainTangentBasis            — from terrainSample.glsl
//   snoise, perlinNoise            — from simplex.glsl, perlin.glsl
//   FractalNoise3, terrainBandWeight — from fractalNoise3.glsl
//   collectionNoise3               — from noiseCollection3.glsl
//   applyTerrain                   — from terrain.glsl
//   paintLayer0/1/2, paintLayer0Grad — from paintMaps.glsl
//
// Paintable parameters (persistence, fractal gain / amp, gaussian amplitude, the
// erosion strengths and roundings) are read from paintMaps.glsl at P instead of
// their uniforms, so they can vary across the patch.  The pattern parameters
// (frequencies, octaves, lacunarities, cell scale) stay uniform.  The base
// elevation (the noise output, before erosion) can be painted with absolute
// values; erosion then carves the painted elevation like the noise.
//
// Uniforms referenced (declared in the compute pass before this include):
//   uNoiseType, uNoiseScale, uNoiseOctaves, uNoisePersistence, uNoiseLacunarity
//   uGaussCenter, uGaussSigma, uGaussAmplitude
//   uFractalAmp, uFractalFreq, uFractalOctaves, uFractalLacunarity, uFractalGain
//   uErosionEnabled + all uErosion* params
//   uBandTexel   — grid spacing used to fade unresolved octaves (0 = no fading)
//   uLoopGuard   — always 0, keeps the finite-difference loops from being unrolled

// Fractal noise amplitude the erosion is tuned for: the noise is brought to this
// amplitude before erosion (see applyTerrain), so all the downstream erosion
// operations (filter constants, strength, range correction) are tuned in
// reference to this value.
#define EROSION_TUNED_AMP 0.125

// ── Noise type routing ────────────────────────────────────────────────────────

// The octave noise types share the uFractal* parameters and the amp: the
// fractal noise (4) and the noise collection (noiseCollection3.glsl), whose
// active type is the define COLLECTION_NOISE.  With BIOME_NOISE_SLOTS, each
// biome has its own octave noise type (a slot, uBiomeNoise* parameters).
#if defined(BIOME_NOISE_SLOTS)
bool octaveNoiseType() { return true; }

// Weight of each slot at the point being baked (biomeNoiseWeights), set by
// the compute pass.
float biomeNoiseWeight[BIOME_NOISE_SLOTS];

// Noise of slot k times its amp, with its gradient (0 for the types without one).
vec4 _biomeSlotNoise(int k, vec3 P, vec3 up) {
  int type = uBiomeNoiseType[k];
  vec4 n = type == 4
    ? FractalNoise3(P, uBiomeNoiseFreq[k], uBiomeNoiseOctaves[k], uBiomeNoiseLacunarity[k], uBiomeNoiseGain[k], uBandTexel)
    : collectionNoise3(type, P, up, uBiomeNoiseFreq[k], uBiomeNoiseOctaves[k], uBiomeNoiseLacunarity[k],
                       uBiomeNoiseGain[k], uBandTexel);
  return uBiomeNoiseAmp[k] * n;
}

// The slot noises weighted by biomeNoiseWeight, with their gradient;
// noiseErosion receives the weighted share of the erosion.  With
// needSlope, the gradient of the slots without one is taken by central differences.
vec4 _biomeNoise(vec3 P, vec3 up, bool needSlope) {
  vec3 t1, t2;
  terrainTangentBasis(up, t1, t2);
  vec4  sum     = vec4(0.0);
  float erosion = 0.0;
  // uLoopGuard: loops not unrolled, the noises compiled once (shader size).
  for (int k = 0; k < BIOME_NOISE_SLOTS + uLoopGuard; k++) {
    float w = biomeNoiseWeight[k];
    if (w <= 0.0) continue;
    int  type = uBiomeNoiseType[k];
    noiseErosion = 1.0;
    vec4 n    = _biomeSlotNoise(k, P, up);
    erosion  += w * noiseErosion;
    if (needSlope && type != 4 && !collectionHasGradient(type)) {
      float GE = 0.05 / uBiomeNoiseFreq[k];
      float d1 = 0.0, d2 = 0.0;
      for (int j = 0; j < 4 + uLoopGuard; j++) {
        float s = (j == 0 || j == 2) ? -1.0 : 1.0;
        float f = _biomeSlotNoise(k, P + (j < 2 ? t1 : t2) * (s * GE), up).x;
        if (j < 2) d1 += s * f;
        else       d2 += s * f;
      }
      n.yzw = (t1 * d1 + t2 * d2) / (2.0 * GE);
    }
    sum += w * n;
  }
  noiseErosion = erosion;
  return sum;
}
#elif defined(COLLECTION_NOISE)
bool octaveNoiseType() { return true; }

// Collection noise times amp, with its gradient (amp treated as a constant).
vec4 _collectionNoise(vec3 P, vec3 up) {
  vec4 l0 = paintLayer0(P);
  return l0.w * collectionNoise3(COLLECTION_NOISE, P, up, uFractalFreq, uFractalOctaves, uFractalLacunarity, l0.z, uBandTexel);
}
#else
bool octaveNoiseType() { return uNoiseType == 4; }
#endif

// Band-limited FBM over simplex (type 0) or Perlin (type 1) noise.  Output in [-1, 1].
float _noiseFbm(vec3 P) {
  float total  = 0.0;
  float amp    = 1.0;
  float freq   = uNoiseScale;
  float maxVal = 0.0;
  float persistence = paintLayer0(P).y;
  for (int i = 0; i < uNoiseOctaves; i++) {
    float w = terrainBandWeight(1.0 / freq, uBandTexel);
    if (w > 0.0) {
      vec3 q = P * freq;
      float n = 0.0;
      if (uNoiseType == 1) n = perlinNoise(q.x, q.y, q.z);
      else                 n = snoise(q);
      total += n * amp * w;
    }
    maxVal += amp;
    amp    *= persistence;
    freq   *= uNoiseLacunarity;
  }
  return total / max(maxVal, 1e-6);
}

// Gaussian bump centred on uGaussCenter (terrain units), sigma in terrain units.
float _gaussian3D(vec3 P) {
  vec3  d     = P - uGaussCenter;
  float sigma = max(uGaussSigma, 0.001);
  return paintLayer1(P).x * exp(-dot(d, d) / (2.0 * sigma * sigma));
}

// Returns raw noise in [-1, 1] for the active noise type.
float baseNoise(vec3 P) {
#if defined(BIOME_NOISE_SLOTS)
  return _biomeNoise(P, normalize(P), false).x;
#elif defined(COLLECTION_NOISE)
  return _collectionNoise(P, normalize(P)).x;
#else
  if (uNoiseType == 3) return _gaussian3D(P) * 2.0 - 1.0;
  if (uNoiseType == 4) {
    vec4 l0 = paintLayer0(P);
    return l0.w * FractalNoise3(P, uFractalFreq, uFractalOctaves, uFractalLacunarity, l0.z, uBandTexel).x;
  }
  return _noiseFbm(P);
#endif
}

// Raw noise and its surface gradient.  The gradient is only computed when
// needSlope is true (it costs four extra noise evaluations for the noise
// types that have no analytic derivative).
void baseNoiseAndSlope(vec3 P, vec3 up, bool needSlope, out float rawN, out vec3 slope) {
  slope = vec3(0.0);

#ifdef BIOME_NOISE_SLOTS
  vec4 b = _biomeNoise(P, up, needSlope);
  rawN  = b.x;
  slope = b.yzw - up * dot(b.yzw, up);
#else

  if (uNoiseType == 4) {
    // FractalNoise3 tracks its derivative analytically.  amp is treated as a
    // constant: the slope only feeds the erosion, which removes amp (see applyTerrain).
    vec4 l0 = paintLayer0(P);
    vec4 n  = FractalNoise3(P, uFractalFreq, uFractalOctaves, uFractalLacunarity, l0.z, uBandTexel);
    rawN  = l0.w * n.x;
    slope = l0.w * n.yzw;
    slope -= up * dot(slope, up);
    return;
  }

#ifdef COLLECTION_NOISE
  float GE = 0.05 / uFractalFreq;
  if (collectionHasGradient(COLLECTION_NOISE)) {
    vec4 n = _collectionNoise(P, up);
    rawN  = n.x;
    slope = n.yzw - up * dot(n.yzw, up);
    return;
  }
#else
  float GE = 0.5 / max(uNoiseScale, 0.5);
#endif

  rawN = baseNoise(P);
  if (!needSlope) return;

  vec3 t1, t2;
  terrainTangentBasis(up, t1, t2);
  // One loop (not unrollable, see uLoopGuard) so baseNoise is compiled once.
  float d1 = 0.0, d2 = 0.0;
  for (int k = 0; k < 4 + uLoopGuard; k++) {
    float s = (k == 0 || k == 2) ? -1.0 : 1.0;
    float f = baseNoise(P + (k < 2 ? t1 : t2) * (s * GE));
    if (k < 2) d1 += s * f;
    else       d2 += s * f;
  }
  slope = (t1 * d1 + t2 * d2) / (2.0 * GE);
#endif
}

// ── Pipeline: position → elevation + ridgeMap + erosionDepth ─────────────────

// Amp of the octave noise at P: the slot amps weighted by biomeNoiseWeight
// with BIOME_NOISE_SLOTS, the (painted) fractal amp otherwise.
float noiseAmp(vec3 P) {
#ifdef BIOME_NOISE_SLOTS
  float a = 0.0;
  for (int k = 0; k < BIOME_NOISE_SLOTS; k++) a += biomeNoiseWeight[k] * uBiomeNoiseAmp[k];
  return a;
#else
  return paintLayer0(P).w;
#endif
}

void computeElevation(vec3 P, vec3 up, float baseLevel, vec3 baseSlope, float ampScale,
                      out float outElev, out float outRidge, out float outErosionDepth,
                      out float outNoiseElev) {
  outElev         = 0.0;
  outRidge        = 0.0;
  outErosionDepth = 0.0;

  float rawN;
  vec3  rawSlope;
  bool erode = uErosionEnabled == 1;
  baseNoiseAndSlope(P, up, erode, rawN, rawSlope);

  // Amp scale (octave noises only, where amp applies).  Like amp, treated as a
  // constant for the slope: the erosion removes it (heightScale below).
  if (!octaveNoiseType()) ampScale = 1.0;
  rawN     *= ampScale;
  rawSlope *= ampScale;

  vec4 l0 = paintLayer0(P);
  vec4 l1 = paintLayer1(P);
  vec4 l2 = paintLayer2(P);

  // Base elevation: the painted value where painted (absolute), the noise elsewhere.
  //   e = mix(noise, v, c) = noise * (1 - c) + w,   w = v * c (l0.x), c = l3.x
  // rawN is in [-1, 1] (elevation = rawN * 0.5 + baseLevel).
  float noiseElev = rawN * 0.5 + baseLevel;
  outNoiseElev = noiseElev;
  float c = paintLayer3(P).x;
  rawN = 2.0 * (noiseElev * (1.0 - c) + l0.x - baseLevel);
  if (erode && uPaintEnabled == 1) {
    // Slope of e: (1 - c) * noise' - noise * c' + w'  (rawN units: × 2).
    vec3 t1, t2;
    terrainTangentBasis(up, t1, t2);
    vec4 w1, w2, c1, c2;
    paintLayer0Grad(P, up, w1, w2);
    paintLayer3Grad(P, up, c1, c2);
    vec3 gradW = t1 * w1.x + t2 * w2.x;
    vec3 gradC = t1 * c1.x + t2 * c2.x;
    rawSlope = (1.0 - c) * rawSlope + 2.0 * (gradW - noiseElev * gradC);
  }
  // Slope of the base level (rawN units), where the noise is not painted over.
  rawSlope += 2.0 * (1.0 - c) * baseSlope;

  // Erosion calibration (see applyTerrain).  An octave noise is rawN = amp * noise:
  // its peaks are at about 0.6 * amp (as in the shadertoy), and the erosion runs
  // at amp = EROSION_TUNED_AMP, so amp is a pure vertical scale of the result.
  // The other noise types are already in [-1, 1].
  float amp         = max(noiseAmp(P) * ampScale, 1e-6);
  float fadeRange   = octaveNoiseType() ? 0.6 * amp : 1.0;
  float heightScale = octaveNoiseType() ? EROSION_TUNED_AMP / amp : 1.0;

  // No gullies below a minimum real (unexaggerated) slope of the terrain.
  float realSlope = length(rawSlope) * uRealSlopeScale;
  float gullyMask = smoothstep(0.7 * uGullyMinSlope, uGullyMinSlope, realSlope);

  // Share of the erosion the noise lets through.
  float erosionShare = 1.0;
#if defined(COLLECTION_NOISE) || defined(BIOME_NOISE_SLOTS)
  erosionShare = noiseErosion;
#endif
  gullyMask *= erosionShare;

  applyTerrain(
    P, up, rawN, rawSlope, baseLevel, fadeRange, heightScale, gullyMask,
    uErosionEnabled,
    uErosionOctaves, uErosionScale, l1.y * erosionShare /* strength */,
    l1.z /* gully weight */, l1.w /* detail */, uErosionLacunarity,
    l2.x /* gain */, uErosionCellScale, l2.y /* normalization */,
    l2.z /* ridge rounding */, l2.w /* crease rounding */, uErosionLowering,
    uBandTexel,
    outElev, outRidge, outErosionDepth
  );
}

// Elevation only.  uElevOffset is a render-time uniform not available here, so the
// compute pass bakes gradients at offset = 0; the offset is a uniform shift that
// does not change the gradient.
