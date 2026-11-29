/**
 * 3D view of the paintable layers, beside the Shaders-tab patch.
 *
 * Seen from the default camera (looking towards -Z), left to right:
 *
 *   [drawer: one column per panel group]   [workbench]   [terrain patch]
 *
 * The drawer mirrors the Paintable folders of the panels: a column per group
 * (Elevation, Erosion, Transitions), sub-folders (Advanced) as sub-headings, and one
 * small card per layer showing its values as a grey map.  The cards lie flat on
 * the ground, each column running from back (-Z) to front (+Z).  Selecting a layer
 * pulls its card out of the drawer onto the workbench: it lies flat at the
 * patch's size, next to it, with a scale (min → max, and where the panel value
 * sits) along its front edge.  Painting happens on the workbench; the terrain
 * re-bakes from the painted maps.
 *
 * Map orientation is the patch's: u runs east (+X), v south (+Z) once flat.
 */

import * as THREE from 'three';
import type { TerrainParams } from '../../../shared/terrain/TerrainParams';
import type { TerrainMesh } from '../terrain/TerrainMesh';
import type { PaintMaps } from './PaintMaps';
import {
  PAINT_LAYERS,
  paintLayerTitle,
  type PaintLayerDef,
  type PaintLayerId,
} from './PaintLayers';

// ── Layout, in units of the patch edge S ─────────────────────────────────────
const GAP          = 0.12;   // between drawer, workbench and patch
const CARD         = 0.17;   // card edge
const ROW          = 0.21;   // step between cards, along Z
const HEADER_ROW   = 0.13;
const COLUMN_W     = 0.78;   // card + label
const LABEL_H      = 0.055;  // label text height
const HEADER_H     = 0.075;
const FLAT         = -Math.PI / 2;   // radians about X: card lying flat, facing up
const PULL_SPEED   = 3.5;    // animation, 1/s

const COLOR_SELECTED = 0xffd933;
const COLOR_HOVER    = 0xffffff;
const COLOR_PAINTED  = 0xf0a030;
const COLOR_PLAIN    = 0x777788;

interface Pose { pos: THREE.Vector3; scale: number }

interface Card {
  readonly def:     PaintLayerDef;
  readonly mesh:    THREE.Mesh;
  readonly outline: THREE.LineLoop;
  readonly ghost:   THREE.LineLoop;
  readonly label:   TextSprite;
  readonly grey:    THREE.DataTexture;
  slot:  Pose;
  /** 0 = in the drawer, 1 = on the workbench. */
  t:     number;
  dirty: boolean;
  /** Values mapped to black and white by the grey map (and the workbench scale). */
  lo: number;
  hi: number;
}

export class PaintDrawer {
  readonly group = new THREE.Group();

  private readonly cards = new Map<PaintLayerId, Card>();
  private readonly headers: TextSprite[] = [];
  private selected: PaintLayerId | null = null;
  private hovered:  PaintLayerId | null = null;
  private layoutSignature = '';
  private readonly drawerMid = new THREE.Vector3();

  // Workbench decorations (shown when a card has landed).
  private readonly bench = new THREE.Group();
  private readonly benchTitle: TextSprite;
  private readonly scaleBar:   THREE.Mesh;
  private readonly scaleMin:   TextSprite;
  private readonly scaleMax:   TextSprite;
  private readonly scaleMid:   TextSprite;
  private readonly panelTick:  THREE.LineSegments;
  private readonly panelLabel: TextSprite;
  private benchSignature = '';

  // Brush cursors: on the workbench, and the same circle on the terrain.
  private readonly benchCursor:   THREE.LineLoop;
  private readonly terrainCursor: THREE.Line;
  private readonly terrainCursorPos: THREE.BufferAttribute;

