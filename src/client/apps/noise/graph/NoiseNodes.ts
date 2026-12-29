/**
 * Nodes of the noise graph.  Each node turns its inputs into GLSL
 * expressions for its outputs (compile); NoiseGraphCompiler chains them into
 * one fragment shader.
 *
 * Values are float or vec2, and carry their gradient with respect to the
 * view position (see noiseGraphPrelude.glsl): a float is a GLSL vec3
 * (v, dv/dx, dv/dy), a vec2 a mat3x2 (value, d/dx, d/dy).  An input of the
 * other type is converted: a float becomes (v, v), a vec2 gives its x.
 * Operations on floats apply to each component when one input is a vec2.
 * A seed (from an RNG node) is a plain GLSL float, read by the noise nodes.
 *
 * Loops: a wiring loop goes through a Loop-back node; the Loop-back nodes
 * with the same Loop number form one loop of Steps steps, updating all their
 * values at each step (see NoiseGraphCompiler).
 */

import { LGraphNode, LiteGraph } from '@comfyorg/litegraph';

export type GlslType = 'float' | 'vec2' | 'seed';

export interface GlslValue {
  expr: string;
  type: GlslType;
}

/** GLSL type holding a value of type `type` and its gradient. */
export function glslType(type: GlslType): string {
  if (type === 'seed') return 'float';
  return type === 'float' ? 'vec3' : 'mat3x2';
}

/** Slot type of the inputs and outputs that accept both value types. */
export const ANY_VALUE = 'float,vec2';

/** What a node sees of the compiler while compiling. */
export interface NodeCompileContext {
  /** Value wired into input `slot`, or null when the input is not connected. */
  input(node: NoiseNode, slot: number): GlslValue | null;
  /** Name of a float uniform holding `get()`, updated every frame. */
  uniform(node: NoiseNode, key: string, get: () => number): string;
  /** Name of a GLSL local of type `type` set to `expr`. */
  local(node: NoiseNode, key: string, type: string, expr: string): string;
}

export function convert(value: GlslValue, type: GlslType): GlslValue {
  if (value.type === type) return value;
  return type === 'vec2'
    ? { expr: `d_splat(${value.expr})`, type }
    : { expr: `d_x(${value.expr})`, type };
}

const ZERO: GlslValue = { expr: 'vec3(0.0)', type: 'float' };
const ONE: GlslValue = { expr: 'd_const(1.0)', type: 'float' };
/** View position, with its gradient. */
const POSITION: GlslValue = { expr: 'd_position(vUv)', type: 'vec2' };

/** Seed wired into input `slot`, 0 when the input is not connected. */
function seedInput(ctx: NodeCompileContext, node: NoiseNode, slot: number): string {
  return ctx.input(node, slot)?.expr ?? '0.0';
}

/**
 * `op` applied to float inputs; when one input is a vec2, `op` is applied to
 * the x components and to the y components.
 */
function componentwise(inputs: GlslValue[], op: (args: string[]) => string): GlslValue {
  if (inputs.every((v) => v.type === 'float')) {
    return { expr: op(inputs.map((v) => v.expr)), type: 'float' };
  }
  const part = (component: string) =>
    op(inputs.map((v) => (v.type === 'vec2' ? `${component}(${v.expr})` : v.expr)));
  return { expr: `d_vec2(${part('d_x')}, ${part('d_y')})`, type: 'vec2' };
}

export abstract class NoiseNode extends LGraphNode {
  serialize_widgets = true;

  /** GLSL values of the outputs, in slot order. */
  abstract compile(ctx: NodeCompileContext): GlslValue[];

  /** The node's name followed by its type, or the type alone when the name is the type. */
  getTitle(): string {
    const typeTitle = (this.constructor as typeof LGraphNode).title ?? this.type;
    if (!this.title || this.title === typeTitle) return typeTitle;
    return `${this.title} (${typeTitle})`;
  }

  widgetValue(name: string): number {
    const widget = this.widgets?.find((w) => w.name === name);
    return Number(widget?.value ?? 0);
  }

  setWidgetValue(name: string, value: number): void {
    const widget = this.widgets?.find((w) => w.name === name);
    if (widget) widget.value = value;
  }

  protected addNumber(
    name: string, value: number, min: number, max: number, step: number, precision: number,
    onChange: (value: number) => void = () => {},
  ): void {
    this.addWidget('number', name, value, (v: number) => onChange(v), { min, max, step2: step, precision });
  }

  protected addSlider(name: string, value: number, min: number, max: number, precision: number): void {
    this.addWidget('slider', name, value, () => {}, { min, max, precision });
  }

