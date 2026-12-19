/**
 * Shader bench — capture step (runs in Node, see bench.py).
 *
 * Runs the real World-tab patch creation, TerrainPatchOperation.createPatch,
 * on a real tectonic world, with a fake renderer that records every bake draw
 * instead of drawing: the shader, its uniform values, the textures it reads and
 * the target it writes.  bench.py then replays those draws on the GPU.
 *
 *   node capture.cjs --out capture.json [--level 4] [--patches 64] [--degree 2] [--seed 1]
 *
 * Imports go through the aliases of webpack.capture.js, so the same file
 * captures the working tree or an older commit.
 */

import * as THREE from 'three';
import { terrainParams } from '@client/shared/terrain/TerrainParams';
import { TerrainPatchOperation } from '@client/apps/world/lod/TerrainPatchOperation';
import { TileBiomeBoundaries } from '@client/apps/world/lod/TileBiomeBoundaries';
import { TileQuadTree, defaultLevelForDegree } from '@client/apps/world/tectonics/TileQuadTree';
import { GeometryBuilder } from '@client/apps/world/builders/GeometryBuilder';
import {
  buildTectonicSystem,
  computeTectonicMotion,
  computePlateBoundaries,
  caracterizePlateBoundaries,
  categorizePlates,
  computeBoundaryDominance,
  createMicroplates,
  assignGeologicalTypes,
} from '@client/apps/world/tectonics/simulation/Tectonics';
import type { QuadrantSpec } from '@core/quadtree';
import * as fs from 'fs';

// ── Options ───────────────────────────────────────────────────────────────────

