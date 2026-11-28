/**
 * The small "◆" placed after the label of a paintable parameter in the panel.
 * Clicking it enables paint mode and pulls that parameter's layer out onto the
 * workbench.  Its colour tells the state of the layer:
 *   grey    — nothing painted: the slider applies everywhere
 *   orange  — painted: the slider applies where nothing is painted
 *   yellow  — the layer is on the workbench
 */

import type { PaintController } from '../paint/PaintController';
import type { PaintLayerId } from '../paint/PaintLayers';

const GREY   = '#80808f';
const ORANGE = '#f0a030';
const YELLOW = '#ffd933';

export function attachPaintIcon(element: HTMLElement, id: PaintLayerId, paint: PaintController): void {
  const host = element.querySelector('.tp-lblv_l') ?? element;
  const icon = document.createElement('span');
  icon.textContent = '◆';
  Object.assign(icon.style, {
    marginLeft: '5px', fontSize: '10px', cursor: 'pointer', userSelect: 'none',
  } as Partial<CSSStyleDeclaration>);
  icon.addEventListener('click', (e) => {
    e.stopPropagation();
    paint.focus(id);
  });
  host.append(icon);

  const refresh = () => {
    const onBench = paint.enabled && paint.selected === id;
    const painted = paint.maps.isPainted(id);
    icon.style.color = onBench ? YELLOW : painted ? ORANGE : GREY;
    icon.title = painted
      ? 'Painted — the slider applies where nothing is painted. Click to edit the painted map.'
      : 'Paintable — click to paint this parameter on the patch.';
  };
  paint.onState(refresh);
  refresh();
}
