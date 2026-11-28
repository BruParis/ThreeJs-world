/**
 * Paint mode of the Shaders tab: owns the painted maps, the 3D drawer, the
 * brush, and the mouse / keyboard gestures.
 *
 * While enabled (setEnabled):
 *   click a card in the drawer       → pulls that layer out onto the workbench
 *   left-drag on the workbench or on the terrain
 *                                    → paints the layer with the brush (both
 *                                      show the same map, the cursor on both)
 *   Shift + left-drag                → same, with raise and lower swapped
 *   Alt + click (workbench / terrain) → picks the value under the cursor (for "Set value")
 *   drag anywhere else               → moves the camera, as usual
 *   ← / →                            → camera to the drawer / workbench / terrain (view)
 *   Ctrl+Z                           → undo the last stroke
 *   Esc                              → puts the layer back, camera to the terrain;
 *                                      again (no layer) → paint mode off
 *   [ / ]                            → smaller / larger brush
 *
 * The terrain re-bakes from the painted maps while painting (throttled) and
 * once more when the stroke ends.
 *
 * While `isPaused()` is true (fly camera) paint mode stays on but ignores the
 * mouse and the view keys; Ctrl+Z and the panel still work.
 */

import * as THREE from 'three';
import type { TerrainMesh } from '../terrain/TerrainMesh';
import type { TerrainParams } from '../../../shared/terrain/TerrainParams';
import { PaintMaps, TOOLS_PARAMETER, TOOLS_ELEVATION, type BrushSettings, type PaintTool } from './PaintMaps';
import { PaintDrawer } from './PaintDrawer';
import { paintLayer, type PaintLayerId } from './PaintLayers';

/** Minimum time between two re-bakes while painting, ms. */
const BAKE_INTERVAL_MS = 90;
/**
 * Dabs per second while the button is held still: the brush keeps working
 * (raise / lower keep going, set / flatten / smooth / erase converge) without
 * having to click again.  Dabs from moving the cursor reset this clock.
 */
const HOLD_DABS_PER_SECOND = 12;
/** Pointer travel (px) above which a press on a card is a drag, not a click. */
const CLICK_TOLERANCE_PX = 5;

export type PaintStateChange = 'enabled' | 'selection' | 'brush' | 'cursor' | 'paint' | 'view';

/** What the camera is centred on while painting, left to right in the scene. */
export type PaintView = 'drawer' | 'bench' | 'terrain';
export const PAINT_VIEWS: readonly PaintView[] = ['drawer', 'bench', 'terrain'];

/** Surface a stroke is drawn on (a stroke stays on the surface it started on). */
type Surface = 'bench' | 'terrain';

type Gesture =
  | {
      kind: 'stroke'; surface: Surface; flattenTarget: number; invert: boolean;
      /** Where the last dab landed. */
      last: THREE.Vector2;
      /** Under the cursor now (null: off the surface). */
      cur: THREE.Vector2 | null;
      /** performance.now() of the last dab. */
      lastDab: number;
    }
  | { kind: 'click'; layer: PaintLayerId; x: number; y: number };

export class PaintController {
  readonly maps: PaintMaps;
  readonly drawer: PaintDrawer;
  readonly brush: BrushSettings = { tool: 'raise', radius: 0.08, strength: 0.5, hardness: 0.3, value: 0 };

  /** Value of the selected layer under the cursor (formatted), or null. */
  cursorValue: string | null = null;

  private _enabled = false;
  private _view: PaintView = 'terrain';
  private _paused = false;
  private noiseStale = true;
  /** Patch region painted since the last bake (null: nothing). */
  private dirty: THREE.Box2 | null = null;
  private gesture: Gesture | null = null;
  private bakePending = false;
  private lastBake = 0;
  private readonly listeners = new Set<(c: PaintStateChange) => void>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly unsubscribers: (() => void)[] = [];

  constructor(
    scene: THREE.Scene,
    private readonly dom: HTMLElement,
    private readonly terrain: TerrainMesh,
    private readonly getCamera: () => THREE.Camera,
    /** Locks / unlocks the camera controls while a stroke is drawn. */
    private readonly lockCamera: (locked: boolean) => void,
    /** True while painting is suspended (the fly camera is on). */
    private readonly isPaused: () => boolean = () => false,
  ) {
    this.maps   = new PaintMaps(terrain.params);
    this.drawer = new PaintDrawer(scene, this.maps, terrain.params, terrain);

    const maps = this.maps;
    terrain.paintSource = () => {
      maps.compose();
      return maps.anyPainted ? maps.textures : null;
    };
    // The unpainted base elevation is the noise: read back after each full bake
    // (painting only re-bakes regions, and does not change the noise), and
    // only in paint mode — otherwise on the next setEnabled(true).
    this.unsubscribers.push(terrain.onElevationBaked(() => {
      this.noiseStale = true;
      if (this._enabled) this.refreshNoise();
    }));

    this.unsubscribers.push(
      maps.onChange((c) => {
        if (c.cause === 'paint') this.bakePending = true;
        this.emit('paint');
      }),
    );

    dom.addEventListener('pointerdown', this.onDown, true);
    dom.addEventListener('pointermove', this.onMove, true);
    // On the window: a stroke ends even when the button is released outside the canvas.
    window.addEventListener('pointerup', this.onUp, true);
    window.addEventListener('keydown', this.onKey);
  }