function option(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

const OUT      = option('out', 'capture.json');
const LEVEL    = Number(option('level', '4'));
const PATCHES  = Number(option('patches', '64'));
const DEGREE   = Number(option('degree', '2'));   // World tab default (VisualizationManager)
const SEED     = Number(option('seed', '1'));
const PLATES   = 25;                              // TectonicManager default

// ── Deterministic world: seeded Math.random ───────────────────────────────────

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
Math.random = mulberry32(SEED);

// Browser globals touched at run time by app code (timers of the bake timer).
(globalThis as any).window ??= globalThis;

// Quiet the app logs: the JSON summary is the only output.
const log = console.log;
console.log = () => {};
console.info = () => {};

// ── Tectonic world, as TectonicManager.rebuildTectonicPlates builds it ────────

const graphs = new GeometryBuilder().buildIcosahedronGraphs(DEGREE);
const system = buildTectonicSystem(graphs.dualGraph, PLATES);
computeTectonicMotion(system);
computePlateBoundaries(system);
caracterizePlateBoundaries(system);
categorizePlates(system);
computeBoundaryDominance(system);
createMicroplates(system);
assignGeologicalTypes(system);

function* allTiles() {
  for (const plate of system.plates) yield* plate.tiles;
}
const tree   = new TileQuadTree(allTiles(), defaultLevelForDegree(DEGREE));
const biomes = new TileBiomeBoundaries(tree, system);

// ── Recording renderer ────────────────────────────────────────────────────────

type Json = any;

const textures: Record<string, Json> = {};   // data textures, by uuid
const targets:  Record<string, Json> = {};   // render targets, by uuid
const texToTarget = new Map<string, { target: string; index: number }>();
const targetIds   = new WeakMap<THREE.WebGLRenderTarget, string>();  // render targets have no uuid
const programs: Record<string, Json> = {};   // by material uuid
const draws: Json[] = [];
let materialNames = new Map<THREE.Material, string>();

const FORMATS: Record<number, number> = { [THREE.RGBAFormat]: 4, [THREE.RGFormat]: 2, [THREE.RedFormat]: 1 };
const TYPES:   Record<number, string> = { [THREE.FloatType]: 'f4', [THREE.HalfFloatType]: 'f2' };
const FILTERS: Record<number, string> = { [THREE.LinearFilter]: 'linear', [THREE.NearestFilter]: 'nearest' };

function registerTarget(t: THREE.WebGLRenderTarget): string {
  let id = targetIds.get(t);
  if (id) return id;
  id = `target${Object.keys(targets).length}`;
  targetIds.set(t, id);
  targets[id] = { width: t.width, height: t.height, count: t.textures.length, dtype: TYPES[t.texture.type] };
  t.textures.forEach((tex, index) => texToTarget.set(tex.uuid, { target: id, index }));
  return id;
}

function registerTexture(tex: THREE.Texture): Json {
  const fromTarget = texToTarget.get(tex.uuid);
  if (fromTarget) return { t: 'target', ...fromTarget };

  const data = (tex.image as { data?: ArrayBufferView }).data;
  if (!(data instanceof Float32Array)) throw new Error(`capture: unsupported texture ${tex.name || tex.uuid}`);
  if (!textures[tex.uuid]) {
    textures[tex.uuid] = {
      width:      tex.image.width,
      height:     tex.image.height,
      components: FORMATS[tex.format as number],
      filter:     FILTERS[tex.minFilter],
      data:       Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64'),
    };
  }
  return { t: 'data', id: tex.uuid };
}

function snapshot(value: unknown): Json {
  if (value === null || value === undefined) return { t: 'null' };
  if (typeof value === 'number' || typeof value === 'boolean') return { t: 'num', v: Number(value) };
  if (Array.isArray(value)) return { t: 'arr', v: value.map(Number) };
  if ((value as THREE.Texture).isTexture) return registerTexture(value as THREE.Texture);
  if ((value as THREE.Vector3).toArray) return { t: 'vec', v: (value as THREE.Vector3).toArray() };
  throw new Error(`capture: unsupported uniform value ${String(value)}`);
}

function registerProgram(m: THREE.ShaderMaterial): string {
  if (!programs[m.uuid]) {
    programs[m.uuid] = {
      name:     materialNames.get(m) ?? m.uuid,
      vertex:   m.vertexShader,
      fragment: m.fragmentShader,
      defines:  m.defines ?? {},
    };
  }
  return m.uuid;
}

let currentTarget: THREE.WebGLRenderTarget | null = null;

const fakeRenderer = {
  autoClear: true,
  getContext: () => ({ getExtension: () => null }),
  getRenderTarget: () => currentTarget,
  setRenderTarget: (t: THREE.WebGLRenderTarget | null) => { currentTarget = t; },
  render: (scene: THREE.Scene) => {
    const material = (scene.children[0] as THREE.Mesh).material as THREE.ShaderMaterial;
    if (!currentTarget) throw new Error('capture: bake draw without a render target');
    const s = currentTarget.scissor;
    const uniforms: Record<string, Json> = {};
    for (const [name, u] of Object.entries(material.uniforms)) uniforms[name] = snapshot(u.value);
    draws.push({
      program: registerProgram(material),
      target:  registerTarget(currentTarget),
      scissor: currentTarget.scissorTest ? [s.x, s.y, s.z, s.w] : null,
      uniforms,
    });
  },
  readRenderTargetPixels: () => {},
};

// ── Patches ───────────────────────────────────────────────────────────────────

const op = new TerrainPatchOperation(fakeRenderer as unknown as THREE.WebGLRenderer, terrainParams);
op.biomeSource = (spec: QuadrantSpec) => biomes.forQuadrant(spec);

// Name the bake shaders after the baker fields that hold them (elevationMaterial → elevation).
const baker = (op as any).baker as Record<string, unknown>;
for (const [field, value] of Object.entries(baker)) {
  if ((value as THREE.ShaderMaterial)?.isShaderMaterial) {
    materialNames.set(value as THREE.ShaderMaterial, field.replace(/Material$/, ''));
  }
}

/** PATCHES cells of quadtree level LEVEL, spread evenly over the six cube faces. */
function sampleCells(): QuadrantSpec[] {
  const n = 1 << LEVEL;
  const total = 6 * n * n;
  const count = Math.min(PATCHES, total);
  const specs: QuadrantSpec[] = [];
  for (let k = 0; k < count; k++) {
    const index = Math.floor((k + 0.5) * total / count);
    const face = Math.floor(index / (n * n));
    const i = index % n;
    const j = Math.floor(index / n) % n;
    specs.push({
      key: `${face}/${LEVEL}/${i}/${j}`, face, level: LEVEL,
      u0: -1 + 2 * i / n, u1: -1 + 2 * (i + 1) / n,
      v0: -1 + 2 * j / n, v1: -1 + 2 * (j + 1) / n,
    });
  }
  return specs;
}

const patches: Json[] = [];
for (const spec of sampleCells()) {
  const first = draws.length;
  op.createPatch(spec, false);
  const edges = draws[first]?.uniforms.uBiomeEdgeCount?.v ?? 0;
  patches.push({ key: spec.key, firstDraw: first, drawCount: draws.length - first, biomeEdges: edges });
}

fs.writeFileSync(OUT, JSON.stringify({
  meta: { level: LEVEL, degree: DEGREE, seed: SEED, tiles: [...allTiles()].length },
  programs, textures, targets, draws, patches,
}));

const edgeCounts = patches.map((p) => p.biomeEdges);
log(JSON.stringify({
  out: OUT, patches: patches.length, draws: draws.length,
  passes: Object.values(programs).map((p: Json) => p.name),
  biomeEdges: { min: Math.min(...edgeCounts), max: Math.max(...edgeCounts) },
}));
process.exit(0); // app timers (bake timer) would keep Node alive
