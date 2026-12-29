/**
 * Example graphs of the Noise tab.
 *
 *   basic        Position → Fractal noise → Output
 *   domainWarp   f = fbm(p + f), f = 0 at the first step, run Steps times:
 *                  Steps = 3 gives fbm(p + fbm(p + fbm(p)))
 *   erosion      the erosion of the Terrain tab in blocks (buildErosion)
 *
 * The noise collection of the terrain (core/noise/noiseCollection3.glsl):
 *   curl         length of the slope of a noise
 *   stone        fbm(p + 0.4 · slope of fbm)
 *   gabor        the Gabor noise block
 *   worley       the Worley noise block
 *
 *   rift         the Rift noise of the terrain (buildRift)
 *   traps        the Traps noise of the terrain (buildTraps)
 */

import { LGraph, LGraphGroup, LiteGraph } from '@comfyorg/litegraph';
import { NODE_TYPES, NoiseNode } from './NoiseNodes';

export type ExampleGraph =
  | 'basic' | 'domainWarp' | 'erosion'
  | 'curl' | 'stone' | 'gabor' | 'worley' | 'rift' | 'traps';

function addNode(
  graph: LGraph, type: string, x: number, y: number, widgets: Record<string, number> = {}, title?: string,
): NoiseNode {
  const node = LiteGraph.createNode(type) as NoiseNode;
  node.pos = [x, y];
  if (title) node.title = title;
  for (const [name, value] of Object.entries(widgets)) node.setWidgetValue(name, value);
  graph.add(node);
  return node;
}

const COLORS = {
  input:  '#3f6f5f',
  start:  '#3f5f8f',
  loop:   '#7f5f2f',
  octave: '#6f3f7f',
  output: '#7f3f3f',
};

const GROUP_PADDING = 12;
const GROUP_GAP = 40;
const NODE_GAP = 30;

/**
 * Places nodes in groups: each group is a grid of rows of nodes, the groups
 * are stacked top to bottom in columns, the columns left to right.
 */
class GroupLayout {
  private columnX = 40;
  private columnRight = 40;
  private y = 40;

  constructor(private readonly graph: LGraph) {}

  nextColumn(): void {
    this.columnX = this.columnRight + GROUP_GAP;
    this.y = 40;
  }

  group(title: string, color: string, rows: NoiseNode[][]): void {
    const columns = Math.max(...rows.map((row) => row.length));
    const widths = Array.from({ length: columns }, (_, c) =>
      Math.max(0, ...rows.map((row) => (row[c] ? row[c].size[0] : 0))));
    const group = new LGraphGroup(title);
    group.color = color;

    let top = this.y + group.titleHeight + GROUP_PADDING;
    let right = this.columnX;
    for (const row of rows) {
      let x = this.columnX + GROUP_PADDING;
      row.forEach((node, c) => {
        node.pos = [x, top + LiteGraph.NODE_TITLE_HEIGHT];
        right = Math.max(right, x + node.size[0]);
        x += widths[c] + NODE_GAP;
      });
      top += Math.max(...row.map((node) => node.size[1])) + LiteGraph.NODE_TITLE_HEIGHT + NODE_GAP;
    }

    group.pos = [this.columnX, this.y];
    group.size = [right + GROUP_PADDING - this.columnX, top - NODE_GAP + GROUP_PADDING - this.y];
    this.graph.add(group);
    this.y += group.size[1] + GROUP_GAP;
    this.columnRight = Math.max(this.columnRight, right + GROUP_PADDING);
  }
}

function buildBasic(graph: LGraph): void {
  const position = addNode(graph, NODE_TYPES.position, 80, 160);
  const fractal  = addNode(graph, NODE_TYPES.fractal, 300, 140);
  const output   = addNode(graph, NODE_TYPES.output, 600, 160);
  position.connect(0, fractal, 0);
  fractal.connect(0, output, 0);
}

function buildDomainWarp(graph: LGraph): void {
  const position = addNode(graph, NODE_TYPES.position, 40, 60);
  const loopBack = addNode(graph, NODE_TYPES.loopBack, 40, 260, { Steps: 3 });
  const add      = addNode(graph, NODE_TYPES.add, 280, 120);
  const fractal  = addNode(graph, NODE_TYPES.fractal, 480, 100);
  const output   = addNode(graph, NODE_TYPES.output, 780, 140);
  position.connect(0, add, 0);
  loopBack.connect(0, add, 1);
  add.connect(0, fractal, 0);
  fractal.connect(0, loopBack, 0);
  fractal.connect(0, output, 0);
}

