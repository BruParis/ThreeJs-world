/**
 * Noise graph editor: a LiteGraph canvas filling the view, and a preview of
 * the selected node in the top-right corner.
 *
 * Right-click the canvas to add nodes (Add Node › family); drag between slots
 * to wire them; click a node to preview it.  With no node selected yet the
 * preview shows the Output node.  Starts with the domain-warp example.  The
 * graph is compiled every frame; the preview shader is rebuilt when the
 * source changes and redrawn when a parameter changes.
 *
 * The preview is resized by dragging its bottom-left corner.
 *
 * Undo / redo (GraphHistory): Ctrl+Z, and Ctrl+Y or Ctrl+Shift+Z.  The graph
 * is recorded after each mouse button or key release (listened to in the
 * capture phase, since LiteGraph stops their propagation).
 *
 * Preview modes:
 *   Value               the value
 *   Gradient (color)    the gradient: direction as hue, steepness × Gradient
 *                       scale as brightness
 *   Gradient (arrows)   the value, with gradient arrows on an ARROW_GRID²
 *                       grid; arrow lengths are the steepness rescaled from
 *                       [min, max] over the grid to [0, 1] cell
 *   3D                  the surface z = value × Height scale (Preview3D)
 *
 * Under the image, a scale gives the values of the greys (Value, arrows) or
 * the steepness of the brightnesses (Gradient color).
 */

import * as THREE from 'three';
import { LGraph, LGraphCanvas, LGraphNode, LiteGraph } from '@comfyorg/litegraph';
import { GlslType, OutputNode, registerNoiseNodes } from './NoiseNodes';
import { compileNoiseGraph } from './NoiseGraphCompiler';
import { ExampleGraph, loadExampleGraph } from './ExampleGraphs';
import { Preview3D } from './Preview3D';
import { GraphHistory } from './GraphHistory';

/** Side of the preview image, px: initial value and drag bounds. */
const PREVIEW_SIZE = { initial: 320, min: 160, max: 1000 };
const PREVIEW_MARGIN = 12;
/** Height of the preview around its image (label, controls, scale), px. */
const PREVIEW_CHROME = 90;
/** Margin around the nodes when the view is fitted to the graph, px. */
const FIT_MARGIN = 40;
/** Range of the Gradient scale slider, as powers of 10. */
const GRADIENT_SCALE_LOG10 = { min: -3, max: 1, initial: -1 };
/** Arrows per side of the preview in Gradient (arrows) mode. */
const ARROW_GRID = 24;

/** Range and initial value of the Height scale slider of the 3D mode. */
const HEIGHT_SCALE = { min: 0, max: 2, initial: 0.3 };

type PreviewMode = 'value' | 'gradient' | 'arrows' | '3d';

const PREVIEW_MODES: { mode: PreviewMode; label: string }[] = [
  { mode: 'value',    label: 'Value' },
  { mode: 'gradient', label: 'Gradient (color)' },
  { mode: 'arrows',   label: 'Gradient (arrows)' },
  { mode: '3d',       label: '3D' },
];

const LITEGRAPH_CSS = new URL('../../../../../node_modules/@comfyorg/litegraph/dist/css/litegraph.css', import.meta.url);

const PREVIEW_VERT = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

function loadLiteGraphCss(): void {
  if (document.getElementById('litegraph-css')) return;
  const link = document.createElement('link');
  link.id = 'litegraph-css';
  link.rel = 'stylesheet';
  link.href = LITEGRAPH_CSS.href;
  document.head.appendChild(link);
}

export class NoiseGraphView {
  readonly element: HTMLDivElement;

  private readonly graph: LGraph;
  private readonly graphCanvas: LGraphCanvas;
  private readonly graphCanvasElement: HTMLCanvasElement;
  private readonly history: GraphHistory;

