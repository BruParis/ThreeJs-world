// Terrain parameters shared by every terrain patch (TerrainSharedUniforms).
//
// TERRAIN_SHARED_UNIFORMS (define, TERRAIN_SHARED_DEFINES): the declarations of
// every member of TerrainSharedUniforms SHARED_MEMBERS: the TerrainShared
// uniform block (float and vec3 members) and the plain uniforms (int and
// sampler2D members).
//
// uBiomeTable: one row per biome id, one column per biome property
// (TerrainSharedUniforms BIOME_TABLE).  Colour column (BIOME_TABLE_COLOR):
// rgb = colour, a = 1 for biomes with a colour; value columns: r = value,
// g = 1 for biomes with a value.

TERRAIN_SHARED_UNIFORMS
