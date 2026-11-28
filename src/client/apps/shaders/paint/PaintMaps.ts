/**
 * Painted maps of the Shaders-tab patch: data, brushes, undo, and the GPU
 * textures read by core/shaders/paintMaps.glsl.
 *
 * Every layer covers the whole patch with a PAINT_RES² vertex-centred grid
 * (texel (i, j) sits at patch coordinate (i, j) / (PAINT_RES - 1); i runs east,
 * j south, like the baked textures).
 *
 * All layers hold absolute values.  Per texel: a painted value and a coverage
 * in [0, 1], and
 *   value = mix(unpainted, painted, coverage)
 * where the unpainted value is the panel slider (parameter layers) or the noise
 * elevation (base elevation layer, read back from the last bake).  Painted
 * areas hold exactly what was painted, soft brush edges blend into the
 * unpainted value, and "Erase" lowers the coverage.
 *
 * Parameter layers are composed on the CPU (the shader reads the final value).
 * The base elevation is sent as painted × coverage and coverage: the shader
 * mixes it with the noise, which only it computes.
 */

import * as THREE from 'three';
import type { TerrainParams } from '../../../shared/terrain/TerrainParams';
import { PAINT_LAYERS, paintLayer, paintLowest, type PaintLayerId, type PaintLayerDef } from './PaintLayers';

/** Texels per side of every paint map. */
export const PAINT_RES = 256;

export type PaintTool = 'set' | 'raise' | 'lower' | 'smooth' | 'flatten' | 'erase';

/** Tools offered for each kind of layer, in menu order. */
export const TOOLS_PARAMETER: readonly PaintTool[] = ['set', 'raise', 'lower', 'smooth', 'erase'];
export const TOOLS_ELEVATION: readonly PaintTool[] = ['raise', 'lower', 'set', 'flatten', 'smooth', 'erase'];

export interface BrushSettings {
  tool:     PaintTool;
  /** Radius, fraction of the patch edge. */
  radius:   number;
  /** Amount applied per dab, [0, 1]. */
  strength: number;
  /** 0 = soft (smooth falloff from the centre), 1 = hard edge. */
  hardness: number;
  /** Target of the 'set' tool, in the layer's units. */
  value:    number;
}

export interface PaintChange {
  layer: PaintLayerId;
  /** 'paint': painted data changed (brush, undo, clear); 'unpainted': the unpainted value changed. */
  cause: 'paint' | 'unpainted';
}

/** Per-dab rates at full strength. */
const RATE           = 0.35;   // fraction of the way to the target
const RAISE_STEP     = 0.25;   // raise / lower of a parameter, fraction of its range
const ELEVATION_STEP = 0.02;   // raise / lower of the elevation, elevation units
const UNDO_DEPTH     = 40;

/** Texture holding the base-elevation coverage in .x (paintMaps.glsl). */
const COVERAGE_TEX = 3;

interface Snapshot {
  layer:    PaintLayerId;
  values:   Float32Array;
  coverage: Float32Array;
}

export class PaintMaps {
  readonly res = PAINT_RES;
  /** The four RGBA float maps of paintMaps.glsl. */
  readonly textures: readonly [THREE.DataTexture, THREE.DataTexture, THREE.DataTexture, THREE.DataTexture];

  /** CPU side of the textures (RGBA, row-major). */
  private readonly texData: readonly Float32Array[];
  private readonly values   = new Map<PaintLayerId, Float32Array>();
  private readonly coverage = new Map<PaintLayerId, Float32Array>();
  /** Noise elevation (the unpainted base elevation), from the last bake. */
  private readonly noiseElevation: Float32Array;
  private readonly painted  = new Set<PaintLayerId>();
  /** Panel value each layer was last composed with; absent = must be composed. */
  private readonly composedWith = new Map<PaintLayerId, number>();
  private readonly undoStack: Snapshot[] = [];
  private stroke: Snapshot | null = null;
  private readonly listeners = new Set<(c: PaintChange) => void>();