  /** Name of a uniform holding the value of widget `name`, rounded when `round`. */
  protected widgetUniform(ctx: NodeCompileContext, name: string, round = false): string {
    return ctx.uniform(this, name.replace(/\W/g, ''), () =>
      (round ? Math.round(this.widgetValue(name)) : this.widgetValue(name)));
  }

  /** Float constant holding the value of widget `name`. */
  protected widgetConstant(ctx: NodeCompileContext, name: string): GlslValue {
    return { expr: `d_const(${this.widgetUniform(ctx, name)})`, type: 'float' };
  }
}

// ── Sources ───────────────────────────────────────────────────────────────────

/** Position of the pixel in the view, [0, 1]² . */
export class PositionNode extends NoiseNode {
  static title = 'Position';

  constructor(title?: string) {
    super(title ?? PositionNode.title);
    this.addOutput('p', 'vec2');
  }

  compile(): GlslValue[] {
    return [POSITION];
  }
}

export class ConstantNode extends NoiseNode {
  static title = 'Constant';

  constructor(title?: string) {
    super(title ?? ConstantNode.title);
    this.addOutput('value', 'float');
    this.addSlider('Value', 1.0, -20, 20, 2);
  }

  compile(ctx: NodeCompileContext): GlslValue[] {
    return [this.widgetConstant(ctx, 'Value')];
  }
}

/** vec2(x, y); a missing input takes the value of its X / Y slider. */
export class Vec2Node extends NoiseNode {
  static title = 'Vec2';

  constructor(title?: string) {
    super(title ?? Vec2Node.title);
    this.addInput('x', 'float');
    this.addInput('y', 'float');
    this.addOutput('xy', 'vec2');
    this.addSlider('X', 0.0, -10, 10, 2);
    this.addSlider('Y', 0.0, -10, 10, 2);
  }

  compile(ctx: NodeCompileContext): GlslValue[] {
    const x = convert(ctx.input(this, 0) ?? this.widgetConstant(ctx, 'X'), 'float');
    const y = convert(ctx.input(this, 1) ?? this.widgetConstant(ctx, 'Y'), 'float');
    return [{ expr: `d_vec2(${x.expr}, ${y.expr})`, type: 'vec2' }];
  }
}

/** Seed of the noise nodes it is wired to: each Seed value gives other noise. */
export class RngNode extends NoiseNode {
  static title = 'RNG';

  constructor(title?: string) {
    super(title ?? RngNode.title);
    this.addOutput('seed', 'seed');
    this.addNumber('Seed', 1, 0, 9999, 1, 0);
  }

  compile(ctx: NodeCompileContext): GlslValue[] {
    return [{ expr: this.widgetUniform(ctx, 'Seed', true), type: 'seed' }];
  }
}

// ── Noise ─────────────────────────────────────────────────────────────────────

/**
 * Octave noise at p (p defaults to the position), for the seed (0 when not
 * connected).  Outputs the value and its gradient as a vec2; the gradient's
 * own gradient (second derivatives) is not tracked: 0.
 */
abstract class OctaveNoiseNode extends NoiseNode {
  /** GLSL function (p, seed, freq, octaves, lacunarity, gain) returning the value. */
  protected abstract readonly glslFunction: string;

  constructor(title: string) {
    super(title);
    this.addInput('p', 'vec2');
    this.addInput('seed', 'seed');
    this.addOutput('value', 'float');
    this.addOutput('gradient', 'vec2');
    this.addSlider('Frequency',  3.0, 0.1, 10.0, 2);
    this.addNumber('Octaves',    3,   1,   8,    1,   0);
    this.addSlider('Lacunarity', 2.0, 1.0, 4.0,  2);
    this.addSlider('Gain',       0.1, 0.0, 1.0,  2);
  }

  compile(ctx: NodeCompileContext): GlslValue[] {
    const p = convert(ctx.input(this, 0) ?? POSITION, 'vec2').expr;
    const seed = seedInput(ctx, this, 1);
    const freq = this.widgetUniform(ctx, 'Frequency');
    const oct  = this.widgetUniform(ctx, 'Octaves', true);
    const lac  = this.widgetUniform(ctx, 'Lacunarity');
    const gain = this.widgetUniform(ctx, 'Gain');
    const f = ctx.local(this, 'f', 'vec3', `${this.glslFunction}(${p}, ${seed}, ${freq}, ${oct}, ${lac}, ${gain})`);
    return [
      { expr: f, type: 'float' },
      { expr: `d_gradient(${f})`, type: 'vec2' },
    ];
  }
}

/** Fractal noise (FractalNoise3). */
export class FractalNoiseNode extends OctaveNoiseNode {
  static title = 'Fractal noise';
  protected readonly glslFunction = 'd_fbm';