/**
 * The erosion of the Terrain tab (terrainNoise.glsl computeElevation →
 * terrain.glsl applyTerrain → erosion3.glsl applyErosion3) in blocks, with its
 * default parameters, for the noise h = Fractal noise and amp = 0.33.  The
 * terrain erodes rawN = amp · h; with its calibration (fade range 0.6 amp,
 * height scale 0.125 / amp) amp cancels out except in the final clamp:
 *   fade target  clamp(h / 0.6, -1, 1)
 *   slope        ∇h / 16
 *   octave loop  Loop 1, Steps = octaves (5): one erosion octave per step
 *   height       s · (h + 16 · (Σ gullies − lowering · magnitude)),
 *                s = 0.0375 / (0.0375 + magnitude), clamped to ±1/amp
 */
function buildErosion(graph: LGraph): void {
  const node = (type: string, widgets: Record<string, number> = {}, title?: string) =>
    addNode(graph, type, 0, 0, widgets, title);
  const T = NODE_TYPES;

  // Start values.
  const position = node(T.position);
  const fractal  = node(T.fractal);
  const ftScale  = node(T.scaleOffset, { Scale: 1 / 0.6 }, 'h / 0.6');
  const ft0      = node(T.clamp, { Min: -1, Max: 1 }, 'Fade target');
  const slope    = node(T.scaleOffset, { Scale: 1 / 16 }, 'Slope');
  const slopeLen = node(T.length, {}, 'Slope length');
  const slopeDir = node(T.normalize);
  const gs0      = node(T.scaleOffset, { Scale: 0.7 }, 'Gully slope');
  const crease   = node(T.constant, { Value: 0.0 }, 'Crease rounding');
  const ridge    = node(T.constant, { Value: 0.1 }, 'Ridge rounding');
  const ftShift  = node(T.scaleOffset, { Offset: 0.5 });
  const ftClamp  = node(T.clamp, { Min: 0, Max: 1 });
  const round0   = node(T.mix, {}, 'Rounding');
  const smooth0  = node(T.scaleOffset, { Scale: 0.1 * 1.25 }, 'Smoothing');
  const onset0   = node(T.scaleOffset, { Scale: 1.25 });
  const start0   = node(T.smoothStart);
  const mask0    = node(T.powInv, { Exponent: 2 }, 'Mask');
  const ridgeOn0 = node(T.scaleOffset, { Scale: 2.8 });
  const rmask0   = node(T.powInv, { Exponent: 2 }, 'Ridge mask');
  const st0      = node(T.constant, { Value: 0.22 * 0.15 }, 'Strength × scale');
  const fr0      = node(T.constant, { Value: 1 / (0.15 * 0.7) }, '1 / (scale × cell scale)');
  const one      = node(T.constant, { Value: 1 }, 'Rounding mult');

  // Loop states: one erosion octave per step.
  const loop = (title: string) => node(T.loopBack, { Loop: 1, Steps: 5 }, title);
  const lbH   = loop('Height delta');
  const lbFT  = loop('Fade target');
  const lbGS  = loop('Gully slope');
  const lbCM  = loop('Mask');
  const lbRFT = loop('Ridge fade target');
  const lbRM  = loop('Ridge mask');
  const lbST  = loop('Strength');
  const lbFR  = loop('Frequency');
  const lbRMu = loop('Rounding mult');
  const lbMag = loop('Magnitude');

  // One octave.
  const phacelle = node(T.phacelle, { Frequency: 1, Stripes: 0.7, Offset: 0.25, Normalization: 0.5 });
  const sloping  = node(T.abs, {}, 'Sloping');
  const sgn      = node(T.sign);
  const gsA      = node(T.multiply);
  const gsB      = node(T.scaleOffset, { Scale: -0.5 }, '-strength × gully weight');
  const gsC      = node(T.multiply);
  const gsN      = node(T.add, {}, 'Gully slope');
  const gullies  = node(T.scaleOffset, { Scale: 0.5 }, 'cos × gully weight');
  const faded    = node(T.mix, {}, 'Faded gullies');
  const hdMul    = node(T.multiply);
  const hdN      = node(T.add, {}, 'Height delta');
  const cosShift = node(T.scaleOffset, { Offset: 0.5 });
  const cosClamp = node(T.clamp, { Min: 0, Max: 1 });
  const roundMix = node(T.mix, {}, 'Rounding');
  const roundMul = node(T.multiply);
  const smooth   = node(T.scaleOffset, { Scale: 1.25 }, 'Smoothing');
  const onset    = node(T.scaleOffset, { Scale: 1.25 });
  const start    = node(T.smoothStart);
  const newMask  = node(T.powInv, { Exponent: 2 }, 'New mask');
  const detail   = node(T.powInv, { Exponent: 1.5 }, 'Mask ^ detail');
  const cmN      = node(T.multiply, {}, 'Mask');
  const rftN     = node(T.mix, {}, 'Ridge fade target');
  const ridgeOn  = node(T.scaleOffset, { Scale: 1.5 });
  const newRM    = node(T.powInv, { Exponent: 2 });
  const rmN      = node(T.multiply, {}, 'Ridge mask');
  const magN     = node(T.add, {}, 'Magnitude');
  const stN      = node(T.scaleOffset, { Scale: 0.5 }, 'Strength × gain');
  const frN      = node(T.scaleOffset, { Scale: 2 }, 'Frequency × lacunarity');
  const rmuN     = node(T.scaleOffset, { Scale: 2 }, 'Rounding mult × 2');

  // Calibration of the terrain (applyTerrain).
  const lowering = node(T.scaleOffset, { Scale: 0 }, 'Lowering × magnitude');
  const delta    = node(T.subtract, {}, 'Delta');
  const hConst   = node(T.constant, { Value: 0.0375 }, 'H');
  const hPlusMag = node(T.scaleOffset, { Offset: 0.0375 }, 'H + magnitude');
  const scale    = node(T.divide, {}, 's');
  const delta16  = node(T.scaleOffset, { Scale: 16 });
  const hSum     = node(T.add);
  const eroded   = node(T.multiply);
  const height   = node(T.clamp, { Min: -1 / 0.33, Max: 1 / 0.33 }, 'Eroded height');
  const output   = node(T.output);
  const ridgeInv = node(T.scaleOffset, { Scale: -1, Offset: 1 });
  const ridgeMap = node(T.multiply, {}, 'Ridge map');

  // Layout: groups in columns, in the order of the pipeline.
  const layout = new GroupLayout(graph);
  layout.group('Noise elevation h', COLORS.input, [[position, fractal]]);
  layout.group('Erosion parameters', COLORS.input, [[crease, ridge], [st0, fr0], [one]]);
  layout.nextColumn();
  layout.group('Start: fade target', COLORS.start, [[ftScale, ft0]]);
  layout.group('Start: gully slope (from the slope ∇h)', COLORS.start, [[slope, slopeDir, gs0], [slopeLen]]);
  layout.group('Start: gully mask', COLORS.start, [[ftShift, ftClamp, round0, smooth0], [onset0, start0, mask0]]);
  layout.group('Start: ridge mask', COLORS.start, [[ridgeOn0, rmask0]]);
  layout.nextColumn();
  layout.group('Octave loop state (Loop 1, Steps = octaves)', COLORS.loop,
    [[lbH, lbFT], [lbGS, lbCM], [lbRFT, lbRM], [lbST, lbFR], [lbRMu, lbMag]]);
  layout.nextColumn();
  layout.group('Octave: Phacelle stripes along the gully slope', COLORS.octave, [[phacelle], [sloping, sgn]]);
  layout.group('Octave: gully slope update', COLORS.octave, [[gsA, gsB], [gsC, gsN]]);
  layout.group('Octave: gullies → height delta', COLORS.octave, [[gullies, faded], [hdMul, hdN]]);
  layout.nextColumn();
  layout.group('Octave: gully mask update', COLORS.octave,
    [[cosShift, cosClamp, roundMix], [roundMul, smooth, onset], [start, newMask], [detail, cmN]]);
  layout.group('Octave: ridge mask update', COLORS.octave, [[rftN], [ridgeOn, newRM, rmN]]);
  layout.group('Octave: next strength, frequency, rounding, magnitude', COLORS.octave,
    [[magN, stN], [frN, rmuN]]);
  layout.nextColumn();
  layout.group('Terrain calibration → eroded height', COLORS.output,
    [[lowering, delta, delta16, hSum], [hConst, hPlusMag, scale], [eroded, height, output]]);
  layout.group('Ridge map', COLORS.output, [[ridgeInv, ridgeMap]]);

  position.connect(0, fractal, 0);
  fractal.connect(0, ftScale, 0);
  ftScale.connect(0, ft0, 0);
  fractal.connect(1, slope, 0);
  slope.connect(0, slopeLen, 0);
  slope.connect(0, slopeDir, 0);
  slopeDir.connect(0, gs0, 0);
  ft0.connect(0, ftShift, 0);
  ftShift.connect(0, ftClamp, 0);
  crease.connect(0, round0, 0);
  ridge.connect(0, round0, 1);
  ftClamp.connect(0, round0, 2);
  round0.connect(0, smooth0, 0);
  slopeLen.connect(0, onset0, 0);
  onset0.connect(0, start0, 0);
  smooth0.connect(0, start0, 1);
  start0.connect(0, mask0, 0);
  slopeLen.connect(0, ridgeOn0, 0);
  ridgeOn0.connect(0, rmask0, 0);

  ft0.connect(0, lbFT, 1);
  gs0.connect(0, lbGS, 1);
  mask0.connect(0, lbCM, 1);
  ft0.connect(0, lbRFT, 1);
  rmask0.connect(0, lbRM, 1);
  st0.connect(0, lbST, 1);
  fr0.connect(0, lbFR, 1);
  one.connect(0, lbRMu, 1);

  position.connect(0, phacelle, 0);
  lbFR.connect(0, phacelle, 1);
  lbGS.connect(0, phacelle, 2);
  phacelle.connect(1, sloping, 0);
  phacelle.connect(1, sgn, 0);
  sgn.connect(0, gsA, 0);
  phacelle.connect(2, gsA, 1);
  lbST.connect(0, gsB, 0);
  gsA.connect(0, gsC, 0);
  gsB.connect(0, gsC, 1);
  lbGS.connect(0, gsN, 0);
  gsC.connect(0, gsN, 1);
  gsN.connect(0, lbGS, 0);

  phacelle.connect(0, gullies, 0);
  lbFT.connect(0, faded, 0);
  gullies.connect(0, faded, 1);
  lbCM.connect(0, faded, 2);
  faded.connect(0, lbFT, 0);
  faded.connect(0, hdMul, 0);
  lbST.connect(0, hdMul, 1);
  lbH.connect(0, hdN, 0);
  hdMul.connect(0, hdN, 1);
  hdN.connect(0, lbH, 0);

  phacelle.connect(0, cosShift, 0);
  cosShift.connect(0, cosClamp, 0);
  crease.connect(0, roundMix, 0);
  ridge.connect(0, roundMix, 1);
  cosClamp.connect(0, roundMix, 2);
  roundMix.connect(0, roundMul, 0);
  lbRMu.connect(0, roundMul, 1);
  roundMul.connect(0, smooth, 0);
  sloping.connect(0, onset, 0);
  onset.connect(0, start, 0);
  smooth.connect(0, start, 1);
  start.connect(0, newMask, 0);
  lbCM.connect(0, detail, 0);
  detail.connect(0, cmN, 0);
  newMask.connect(0, cmN, 1);
  cmN.connect(0, lbCM, 0);

  lbRFT.connect(0, rftN, 0);
  phacelle.connect(0, rftN, 1);
  lbRM.connect(0, rftN, 2);
  rftN.connect(0, lbRFT, 0);
  sloping.connect(0, ridgeOn, 0);
  ridgeOn.connect(0, newRM, 0);
  lbRM.connect(0, rmN, 0);
  newRM.connect(0, rmN, 1);
  rmN.connect(0, lbRM, 0);

  lbMag.connect(0, magN, 0);
  lbST.connect(0, magN, 1);
  magN.connect(0, lbMag, 0);
  lbST.connect(0, stN, 0);
  stN.connect(0, lbST, 0);
  lbFR.connect(0, frN, 0);
  frN.connect(0, lbFR, 0);
  lbRMu.connect(0, rmuN, 0);
  rmuN.connect(0, lbRMu, 0);

  magN.connect(0, lowering, 0);
  hdN.connect(0, delta, 0);
  lowering.connect(0, delta, 1);
  hConst.connect(0, scale, 0);
  magN.connect(0, hPlusMag, 0);
  hPlusMag.connect(0, scale, 1);
  delta.connect(0, delta16, 0);
  fractal.connect(0, hSum, 0);
  delta16.connect(0, hSum, 1);
  scale.connect(0, eroded, 0);
  hSum.connect(0, eroded, 1);
  eroded.connect(0, height, 0);
  height.connect(0, output, 0);
  rmN.connect(0, ridgeInv, 0);
  rftN.connect(0, ridgeMap, 0);
  ridgeInv.connect(0, ridgeMap, 1);
}

