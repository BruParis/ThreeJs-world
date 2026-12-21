import { TabApplication } from '../../tabs/TabManager';
import { GeologicalIntensity, GeologicalType } from '../world/tectonics/data/Plate';
import { getGeologicalColor } from '../world/visualization/GeologyColors';
import { GEOLOGY_ROWS, OROGEN_ROWS } from '../../shared/biome/BiomeMatrix';
import { CLIMATE_GROUPS, ClimateGroup, ClimateType } from '../../shared/biome/Climate';

const OROGEN_MARK = '*';
const PANEL_WIDTH = 320;

/** A displayed matrix row: a geology type, or an orogen intensity. */
interface MatrixRow {
  label: string;
  geology: string;
  color: [number, number, number];
  orogen: boolean;
}

/** A displayed climate column: a 2nd-order type of a group. */
interface MatrixColumn {
  group: ClimateGroup;
  type: ClimateType;
}

interface Selection {
  row: number;
  column: MatrixColumn;
}

function rgbCss([r, g, b]: [number, number, number]): string {
  return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
}

function buildRows(): MatrixRow[] {
  const rows: MatrixRow[] = GEOLOGY_ROWS.map((row) => {
    const orogen = row.type === GeologicalType.OROGEN;
    return {
      label: orogen ? `${row.label} ${OROGEN_MARK}` : row.label,
      geology: row.label,
      color: getGeologicalColor(row.type, GeologicalIntensity.MODERATE),
      orogen,
    };
  });
  for (const row of OROGEN_ROWS) {
    rows.push({
      label: `${OROGEN_MARK} Orogen (${row.label})`,
      geology: `Orogen (${row.label})`,
      color: getGeologicalColor(GeologicalType.OROGEN, row.intensity),
      orogen: true,
    });
  }
  return rows;
}

/**
 * Biome tab: displays the geology × climate biome matrix.
 * Clicking a cell shows the biome in the side panel.
 */
export class BiomeApplication implements TabApplication {
  private container: HTMLDivElement | null = null;
  private matrixArea: HTMLDivElement | null = null;
  private panel: HTMLDivElement | null = null;

  private readonly rows = buildRows();
  private readonly columns: MatrixColumn[] = CLIMATE_GROUPS.flatMap(
    (group) => group.types.map((type) => ({ group, type })),
  );
  private selection: Selection | null = null;

  public activate(): void {
    if (!this.container) {
      this.container = this.createContainer();
      this.render();
    }
    this.container.style.display = 'flex';
  }

  public deactivate(): void {
    if (this.container) {
      this.container.style.display = 'none';
    }
  }

  public update(): void {}

  public dispose(): void {
    this.container?.remove();
    this.container = null;
    this.matrixArea = null;
    this.panel = null;
  }

  private createContainer(): HTMLDivElement {
    const container = document.createElement('div');
    container.style.cssText = `
      position: absolute;
      inset: 0;
      display: flex;
      background: #12121f;
      color: #ddd;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      font-size: 13px;
    `;

    const matrixArea = document.createElement('div');
    matrixArea.style.cssText = 'flex: 1; overflow: auto; padding: 24px;';

    const panel = document.createElement('div');
    panel.style.cssText = `
      width: ${PANEL_WIDTH}px;
      flex-shrink: 0;
      overflow: auto;
      padding: 24px;
      box-sizing: border-box;
      background: #1a1a2e;
      border-left: 1px solid #333;
    `;

    container.appendChild(matrixArea);
    container.appendChild(panel);
    document.getElementById('content-area')?.appendChild(container);

    this.matrixArea = matrixArea;
    this.panel = panel;
    return container;
  }

  private render(): void {
    this.renderMatrix();
    this.renderPanel();
  }

  private select(row: number, column: MatrixColumn): void {
    this.selection = { row, column };
    this.render();
  }

  private isSelected(row: number, column: MatrixColumn): boolean {
    const s = this.selection;
    return s !== null && s.row === row && s.column.type === column.type;
  }

  // ── Matrix ──────────────────────────────────────────────────────────────────