  constructor(title?: string) {
    super(title ?? FractalNoiseNode.title);
  }
}

/** Ridged noise: per octave 2 (1 - |n|)² - 1, ridges along the zero lines of the noise. */
export class RidgedNoiseNode extends OctaveNoiseNode {
  static title = 'Ridged noise';
  protected readonly glslFunction = 'd_ridged';

  constructor(title?: string) {
    super(title ?? RidgedNoiseNode.title);
  }
}

/** Gabor noise: blended plane waves of random direction and wavelength. */
export class GaborNoiseNode extends OctaveNoiseNode {
  static title = 'Gabor noise';
  protected readonly glslFunction = 'd_gabor';

  constructor(title?: string) {
    super(title ?? GaborNoiseNode.title);
    this.setWidgetValue('Octaves', 1);
    this.setWidgetValue('Gain', 0.5);
  }
}

/** Worley noise: per octave 1 - distance to the nearest feature point, in cells. */
export class WorleyNoiseNode extends OctaveNoiseNode {
  static title = 'Worley noise';
  protected readonly glslFunction = 'd_worley';

  constructor(title?: string) {
    super(title ?? WorleyNoiseNode.title);
    this.setWidgetValue('Octaves', 1);
    this.setWidgetValue('Gain', 0.5);
  }
}

/** Voronoi distances at p, in cells: F1 (nearest point), F2 (second nearest), F2 - F1, for the seed. */
export class VoronoiNode extends NoiseNode {
  static title = 'Voronoi';

  constructor(title?: string) {
    super(title ?? VoronoiNode.title);
    this.addInput('p', 'vec2');
    this.addInput('seed', 'seed');
    this.addOutput('F1', 'float');
    this.addOutput('F2', 'float');
    this.addOutput('F2-F1', 'float');
    this.addSlider('Frequency', 5.0, 0.1, 20.0, 2);
  }

  compile(ctx: NodeCompileContext): GlslValue[] {
    const p = convert(ctx.input(this, 0) ?? POSITION, 'vec2').expr;
    const seed = seedInput(ctx, this, 1);
    const f = ctx.local(this, 'f', 'mat2x3', `d_voronoi(${p}, ${seed}, ${this.widgetUniform(ctx, 'Frequency')})`);
    return [
      { expr: `${f}[0]`, type: 'float' },
      { expr: `${f}[1]`, type: 'float' },
      { expr: `${f}[1] - ${f}[0]`, type: 'float' },
    ];
  }
}

/**
 * Phacelle noise (the stripe noise of the erosion filter) at p: stripes
 * running along `dir` (default +x), Stripes per lattice cell,
 * Frequency × `freq` lattice cells per unit (`freq` defaults to 1).
 * Outputs cos and sin of the stripe phase, and `wave`: the gradient of the
 * phase for a fixed direction (the erosion's sideDir · freq).
 */
export class PhacelleNoiseNode extends NoiseNode {
  static title = 'Phacelle noise';

  constructor(title?: string) {
    super(title ?? PhacelleNoiseNode.title);
    this.addInput('p', 'vec2');
    this.addInput('freq', 'float');
    this.addInput('dir', 'vec2');
    this.addInput('seed', 'seed');
    this.addOutput('cos', 'float');
    this.addOutput('sin', 'float');
    this.addOutput('wave', 'vec2');
    this.addSlider('Frequency',     4.0,  0.1, 20.0, 2);
    this.addSlider('Stripes',       0.7,  0.2, 2.0,  2);
    this.addSlider('Offset',        0.25, 0.0, 1.0,  2);
    this.addSlider('Normalization', 0.5,  0.0, 1.0,  2);
  }

  compile(ctx: NodeCompileContext): GlslValue[] {
    const p = convert(ctx.input(this, 0) ?? POSITION, 'vec2').expr;
    const freq = convert(ctx.input(this, 1) ?? ONE, 'float').expr;
    const dir = convert(ctx.input(this, 2) ?? { expr: 'mat3x2(vec2(1.0, 0.0), vec2(0.0), vec2(0.0))', type: 'vec2' }, 'vec2').expr;
    const seed = seedInput(ctx, this, 3);
    const args = ['Stripes', 'Offset', 'Normalization'].map((name) => this.widgetUniform(ctx, name));
    const f = ctx.local(this, 'f', 'PhacelleSample',
      `d_phacelle(${p}, d_scaleOffset(${freq}, ${this.widgetUniform(ctx, 'Frequency')}, 0.0), ${dir}, ${seed}, ${args.join(', ')})`);
    return [
      { expr: `${f}.c`, type: 'float' },
      { expr: `${f}.s`, type: 'float' },
      { expr: `${f}.wave`, type: 'vec2' },
    ];
  }
}

