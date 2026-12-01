/**
 * Biome boundaries — the biome layout a terrain patch is baked with.
 *
 * A biome layout is described by its boundaries only: great-circle arcs of the
 * planet, each separating two different biomes.  The same description serves
 *   - the World tab: edges between tiles of different biomes (e.g. an oceanic
 *     tile next to a continental one);
 *   - the Shaders tab: rays drawn from a point on the flat patch (the patch is a
 *     gnomonic projection, so its straight lines are great circles).
 *
 * The elevation bake pass (see biome.glsl) finds, per texel, the nearest
 * boundary — the side of it tells the biome of the texel — and the distance to
 * every other biome, from which it derives blend weights.  Biome parameters are
 * blended with these weights, so transitions are smooth and continuous across
 * patches.
 *
 * Only the boundaries near a patch need to be given; a patch with no boundary
 * is entirely of `defaultBiome`.
 */

import * as THREE from 'three';

// ── Biome ids ──────────────────────────────────────────────────────────────────
// One per geological type of the World-tab tiles (orogens: one per intensity).
// Only the ocean (oceanic crust) is below sea level.  Must stay below BIOME_MAX.

/** Land with no geological type. */
export const BIOME_STANDARD         = 0;
/** Oceanic crust: the only ocean biome (flat floor). */
export const BIOME_OCEAN            = 1;
export const BIOME_SHIELD           = 2;
export const BIOME_PLATFORM         = 3;
export const BIOME_ANCIENT_OROGEN   = 4;
export const BIOME_FOLD_AND_THRUST  = 5;
export const BIOME_BASIN            = 6;
export const BIOME_MAGMATIC         = 7;
export const BIOME_EXTENDED_CRUST   = 8;
export const BIOME_IGNEOUS_PROVINCE = 9;
export const BIOME_OCEANIC_RIDGE    = 10;
export const BIOME_OCEANIC_PLATEAU  = 11;
export const BIOME_OROGEN_LOW       = 12;
export const BIOME_OROGEN_MODERATE  = 13;
export const BIOME_OROGEN_HIGH      = 14;
export const BIOME_OROGEN_VERY_HIGH = 15;

/** Maximum number of biome ids the shader handles. */
export const BIOME_MAX = 16;

export const BIOME_NAMES: Record<number, string> = {
  [BIOME_STANDARD]:         'Standard',
  [BIOME_OCEAN]:            'Oceanic crust',
  [BIOME_SHIELD]:           'Shield',
  [BIOME_PLATFORM]:         'Platform',
  [BIOME_ANCIENT_OROGEN]:   'Ancient orogen',
  [BIOME_FOLD_AND_THRUST]:  'Fold and thrust',
  [BIOME_BASIN]:            'Basin',
  [BIOME_MAGMATIC]:         'Magmatic',
  [BIOME_EXTENDED_CRUST]:   'Extended crust',
  [BIOME_IGNEOUS_PROVINCE]: 'Igneous province',
  [BIOME_OCEANIC_RIDGE]:    'Oceanic ridge',
  [BIOME_OCEANIC_PLATEAU]:  'Oceanic plateau',
  [BIOME_OROGEN_LOW]:       'Orogen (low)',
  [BIOME_OROGEN_MODERATE]:  'Orogen (moderate)',
  [BIOME_OROGEN_HIGH]:      'Orogen (high)',
  [BIOME_OROGEN_VERY_HIGH]: 'Orogen (very high)',
};