  constructor(private readonly P: TerrainParams) {
    const n = this.res * this.res;
    for (const def of PAINT_LAYERS) {
      this.values.set(def.id, new Float32Array(n));
      this.coverage.set(def.id, new Float32Array(n));
    }
    this.noiseElevation = new Float32Array(n);

    const data = [0, 1, 2, 3].map(() => new Float32Array(n * 4));
    this.texData = data;
    const tex = (k: number) => {
      const t = new THREE.DataTexture(data[k], this.res, this.res, THREE.RGBAFormat, THREE.FloatType);
      t.minFilter = THREE.NearestFilter;
      t.magFilter = THREE.NearestFilter;
      t.generateMipmaps = false;
      t.needsUpdate = true;
      return t;
    };
    this.textures = [tex(0), tex(1), tex(2), tex(3)];
  }

  // ── Queries ────────────────────────────────────────────────────────────────

  isPainted(id: PaintLayerId): boolean { return this.painted.has(id); }
  get anyPainted(): boolean { return this.painted.size > 0; }

  /** Unpainted value of a layer at texel i. */
  unpainted(def: PaintLayerDef, i: number, panel = def.panelValue(this.P)): number {
    return def.kind === 'elevation' ? this.noiseElevation[i] : panel;
  }

  /** Value of a layer at texel index i. */
  effective(def: PaintLayerDef, i: number, panel = def.panelValue(this.P)): number {
    const u = this.unpainted(def, i, panel);
    const c = this.coverage.get(def.id)![i];
    return c > 0 ? u + (this.values.get(def.id)![i] - u) * c : u;
  }

  /** Value at patch coordinate (u, v) ∈ [0, 1]² (nearest texel). */
  sample(id: PaintLayerId, u: number, v: number): number {
    return this.effective(paintLayer(id), this.texelIndex(u, v));
  }

  texelIndex(u: number, v: number): number {
    const m = this.res - 1;
    const i = Math.max(0, Math.min(m, Math.round(u * m)));
    const j = Math.max(0, Math.min(m, Math.round(v * m)));
    return j * this.res + i;
  }