// ── Operations ────────────────────────────────────────────────────────────────

/** Operation on its inputs, each a float or a vec2; a missing input is `missing`. */
abstract class OperationNode extends NoiseNode {
  protected readonly missing: GlslValue = ZERO;

  constructor(title: string, inputs: string[]) {
    super(title);
    for (const name of inputs) this.addInput(name, ANY_VALUE);
    this.addOutput('value', ANY_VALUE);
  }

  /** GLSL of the operation on float values `args`. */
  protected abstract op(args: string[], ctx: NodeCompileContext): string;

  /** Value of input `slot` when it is not connected. */
  protected missingInput(_ctx: NodeCompileContext, _slot: number): GlslValue {
    return this.missing;
  }

  compile(ctx: NodeCompileContext): GlslValue[] {
    const inputs = this.inputs.map((_, i) => ctx.input(this, i) ?? this.missingInput(ctx, i));
    return [componentwise(inputs, (args) => this.op(args, ctx))];
  }
}

const PLOT_HEIGHT = 70;
const PLOT_MARGIN = 8;
const PLOT_SAMPLES = 64;

/**
 * Operation x → f(x) on one float input; the node shows the curve of f over
 * `xRange` under its widgets, the y axis fitted to the curve.  `curve` is
 * the TypeScript copy of the GLSL function.
 */
abstract class CurveNode extends OperationNode {
  protected readonly xRange: [number, number] = [-1, 1];

  constructor(title: string) {
    super(title, ['x']);
  }

  /** f(x) with the current widget values. */
  protected abstract curve(x: number): number;

  computeSize(out?: [number, number]): [number, number] {
    const size = super.computeSize(out) as [number, number];
    size[1] += PLOT_HEIGHT + PLOT_MARGIN;
    return size;
  }

  onDrawForeground(ctx: CanvasRenderingContext2D): void {
    if (this.flags.collapsed) return;
    const left = PLOT_MARGIN;
    const width = this.size[0] - 2 * PLOT_MARGIN;
    const top = this.size[1] - PLOT_HEIGHT - PLOT_MARGIN;
    const [x0, x1] = this.xRange;

    const ys: number[] = [];
    for (let i = 0; i <= PLOT_SAMPLES; i++) ys.push(this.curve(x0 + ((x1 - x0) * i) / PLOT_SAMPLES));
    const finite = ys.filter(Number.isFinite);
    let y0 = Math.min(...finite);
    let y1 = Math.max(...finite);
    if (y1 - y0 < 1e-6) { y0 -= 0.5; y1 += 0.5; }
    const px = (x: number) => left + ((x - x0) / (x1 - x0)) * width;
    const py = (y: number) => top + PLOT_HEIGHT - ((y - y0) / (y1 - y0)) * PLOT_HEIGHT;

    ctx.save();
    ctx.fillStyle = '#1a1a1a';
    ctx.fillRect(left, top, width, PLOT_HEIGHT);
    ctx.strokeStyle = '#444';
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (y0 < 0 && y1 > 0) { ctx.moveTo(left, py(0)); ctx.lineTo(left + width, py(0)); }
    if (x0 < 0 && x1 > 0) { ctx.moveTo(px(0), top); ctx.lineTo(px(0), top + PLOT_HEIGHT); }
    ctx.stroke();

    ctx.strokeStyle = '#7fd4ff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ys.forEach((y, i) => {
      const x = px(x0 + ((x1 - x0) * i) / PLOT_SAMPLES);
      const v = Number.isFinite(y) ? y : y0;
      if (i === 0) ctx.moveTo(x, py(v));
      else ctx.lineTo(x, py(v));
    });
    ctx.stroke();

    ctx.fillStyle = '#888';
    ctx.font = '9px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(y1.toFixed(2), left + 2, top + 9);
    ctx.fillText(y0.toFixed(2), left + 2, top + PLOT_HEIGHT - 2);
    ctx.textAlign = 'right';
    ctx.fillText(`x ${x0} – ${x1}`, left + width - 2, top + PLOT_HEIGHT - 2);
    ctx.restore();
  }
}

export class AddNode extends OperationNode {
  static title = 'Add';

  constructor(title?: string) {
    super(title ?? AddNode.title, ['a', 'b']);
  }

  protected op([a, b]: string[]): string {
    return `${a} + ${b}`;
  }
}

export class SubtractNode extends OperationNode {
  static title = 'Subtract';

  constructor(title?: string) {
    super(title ?? SubtractNode.title, ['a', 'b']);
  }

  protected op([a, b]: string[]): string {
    return `${a} - ${b}`;
  }
}