/**
 * Fractal noise at q = Frequency · position, and its slope with respect to q.
 * The slope of octave i is weighted by (2 · gain)^i.
 */
function addSlopeNoise(graph: LGraph, octaves: number, gain: number) {
  const position  = addNode(graph, NODE_TYPES.position, 40, 60);
  const frequency = addNode(graph, NODE_TYPES.constant, 40, 180, { Value: 3 }, 'Frequency');
  const q         = addNode(graph, NODE_TYPES.multiply, 300, 60, {}, 'q');
  const fractal   = addNode(graph, NODE_TYPES.fractal, 500, 60, { Frequency: 1, Octaves: octaves, Gain: gain });
  const slope     = addNode(graph, NODE_TYPES.divide, 780, 60, {}, 'Slope');
  position.connect(0, q, 0);
  frequency.connect(0, q, 1);
  q.connect(0, fractal, 0);
  fractal.connect(1, slope, 0);
  frequency.connect(0, slope, 1);
  return { q, slope };
}

function buildCurl(graph: LGraph): void {
  const { slope } = addSlopeNoise(graph, 1, 0.5);
  const length = addNode(graph, NODE_TYPES.length, 980, 60);
  const range  = addNode(graph, NODE_TYPES.scaleOffset, 1180, 60, { Scale: 1.41, Offset: -1 });
  const output = addNode(graph, NODE_TYPES.output, 1460, 60);
  slope.connect(0, length, 0);
  length.connect(0, range, 0);
  range.connect(0, output, 0);
}

