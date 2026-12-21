/**
 * Turns the noise graph into a fragment shader that displays the value of one
 * node: the first output of the node, or the input of an Output node.
 *
 * Each node output used becomes one GLSL local; node parameters become float
 * uniforms, so editing a parameter does not change the source.  Values carry
 * their gradient; the output color is `viewColor()` of noiseGraphPrelude.glsl.
 *
 * Loops: the Loop-back nodes with the same Loop number L1..Ln form one loop.
 * Reading the `prev` output of one of them emits, for the whole loop,
 *     s1 = init1; ... sn = initn;
 *     for (Steps - 1 times) {
 *       <loop nodes, with prev_k = s_k>;
 *       next1 = value1; ... nextn = valuen;  s1 = next1; ... sn = nextn;
 *     }
 * and each `prev_k` is then s_k.  The nodes that read `prev` are compiled
 * after the for block with prev_k = s_k, which is the last step: a node on
 * the loop shows its value at the last step.  The type of s_k is the type of
 * `init_k`, or of `value_k` when init_k is not connected (s_k then starts at
 * 0, with a zero gradient).
 */

import type { LGraph, LGraphNode } from '@comfyorg/litegraph';
import {
  GlslType, GlslValue, LoopBackNode, NodeCompileContext, NoiseNode, OutputNode, convert, glslType,
} from './NoiseNodes';
import prelude from './noiseGraphPrelude.glsl';

export interface GraphUniform {
  name: string;
  get: () => number;
}

export interface CompiledGraph {
  /** Fragment shader source, or null when `error` is set. */
  source: string | null;
  /** Type of the value shown. */
  type: GlslType | null;
  uniforms: GraphUniform[];
  error: string | null;
}

class CompileError extends Error {}

/** A block of code: the function body, or the body of a for loop. */
interface Scope {
  lines: string[];
  values: Map<string, GlslValue>;
  /** Nodes being compiled in this scope (cycle detection). */
  inProgress: Set<NoiseNode>;
}

class GraphCompiler implements NodeCompileContext {
  readonly uniforms: GraphUniform[] = [];
  private readonly scopes: Scope[] = [newScope()];
  /** Loop-back nodes whose loop is being compiled. */
  private readonly activeLoops = new Set<LoopBackNode>();
  private loopCount = 0;

  constructor(private readonly graph: LGraph) {}

  /** Lines of the function body. */
  get lines(): string[] {
    return this.scopes[0].lines;
  }

  value(node: NoiseNode, slot: number): GlslValue {
    const key = `${node.id}:${slot}`;
    const known = this.lookup(key);
    if (known) return known;
    if (node instanceof LoopBackNode) {
      if (this.activeLoops.has(node)) throw new CompileError('A Loop-back init depends on its own loop.');
      this.loop(node.loopMembers());
      return this.top.values.get(key)!;
    }
    const inProgress = this.top.inProgress;
    if (inProgress.has(node)) throw new CompileError('Loop without Loop-back block.');

    inProgress.add(node);
    const outputs = node.compile(this);
    inProgress.delete(node);

    outputs.forEach((out, i) => {
      const name = `v${node.id}_${i}`;
      this.emit(`${glslType(out.type)} ${name} = ${out.expr};`);
      this.top.values.set(`${node.id}:${i}`, { expr: name, type: out.type });
    });
    const value = this.top.values.get(key);
    if (!value) throw new CompileError(`${node.title} has no output ${slot}.`);
    return value;
  }

  input(node: NoiseNode, slot: number): GlslValue | null {
    const link = node.getInputLink(slot);
    if (!link) return null;
    const source = this.graph.getNodeById(link.origin_id);
    if (!(source instanceof NoiseNode)) return null;
    return this.value(source, link.origin_slot);
  }

  uniform(node: NoiseNode, key: string, get: () => number): string {
    const name = `u${node.id}_${key}`;
    if (!this.uniforms.some((u) => u.name === name)) this.uniforms.push({ name, get });
    return name;
  }