export class MultiplyNode extends OperationNode {
  static title = 'Multiply';
  protected readonly missing = ONE;

  constructor(title?: string) {
    super(title ?? MultiplyNode.title, ['a', 'b']);
  }

  protected op([a, b]: string[]): string {
    return `d_mul(${a}, ${b})`;
  }
}

export class MinNode extends OperationNode {
  static title = 'Min';

  constructor(title?: string) {
    super(title ?? MinNode.title, ['a', 'b']);
  }

  protected op([a, b]: string[]): string {
    return `d_min(${a}, ${b})`;
  }
}

export class MaxNode extends OperationNode {
  static title = 'Max';

  constructor(title?: string) {
    super(title ?? MaxNode.title, ['a', 'b']);
  }

  protected op([a, b]: string[]): string {
    return `d_max(${a}, ${b})`;
  }
}

/** a + (b - a) t; a missing t takes the value of the T slider. */
export class MixNode extends OperationNode {
  static title = 'Mix';

  constructor(title?: string) {
    super(title ?? MixNode.title, ['a', 'b', 't']);
    this.addSlider('T', 0.5, 0.0, 1.0, 2);
  }

  protected missingInput(ctx: NodeCompileContext, slot: number): GlslValue {
    return slot === 2 ? this.widgetConstant(ctx, 'T') : ZERO;
  }

  protected op([a, b, t]: string[]): string {
    return `d_mix(${a}, ${b}, ${t})`;
  }
}

/** x · Scale + Offset. */
export class ScaleOffsetNode extends CurveNode {
  static title = 'Scale-offset';

  constructor(title?: string) {
    super(title ?? ScaleOffsetNode.title);
    this.addSlider('Scale', 1.0, -20, 20, 2);
    this.addSlider('Offset', 0.0, -20, 20, 2);
  }

  protected curve(x: number): number {
    return x * this.widgetValue('Scale') + this.widgetValue('Offset');
  }

  protected op([x]: string[], ctx: NodeCompileContext): string {
    return `d_scaleOffset(${x}, ${this.widgetUniform(ctx, 'Scale')}, ${this.widgetUniform(ctx, 'Offset')})`;
  }
}

export class AbsNode extends CurveNode {
  static title = 'Abs';

  constructor(title?: string) {
    super(title ?? AbsNode.title);
  }

  protected curve(x: number): number {
    return Math.abs(x);
  }

  protected op([x]: string[]): string {
    return `d_abs(${x})`;
  }
}

export class SinNode extends CurveNode {
  static title = 'Sin';
  protected readonly xRange: [number, number] = [-4, 4];

  constructor(title?: string) {
    super(title ?? SinNode.title);
  }

  protected curve(x: number): number {
    return Math.sin(x);
  }

  protected op([x]: string[]): string {
    return `d_sin(${x})`;
  }
}

/** sign(x) |x|^k; a missing k takes the value of the Exponent slider. */
export class PowerNode extends CurveNode {
  static title = 'Power';
  protected readonly xRange: [number, number] = [0, 1];

  constructor(title?: string) {
    super(title ?? PowerNode.title);
    this.addInput('k', ANY_VALUE);
    this.addSlider('Exponent', 2.0, 0.1, 8.0, 2);
  }

  protected missingInput(ctx: NodeCompileContext, slot: number): GlslValue {
    return slot === 1 ? this.widgetConstant(ctx, 'Exponent') : ZERO;
  }

  protected curve(x: number): number {
    return Math.sign(x) * Math.abs(x) ** this.widgetValue('Exponent');
  }

  protected op([x, k]: string[]): string {
    return `d_pow(${x}, ${k})`;
  }
}

/** Smooth step of x from Edge 0 to Edge 1: 0 below, 1 above. */
export class SmoothstepNode extends CurveNode {
  static title = 'Smoothstep';

  constructor(title?: string) {
    super(title ?? SmoothstepNode.title);
    this.addSlider('Edge 0', -0.5, -2, 2, 2);
    this.addSlider('Edge 1', 0.5, -2, 2, 2);
  }

  protected curve(x: number): number {
    const e0 = this.widgetValue('Edge 0');
    const t = Math.min(Math.max((x - e0) / (this.widgetValue('Edge 1') - e0), 0), 1);
    return t * t * (3 - 2 * t);
  }

  protected op([x]: string[], ctx: NodeCompileContext): string {
    return `d_smoothstep(${this.widgetUniform(ctx, 'Edge 0')}, ${this.widgetUniform(ctx, 'Edge 1')}, ${x})`;
  }
}

