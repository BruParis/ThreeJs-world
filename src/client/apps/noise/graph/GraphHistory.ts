/**
 * Undo / redo of a LiteGraph graph, by snapshots: `record()` stores the
 * serialized graph (without the canvas pan and zoom and the node drawing
 * order) when it differs from the current snapshot; `undo()` and
 * `redo()` rebuild the graph from the previous / next one.  Recording after
 * an undo drops the snapshots after the current one.
 */

import type { LGraph } from '@comfyorg/litegraph';

const MAX_STATES = 100;

export class GraphHistory {
  private readonly states: string[] = [];
  private index = -1;

  /** `onRestore` is called after the graph was rebuilt from a snapshot. */
  constructor(private readonly graph: LGraph, private readonly onRestore: () => void) {}

  /** Stores the graph when it differs from the current snapshot. */
  record(): void {
    const state = this.snapshot();
    if (state === this.states[this.index]) return;
    this.states.length = this.index + 1;
    this.states.push(state);
    if (this.states.length > MAX_STATES) this.states.shift();
    this.index = this.states.length - 1;
  }

  undo(): void {
    this.record();
    if (this.index <= 0) return;
    this.index--;
    this.restore();
  }

  redo(): void {
    if (this.index >= this.states.length - 1) return;
    this.index++;
    this.restore();
  }

  /** Serialized graph, without the canvas view (pan and zoom) and the node drawing order. */
  private snapshot(): string {
    const data = this.graph.serialize();
    delete data.extra?.ds;
    data.nodes?.sort((a, b) => Number(a.id) - Number(b.id));
    return JSON.stringify(data);
  }

  private restore(): void {
    this.graph.configure(JSON.parse(this.states[this.index]));
    this.onRestore();
  }
}