  local(node: NoiseNode, key: string, type: string, expr: string): string {
    const name = `t${node.id}_${key}`;
    this.emit(`${type} ${name} = ${expr};`);
    return name;
  }

  private get top(): Scope {
    return this.scopes[this.scopes.length - 1];
  }

  private emit(line: string): void {
    this.top.lines.push(line);
  }

  private lookup(key: string): GlslValue | undefined {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const value = this.scopes[i].values.get(key);
      if (value) return value;
    }
    return undefined;
  }

  /** Emits the loop of the Loop-back nodes `members`; sets their `prev` values in the current scope. */
  private loop(members: LoopBackNode[]): void {
    for (const member of members) this.activeLoops.add(member);
    const n = this.loopCount++;
    const steps = this.uniform(members[0], 'steps', () => Math.round(members[0].widgetValue('Steps')));
    const inits = members.map((member) => this.input(member, 1));

    let states: GlslValue[] = members.map((member, i) => ({
      expr: `s${member.id}_${n}`, type: inits[i]?.type ?? 'float',
    }));
    let body = this.loopBody(members, states);
    for (let pass = 0; pass < 3; pass++) {
      const retyped = states.map((state, i) => {
        const next = body.nexts[i];
        return inits[i] || !next || next.type === state.type ? state : { expr: state.expr, type: next.type };
      });
      if (retyped.every((state, i) => state.type === states[i].type)) break;
      states = retyped;
      body = this.loopBody(members, states);
    }

    states.forEach((state, i) => {
      const init = inits[i];
      const value = init ? convert(init, state.type).expr : `${glslType(state.type)}(0.0)`;
      this.emit(`${glslType(state.type)} ${state.expr} = ${value};`);
    });
    this.emit(`for (int i${n} = 0; i${n} < int(${steps}) - 1; i${n}++) {`);
    for (const line of body.lines) this.emit(`  ${line}`);
    states.forEach((state, i) => {
      const next = body.nexts[i];
      if (next) this.emit(`  ${glslType(state.type)} n${state.expr} = ${convert(next, state.type).expr};`);
    });
    states.forEach((state, i) => {
      if (body.nexts[i]) this.emit(`  ${state.expr} = n${state.expr};`);
    });
    this.emit('}');

    members.forEach((member, i) => this.top.values.set(`${member.id}:0`, states[i]));
    for (const member of members) this.activeLoops.delete(member);
  }

  /** Compiles the `value` inputs of `members` with `prev` = `states`, in a scope of its own. */
  private loopBody(members: LoopBackNode[], states: GlslValue[]): { lines: string[]; nexts: (GlslValue | null)[] } {
    const scope = newScope();
    members.forEach((member, i) => scope.values.set(`${member.id}:0`, states[i]));
    this.scopes.push(scope);
    const nexts = members.map((member) => this.input(member, 0));
    this.scopes.pop();
    return { lines: scope.lines, nexts };
  }
}

function newScope(): Scope {
  return { lines: [], values: new Map(), inProgress: new Set() };
}

/** Compiles the shader showing `target`. */
export function compileNoiseGraph(graph: LGraph, target: LGraphNode): CompiledGraph {
  if (!(target instanceof NoiseNode)) {
    return { source: null, type: null, uniforms: [], error: 'Not a noise node.' };
  }
  const compiler = new GraphCompiler(graph);
  try {
    const value = target instanceof OutputNode
      ? compiler.input(target, 0)
      : compiler.value(target, 0);
    if (!value) return { source: null, type: null, uniforms: [], error: 'Nothing connected.' };
    if (value.type === 'seed') return { source: null, type: null, uniforms: [], error: 'A seed has no image.' };

    const source = [
      prelude,
      ...compiler.uniforms.map((u) => `uniform float ${u.name};`),
      'void main() {',
      ...compiler.lines.map((line) => `  ${line}`),
      `  fragColor = viewColor(${value.expr});`,
      '}',
    ].join('\n');
    return { source, type: value.type, uniforms: compiler.uniforms, error: null };
  } catch (e) {
    if (e instanceof CompileError) return { source: null, type: null, uniforms: [], error: e.message };
    throw e;
  }
}