  private renderMatrix(): void {
    if (!this.matrixArea) return;
    const columns = this.columns;

    const table = document.createElement('table');
    table.style.cssText = 'border-collapse: separate; border-spacing: 4px;';

    table.appendChild(this.createGroupHeaderRow());
    table.appendChild(this.createColumnHeaderRow(columns));

    GEOLOGY_ROWS.forEach((_, i) => table.appendChild(this.createRow(i, columns)));
    table.appendChild(this.createSpacerRow(columns.length + 1));
    for (let i = GEOLOGY_ROWS.length; i < this.rows.length; i++) {
      table.appendChild(this.createRow(i, columns));
    }

    this.matrixArea.replaceChildren(table);
  }

  private createGroupHeaderRow(): HTMLTableRowElement {
    const tr = document.createElement('tr');
    const corner = this.createLabelCell('Geology \\ Climate', '#bbb');
    corner.rowSpan = 2;
    tr.appendChild(corner);

    for (const group of CLIMATE_GROUPS) {
      const th = document.createElement('th');
      th.textContent = `${group.code} ${group.label}`;
      th.colSpan = group.types.length;
      th.style.cssText = `
        padding: 8px 12px;
        white-space: nowrap;
        background: ${rgbCss(group.color)};
        color: #111;
        border-radius: 4px;
      `;
      tr.appendChild(th);
    }
    return tr;
  }

  private createColumnHeaderRow(columns: MatrixColumn[]): HTMLTableRowElement {
    const tr = document.createElement('tr');
    for (const column of columns) {
      const th = document.createElement('th');
      th.textContent = column.type.code;
      th.title = column.type.label;
      th.style.cssText = `
        padding: 4px 8px;
        min-width: 56px;
        background: #2a2a44;
        color: #ddd;
        border-radius: 4px;
      `;
      tr.appendChild(th);
    }
    return tr;
  }

  private createRow(rowIndex: number, columns: MatrixColumn[]): HTMLTableRowElement {
    const row = this.rows[rowIndex];
    const tr = document.createElement('tr');
    tr.appendChild(this.createLabelCell(row.label, rgbCss(row.color)));

    for (const column of columns) {
      const selected = this.isSelected(rowIndex, column);
      const td = document.createElement('td');
      td.title = `${row.geology} × ${column.type.code}`;
      td.style.cssText = `
        height: 36px;
        background: ${selected ? '#3a3a66' : '#1e1e33'};
        border: ${selected ? '2px solid #4a9eff' : `1px ${row.orogen ? 'dashed' : 'solid'} #333`};
        border-radius: 4px;
        cursor: pointer;
      `;
      td.addEventListener('click', () => this.select(rowIndex, column));
      tr.appendChild(td);
    }
    return tr;
  }

  private createLabelCell(label: string, background: string): HTMLTableCellElement {
    const th = document.createElement('th');
    th.textContent = label;
    th.style.cssText = `
      padding: 8px 12px;
      text-align: left;
      white-space: nowrap;
      background: ${background};
      color: #111;
      border-radius: 4px;
    `;
    return th;
  }

  private createSpacerRow(colSpan: number): HTMLTableRowElement {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = colSpan;
    td.style.height = '16px';
    tr.appendChild(td);
    return tr;
  }

  // ── Panel ───────────────────────────────────────────────────────────────────

  private renderPanel(): void {
    if (!this.panel) return;
    const s = this.selection;
    if (!s) {
      this.panel.replaceChildren(this.createText('Click a biome in the matrix.', '#888'));
      return;
    }

    const row = this.rows[s.row];
    const { group, type } = s.column;
    const climate = `${group.label} (${group.code}) › ${type.label} (${type.code})`;

    const title = document.createElement('h3');
    title.textContent = `${row.geology} × ${type.code}`;
    title.style.cssText = 'margin: 0 0 16px 0; color: #fff;';

    const parametersTitle = document.createElement('h4');
    parametersTitle.textContent = 'Parameters';
    parametersTitle.style.cssText = 'margin: 24px 0 8px 0; color: #fff;';

    this.panel.replaceChildren(
      title,
      this.createField('Geology', row.geology),
      this.createField('Climate', climate),
      parametersTitle,
      this.createText('None yet.', '#888'),
    );
  }

  private createField(name: string, value: string): HTMLDivElement {
    const div = document.createElement('div');
    div.style.cssText = 'margin-bottom: 8px;';
    const label = this.createText(`${name}: `, '#888');
    label.style.display = 'inline';
    div.appendChild(label);
    div.appendChild(document.createTextNode(value));
    return div;
  }

  private createText(text: string, color: string): HTMLDivElement {
    const div = document.createElement('div');
    div.textContent = text;
    div.style.color = color;
    return div;
  }
}
