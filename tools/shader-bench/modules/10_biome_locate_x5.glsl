// base: elevation
// biomeLocate 5 times (texel + 4 offsets), as the elevation pass does for the base-level slope.
void main() {
  vec3 up = patchBakeDir();
  vec3 P  = up * uPlanetRadius;
  vec3 t1, t2;
  terrainTangentBasis(up, t1, t2);
  float h = max(uTexelSize, 1e-6);
  vec4 acc = vec4(0.0);
  for (int k = 0; k < 5 + uLoopGuard; k++) {
    float s   = (k == 1 || k == 3) ? -1.0 : 1.0;
    vec3  off = k == 0 ? vec3(0.0) : (k < 3 ? t1 : t2) * (s * h);
    int own; float coast, W; float dist[BIOME_MAX];
    biomeLocate(normalize(P + off), -1.0, own, coast, W, dist);
    acc += vec4(biomeBlend(uBiomeBaseLevel, own, W, dist), coast, W, float(own));
  }
  fragColor = acc;
  fragAttr  = vec4(0.0);
  fragBase  = vec4(0.0);
}
