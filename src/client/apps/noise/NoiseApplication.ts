import { TabApplication } from '../../tabs/TabManager';
import { NoiseGraphView } from './graph/NoiseGraphView';
import type { ExampleGraph } from './graph/ExampleGraphs';

/**
 * Noise tab: the noise graph editor.  A bar in the top-left corner loads the
 * example graphs.
 */
export class NoiseApplication implements TabApplication {
  private container: HTMLDivElement | null = null;
  private graphView: NoiseGraphView | null = null;

  public activate(): void {
    if (!this.container) {
      this.initialize();
    }
    this.container!.style.display = '';
    this.graphView!.show();
  }

  public deactivate(): void {
    if (this.container) {
      this.container.style.display = 'none';
    }
    this.graphView?.hide();
  }

  public update(): void {
    this.graphView?.update();
  }

  public dispose(): void {
    this.graphView?.dispose();
    this.container?.remove();
    this.container = null;
    this.graphView = null;
  }

  private initialize(): void {
    const container = document.createElement('div');
    container.style.cssText = 'position: absolute; inset: 0; background: #12121f;';
    document.getElementById('content-area')?.appendChild(container);

    this.graphView = new NoiseGraphView(container);

    const bar = document.createElement('div');
    bar.style.cssText = `
      position: absolute; top: 8px; left: 8px; z-index: 10;
      display: flex; gap: 4px; align-items: center;
      font: 12px sans-serif; color: #bbb;
    `;
    bar.append(
      'Load example:',
      this.createButton('basic', 'Basic'),
      this.createButton('domainWarp', 'Domain warp'),
      this.createButton('erosion', 'Erosion'),
      this.createButton('curl', 'Curl'),
      this.createButton('stone', 'Stone'),
      this.createButton('gabor', 'Gabor'),
      this.createButton('worley', 'Worley'),
      this.createButton('rift', 'Rift'),
      this.createButton('traps', 'Traps'),
    );
    container.appendChild(bar);

    this.container = container;
  }

  private createButton(example: ExampleGraph, label: string): HTMLButtonElement {
    const button = document.createElement('button');
    button.textContent = label;
    button.style.cssText = `
      padding: 4px 10px;
      border: 1px solid #555;
      border-radius: 4px;
      background: #2a2a44;
      color: #ddd;
      font: 12px sans-serif;
      cursor: pointer;
    `;
    button.addEventListener('click', () => this.graphView?.loadExample(example));
    return button;
  }
}