  constructor(
    scene: THREE.Scene,
    private readonly maps: PaintMaps,
    private readonly P: TerrainParams,
    private readonly terrain: TerrainMesh,
  ) {
    const geo = cardGeometry();
    for (const def of PAINT_LAYERS) {
      const grey = new THREE.DataTexture(new Uint8Array(maps.res * maps.res * 4), maps.res, maps.res);
      grey.colorSpace = THREE.SRGBColorSpace;
      grey.magFilter  = THREE.NearestFilter;
      grey.needsUpdate = true;

      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        map: grey, side: THREE.DoubleSide, toneMapped: false,
      }));
      mesh.userData.layer = def.id;
      const outline = squareLoop(COLOR_PLAIN);
      mesh.add(outline);
      const ghost = squareLoop(0x444455);
      ghost.visible = false;
      const label = new TextSprite({ color: '#c8c8d0' });

      this.group.add(mesh, ghost, label.sprite);
      this.cards.set(def.id, {
        def, mesh, outline, ghost, label, grey,
        slot: { pos: new THREE.Vector3(), scale: 1 },
        t: 0, dirty: true, lo: def.min, hi: def.max,
      });
    }

    // ── Workbench decorations ────────────────────────────────────────────────
    this.benchTitle = new TextSprite({ color: '#ffd933', bold: true });
    this.scaleBar = new THREE.Mesh(
      cardGeometry(),
      new THREE.MeshBasicMaterial({ map: rampTexture(), side: THREE.DoubleSide, toneMapped: false }),
    );
    this.scaleBar.rotation.x = FLAT;
    this.scaleBar.add(squareLoop(0x888899));
    this.scaleMin   = new TextSprite({ color: '#c8c8d0' });
    this.scaleMax   = new TextSprite({ color: '#c8c8d0' });
    this.scaleMid   = new TextSprite({ color: '#c8c8d0' });
    this.panelLabel = new TextSprite({ color: '#7fd0ff' });
    this.scaleMin.sprite.center.set(0, 1);
    this.scaleMax.sprite.center.set(1, 1);
    this.scaleMid.sprite.center.set(0.5, 1);
    this.panelLabel.sprite.center.set(0.5, 0);
    this.benchTitle.sprite.center.set(0, 0);
    this.panelTick = new THREE.LineSegments(
      new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, -1, 0, 0, 1], 3)),
      new THREE.LineBasicMaterial({ color: 0x7fd0ff }),
    );
    this.bench.add(
      this.benchTitle.sprite, this.scaleBar, this.scaleMin.sprite, this.scaleMax.sprite,
      this.scaleMid.sprite, this.panelTick, this.panelLabel.sprite,
    );
    this.bench.visible = false;
    this.group.add(this.bench);

    // ── Cursors ──────────────────────────────────────────────────────────────
    const ring = new Float32Array(64 * 3);
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * Math.PI * 2;
      ring[i * 3]     = Math.cos(a);
      ring[i * 3 + 2] = Math.sin(a);
    }
    this.benchCursor = new THREE.LineLoop(
      new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(ring, 3)),
      new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true }),
    );
    this.benchCursor.renderOrder = 1002;
    this.terrainCursorPos = new THREE.BufferAttribute(new Float32Array(65 * 3), 3);
    this.terrainCursor = new THREE.Line(
      new THREE.BufferGeometry().setAttribute('position', this.terrainCursorPos),
      new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true }),
    );
    this.terrainCursor.renderOrder = 1002;
    this.terrainCursor.frustumCulled = false;
    this.benchCursor.visible = false;
    this.terrainCursor.visible = false;
    this.group.add(this.benchCursor, this.terrainCursor);

    this.group.visible = false;
    scene.add(this.group);

    maps.onChange((c) => { this.cards.get(c.layer)!.dirty = true; });
    this.layout();
  }

  // ── State ──────────────────────────────────────────────────────────────────

  get visible(): boolean { return this.group.visible; }
  set visible(v: boolean) { this.group.visible = v; }

  get selectedLayer(): PaintLayerId | null { return this.selected; }

  select(id: PaintLayerId | null): void {
    this.selected = id;
    this.benchSignature = '';
    this.refreshOutlines();
  }

  setHover(id: PaintLayerId | null): void {
    if (id === this.hovered) return;
    this.hovered = id;
    this.refreshOutlines();
  }

  /** Centre of the workbench (scene units), for framing the camera. */
  benchCenter(out = new THREE.Vector3()): THREE.Vector3 {
    const S = this.P.patchSize;
    return out.set(-(S + GAP * S), 0, 0);
  }

  /** Centre of the drawer (scene units), for framing the camera. */
  drawerCenter(out = new THREE.Vector3()): THREE.Vector3 {
    this.layout();
    return out.copy(this.drawerMid);
  }

  // ── Frame update ───────────────────────────────────────────────────────────

  update(dt: number): void {
    if (!this.group.visible) return;
    this.layout();

    const S     = this.P.patchSize;
    const bench = this.benchCenter();
    for (const card of this.cards.values()) {
      if (card.dirty) this.redrawCard(card);

      const target = card.def.id === this.selected ? 1 : 0;
      if (card.t !== target) {
        const step = dt * PULL_SPEED;
        card.t = target > card.t ? Math.min(target, card.t + step) : Math.max(target, card.t - step);
      }
      const e = easeInOut(card.t);
      const m = card.mesh;
      m.position.lerpVectors(card.slot.pos, bench.clone().setY(0.004), e);
      m.rotation.x = FLAT;
      m.scale.setScalar(THREE.MathUtils.lerp(card.slot.scale, S, e));
      card.ghost.visible = m.visible && card.t > 0;
      const mat = m.material as THREE.MeshBasicMaterial;
      mat.transparent = card.t < 1;
      mat.opacity     = card.t > 0 ? 1 : (card.def.id === this.hovered ? 1 : 0.85);
    }

    const landed = this.selected !== null && this.cards.get(this.selected)!.t >= 1;
    this.bench.visible = landed;
    if (landed) this.updateBench();
  }

  // ── Picking ────────────────────────────────────────────────────────────────

  /** Card in the drawer under the ray (not the one on the workbench). */
  pickCard(ray: THREE.Raycaster): PaintLayerId | null {
    const meshes = [...this.cards.values()]
      .filter((c) => c.mesh.visible && c.t === 0)
      .map((c) => c.mesh);
    const hit = ray.intersectObjects(meshes, false)[0];
    return hit ? (hit.object.userData.layer as PaintLayerId) : null;
  }

  /** Patch coordinate under the ray on the workbench, or null. */
  pickBench(ray: THREE.Raycaster): THREE.Vector2 | null {
    if (!this.selected) return null;
    const card = this.cards.get(this.selected)!;
    if (card.t < 1) return null;
    const hit = ray.intersectObject(card.mesh, false)[0];
    return hit?.uv ? hit.uv.clone() : null;
  }

  /** Shows the brush at patch coordinate uv (radius: fraction of the patch), or hides it. */
  setCursor(uv: THREE.Vector2 | null, radius: number): void {
    const show = uv !== null && this.selected !== null;
    this.benchCursor.visible   = show;
    this.terrainCursor.visible = show;
    if (!show) return;

    const S = this.P.patchSize;
    const bench = this.benchCenter();
    const r = radius * S;
    this.benchCursor.position.set(bench.x + (uv.x - 0.5) * S, 0.006, (uv.y - 0.5) * S);
    this.benchCursor.scale.set(r, 1, r);

    const pos = this.terrainCursorPos;
    for (let i = 0; i <= 64; i++) {
      const a  = (i / 64) * Math.PI * 2;
      const u  = uv.x + Math.cos(a) * radius;
      const v  = uv.y + Math.sin(a) * radius;
      const cu = Math.max(0, Math.min(1, u));
      const cv = Math.max(0, Math.min(1, v));
      pos.setXYZ(i, (u - 0.5) * S, this.terrain.heightAtUV(cu, cv) + 0.006, (v - 0.5) * S);
    }
    pos.needsUpdate = true;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.group.traverse((o) => {
      const any = o as THREE.Mesh;
      if (any.geometry) any.geometry.dispose();
      const mat = any.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else if (mat) {
        ((mat as THREE.MeshBasicMaterial).map)?.dispose();
        mat.dispose();
      }
    });
  }

  // ── private ────────────────────────────────────────────────────────────────

  /** Places the visible cards in their drawer columns (when the set changed). */
  private layout(): void {
    const S = this.P.patchSize;
    const shown = PAINT_LAYERS.filter((d) => d.shown(this.P));
    const sig = `${S}|${shown.map((d) => d.id).join(',')}`;
    if (sig === this.layoutSignature) return;
    this.layoutSignature = sig;

    for (const h of this.headers) { h.sprite.removeFromParent(); h.dispose(); }
    this.headers.length = 0;

    // Columns: one per top-level group, in panel order.
    const groups: { name: string; defs: PaintLayerDef[] }[] = [];
    for (const d of shown) {
      let g = groups.find((x) => x.name === d.path[0]);
      if (!g) groups.push(g = { name: d.path[0], defs: [] });
      g.defs.push(d);
    }
    const columnHeight = (defs: PaintLayerDef[]) => {
      let h = HEADER_ROW;
      let sub = '';
      for (const d of defs) {
        const s = d.path.slice(1).join(' ▸ ');
        if (s && s !== sub) h += HEADER_ROW;
        sub = s;
        h += ROW;
      }
      return h;
    };
    // Columns centred on the workbench's depth, running from back to front.
    const depth = Math.max(...groups.map((g) => columnHeight(g.defs)), 0) * S;
    const back  = -depth / 2;
    const lift  = 0.002 * S;   // just above the ground plane

    const benchLeft = this.benchCenter().x - S / 2;
    const x0 = benchLeft - GAP * S - groups.length * COLUMN_W * S;
    this.drawerMid.set(x0 + (groups.length * COLUMN_W * S) / 2, 0, 0);

    for (const c of this.cards.values()) c.mesh.visible = false;

    groups.forEach((g, k) => {
      const cardX = x0 + (k * COLUMN_W + CARD / 2) * S;
      let z = back;
      this.addHeader(g.name, cardX - (CARD / 2) * S, lift, z + HEADER_ROW * S * 0.7, HEADER_H * S, true);
      z += HEADER_ROW * S;
      let sub = '';
      for (const d of g.defs) {
        const s = d.path.slice(1).join(' ▸ ');
        if (s && s !== sub) {
          this.addHeader(s, cardX - (CARD / 2) * S + 0.03 * S, lift, z + HEADER_ROW * S * 0.7, LABEL_H * S, false);
          z += HEADER_ROW * S;
        }
        sub = s;

        const card = this.cards.get(d.id)!;
        const zc   = z + (ROW * S) / 2;
        card.mesh.visible = true;
        card.slot = { pos: new THREE.Vector3(cardX, lift, zc), scale: CARD * S };
        card.ghost.position.copy(card.slot.pos);
        card.ghost.rotation.x = FLAT;
        card.ghost.scale.setScalar(CARD * S);
        card.label.sprite.position.set(cardX + (CARD / 2 + 0.04) * S, lift, zc);
        card.label.sprite.center.set(0, 0.5);
        card.label.setHeight(LABEL_H * S);
        card.label.sprite.visible = true;
        card.dirty = true;
        z += ROW * S;
      }
    });
    for (const c of this.cards.values()) {
      c.label.sprite.visible = c.mesh.visible;
      if (!c.mesh.visible) c.ghost.visible = false;
    }
  }

  private addHeader(text: string, x: number, y: number, z: number, h: number, bold: boolean): void {
    const t = new TextSprite({ color: bold ? '#ffffff' : '#a0a0b0', bold });
    t.setText(text);
    t.setHeight(h);
    t.sprite.center.set(0, 0);
    t.sprite.position.set(x, y, z);
    this.group.add(t.sprite);
    this.headers.push(t);
  }

  /**
   * Grey map of a card: low → black, high → white.  Parameters use their slider
   * range; the base elevation uses the range of its current values (the noise
   * covers a small part of [0, 1]).
   */
  private redrawCard(card: Card): void {
    card.dirty = false;
    const def   = card.def;
    const n     = this.maps.res * this.maps.res;
    const data  = card.grey.image.data as Uint8Array;
    const panel = def.panelValue(this.P);
    const vals  = new Float32Array(n);
    for (let i = 0; i < n; i++) vals[i] = this.maps.effective(def, i, panel);

    if (def.kind === 'elevation') {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < n; i++) { lo = Math.min(lo, vals[i]); hi = Math.max(hi, vals[i]); }
      const pad = Math.max((hi - lo) * 0.05, 0.005);
      card.lo = Math.max(def.min, lo - pad);
      card.hi = Math.min(def.max, hi + pad);
    } else {
      card.lo = def.min;
      card.hi = def.max;
    }
    const lo   = card.lo;
    const span = card.hi - card.lo || 1;
    for (let i = 0; i < n; i++) {
      const t = (vals[i] - lo) / span;
      const g = Math.round(Math.max(0, Math.min(1, t)) * 255);
      data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = g;
      data[i * 4 + 3] = 255;
    }
    card.grey.needsUpdate = true;

    const painted = this.maps.isPainted(def.id);
    card.label.setText(painted ? `${def.label}  ●` : def.label);
    card.label.setColor(painted ? '#f0b050' : '#c8c8d0');
    this.refreshOutlines();
    if (def.id === this.selected) this.benchSignature = '';
  }

  private refreshOutlines(): void {
    for (const c of this.cards.values()) {
      const id = c.def.id;
      const color =
        id === this.selected ? COLOR_SELECTED :
        id === this.hovered  ? COLOR_HOVER :
        this.maps.isPainted(id) ? COLOR_PAINTED : COLOR_PLAIN;
      (c.outline.material as THREE.LineBasicMaterial).color.setHex(color);
    }
  }

  /** Title and scale of the workbench, for the selected layer. */
  private updateBench(): void {
    const card  = this.cards.get(this.selected!)!;
    const def   = card.def;
    const P     = this.P;
    const S     = P.patchSize;
    const panel = def.panelValue(P);
    const sig   = `${def.id}|${S}|${panel}|${card.lo}|${card.hi}|${P.elevationAmplitudeKm}|${P.seaLevel}|${P.elevationOffset}`;
    if (sig === this.benchSignature) return;
    this.benchSignature = sig;

    const c     = this.benchCenter();
    const left  = c.x - S / 2;
    const front = S / 2;

    this.benchTitle.setText(paintLayerTitle(def));
    this.benchTitle.setHeight(0.07 * S);
    this.benchTitle.sprite.position.set(left, 0.01, -S / 2 - 0.04 * S);

    const barW = 0.8 * S;
    const barD = 0.035 * S;
    const barZ = front + 0.07 * S;
    this.scaleBar.position.set(c.x, 0.004, barZ);
    this.scaleBar.scale.set(barW, barD, 1);

    const lo = card.lo;
    const hi = card.hi;
    const h  = 0.05 * S;
    for (const [sprite, x, v] of [
      [this.scaleMin, c.x - barW / 2, lo],
      [this.scaleMax, c.x + barW / 2, hi],
      [this.scaleMid, c.x, (lo + hi) / 2],
    ] as const) {
      sprite.setText(def.format(v, P));
      sprite.setHeight(h);
      sprite.sprite.position.set(x, 0.004, barZ + barD);
    }

    // Where the panel value sits (the value of every unpainted texel).
    const showPanel = def.kind === 'parameter';
    this.panelTick.visible = showPanel;
    this.panelLabel.sprite.visible = showPanel;
    if (showPanel) {
      const x = c.x - barW / 2 + ((panel - lo) / (hi - lo)) * barW;
      this.panelTick.position.set(x, 0.006, barZ);
      this.panelTick.scale.set(1, 1, barD * 0.9);
      this.panelLabel.setText(`panel ${def.format(panel, P)}`);
      this.panelLabel.setHeight(0.045 * S);
      this.panelLabel.sprite.position.set(x, 0.006, barZ - barD);
    }
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Unit square in the XY plane, facing +Z; uv: u = x + 0.5, v = 0.5 - y (v runs south once laid flat). */
function cardGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([
    -0.5,  0.5, 0,   0.5,  0.5, 0,   -0.5, -0.5, 0,   0.5, -0.5, 0,
  ], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
  g.setIndex([0, 2, 1, 1, 2, 3]);
  return g;
}

function squareLoop(color: number): THREE.LineLoop {
  const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([
    -0.5, 0.5, 0.002,   0.5, 0.5, 0.002,   0.5, -0.5, 0.002,   -0.5, -0.5, 0.002,
  ], 3));
  return new THREE.LineLoop(g, new THREE.LineBasicMaterial({ color }));
}