  // ── State ──────────────────────────────────────────────────────────────────

  get enabled(): boolean { return this._enabled; }
  /** Paint mode is on but suspended (fly camera): no painting, no picking. */
  get paused(): boolean { return this._paused; }
  get params(): TerrainParams { return this.terrain.params; }
  get selected(): PaintLayerId | null { return this.drawer.selectedLayer; }

  /** @param view camera view when turning on (default: the drawer, to pick a layer) */
  setEnabled(on: boolean, view: PaintView = 'drawer'): void {
    if (on === this._enabled) return;
    this.endStroke();
    this._enabled = on;
    if (on) this._view = view;
    if (on) this.refreshNoise();
    this.drawer.visible = on;
    this.drawer.setCursor(null, 0);
    this.dom.style.cursor = on && !this._paused ? 'crosshair' : '';
    this.emit('enabled');
  }

  /** Enables paint mode and pulls the layer out onto the workbench. */
  focus(id: PaintLayerId): void {
    // The layer is already chosen: start on the terrain.
    this.setEnabled(true, 'terrain');
    this.select(id);
  }

  select(id: PaintLayerId | null): void {
    if (id === this.selected) return;
    this.endStroke();
    this.drawer.select(id);
    if (!id && this._view === 'bench') this.setView('terrain');
    if (id) {
      const def = paintLayer(id);
      if (!this.tools.includes(this.brush.tool)) this.brush.tool = this.tools[0];
      this.brush.value = def.kind === 'parameter'
        ? def.panelValue(this.terrain.params)
        : this.maps.sample(id, 0.5, 0.5);
    }
    this.emit('selection');
  }

  get view(): PaintView { return this._view; }

  setView(v: PaintView): void {
    if (v === this._view) return;
    this._view = v;
    this.emit('view');
  }

  /** Views the carousel can stop at: the workbench only when a layer is on it. */
  get views(): readonly PaintView[] {
    return this.selected ? PAINT_VIEWS : PAINT_VIEWS.filter((v) => v !== 'bench');
  }

  /** Moves the view one step left (-1) or right (+1), without wrapping. */
  stepView(dir: -1 | 1): void {
    const views = this.views;
    const at = views.indexOf(this._view);
    // From a view no longer in the list (the empty workbench): the nearest one that way.
    const i = at >= 0 ? at + dir : (dir < 0 ? views.indexOf('drawer') : views.indexOf('terrain'));
    if (i >= 0 && i < views.length) this.setView(views[i]);
  }

  /** Scene X the camera is centred on for the current view. */
  viewCenterX(): number {
    switch (this._view) {
      case 'drawer':  return this.drawer.drawerCenter().x;
      case 'bench':   return this.drawer.benchCenter().x;
      default:        return 0;
    }
  }

  /** Tools available for the selected layer. */
  get tools(): readonly PaintTool[] {
    const id = this.selected;
    return id && paintLayer(id).kind === 'elevation' ? TOOLS_ELEVATION : TOOLS_PARAMETER;
  }

  /** Notifies listeners that the brush settings were changed from outside. */
  brushChanged(): void { this.emit('brush'); }

  undo(): void {
    const id = this.maps.undo();
    if (id) this.bakeNow(true);
  }

  clearSelected(): void {
    if (!this.selected) return;
    this.maps.clear(this.selected);
    this.bakeNow(true);
  }