function buildStone(graph: LGraph): void {
  const { q, slope } = addSlopeNoise(graph, 6, 0.25);
  const shift   = addNode(graph, NODE_TYPES.scaleOffset, 980, 60, { Scale: 0.4 }, 'Shift');
  const warped  = addNode(graph, NODE_TYPES.add, 1260, 60, {}, 'q + shift');
  const fractal = addNode(graph, NODE_TYPES.fractal, 1460, 60, { Frequency: 1, Octaves: 6, Gain: 0.5 });
  const output  = addNode(graph, NODE_TYPES.output, 1740, 60);
  slope.connect(0, shift, 0);
  q.connect(0, warped, 0);
  shift.connect(0, warped, 1);
  warped.connect(0, fractal, 0);
  fractal.connect(0, output, 0);
}

function buildGabor(graph: LGraph): void {
  const position = addNode(graph, NODE_TYPES.position, 80, 160);
  const noise    = addNode(graph, NODE_TYPES.gabor, 300, 140);
  const output   = addNode(graph, NODE_TYPES.output, 600, 160);
  position.connect(0, noise, 0);
  noise.connect(0, output, 0);
}

function buildWorley(graph: LGraph): void {
  const position = addNode(graph, NODE_TYPES.position, 80, 160);
  const worley   = addNode(graph, NODE_TYPES.worley, 300, 140);
  const range    = addNode(graph, NODE_TYPES.scaleOffset, 580, 140, { Scale: 2, Offset: -1 }, '[0, 1] → [-1, 1]');
  const output   = addNode(graph, NODE_TYPES.output, 860, 160);
  position.connect(0, worley, 0);
  worley.connect(0, range, 0);
  range.connect(0, output, 0);
}