/**
 * (e^(k x) - 1) / (e^k - 1), k = Sharpness: maps 0 → 0 and 1 → 1, slow then
 * fast for k > 0, fast then slow for k < 0, x for k = 0.
 */
export class ExpCurveNode extends CurveNode {
  static title = 'Exp curve';
  protected readonly xRange: [number, number] = [0, 1];

  constructor(title?: string) {
    super(title ?? ExpCurveNode.title);
    this.addSlider('Sharpness', 3.0, -10, 10, 2);
  }

  protected curve(x: number): number {
    const k = this.widgetValue('Sharpness');
    return Math.abs(k) < 1e-4 ? x : Math.expm1(k * x) / Math.expm1(k);
  }

  protected op([x]: string[], ctx: NodeCompileContext): string {
    return `d_expCurve(${x}, ${this.widgetUniform(ctx, 'Sharpness')})`;
  }
}

/**
 * Logistic curve 1 / (1 + e^(-Steepness (x - Center))), rescaled so that
 * 0 → 0 and 1 → 1.
 */
export class SigmoidNode extends CurveNode {
  static title = 'Sigmoid';
  protected readonly xRange: [number, number] = [0, 1];

  constructor(title?: string) {
    super(title ?? SigmoidNode.title);
    this.addSlider('Steepness', 10.0, 0.1, 40, 2);
    this.addSlider('Center', 0.5, 0.0, 1.0, 2);
  }

  protected curve(x: number): number {
    const k = this.widgetValue('Steepness');
    const c = this.widgetValue('Center');
    const logistic = (t: number) => 1 / (1 + Math.exp(-k * (t - c)));
    return (logistic(x) - logistic(0)) / (logistic(1) - logistic(0));
  }

  protected op([x]: string[], ctx: NodeCompileContext): string {
    return `d_sigmoid(${x}, ${this.widgetUniform(ctx, 'Steepness')}, ${this.widgetUniform(ctx, 'Center')})`;
  }
}

/** a / b; a missing b is 1. */
export class DivideNode extends OperationNode {
  static title = 'Divide';

  constructor(title?: string) {
    super(title ?? DivideNode.title, ['a', 'b']);
  }

  protected missingInput(_ctx: NodeCompileContext, slot: number): GlslValue {
    return slot === 1 ? ONE : ZERO;
  }

  protected op([a, b]: string[]): string {
    return `d_div(${a}, ${b})`;
  }
}

/** x clamped to [Min, Max]. */
export class ClampNode extends CurveNode {
  static title = 'Clamp';
  protected readonly xRange: [number, number] = [-1, 2];

  constructor(title?: string) {
    super(title ?? ClampNode.title);
    this.addSlider('Min', 0.0, -20, 20, 2);
    this.addSlider('Max', 1.0, -20, 20, 2);
  }

  protected curve(x: number): number {
    return Math.min(Math.max(x, this.widgetValue('Min')), this.widgetValue('Max'));
  }

  protected op([x]: string[], ctx: NodeCompileContext): string {
    return `d_clamp(${x}, ${this.widgetUniform(ctx, 'Min')}, ${this.widgetUniform(ctx, 'Max')})`;
  }
}

/** -1, 0 or 1. */
export class SignNode extends CurveNode {
  static title = 'Sign';

  constructor(title?: string) {
    super(title ?? SignNode.title);
  }

  protected curve(x: number): number {
    return Math.sign(x);
  }

  protected op([x]: string[]): string {
    return `d_sign(${x})`;
  }
}

/** Largest whole number below x. */
export class FloorNode extends CurveNode {
  static title = 'Floor';
  protected readonly xRange: [number, number] = [0, 3];

  constructor(title?: string) {
    super(title ?? FloorNode.title);
  }

  protected curve(x: number): number {
    return Math.floor(x);
  }

  protected op([x]: string[]): string {
    return `d_floor(${x})`;
  }
}

/** x - floor(x), in [0, 1). */
export class FractNode extends CurveNode {
  static title = 'Fract';
  protected readonly xRange: [number, number] = [0, 3];

  constructor(title?: string) {
    super(title ?? FractNode.title);
  }

  protected curve(x: number): number {
    return x - Math.floor(x);
  }

  protected op([x]: string[]): string {
    return `d_fract(${x})`;
  }
}

/** 1 - (1 - clamp(x, 0, 1))^Exponent (the erosion filter's pow_inv; Exponent 2 is its ease_out). */
export class PowInvNode extends CurveNode {
  static title = 'Pow inv';
  protected readonly xRange: [number, number] = [0, 1];

  constructor(title?: string) {
    super(title ?? PowInvNode.title);
    this.addSlider('Exponent', 2.0, 0.1, 8.0, 2);
  }