/** Display colors (debug view, editor overlay), RGB in [0, 1]. */
export const BIOME_COLORS: Record<number, [number, number, number]> = {
  [BIOME_STANDARD]:         [0.35, 0.60, 0.20],
  [BIOME_OCEAN]:            [0.10, 0.25, 0.75],
  [BIOME_SHIELD]:           [1.00, 0.60, 0.20],
  [BIOME_PLATFORM]:         [1.00, 0.60, 0.80],
  [BIOME_ANCIENT_OROGEN]:   [0.10, 0.50, 0.50],
  [BIOME_FOLD_AND_THRUST]:  [0.30, 0.70, 0.40],
  [BIOME_BASIN]:            [0.60, 0.60, 0.90],
  [BIOME_MAGMATIC]:         [0.80, 0.30, 0.20],
  [BIOME_EXTENDED_CRUST]:   [0.60, 0.40, 0.60],
  [BIOME_IGNEOUS_PROVINCE]: [0.60, 0.20, 0.80],
  [BIOME_OCEANIC_RIDGE]:    [0.40, 0.80, 0.90],
  [BIOME_OCEANIC_PLATEAU]:  [0.30, 0.45, 0.70],
  [BIOME_OROGEN_LOW]:       [0.70, 1.00, 1.00],
  [BIOME_OROGEN_MODERATE]:  [0.40, 0.90, 0.95],
  [BIOME_OROGEN_HIGH]:      [0.15, 0.75, 0.90],
  [BIOME_OROGEN_VERY_HIGH]: [0.95, 0.95, 0.95],
};

// ── Boundary description ───────────────────────────────────────────────────────

/**
 * A boundary arc from `a` to `b` (unit vectors, less than half a great circle
 * apart).  `left` is the biome on the side where dot(cross(a, b), p) > 0.
 */
export interface BiomeBoundaryEdge {
  a: THREE.Vector3;
  b: THREE.Vector3;
  left:  number;
  right: number;
}

export interface BiomeBoundarySet {
  /** Biome of the whole patch when there is no boundary. */
  defaultBiome: number;
  edges: BiomeBoundaryEdge[];
}

/** Adds an edge with its biomes ordered by the side `sample` lies on. */
export function pushBoundaryEdge(
  edges: BiomeBoundaryEdge[],
  a: THREE.Vector3, b: THREE.Vector3,
  sample: THREE.Vector3, sampleBiome: number, otherBiome: number,
): void {
  const n = new THREE.Vector3().crossVectors(a, b);
  const sampleLeft = n.dot(sample) > 0;
  edges.push({
    a: a.clone().normalize(),
    b: b.clone().normalize(),
    left:  sampleLeft ? sampleBiome : otherBiome,
    right: sampleLeft ? otherBiome  : sampleBiome,
  });
}

// ── GPU packing ────────────────────────────────────────────────────────────────

/** Edges stored per texture row pair — passed to biome.glsl as a define. */
export const BIOME_EDGES_PER_ROW = 1024;
/** Edges beyond this count are dropped (with a warning). */
export const MAX_BIOME_EDGES = BIOME_EDGES_PER_ROW * 16;

/**
 * Packs the boundary edges into a float texture.
 *   edge i → column i % BIOME_EDGES_PER_ROW, rows 2k and 2k + 1 (k = i / BIOME_EDGES_PER_ROW)
 *   row 2k     : (a.xyz, left)
 *   row 2k + 1 : (b.xyz, right)
 * Returns null when there are no edges.
 */
export function createBiomeEdgeTexture(set: BiomeBoundarySet): THREE.DataTexture | null {
  let count = set.edges.length;
  if (count === 0) return null;
  if (count > MAX_BIOME_EDGES) {
    console.warn(`Biome boundaries: ${count} edges, only ${MAX_BIOME_EDGES} are used.`);
    count = MAX_BIOME_EDGES;
  }

  const width  = Math.min(count, BIOME_EDGES_PER_ROW);
  const height = 2 * Math.ceil(count / BIOME_EDGES_PER_ROW);
  const data   = new Float32Array(width * height * 4);

  for (let i = 0; i < count; i++) {
    const e   = set.edges[i];
    const col = i % BIOME_EDGES_PER_ROW;
    const row = 2 * Math.floor(i / BIOME_EDGES_PER_ROW);
    const ka  = (row * width + col) * 4;
    const kb  = ((row + 1) * width + col) * 4;
    data[ka] = e.a.x; data[ka + 1] = e.a.y; data[ka + 2] = e.a.z; data[ka + 3] = e.left;
    data[kb] = e.b.x; data[kb + 1] = e.b.y; data[kb + 2] = e.b.z; data[kb + 3] = e.right;
  }

  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** Number of edges actually stored by createBiomeEdgeTexture. */
export function biomeEdgeCount(set: BiomeBoundarySet): number {
  return Math.min(set.edges.length, MAX_BIOME_EDGES);
}