  onState(fn: (c: PaintStateChange) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Per frame: drawer animation, brush held still, throttled re-bake. */
  update(dt: number): void {
    this.drawer.update(dt);
    const paused = this.isPaused();
    if (paused !== this._paused) {
      this._paused = paused;
      if (paused) {
        this.endStroke();
        this.drawer.setCursor(null, 0);
        this.drawer.setHover(null);
        this.updateCursorValue(null);
      }
      this.dom.style.cursor = this._enabled && !paused ? 'crosshair' : '';
      this.emit('enabled');
    }
    const g = this.gesture;
    if (g?.kind === 'stroke' && g.cur && performance.now() - g.lastDab >= 1000 / HOLD_DABS_PER_SECOND) {
      this.dab(g.cur);
    }
    if (this.bakePending && performance.now() - this.lastBake >= BAKE_INTERVAL_MS) this.bakeNow();
  }

  dispose(): void {
    this.setEnabled(false);
    this.terrain.paintSource = null;
    for (const u of this.unsubscribers) u();
    this.dom.removeEventListener('pointerdown', this.onDown, true);
    this.dom.removeEventListener('pointermove', this.onMove, true);
    window.removeEventListener('pointerup', this.onUp, true);
    window.removeEventListener('keydown', this.onKey);
    this.drawer.dispose();
    this.maps.dispose();
    this.listeners.clear();
  }

  // ── Events ─────────────────────────────────────────────────────────────────

  private readonly onDown = (e: PointerEvent) => {
    if (!this._enabled || this._paused || e.button !== 0) return;
    this.setRay(e);

    // Cards first (they are never under the workbench or the terrain), then
    // the two painting surfaces.
    const card = this.drawer.pickCard(this.raycaster);
    if (card) {
      this.gesture = { kind: 'click', layer: card, x: e.clientX, y: e.clientY };
      return;
    }
    const hit = this.pickSurface(null);
    if (!hit || !this.selected) return;
    const uv = hit.uv;
    if (e.altKey) {
      // Pick the value under the cursor as the "Set value" target.
      this.brush.value = this.maps.sample(this.selected, uv.x, uv.y);
      this.emit('brush');
      return;
    }
    this.gesture = {
      kind: 'stroke', surface: hit.surface, last: uv.clone(), cur: uv.clone(), lastDab: 0,
      invert: e.shiftKey, flattenTarget: this.maps.sample(this.selected, uv.x, uv.y),
    };
    this.lockCamera(true);
    // Capture keeps the moves coming when the cursor leaves the canvas; the
    // browser may refuse it (InvalidStateError), painting works without it.
    try { this.dom.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
    this.maps.beginStroke(this.selected);
    this.dab(uv);
  };

  private readonly onMove = (e: PointerEvent) => {
    if (!this._enabled || this._paused) return;
    this.setRay(e);
    const g = this.gesture;

    const uv = this.pickSurface(g?.kind === 'stroke' ? g.surface : null)?.uv ?? null;
    this.drawer.setCursor(uv, this.brush.radius);
    this.updateCursorValue(uv);

    if (g?.kind === 'stroke') {
      g.invert = e.shiftKey;
      g.cur = uv ? uv.clone() : null;
      if (!uv) return;
      // Dabs along the segment, spaced by a fraction of the radius.
      const spacing = Math.max(this.brush.radius * 0.25, 1 / this.maps.res);
      const dist    = uv.distanceTo(g.last);
      const steps   = Math.floor(dist / spacing);
      for (let k = 1; k <= steps; k++) {
        this.dab(new THREE.Vector2().lerpVectors(g.last, uv, (k * spacing) / dist));
      }
      if (steps > 0) g.last.lerpVectors(g.last, uv, (steps * spacing) / dist);
      return;
    }
    if (!g) {
      const card = this.drawer.pickCard(this.raycaster);
      this.drawer.setHover(card);
      this.dom.style.cursor = card ? 'pointer' : 'crosshair';
    }
  };

  private readonly onUp = (e: PointerEvent) => {
    const g = this.gesture;
    if (!this._enabled || !g) return;
    if (g.kind === 'stroke') {
      this.endStroke();
      return;
    }
    this.gesture = null;
    if (Math.hypot(e.clientX - g.x, e.clientY - g.y) <= CLICK_TOLERANCE_PX) this.select(g.layer);
  };

  private readonly onKey = (e: KeyboardEvent) => {
    if (!this._enabled) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      this.undo();
    } else if (this._paused) {
      return;
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      this.stepView(e.key === 'ArrowLeft' ? -1 : 1);
    } else if (e.key === 'Escape') {
      // Leave painting: put the layer back and refocus the terrain; a second
      // Esc (no layer on the workbench) turns paint mode off.
      if (this.selected) {
        this.select(null);
        this.setView('terrain');
      } else {
        this.setEnabled(false);
      }
    } else if (e.key === '[' || e.key === ']') {
      const f = e.key === ']' ? 1.2 : 1 / 1.2;
      this.brush.radius = THREE.MathUtils.clamp(this.brush.radius * f, 0.01, 0.5);
      this.emit('brush');
    }
  };

  // ── private ────────────────────────────────────────────────────────────────

  private dab(uv: THREE.Vector2): void {
    const g = this.gesture;
    if (!this.selected || g?.kind !== 'stroke') return;
    let tool = this.brush.tool;
    if (g.invert && tool === 'raise') tool = 'lower';
    else if (g.invert && tool === 'lower') tool = 'raise';
    const target = tool === 'flatten' ? g.flattenTarget : this.brush.value;
    g.lastDab = performance.now();
    this.maps.dab(this.selected, uv.x, uv.y, this.brush, tool, target);
    // The painted maps are sampled bilinearly, their gradient one map texel
    // out: grow the dab's square by two map texels.
    const r = this.brush.radius + 2 / (this.maps.res - 1);
    const box = new THREE.Box2(new THREE.Vector2(uv.x - r, uv.y - r), new THREE.Vector2(uv.x + r, uv.y + r));
    this.dirty = this.dirty ? this.dirty.union(box) : box;
  }

  private endStroke(): void {
    if (this.gesture?.kind === 'stroke') {
      this.maps.endStroke();
      this.lockCamera(false);
      this.bakeNow();
    }
    this.gesture = null;
  }

  /**
   * Patch coordinate under the ray on the workbench or the terrain (only
   * `only` when given), or null.  Needs a selected layer.
   */
  private pickSurface(only: Surface | null): { surface: Surface; uv: THREE.Vector2 } | null {
    if (!this.selected) return null;
    if (only !== 'terrain') {
      const uv = this.drawer.pickBench(this.raycaster);
      if (uv) return { surface: 'bench', uv };
    }
    if (only !== 'bench') {
      const uv = this.pickTerrain();
      if (uv) return { surface: 'terrain', uv };
    }
    return null;
  }

  /**
   * Patch coordinate where the ray meets the displayed terrain: marched
   * through the patch's bounding box against the baked heights, then refined
   * by bisection.  The patch spans [-S/2, S/2] in X and Z, centred on the origin.
   */
  private pickTerrain(): THREE.Vector2 | null {
    const t   = this.terrain;
    const P   = t.params;
    const h   = P.patchSize / 2;
    const top = Math.max((1 + P.elevationOffset - P.seaLevel) * P.verticalScale, 1e-3);
    const ray = this.raycaster.ray;
    const o = ray.origin, d = ray.direction;

    // Ray / box slabs.
    let t0 = 0, t1 = Infinity;
    for (const [oc, dc, lo, hi] of [[o.x, d.x, -h, h], [o.y, d.y, -1e-3, top], [o.z, d.z, -h, h]]) {
      if (Math.abs(dc) < 1e-12) {
        if (oc < lo || oc > hi) return null;
        continue;
      }
      let a = (lo - oc) / dc, b = (hi - oc) / dc;
      if (a > b) [a, b] = [b, a];
      t0 = Math.max(t0, a);
      t1 = Math.min(t1, b);
      if (t0 > t1) return null;
    }

    // Height of the ray above the terrain at ray parameter s.
    const above = (s: number) => {
      const x = o.x + d.x * s, z = o.z + d.z * s;
      return o.y + d.y * s - t.sampleTerrainHeight(x, z);
    };
    if (above(t0) < 0) return null;   // starts under the surface
    const N = 256;
    let prev = t0;
    for (let k = 1; k <= N; k++) {
      const s = t0 + ((t1 - t0) * k) / N;
      if (above(s) <= 0) {
        let a = prev, b = s;
        for (let i = 0; i < 12; i++) {
          const m = (a + b) / 2;
          if (above(m) > 0) a = m; else b = m;
        }
        const x = o.x + d.x * b, z = o.z + d.z * b;
        return new THREE.Vector2(
          THREE.MathUtils.clamp(x / P.patchSize + 0.5, 0, 1),
          THREE.MathUtils.clamp(z / P.patchSize + 0.5, 0, 1),
        );
      }
      prev = s;
    }
    return null;
  }

  /**
   * Re-bakes the terrain: only the region painted since the last bake, or the
   * whole patch (`full`, or nothing painted since: undo, clear).
   */
  private bakeNow(full = false): void {
    this.bakePending = false;
    this.lastBake = performance.now();
    const region = full ? null : this.dirty;
    this.dirty = null;
    this.terrain.recomputeElevation(region ?? undefined);
  }

  private refreshNoise(): void {
    if (!this.noiseStale) return;
    const noise = this.terrain.readNoiseElevation();
    if (!noise) return;
    this.noiseStale = false;
    this.maps.setNoiseElevation(noise, this.terrain.elevationGridWidth, this.terrain.elevationGridHeight);
  }

  private updateCursorValue(uv: THREE.Vector2 | null): void {
    const id = this.selected;
    const v = uv && id ? paintLayer(id).format(this.maps.sample(id, uv.x, uv.y), this.terrain.params) : null;
    if (v === this.cursorValue) return;
    this.cursorValue = v;
    this.emit('cursor');
  }

  private setRay(e: PointerEvent): void {
    const rect = this.dom.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.getCamera());
  }

  private emit(c: PaintStateChange): void {
    for (const fn of this.listeners) fn(c);
  }
}