  protected curve(x: number): number {
    return 1 - (1 - Math.min(Math.max(x, 0), 1)) ** this.widgetValue('Exponent');
  }

  protected op([x]: string[], ctx: NodeCompileContext): string {
    return `d_powInv(${x}, ${this.widgetUniform(ctx, 'Exponent')})`;
  }
}

/**
 * The erosion filter's smooth_start: t - s/2 from t = s, t² / (2 s) below,
 * so the slope rises smoothly from 0 over [0, s].
 */
export class SmoothStartNode extends OperationNode {
  static title = 'Smooth start';

  constructor(title?: string) {
    super(title ?? SmoothStartNode.title, ['t', 's']);
  }

  protected op([t, smoothing]: string[]): string {
    return `d_smoothStart(${t}, ${smoothing})`;
  }
}

/** Components of a vec2. */
export class SplitNode extends NoiseNode {
  static title = 'Split';

  constructor(title?: string) {
    super(title ?? SplitNode.title);
    this.addInput('xy', 'vec2');
    this.addOutput('x', 'float');
    this.addOutput('y', 'float');
  }

  compile(ctx: NodeCompileContext): GlslValue[] {
    const v = ctx.input(this, 0);
    if (!v) return [ZERO, ZERO];
    const xy = convert(v, 'vec2').expr;
    return [{ expr: `d_x(${xy})`, type: 'float' }, { expr: `d_y(${xy})`, type: 'float' }];
  }
}

/** Length of a vec2. */
export class LengthNode extends NoiseNode {
  static title = 'Length';

  constructor(title?: string) {
    super(title ?? LengthNode.title);
    this.addInput('v', 'vec2');
    this.addOutput('length', 'float');
  }

  compile(ctx: NodeCompileContext): GlslValue[] {
    const v = ctx.input(this, 0);
    return [v ? { expr: `d_length(${convert(v, 'vec2').expr})`, type: 'float' } : ZERO];
  }
}

/** v / |v| (0 for v = 0). */
export class NormalizeNode extends NoiseNode {
  static title = 'Normalize';

  constructor(title?: string) {
    super(title ?? NormalizeNode.title);
    this.addInput('v', 'vec2');
    this.addOutput('v', 'vec2');
  }

  compile(ctx: NodeCompileContext): GlslValue[] {
    const v = ctx.input(this, 0);
    return [{ expr: v ? `d_normalize(${convert(v, 'vec2').expr})` : 'mat3x2(0.0)', type: 'vec2' }];
  }
}

// ── Control ───────────────────────────────────────────────────────────────────

/**
 * Closes a wiring loop.  `prev` is `init` (0 when not connected) at the first
 * step, then the `value` input of the previous step.  The Loop-back nodes
 * with the same Loop number make one loop: Steps steps, each updating all
 * their values.  Changing Steps changes it on every node of the loop.
 * Compiled by NoiseGraphCompiler.
 */
export class LoopBackNode extends NoiseNode {
  static title = 'Loop-back';

  constructor(title?: string) {
    super(title ?? LoopBackNode.title);
    this.addInput('value', ANY_VALUE);
    this.addInput('init', ANY_VALUE);
    this.addOutput('prev', ANY_VALUE);
    this.addNumber('Loop', 1, 1, 99, 1, 0, () => this.adoptLoopSteps());
    this.addNumber('Steps', 3, 1, 32, 1, 0, (steps) => this.setLoopSteps(steps));
  }

  get loopNumber(): number {
    return Math.round(this.widgetValue('Loop'));
  }

  /** The Loop-back nodes of the graph with this node's Loop number, by id. */
  loopMembers(): LoopBackNode[] {
    const nodes = (this.graph?.nodes ?? []).filter(
      (n): n is LoopBackNode => n instanceof LoopBackNode && n.loopNumber === this.loopNumber,
    );
    return nodes.sort((a, b) => Number(a.id) - Number(b.id));
  }

  compile(): GlslValue[] {
    return [];
  }

  private setLoopSteps(steps: number): void {
    for (const node of this.loopMembers()) node.setWidgetValue('Steps', steps);
  }

  private adoptLoopSteps(): void {
    const other = this.loopMembers().find((n) => n !== this);
    if (other) this.setWidgetValue('Steps', other.widgetValue('Steps'));
  }
}

/** Final value of the graph. */
export class OutputNode extends NoiseNode {
  static title = 'Output';

  constructor(title?: string) {
    super(title ?? OutputNode.title);
    this.addInput('value', ANY_VALUE);
  }

  compile(): GlslValue[] {
    return [];
  }
}

// ── Registration ──────────────────────────────────────────────────────────────

