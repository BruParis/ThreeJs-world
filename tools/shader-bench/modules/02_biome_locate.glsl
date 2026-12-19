// base: elevation
// One biome boundary query (biomeLocate) and the blend of the base level.
void main() {
  vec3 up = patchBakeDir();
  int own; float coast, W; float dist[BIOME_MAX];
  biomeLocate(up, -1.0, own, coast, W, dist);
  float level = biomeBlend(uBiomeBaseLevel, own, W, dist);
  fragColor = vec4(level, coast, W, float(own));
  fragAttr  = vec4(0.0);
  fragBase  = vec4(0.0);
}
