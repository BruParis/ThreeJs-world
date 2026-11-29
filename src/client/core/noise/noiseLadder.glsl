// Noise ladder — a fractal whose base frequency may vary across space without
// tearing the noise.
//
// The octaves sit on a fixed, global ladder of frequencies (rung k:
// refFreq · lacunarity^k); only their weights depend on the wanted base
// frequency.  With s its fractional rung index and t = k - s:
//   w_k = clamp(t + 1, 0, 1) · clamp(octaves - t, 0, 1) · gain^t
// i.e. the plain fractal starting at rung s, with the boundary rungs faded.
// refFreq must be global for the result to be seamless.
//
// Usage (the caller samples its own noise):
//   NoiseLadder L = noiseLadder(refFreq, 2.0, freq, 0.5, octaves);
//   for (int i = 0; i < NOISE_LADDER_RUNGS(L); i++) {
//     int k = L.first + i;
//     sum += noiseLadderWeight(L, k) * noise(p * noiseLadderFreq(L, k));
//   }
//   sum /= noiseLadderNorm(L);   // Σ gain^i, corrected for the contrast dip between rungs
//
#ifndef NOISE_LADDER_GLSL
#define NOISE_LADDER_GLSL

struct NoiseLadder {
  float refFreq;
  float logLac;    // log2(lacunarity)
  float logGain;   // log2(gain)
  float gain;
  int   octaves;
  float s;         // base frequency on the ladder (fractional rung index)
  int   first;     // first rung with a non-zero weight
};

// Rungs from L.first that can have a non-zero weight: floor(s) .. s + octaves.
#define NOISE_LADDER_RUNGS(L) ((L).octaves + 1)

NoiseLadder noiseLadder(float refFreq, float lacunarity, float freq, float gain, int octaves) {
  NoiseLadder L;
  L.refFreq = refFreq;
  L.logLac  = log2(lacunarity);
  L.logGain = log2(gain);
  L.gain    = gain;
  L.octaves = octaves;
  L.s       = log2(max(freq, 1e-30) / refFreq) / L.logLac;
  L.first   = int(floor(L.s));
  return L;
}

float noiseLadderWeight(NoiseLadder L, int k) {
  float t = float(k) - L.s;
  return clamp(t + 1.0, 0.0, 1.0) * clamp(float(L.octaves) - t, 0.0, 1.0) * exp2(t * L.logGain);
}

float noiseLadderFreq(NoiseLadder L, int k) {
  return L.refFreq * exp2(float(k) * L.logLac);
}

float noiseLadderNorm(NoiseLadder L) {
  float g  = L.gain;
  float g2 = g * g;
  float n  = float(L.octaves);
  float u  = L.s - floor(L.s);

  // Σ_{j=0}^{N-1} g^j  and  Σ_{j=1}^{N-1} g^{2j}
  float l1   = abs(1.0 - g)  < 1e-4 ? n       : (1.0 - pow(g, n)) / (1.0 - g);
  float mid  = abs(1.0 - g2) < 1e-4 ? n - 1.0 : g2 * (1.0 - pow(g2, n - 1.0)) / (1.0 - g2);

  // Σ w_k² at fractional offset u: the fading-in rung (t = -u), the full ones
  // (t = j - u, j = 1 .. N-1) and the fading-out one (t = N - u).
  float l2u = exp2(-2.0 * u * L.logGain) * ((1.0 - u) * (1.0 - u) + mid + u * u * pow(g2, n));
  float l20 = 1.0 + mid;   // same at u = 0: the plain fractal
  return l1 * sqrt(l2u / l20);
}

#endif