/** Black → white ramp along u. */
function rampTexture(): THREE.DataTexture {
  const n = 256;
  const data = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = i;
    data[i * 4 + 3] = 255;
  }
  const t = new THREE.DataTexture(data, n, 1);
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

function easeInOut(t: number): number {
  return t * t * (3 - 2 * t);
}

/** A camera-facing text label. */
class TextSprite {
  readonly sprite: THREE.Sprite;
  private readonly canvas = document.createElement('canvas');
  private texture: THREE.CanvasTexture;
  private text = '';
  private color: string;
  private height = 0.1;

  constructor(private readonly opts: { color: string; bold?: boolean }) {
    this.color = opts.color;
    this.canvas.width  = 512;
    this.canvas.height = 64;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.texture, transparent: true, depthWrite: false, toneMapped: false,
    }));
    this.sprite.renderOrder = 1001;
  }

  setText(text: string): void {
    if (text === this.text) return;
    this.text = text;
    this.draw();
  }

  setColor(color: string): void {
    if (color === this.color) return;
    this.color = color;
    this.draw();
  }

  setHeight(h: number): void {
    this.height = h;
    this.sprite.scale.set(h * (this.canvas.width / this.canvas.height), h, 1);
  }

  dispose(): void {
    this.texture.dispose();
    this.sprite.material.dispose();
  }

  private draw(): void {
    const font = `${this.opts.bold ? 'bold ' : ''}40px sans-serif`;
    const ctx = this.canvas.getContext('2d')!;
    ctx.font = font;
    const w = Math.min(2048, Math.max(64, Math.ceil(ctx.measureText(this.text).width) + 16));
    if (this.canvas.width !== w) {
      // A texture's size is fixed once uploaded: resize with a new texture.
      this.canvas.width = w;
      this.texture.dispose();
      this.texture = new THREE.CanvasTexture(this.canvas);
      this.texture.colorSpace = THREE.SRGBColorSpace;
      this.sprite.material.map = this.texture;
      this.sprite.material.needsUpdate = true;
    }
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.font = font;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillText(this.text, 10, 34);
    ctx.fillStyle = this.color;
    ctx.fillText(this.text, 8, 32);
    this.texture.needsUpdate = true;
    this.setHeight(this.height);
  }
}