  private readonly previewRenderer: THREE.WebGLRenderer;
  private readonly previewScene = new THREE.Scene();
  private readonly previewCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly previewMesh: THREE.Mesh;
  private readonly preview: HTMLDivElement;
  private readonly previewLabel: HTMLDivElement;
  private readonly gradientScaleGroup: HTMLSpanElement;
  private readonly gradientScaleLabel: HTMLSpanElement;
  private readonly heightScaleGroup: HTMLSpanElement;
  private readonly heightScaleLabel: HTMLSpanElement;
  private readonly scale: HTMLDivElement;
  private readonly scaleTicks: HTMLSpanElement[];
  private readonly preview3D: Preview3D;
  private readonly arrowCanvas: HTMLCanvasElement;
  private readonly arrowTarget = new THREE.WebGLRenderTarget(ARROW_GRID, ARROW_GRID, { type: THREE.FloatType });
  private readonly arrowPixels = new Float32Array(ARROW_GRID * ARROW_GRID * 4);
  private material: THREE.ShaderMaterial | null = null;

  private target: LGraphNode | null = null;
  private source: string | null = null;
  private uniformValues: number[] = [];
  private labelText = '';
  private fitPending = false;
  private mode: PreviewMode = 'value';
  private valueType: GlslType | null = null;
  private gradientScale = 10 ** GRADIENT_SCALE_LOG10.initial;
  private viewDirty = false;
  private previewSize = PREVIEW_SIZE.initial;
  private heightScale = HEIGHT_SCALE.initial;

  private readonly boundOnResize = () => this.resize();
  private readonly boundRecord = () => setTimeout(() => this.history.record());
  private readonly boundOnKeyDown = (e: KeyboardEvent) => this.onKeyDown(e);

  constructor(parent: HTMLElement) {
    loadLiteGraphCss();
    registerNoiseNodes();

    this.element = document.createElement('div');
    this.element.style.cssText = 'position: absolute; inset: 0; display: none;';
    parent.appendChild(this.element);

    this.graphCanvasElement = document.createElement('canvas');
    this.graphCanvasElement.style.cssText = 'position: absolute; inset: 0;';
    this.element.appendChild(this.graphCanvasElement);

    this.graph = new LGraph();
    this.graphCanvas = new LGraphCanvas(this.graphCanvasElement, this.graph);
    this.graphCanvas.pause_rendering = true;
    this.graphCanvas.show_info = false;
    this.graphCanvas.low_quality_zoom_threshold = 0.3;
    this.graphCanvas.render_canvas_border = false;
    this.graphCanvas.onNodeSelected = (node) => { this.target = node; };
    this.history = new GraphHistory(this.graph, () => this.onHistoryRestore());
    this.loadExample('domainWarp');

    const preview = this.preview = document.createElement('div');
    preview.style.cssText = `
      position: absolute;
      top: ${PREVIEW_MARGIN}px;
      right: ${PREVIEW_MARGIN}px;
      border: 1px solid #555;
      background: #000;
      font: 12px sans-serif;
      color: #ddd;
    `;
    this.previewLabel = document.createElement('div');
    this.previewLabel.style.cssText = 'padding: 4px 8px; background: #222;';

    const controls = document.createElement('div');
    controls.style.cssText = 'display: flex; gap: 6px; align-items: center; padding: 4px 8px; background: #1a1a1a;';
    const modeSelect = document.createElement('select');
    modeSelect.style.cssText = 'background: #2a2a44; color: #ddd; border: 1px solid #555; font: 12px sans-serif;';
    for (const { mode, label } of PREVIEW_MODES) modeSelect.add(new Option(label, mode));
    modeSelect.addEventListener('change', () => {
      this.mode = modeSelect.value as PreviewMode;
      this.viewDirty = true;
      this.updateControls();
    });
    const gradientScale = createSlider('Gradient scale', GRADIENT_SCALE_LOG10, (value) => {
      this.gradientScale = 10 ** value;
    });
    this.gradientScaleGroup = gradientScale.group;
    this.gradientScaleLabel = gradientScale.label;
    const heightScale = createSlider('Height scale', HEIGHT_SCALE, (value) => {
      this.heightScale = value;
    });
    this.heightScaleGroup = heightScale.group;
    this.heightScaleLabel = heightScale.label;
    for (const slider of [gradientScale, heightScale]) {
      slider.input.addEventListener('input', () => {
        this.viewDirty = true;
        this.updateControls();
      });
    }
    controls.append(modeSelect, this.gradientScaleGroup, this.heightScaleGroup);
    this.previewRenderer = new THREE.WebGLRenderer();
    this.previewRenderer.setPixelRatio(window.devicePixelRatio);
    this.previewRenderer.domElement.style.display = 'block';

    const image = document.createElement('div');
    image.style.cssText = 'position: relative;';
    this.arrowCanvas = document.createElement('canvas');
    this.arrowCanvas.style.cssText = 'position: absolute; left: 0; top: 0; pointer-events: none;';
    image.append(this.previewRenderer.domElement, this.arrowCanvas, this.createResizeHandle());
    const scale = createScale();
    this.scale = scale.element;
    this.scaleTicks = scale.ticks;
    preview.append(this.previewLabel, controls, image, this.scale);
    this.element.appendChild(preview);
    this.setPreviewSize(PREVIEW_SIZE.initial);
    this.preview3D = new Preview3D(this.previewRenderer.domElement, () => { this.viewDirty = true; });

    this.previewMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.previewScene.add(this.previewMesh);
    this.updateControls();
  }