/** Node types; the part before the slash is the family in Add Node. */
export const NODE_TYPES = {
  position:    'input/position',
  constant:    'input/constant',
  vec2:        'input/vec2',
  rng:         'input/rng',
  fractal:     'noise/fractal_noise',
  ridged:      'noise/ridged_noise',
  voronoi:     'noise/voronoi',
  phacelle:    'noise/phacelle_noise',
  gabor:       'noise/gabor_noise',
  worley:      'noise/worley_noise',
  divide:      'math/divide',
  clamp:       'math/clamp',
  sign:        'math/sign',
  floor:       'math/floor',
  fract:       'math/fract',
  powInv:      'math/pow_inv',
  smoothStart: 'math/smooth_start',
  split:       'math/split',
  length:      'math/length',
  normalize:   'math/normalize',
  expCurve:    'math/exp_curve',
  sigmoid:     'math/sigmoid',
  add:         'math/add',
  subtract:    'math/subtract',
  multiply:    'math/multiply',
  min:         'math/min',
  max:         'math/max',
  mix:         'math/mix',
  scaleOffset: 'math/scale_offset',
  abs:         'math/abs',
  sin:         'math/sin',
  power:       'math/power',
  smoothstep:  'math/smoothstep',
  loopBack:    'control/loop_back',
  output:      'output/output',
} as const;

let registered = false;

/** Registers the noise graph nodes with LiteGraph (Add Node › family). */
export function registerNoiseNodes(): void {
  if (registered) return;
  registered = true;
  LiteGraph.registerNodeType(NODE_TYPES.position,    PositionNode);
  LiteGraph.registerNodeType(NODE_TYPES.constant,    ConstantNode);
  LiteGraph.registerNodeType(NODE_TYPES.vec2,        Vec2Node);
  LiteGraph.registerNodeType(NODE_TYPES.rng,         RngNode);
  LiteGraph.registerNodeType(NODE_TYPES.fractal,     FractalNoiseNode);
  LiteGraph.registerNodeType(NODE_TYPES.ridged,      RidgedNoiseNode);
  LiteGraph.registerNodeType(NODE_TYPES.voronoi,     VoronoiNode);
  LiteGraph.registerNodeType(NODE_TYPES.phacelle,    PhacelleNoiseNode);
  LiteGraph.registerNodeType(NODE_TYPES.gabor,       GaborNoiseNode);
  LiteGraph.registerNodeType(NODE_TYPES.worley,      WorleyNoiseNode);
  LiteGraph.registerNodeType(NODE_TYPES.add,         AddNode);
  LiteGraph.registerNodeType(NODE_TYPES.subtract,    SubtractNode);
  LiteGraph.registerNodeType(NODE_TYPES.multiply,    MultiplyNode);
  LiteGraph.registerNodeType(NODE_TYPES.min,         MinNode);
  LiteGraph.registerNodeType(NODE_TYPES.max,         MaxNode);
  LiteGraph.registerNodeType(NODE_TYPES.mix,         MixNode);
  LiteGraph.registerNodeType(NODE_TYPES.scaleOffset, ScaleOffsetNode);
  LiteGraph.registerNodeType(NODE_TYPES.abs,         AbsNode);
  LiteGraph.registerNodeType(NODE_TYPES.sin,         SinNode);
  LiteGraph.registerNodeType(NODE_TYPES.power,       PowerNode);
  LiteGraph.registerNodeType(NODE_TYPES.smoothstep,  SmoothstepNode);
  LiteGraph.registerNodeType(NODE_TYPES.divide,      DivideNode);
  LiteGraph.registerNodeType(NODE_TYPES.clamp,       ClampNode);
  LiteGraph.registerNodeType(NODE_TYPES.sign,        SignNode);
  LiteGraph.registerNodeType(NODE_TYPES.floor,       FloorNode);
  LiteGraph.registerNodeType(NODE_TYPES.fract,       FractNode);
  LiteGraph.registerNodeType(NODE_TYPES.powInv,      PowInvNode);
  LiteGraph.registerNodeType(NODE_TYPES.smoothStart, SmoothStartNode);
  LiteGraph.registerNodeType(NODE_TYPES.split,       SplitNode);
  LiteGraph.registerNodeType(NODE_TYPES.length,      LengthNode);
  LiteGraph.registerNodeType(NODE_TYPES.normalize,   NormalizeNode);
  LiteGraph.registerNodeType(NODE_TYPES.expCurve,    ExpCurveNode);
  LiteGraph.registerNodeType(NODE_TYPES.sigmoid,     SigmoidNode);
  LiteGraph.registerNodeType(NODE_TYPES.loopBack,    LoopBackNode);
  LiteGraph.registerNodeType(NODE_TYPES.output,      OutputNode);
}