  onChange(fn: (c: PaintChange) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // ── Input from the terrain ─────────────────────────────────────────────────

  /**
   * Noise elevation of the last bake (the unpainted base elevation), on a
   * w × h vertex-centred grid over the patch.  Resampled to the paint grid.
   */
  setNoiseElevation(data: Float32Array, w: number, h: number): void {
    const m = this.res - 1;
    const out = this.noiseElevation;
    for (let j = 0; j <= m; j++) {
      const y  = (j / m) * (h - 1);
      const y0 = Math.floor(y);
      const y1 = Math.min(h - 1, y0 + 1);
      const fy = y - y0;
      for (let i = 0; i <= m; i++) {
        const x  = (i / m) * (w - 1);
        const x0 = Math.floor(x);
        const x1 = Math.min(w - 1, x0 + 1);
        const fx = x - x0;
        const a = data[y0 * w + x0] + (data[y0 * w + x1] - data[y0 * w + x0]) * fx;
        const b = data[y1 * w + x0] + (data[y1 * w + x1] - data[y1 * w + x0]) * fx;
        out[j * this.res + i] = a + (b - a) * fy;
      }
    }
    this.emit({ layer: 'baseElevation', cause: 'unpainted' });
  }

  // ── Composition ────────────────────────────────────────────────────────────

  /**
   * Writes every layer that changed (painted data or panel value) into the
   * textures.  Call before each elevation bake.
   */
  compose(): void {
    const n = this.res * this.res;
    for (const def of PAINT_LAYERS) {
      const panel = def.panelValue(this.P);
      const last  = this.composedWith.get(def.id);
      if (last === panel) continue;
      const panelChanged = last !== undefined;
      this.composedWith.set(def.id, panel);

      const vals = this.values.get(def.id)!;
      const cov  = this.coverage.get(def.id)!;
      const data = this.texData[def.slot.tex];
      const ch   = def.slot.ch;
      if (def.kind === 'elevation') {
        const cdata = this.texData[COVERAGE_TEX];
        for (let i = 0; i < n; i++) {
          data[i * 4 + ch] = vals[i] * cov[i];
          cdata[i * 4]     = cov[i];
        }
        this.textures[COVERAGE_TEX].needsUpdate = true;
      } else {
        for (let i = 0; i < n; i++) data[i * 4 + ch] = cov[i] > 0 ? panel + (vals[i] - panel) * cov[i] : panel;
      }
      this.textures[def.slot.tex].needsUpdate = true;

      if (panelChanged) this.emit({ layer: def.id, cause: 'unpainted' });
    }
  }

  // ── Brush ──────────────────────────────────────────────────────────────────

  /** Starts a stroke on a layer (one undo step). */
  beginStroke(id: PaintLayerId): void {
    this.stroke = this.snapshot(id);
  }

  /** Ends the current stroke and records it for undo. */
  endStroke(): void {
    if (!this.stroke) return;
    this.undoStack.push(this.stroke);
    if (this.undoStack.length > UNDO_DEPTH) this.undoStack.shift();
    this.stroke = null;
    this.refreshPainted(this.undoStack[this.undoStack.length - 1].layer);
  }

  /**
   * One brush dab at patch coordinate (u, v).
   * @param tool    tool to apply (the brush tool, possibly inverted by a modifier)
   * @param target  value of 'set' and 'flatten', in the layer's units
   */
  dab(id: PaintLayerId, u: number, v: number, brush: BrushSettings, tool: PaintTool, target: number): void {
    const def   = paintLayer(id);
    const res   = this.res;
    const m     = res - 1;
    const rT    = Math.max(brush.radius * m, 0.75);       // radius, texels
    const cx    = u * m;
    const cy    = v * m;
    const i0    = Math.max(0, Math.floor(cx - rT));
    const i1    = Math.min(m, Math.ceil(cx + rT));
    const j0    = Math.max(0, Math.floor(cy - rT));
    const j1    = Math.min(m, Math.ceil(cy + rT));
    if (i0 > i1 || j0 > j1) return;

    const vals  = this.values.get(id)!;
    const cov   = this.coverage.get(id)!;
    const panel = def.panelValue(this.P);
    const lo    = paintLowest(def, this.P);
    const step  = def.kind === 'elevation' ? ELEVATION_STEP : (def.max - def.min) * RAISE_STEP;

    // Smoothing goal: box average of the values around each texel, taken
    // before this dab modifies them.
    const w0  = i1 - i0 + 1;
    const avg = tool === 'smooth'
      ? this.boxAverage(def, i0, i1, j0, j1, Math.max(1, Math.round(rT * 0.2)), panel)
      : null;

    const inner = Math.min(brush.hardness, 0.99);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const d = Math.hypot(i - cx, j - cy) / rT;
        if (d >= 1) continue;
        const f = d <= inner ? 1 : 1 - smoothstep(inner, 1, d);
        const k = j * res + i;
        const w = brush.strength * f * RATE;
        const c = cov[k];

        if (tool === 'erase') {
          cov[k] = c * (1 - w);
          continue;
        }

        const un = this.unpainted(def, k, panel);
        const e  = c > 0 ? un + (vals[k] - un) * c : un;
        let goal: number;
        switch (tool) {
          case 'set':
          case 'flatten': goal = target; break;
          case 'raise':   goal = e + step; break;
          case 'lower':   goal = e - step; break;
          case 'smooth':  goal = avg![(j - j0) * w0 + (i - i0)]; break;
          default:        continue;
        }
        // Move the painted value towards the goal and raise the coverage; a
        // texel painted for the first time starts from its unpainted value.
        let pv = c > 0 ? vals[k] : un;
        pv += (goal - pv) * w;
        vals[k] = Math.max(lo, Math.min(def.max, pv));
        cov[k]  = c + (1 - c) * w;
      }
    }