  /** Handle in the bottom-left corner of the preview; dragging it resizes the preview. */
  private createResizeHandle(): HTMLDivElement {
    const handle = document.createElement('div');
    handle.style.cssText = `
      position: absolute; left: 0; bottom: 0; width: 14px; height: 14px;
      cursor: nesw-resize;
      background: linear-gradient(45deg, #aaa 0 50%, transparent 50%);
    `;
    let start: { x: number; y: number; size: number } | null = null;
    handle.addEventListener('pointerdown', (e) => {
      start = { x: e.clientX, y: e.clientY, size: this.previewSize };
      handle.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    handle.addEventListener('pointermove', (e) => {
      if (!start) return;
      const grow = Math.max(start.x - e.clientX, e.clientY - start.y);
      this.setPreviewSize(start.size + grow);
    });
    const end = () => { start = null; };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    return handle;
  }

  /** Sets the side of the preview image, clamped to PREVIEW_SIZE and to the view. */
  private setPreviewSize(size: number): void {
    const room = Math.min(
      this.element.clientWidth - 2 * PREVIEW_MARGIN,
      this.element.clientHeight - 2 * PREVIEW_MARGIN - PREVIEW_CHROME,
    );
    const max = room > PREVIEW_SIZE.min ? Math.min(PREVIEW_SIZE.max, room) : PREVIEW_SIZE.max;
    size = Math.round(Math.min(max, Math.max(PREVIEW_SIZE.min, size)));
    this.previewSize = size;
    this.preview.style.width = `${size}px`;
    this.previewRenderer.setSize(size, size);
    this.arrowCanvas.width = size * window.devicePixelRatio;
    this.arrowCanvas.height = size * window.devicePixelRatio;
    this.arrowCanvas.style.width = `${size}px`;
    this.arrowCanvas.style.height = `${size}px`;
    this.viewDirty = true;
  }

  show(): void {
    this.element.style.display = 'block';
    this.graphCanvas.pause_rendering = false;
    window.addEventListener('resize', this.boundOnResize);
    window.addEventListener('pointerup', this.boundRecord, true);
    window.addEventListener('keyup', this.boundRecord, true);
    window.addEventListener('keydown', this.boundOnKeyDown, true);
    this.resize();
  }

  hide(): void {
    this.element.style.display = 'none';
    this.graphCanvas.pause_rendering = true;
    window.removeEventListener('resize', this.boundOnResize);
    window.removeEventListener('pointerup', this.boundRecord, true);
    window.removeEventListener('keyup', this.boundRecord, true);
    window.removeEventListener('keydown', this.boundOnKeyDown, true);
  }

  /** Replaces the graph with an example, and fits the view to it. */
  loadExample(example: ExampleGraph): void {
    if (this.graph.nodes.length > 0) this.history.record();
    loadExampleGraph(this.graph, example);
    this.history.record();
    this.target = null;
    this.fitPending = true;
    this.resize();
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (!(e.ctrlKey || e.metaKey)) return;
    const field = e.target instanceof HTMLElement ? e.target.closest('input, textarea, select') : null;
    if (field && (field as HTMLInputElement).type !== 'range') return;
    const key = e.key.toLowerCase();
    if (key === 'z' && !e.shiftKey) {
      this.history.undo();
    } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
      this.history.redo();
    } else {
      return;
    }
    e.preventDefault();
  }

  /** Keeps previewing the same node when it still exists. */
  private onHistoryRestore(): void {
    const id = this.target?.id;
    this.target = id !== undefined ? this.graph.getNodeById(id) ?? null : null;
    this.graphCanvas.setDirty(true, true);
  }

  /** Recompiles the graph and redraws the preview when something changed. */
  update(): void {
    const target = this.previewTarget();
    const compiled = target
      ? compileNoiseGraph(this.graph, target)
      : { source: null, type: null, uniforms: [], error: 'No Output node.' };
    if (compiled.type !== this.valueType) {
      this.valueType = compiled.type;
      this.updateScale();
    }
    const note = this.mode !== 'value' && compiled.type === 'vec2'
      ? ` (${this.mode === '3d' ? '3D' : 'gradient'}: float values only)`
      : '';
    this.setLabel(compiled.error ? `${target?.title ?? 'Preview'}: ${compiled.error}` : `Preview: ${target!.title}${note}`);

    let dirty = this.viewDirty;
    this.viewDirty = false;
    if (compiled.source !== this.source) {
      this.source = compiled.source;
      this.rebuildMaterial(compiled.source, compiled.uniforms.map((u) => u.name));
      this.uniformValues = [];
      dirty = true;
    }

    const values = compiled.uniforms.map((u) => u.get());
    if (values.some((v, i) => v !== this.uniformValues[i])) {
      compiled.uniforms.forEach((u, i) => { this.material!.uniforms[u.name].value = values[i]; });
      this.uniformValues = values;
      dirty = true;
    }

    if (dirty) this.renderPreview();
  }

  private updateControls(): void {
    this.gradientScaleGroup.style.display = this.mode === 'gradient' ? 'contents' : 'none';
    this.heightScaleGroup.style.display = this.mode === '3d' ? 'contents' : 'none';
    this.gradientScaleLabel.textContent = this.gradientScale.toPrecision(2);
    this.heightScaleLabel.textContent = this.heightScale.toFixed(2);
    this.preview3D.enabled = this.mode === '3d';
    this.updateScale();
  }

  /** Labels the scale for the current mode; hidden in 3D and for vec2 values. */
  private updateScale(): void {
    this.scale.style.display = this.mode !== '3d' && this.valueType === 'float' ? '' : 'none';
    const [min, max] = this.mode === 'gradient' ? [0, 1 / this.gradientScale] : [-1, 1];
    this.scaleTicks.forEach((tick, i) => {
      const value = min + ((max - min) * i) / (this.scaleTicks.length - 1);
      tick.textContent = String(Number(value.toPrecision(3)));
    });
  }

  dispose(): void {
    this.hide();
    this.graphCanvas.stopRendering();
    this.material?.dispose();
    this.arrowTarget.dispose();
    this.preview3D.dispose();
    this.previewMesh.geometry.dispose();
    this.previewRenderer.dispose();
    this.element.remove();
  }

  private previewTarget(): LGraphNode | null {
    if (this.target && this.graph.getNodeById(this.target.id) === this.target) return this.target;
    return this.graph.nodes.find((n) => n instanceof OutputNode) ?? null;
  }

  private rebuildMaterial(source: string | null, uniformNames: string[]): void {
    this.material?.dispose();
    this.material = null;
    if (!source) return;
    const uniforms: Record<string, THREE.IUniform> = {
      uShowGradient:  { value: 0 },
      uGradientScale: { value: 0 },
      uRawOutput:     { value: 0 },
    };
    for (const name of uniformNames) uniforms[name] = { value: 0 };
    this.material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms,
      vertexShader: PREVIEW_VERT,
      fragmentShader: source,
    });
  }

  private renderPreview(): void {
    this.clearArrows();
    if (!this.material) {
      this.previewRenderer.setClearColor(0x333333);
      this.previewRenderer.clear();
      return;
    }
    const u = this.material.uniforms;
    u.uShowGradient.value = this.mode === 'gradient' ? 1 : 0;
    u.uGradientScale.value = this.gradientScale;
    u.uRawOutput.value = 0;
    this.previewMesh.material = this.material;
    if (this.mode === '3d') {
      this.render3D();
      return;
    }
    this.previewRenderer.render(this.previewScene, this.previewCamera);
    if (this.mode === 'arrows' && this.valueType === 'float') this.drawArrows();
  }

  /** Renders (v, dv/dx, dv/dy) into the 3D preview's height texture, then the surface. */
  private render3D(): void {
    if (this.valueType !== 'float') {
      this.previewRenderer.setClearColor(0x333333);
      this.previewRenderer.clear();
      return;
    }
    const u = this.material!.uniforms;
    u.uRawOutput.value = 1;
    this.previewRenderer.setRenderTarget(this.preview3D.heightTarget);
    this.previewRenderer.render(this.previewScene, this.previewCamera);
    this.previewRenderer.setRenderTarget(null);
    u.uRawOutput.value = 0;
    this.preview3D.render(this.previewRenderer, this.heightScale);
  }

  private clearArrows(): void {
    const ctx = this.arrowCanvas.getContext('2d')!;
    ctx.clearRect(0, 0, this.arrowCanvas.width, this.arrowCanvas.height);
  }

  /** Renders (v, dv/dx, dv/dy) on the arrow grid, reads it back and draws one arrow per cell. */
  private drawArrows(): void {
    const u = this.material!.uniforms;
    u.uRawOutput.value = 1;
    this.previewRenderer.setRenderTarget(this.arrowTarget);
    this.previewRenderer.render(this.previewScene, this.previewCamera);
    this.previewRenderer.setRenderTarget(null);
    u.uRawOutput.value = 0;
    this.previewRenderer.readRenderTargetPixels(this.arrowTarget, 0, 0, ARROW_GRID, ARROW_GRID, this.arrowPixels);

    const px = this.arrowPixels;
    let min = Infinity;
    let max = -Infinity;
    for (let k = 0; k < px.length; k += 4) {
      const steepness = Math.hypot(px[k + 1], px[k + 2]);
      min = Math.min(min, steepness);
      max = Math.max(max, steepness);
    }
    const range = max - min;

    const ctx = this.arrowCanvas.getContext('2d')!;
    const cell = this.arrowCanvas.width / ARROW_GRID;
    ctx.lineWidth = Math.max(1, cell * 0.08);
    ctx.strokeStyle = '#ffd23c';
    ctx.fillStyle = '#ffd23c';
    for (let j = 0; j < ARROW_GRID; j++) {
      for (let i = 0; i < ARROW_GRID; i++) {
        const k = 4 * (j * ARROW_GRID + i);
        const gx = px[k + 1];
        const gy = px[k + 2];
        const steepness = Math.hypot(gx, gy);
        const t = range > 0 ? (steepness - min) / range : 1;
        const length = t * cell * 0.9;
        if (length < 1 || steepness === 0) continue;
        // Canvas y points down; row j = 0 is the bottom of the image.
        const dx = gx / steepness;
        const dy = -gy / steepness;
        const cx = (i + 0.5) * cell;
        const cy = (ARROW_GRID - j - 0.5) * cell;
        this.drawArrow(ctx, cx - dx * length / 2, cy - dy * length / 2, dx, dy, length, cell * 0.25);
      }
    }
  }

  private drawArrow(
    ctx: CanvasRenderingContext2D, x: number, y: number, dx: number, dy: number, length: number, head: number,
  ): void {
    const ex = x + dx * length;
    const ey = y + dy * length;
    const h = Math.min(head, length * 0.5);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(ex - dx * h - dy * h * 0.6, ey - dy * h + dx * h * 0.6);
    ctx.lineTo(ex - dx * h + dy * h * 0.6, ey - dy * h - dx * h * 0.6);
    ctx.closePath();
    ctx.fill();
  }

  private setLabel(text: string): void {
    if (text === this.labelText) return;
    this.labelText = text;
    this.previewLabel.textContent = text;
  }

  private resize(): void {
    const width  = this.element.clientWidth;
    const height = this.element.clientHeight;
    if (width === 0 || height === 0) return;
    this.graphCanvas.resize(width, height);
    if (this.fitPending) {
      this.fitPending = false;
      this.fitToGraph(width - this.previewSize - 2 * PREVIEW_MARGIN, height);
    }
    this.graphCanvas.setDirty(true, true);
  }

  /** Scales and moves the view so that every node fits in width × height, px. */
  private fitToGraph(width: number, height: number): void {
    const nodes = this.graph.nodes;
    if (nodes.length === 0) return;
    const minX = Math.min(...nodes.map((n) => n.pos[0]));
    const minY = Math.min(...nodes.map((n) => n.pos[1] - LiteGraph.NODE_TITLE_HEIGHT));
    const maxX = Math.max(...nodes.map((n) => n.pos[0] + n.size[0]));
    const maxY = Math.max(...nodes.map((n) => n.pos[1] + n.size[1]));
    const scale = Math.min(
      1,
      (width - 2 * FIT_MARGIN) / (maxX - minX),
      (height - 2 * FIT_MARGIN) / (maxY - minY),
    );
    const ds = this.graphCanvas.ds;
    ds.scale = scale;
    ds.offset[0] = FIT_MARGIN / scale - minX;
    ds.offset[1] = FIT_MARGIN / scale - minY;
  }
}