/**
 * The Rift noise of the terrain (noiseCollection3.glsl riftNoise3) in blocks,
 * in cell units (q = Cell frequency · position):
 *   base         the fractal noise f at the position, as in the Basic example
 *   warp         q + 0.3 · (two fractal noises at 2 cells⁻¹)
 *   variations   first warp noise → width; one single-octave noise:
 *                slope x → steepness, slope y → depth; each between its min and max
 *   level loop   Loop 1, Steps = levels: Voronoi edges of cells of size
 *                1 / scale, distance d ≈ (F2 - F1) / 2 / scale; trench
 *                depth · near · (1 - smoothstep(0, 1, (d / width)^steepness));
 *                next level: scale × 2, width ÷ 2, depth × 0.5,
 *                near × (1 - smoothstep(0, 1, d · next scale))
 *   output       Plateau relief · f + rift (the deepest trench, negative)
 * Unlike the shader, the levels share the lattice orientation.
 */
function buildRift(graph: LGraph): void {
  const node = (type: string, widgets: Record<string, number> = {}, title?: string) =>
    addNode(graph, type, 0, 0, widgets, title);
  const T = NODE_TYPES;

  // Parameters.
  const position  = node(T.position);
  const frequency = node(T.constant, { Value: 4 }, 'Cell frequency');
  const q         = node(T.multiply, {}, 'q');
  const lac       = node(T.constant, { Value: 2 }, 'Level lacunarity');
  const gain      = node(T.constant, { Value: 0.5 }, 'Level gain');
  const zero      = node(T.constant, { Value: 0 }, 'Zero');
  const one       = node(T.constant, { Value: 1 }, 'One');
  const widthMin  = node(T.constant, { Value: 0.06 }, 'Width min (cells)');
  const widthMax  = node(T.constant, { Value: 0.36 }, 'Width max (cells)');
  const steepMin  = node(T.constant, { Value: 1 }, 'Steepness min');
  const steepMax  = node(T.constant, { Value: 4 }, 'Steepness max');
  const depthMin  = node(T.constant, { Value: 0.3 }, 'Depth min');
  const depthMax  = node(T.constant, { Value: 0.8 }, 'Depth max');
  const relief    = node(T.constant, { Value: 0.5 }, 'Plateau relief');

  // Base fractal noise.
  const base = node(T.fractal, {}, 'Base');

  // Warp of the cells.
  const seedX  = node(T.rng, { Seed: 21 });
  const warpX  = node(T.fractal, { Frequency: 2, Octaves: 3, Gain: 0.5 });
  const seedY  = node(T.rng, { Seed: 22 });
  const warpY  = node(T.fractal, { Frequency: 2, Octaves: 3, Gain: 0.5 });
  const warp   = node(T.vec2, {}, 'Warp');
  const warpS  = node(T.scaleOffset, { Scale: 0.3 }, 'Warp amount');
  const warped = node(T.add, {}, 'Warped q');

  // Variations: width from the first warp noise, the others from one noise's slope.
  const seedV = node(T.rng, { Seed: 11 });
  const varN  = node(T.fractal, { Frequency: 1, Octaves: 1 }, 'Variation noise');
  const tW    = node(T.smoothstep, { 'Edge 0': -0.5, 'Edge 1': 0.5 });
  const width = node(T.mix, {}, 'Width');
  const split = node(T.split);
  const tS    = node(T.smoothstep, { 'Edge 0': -1, 'Edge 1': 1 });
  const steep = node(T.mix, {}, 'Steepness');
  const tD    = node(T.smoothstep, { 'Edge 0': -1, 'Edge 1': 1 });
  const depth = node(T.mix, {}, 'Depth');

  // Loop states: one rift level per step.
  const loop = (title: string) => node(T.loopBack, { Loop: 1, Steps: 3 }, title);
  const lbRift  = loop('Rift');
  const lbNear  = loop('Near');
  const lbScale = loop('Scale');
  const lbWidth = loop('Width');
  const lbDepth = loop('Depth');

  // One level: distance to the cell edges.
  const scaledQ = node(T.multiply, {}, 'q × scale');
  const voronoi = node(T.voronoi, { Frequency: 1 });
  const edge    = node(T.scaleOffset, { Scale: 0.5 }, 'Distance to edge');
  const dist    = node(T.divide, {}, 'd (cells)');

  // One level: trench.
  const t     = node(T.divide, {}, 't');
  const tc    = node(T.clamp, { Min: 0, Max: 1 });
  const tPow  = node(T.power, {}, 't^steepness');
  const h     = node(T.smoothstep, { 'Edge 0': 0, 'Edge 1': 1 });
  const hm1   = node(T.scaleOffset, { Scale: 1, Offset: -1 }, 'h - 1');
  const dNear = node(T.multiply, {}, 'depth × near');
  const level = node(T.multiply, {}, 'Trench');
  const riftN = node(T.min, {}, 'Rift');

  // One level: next level.
  const scaleN = node(T.multiply, {}, 'Scale × lacunarity');
  const widthN = node(T.divide, {}, 'Width ÷ lacunarity');
  const depthN = node(T.multiply, {}, 'Depth × gain');
  const u      = node(T.multiply, {}, 'd × next scale');
  const reach  = node(T.smoothstep, { 'Edge 0': 0, 'Edge 1': 1 });
  const far    = node(T.scaleOffset, { Scale: -1, Offset: 1 }, '1 - reach');
  const nearN  = node(T.multiply, {}, 'Near');

  // Output.
  const damped = node(T.multiply, {}, 'Plateau relief · base');
  const sum    = node(T.add, {}, 'Base + rift');
  const output = node(T.output);

  const layout = new GroupLayout(graph);
  layout.group('Parameters', COLORS.input,
    [[position, frequency, q], [lac, gain], [zero, one], [widthMin, widthMax], [steepMin, steepMax],
     [depthMin, depthMax], [relief]]);
  layout.nextColumn();
  layout.group('Base fractal noise', COLORS.start, [[base]]);
  layout.group('Warp of the cells', COLORS.start, [[seedX, warpX], [seedY, warpY], [warp, warpS, warped]]);
  layout.group('Width, steepness, depth: between min and max', COLORS.start,
    [[seedV, varN, tW, width], [split, tS, steep], [tD, depth]]);
  layout.nextColumn();
  layout.group('Level loop state (Loop 1, Steps = levels)', COLORS.loop,
    [[lbRift, lbNear], [lbScale, lbWidth], [lbDepth]]);
  layout.nextColumn();
  layout.group('Level: distance to the Voronoi cell edges', COLORS.octave, [[scaledQ, voronoi], [edge, dist]]);
  layout.group('Level: trench', COLORS.octave, [[t, tc, tPow, h], [hm1, dNear, level, riftN]]);
  layout.group('Level: next level (finer, narrower, shallower, near these rifts)', COLORS.octave,
    [[scaleN, widthN, depthN], [u, reach, far, nearN]]);
  layout.nextColumn();
  layout.group('Output', COLORS.output, [[damped, sum, output]]);

  position.connect(0, q, 0);
  frequency.connect(0, q, 1);
  position.connect(0, base, 0);

  q.connect(0, warpX, 0);
  seedX.connect(0, warpX, 1);
  q.connect(0, warpY, 0);
  seedY.connect(0, warpY, 1);
  warpX.connect(0, warp, 0);
  warpY.connect(0, warp, 1);
  warp.connect(0, warpS, 0);
  q.connect(0, warped, 0);
  warpS.connect(0, warped, 1);

  q.connect(0, varN, 0);
  seedV.connect(0, varN, 1);
  warpX.connect(0, tW, 0);
  widthMin.connect(0, width, 0);
  widthMax.connect(0, width, 1);
  tW.connect(0, width, 2);
  varN.connect(1, split, 0);
  split.connect(0, tS, 0);
  steepMin.connect(0, steep, 0);
  steepMax.connect(0, steep, 1);
  tS.connect(0, steep, 2);
  split.connect(1, tD, 0);
  depthMin.connect(0, depth, 0);
  depthMax.connect(0, depth, 1);
  tD.connect(0, depth, 2);

  zero.connect(0, lbRift, 1);
  one.connect(0, lbNear, 1);
  one.connect(0, lbScale, 1);
  width.connect(0, lbWidth, 1);
  depth.connect(0, lbDepth, 1);

  warped.connect(0, scaledQ, 0);
  lbScale.connect(0, scaledQ, 1);
  scaledQ.connect(0, voronoi, 0);
  voronoi.connect(2, edge, 0);
  edge.connect(0, dist, 0);
  lbScale.connect(0, dist, 1);

  dist.connect(0, t, 0);
  lbWidth.connect(0, t, 1);
  t.connect(0, tc, 0);
  tc.connect(0, tPow, 0);
  steep.connect(0, tPow, 1);
  tPow.connect(0, h, 0);
  h.connect(0, hm1, 0);
  lbDepth.connect(0, dNear, 0);
  lbNear.connect(0, dNear, 1);
  dNear.connect(0, level, 0);
  hm1.connect(0, level, 1);
  lbRift.connect(0, riftN, 0);
  level.connect(0, riftN, 1);
  riftN.connect(0, lbRift, 0);

  lbScale.connect(0, scaleN, 0);
  lac.connect(0, scaleN, 1);
  scaleN.connect(0, lbScale, 0);
  lbWidth.connect(0, widthN, 0);
  lac.connect(0, widthN, 1);
  widthN.connect(0, lbWidth, 0);
  lbDepth.connect(0, depthN, 0);
  gain.connect(0, depthN, 1);
  depthN.connect(0, lbDepth, 0);
  dist.connect(0, u, 0);
  scaleN.connect(0, u, 1);
  u.connect(0, reach, 0);
  reach.connect(0, far, 0);
  lbNear.connect(0, nearN, 0);
  far.connect(0, nearN, 1);
  nearN.connect(0, lbNear, 0);

  base.connect(0, damped, 0);
  relief.connect(0, damped, 1);
  damped.connect(0, sum, 0);
  riftN.connect(0, sum, 1);
  sum.connect(0, output, 0);
}