    if (tool !== 'erase') this.painted.add(id);
    this.composedWith.delete(id);
    this.emit({ layer: id, cause: 'paint' });
  }

  // ── Undo / clear ───────────────────────────────────────────────────────────

  get canUndo(): boolean { return this.undoStack.length > 0; }

  undo(): PaintLayerId | null {
    const s = this.undoStack.pop();
    if (!s) return null;
    this.values.get(s.layer)!.set(s.values);
    this.coverage.get(s.layer)!.set(s.coverage);
    this.changed(s.layer);
    return s.layer;
  }

  /** Removes all paint from a layer (undoable). */
  clear(id: PaintLayerId): void {
    if (!this.painted.has(id)) return;
    this.undoStack.push(this.snapshot(id));
    this.values.get(id)!.fill(0);
    this.coverage.get(id)!.fill(0);
    this.changed(id);
  }

  dispose(): void {
    for (const t of this.textures) t.dispose();
    this.listeners.clear();
  }

  // ── private ────────────────────────────────────────────────────────────────

  private changed(id: PaintLayerId): void {
    this.refreshPainted(id);
    this.composedWith.delete(id);
    this.emit({ layer: id, cause: 'paint' });
  }

  private snapshot(id: PaintLayerId): Snapshot {
    return {
      layer:    id,
      values:   this.values.get(id)!.slice(),
      coverage: this.coverage.get(id)!.slice(),
    };
  }

  private refreshPainted(id: PaintLayerId): void {
    const cov = this.coverage.get(id)!;
    let any = false;
    for (let i = 0; i < cov.length; i++) {
      if (cov[i] > 1e-5) { any = true; break; }
    }
    if (any) this.painted.add(id); else this.painted.delete(id);
  }

  /**
   * Box average (half-width k) of the values, for every texel of
   * [i0, i1] × [j0, j1].  Separable: rows, then columns.
   */
  private boxAverage(
    def: PaintLayerDef, i0: number, i1: number, j0: number, j1: number, k: number, panel: number,
  ): Float32Array {
    const res = this.res;
    const m   = res - 1;
    // Values over the region grown by k (clamped to the map).
    const a0 = Math.max(0, i0 - k), a1 = Math.min(m, i1 + k);
    const b0 = Math.max(0, j0 - k), b1 = Math.min(m, j1 + k);
    const W  = a1 - a0 + 1;
    const H  = b1 - b0 + 1;
    const e = new Float32Array(W * H);
    for (let b = 0; b < H; b++) {
      for (let a = 0; a < W; a++) e[b * W + a] = this.effective(def, (b + b0) * res + (a + a0), panel);
    }
    // Rows.
    const rows = new Float32Array(W * H);
    for (let b = 0; b < H; b++) {
      for (let a = 0; a < W; a++) {
        let sum = 0;
        const lo = Math.max(0, a - k), hi = Math.min(W - 1, a + k);
        for (let x = lo; x <= hi; x++) sum += e[b * W + x];
        rows[b * W + a] = sum / (hi - lo + 1);
      }
    }
    // Columns, written for the requested region only.
    const w   = i1 - i0 + 1;
    const out = new Float32Array(w * (j1 - j0 + 1));
    for (let j = j0; j <= j1; j++) {
      const b  = j - b0;
      const lo = Math.max(0, b - k), hi = Math.min(H - 1, b + k);
      for (let i = i0; i <= i1; i++) {
        const a = i - a0;
        let sum = 0;
        for (let y = lo; y <= hi; y++) sum += rows[y * W + a];
        out[(j - j0) * w + (i - i0)] = sum / (hi - lo + 1);
      }
    }
    return out;
  }

  private emit(c: PaintChange): void {
    for (const fn of this.listeners) fn(c);
  }
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