/** Bar from black to white with 5 evenly spaced tick labels under it. */
function createScale(): { element: HTMLDivElement; ticks: HTMLSpanElement[] } {
  const element = document.createElement('div');
  element.style.cssText = 'padding: 6px 8px 4px; background: #1a1a1a;';
  const bar = document.createElement('div');
  bar.style.cssText = 'height: 10px; border: 1px solid #555; background: linear-gradient(to right, #000, #fff);';
  const labels = document.createElement('div');
  labels.style.cssText = 'position: relative; height: 14px; margin-top: 2px; font-size: 11px;';
  const ticks = [0, 25, 50, 75, 100].map((percent) => {
    const tick = document.createElement('span');
    tick.style.cssText = `position: absolute; left: ${percent}%; transform: translateX(-${percent}%);`;
    return tick;
  });
  labels.append(...ticks);
  element.append(bar, labels);
  return { element, ticks };
}

/** Label, range input and value label; `onInput` receives the input's value. */
function createSlider(
  text: string,
  range: { min: number; max: number; initial: number },
  onInput: (value: number) => void,
): { group: HTMLSpanElement; input: HTMLInputElement; label: HTMLSpanElement } {
  const group = document.createElement('span');
  const name = document.createElement('span');
  name.textContent = text;
  const input = document.createElement('input');
  input.type = 'range';
  input.min = String(range.min);
  input.max = String(range.max);
  input.step = '0.01';
  input.value = String(range.initial);
  input.style.cssText = 'flex: 1; min-width: 0;';
  input.addEventListener('input', () => onInput(Number(input.value)));
  const label = document.createElement('span');
  label.style.cssText = 'width: 40px; text-align: right;';
  group.append(name, input, label);
  return { group, input, label };
}