/**
 * The Traps noise of the terrain (noiseCollection3.glsl trapsNoise3) in blocks:
 *   base      f = fractal noise at the position displaced by the slope of the
 *             outline noise (jagged edges of the layers)
 *   layer     x = (f + tilt) / thickness + shift, r = fract(x);
 *             tilt and shift are slow noises
 *   profile   0.3 r + 0.7 smoothstep(0, 0.6, r): a riser then a tread
 *   output    f + strength · thickness · (profile - r)
 *   mask      share of the erosion to apply: 0.2 + 0.5 · 4 s (1 - s),
 *             s = clamp(r / 0.6, 0, 1): 0.2 on the treads, up to 0.7 on the risers
 * Unlike the shader, the strength is the same everywhere and the layers raise
 * the mean height a little.
 */
function buildTraps(graph: LGraph): void {
  const node = (type: string, widgets: Record<string, number> = {}, title?: string) =>
    addNode(graph, type, 0, 0, widgets, title);
  const T = NODE_TYPES;

  const position  = node(T.position);
  const seedO     = node(T.rng, { Seed: 32 });
  const outline   = node(T.fractal, { Frequency: 4, Octaves: 4, Gain: 0.25 }, 'Outline noise');
  const outlineS  = node(T.scaleOffset, { Scale: 0.01 }, 'Jaggedness');
  const displaced = node(T.add, {}, 'Displaced position');
  const base      = node(T.fractal, {}, 'Base');
  const seed      = node(T.rng, { Seed: 31 });
  const slow      = node(T.fractal, { Frequency: 0.5, Octaves: 1 }, 'Slow noise');
  const thickness = node(T.constant, { Value: 0.3 }, 'Layer height');

  const seedT  = node(T.rng, { Seed: 33 });
  const tiltN  = node(T.fractal, { Frequency: 0.5, Octaves: 1 }, 'Tilt noise');
  const tilt   = node(T.scaleOffset, { Scale: 3.5 }, 'Layer tilt');
  const tilted = node(T.add, {}, 'f + tilt');

  const layers = node(T.divide, {}, '÷ layer height');
  const shift  = node(T.scaleOffset, { Scale: 2 }, 'Shift');
  const x      = node(T.add, {}, 'x');
  const r      = node(T.fract, {}, 'r');

  const riser   = node(T.smoothstep, { 'Edge 0': 0, 'Edge 1': 0.6 }, 'Riser');
  const tread   = node(T.mix, { T: 0.3 }, 'Tread share');
  const change  = node(T.subtract, {}, 'Profile - r');

  const height   = node(T.multiply, {}, '× layer height');
  const strength = node(T.scaleOffset, { Scale: 1 }, 'Strength');
  const sum      = node(T.add, {}, 'Base + layers');
  const output   = node(T.output);

  const maskT = node(T.scaleOffset, { Scale: 1 / 0.6 }, 'r ÷ riser width');
  const maskS = node(T.clamp, { Min: 0, Max: 1 }, 's');
  const maskI = node(T.scaleOffset, { Scale: -1, Offset: 1 }, '1 - s');
  const maskB = node(T.multiply, {}, 's (1 - s)');
  const mask  = node(T.scaleOffset, { Scale: 2, Offset: 0.2 }, 'Erosion mask');

  const layout = new GroupLayout(graph);
  layout.group('Base fractal noise, at a displaced position', COLORS.input,
    [[seedO, outline, outlineS], [position, displaced, base]]);
  layout.group('Layer height, slow noise', COLORS.input, [[thickness], [seed, slow]]);
  layout.nextColumn();
  layout.group('Tilt of the layers', COLORS.start, [[seedT, tiltN], [tilt, tilted]]);
  layout.group('Position in the layer', COLORS.start, [[layers, shift], [x, r]]);
  layout.nextColumn();
  layout.group('Profile of a layer: riser, then tread', COLORS.octave, [[riser, tread], [change]]);
  layout.group('Erosion mask: low on the treads, high on the risers', COLORS.octave,
    [[maskT, maskS, maskI], [maskB, mask]]);
  layout.nextColumn();
  layout.group('Output', COLORS.output, [[height, strength], [sum, output]]);

  seedO.connect(0, outline, 1);
  outline.connect(1, outlineS, 0);
  position.connect(0, displaced, 0);
  outlineS.connect(0, displaced, 1);
  displaced.connect(0, base, 0);

  seed.connect(0, slow, 1);
  seedT.connect(0, tiltN, 1);
  tiltN.connect(0, tilt, 0);
  base.connect(0, tilted, 0);
  tilt.connect(0, tilted, 1);
  tilted.connect(0, layers, 0);
  thickness.connect(0, layers, 1);
  slow.connect(0, shift, 0);
  layers.connect(0, x, 0);
  shift.connect(0, x, 1);
  x.connect(0, r, 0);

  r.connect(0, riser, 0);
  riser.connect(0, tread, 0);
  r.connect(0, tread, 1);
  tread.connect(0, change, 0);
  r.connect(0, change, 1);

  r.connect(0, maskT, 0);
  maskT.connect(0, maskS, 0);
  maskS.connect(0, maskI, 0);
  maskS.connect(0, maskB, 0);
  maskI.connect(0, maskB, 1);
  maskB.connect(0, mask, 0);

  change.connect(0, height, 0);
  thickness.connect(0, height, 1);
  height.connect(0, strength, 0);
  base.connect(0, sum, 0);
  strength.connect(0, sum, 1);
  sum.connect(0, output, 0);
}

const BUILDERS: Record<ExampleGraph, (graph: LGraph) => void> = {
  basic:      buildBasic,
  domainWarp: buildDomainWarp,
  erosion:    buildErosion,
  curl:       buildCurl,
  stone:      buildStone,
  gabor:      buildGabor,
  worley:     buildWorley,
  rift:       buildRift,
  traps:      buildTraps,
};

/** Replaces the content of `graph` with an example. */
export function loadExampleGraph(graph: LGraph, example: ExampleGraph): void {
  graph.clear();
  BUILDERS[example](graph);
}
