// base: elevation
// biomeBlend: blend of one per-biome parameter (inputs synthesised, no biomeLocate).
void main() {
  vec3 up = patchBakeDir();
  float dist[BIOME_MAX];
  for (int b = 0; b < BIOME_MAX; b++) dist[b] = abs(up[b % 3]) * 0.01;
  int   own   = int(abs(up.x) * float(BIOME_MAX)) % BIOME_MAX;
  float coast = abs(up.y) * 0.01;
  float W     = 0.005 + abs(up.z) * 0.001;
  fragColor = vec4(biomeBlend(uBiomeBaseLevel, own, W, dist), 0.0, 0.0, 1.0);
  fragAttr  = vec4(0.0);
  fragBase  = vec4(0.0);
}
