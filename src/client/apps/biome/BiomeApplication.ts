import { TabApplication } from '../../tabs/TabManager';
import { GeologicalIntensity, GeologicalType } from '../world/tectonics/data/Plate';
import { getGeologicalColor } from '../world/visualization/GeologyColors';
import { GEOLOGY_ROWS, GeologyRow, OCEAN_ROWS, OROGEN_ROWS } from '../../shared/biome/BiomeMatrix';
import { CLIMATE_GROUPS, ClimateGroup, ClimateType } from '../../shared/biome/Climate';
import { BIOME_NOISE_OPTIONS, terrainParams } from '../../shared/terrain/TerrainParams';
import { BIOME_OCEAN } from '@core/terrain/BiomeBoundaries';
import { GEOLOGY_BIOMES, OROGEN_BIOMES } from '../world/lod/TileBiomeBoundaries';

const OROGEN_MARK = '*';
const PANEL_WIDTH = 320;

/** A displayed matrix row: a geology type, or an orogen intensity. */
interface MatrixRow {
  label: string;
  geology: string;
  color: [number, number, number];
  orogen: boolean;
  /** Terrain biome ids of the row (Orogen: every intensity; Oceanic crust: none). */
  biomes: number[];
  /** Rows of different blocks are separated by a spacer. */
  block: number;
}

/** A displayed climate column: a 2nd-order type of a group. */
interface MatrixColumn {
  group: ClimateGroup;
  type: ClimateType;
}

/** A selected cell (row and column), row header (column = null) or column header (row = null). */
interface Selection {
  row: number | null;
  column: MatrixColumn | null;
}

function rgbCss([r, g, b]: [number, number, number]): string {
  return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
}

function geologyBiomes(type: GeologicalType): number[] {
  if (type === GeologicalType.OROGEN) return [...new Set(Object.values(OROGEN_BIOMES))];
  const biome = GEOLOGY_BIOMES[type];
  return biome === BIOME_OCEAN ? [] : [biome];
}

function geologyRow(row: GeologyRow, block: number): MatrixRow {
  const orogen = row.type === GeologicalType.OROGEN;
  return {
    label: orogen ? `${row.label} ${OROGEN_MARK}` : row.label,
    geology: row.label,
    color: getGeologicalColor(row.type, GeologicalIntensity.MODERATE),
    orogen,
    biomes: geologyBiomes(row.type),
    block,
  };
}

function buildRows(): MatrixRow[] {
  const rows = GEOLOGY_ROWS.map((row) => geologyRow(row, 0));
  for (const row of OCEAN_ROWS) {
    rows.push(geologyRow(row, 1));
  }
  for (const row of OROGEN_ROWS) {
    rows.push({
      label: `${OROGEN_MARK} Orogen (${row.label})`,
      geology: `Orogen (${row.label})`,
      color: getGeologicalColor(GeologicalType.OROGEN, row.intensity),
      orogen: true,
      biomes: [OROGEN_BIOMES[row.intensity]],
      block: 2,
    });
  }
  return rows;
}

/**
 * Biome tab: displays the geology × climate biome matrix.
 * Clicking a cell shows the biome in the side panel, with its geology and
 * climate parameters; clicking a row or column header shows only the
 * geology or climate parameters.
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

  private select(row: number | null, column: MatrixColumn | null): void {
    this.selection = { row, column };
    this.render();
  }

  private isSelected(row: number | null, column: MatrixColumn | null): boolean {
    const s = this.selection;
    return s !== null && s.row === row && s.column?.type === column?.type;
  }

  private selectedStyle(selected: boolean): string {
    return selected ? 'outline: 2px solid #4a9eff; outline-offset: -2px;' : '';
  }

  // ── Matrix ──────────────────────────────────────────────────────────────────

  private renderMatrix(): void {
    if (!this.matrixArea) return;
    const columns = this.columns;

    const table = document.createElement('table');
    table.style.cssText = 'border-collapse: separate; border-spacing: 4px;';

    table.appendChild(this.createGroupHeaderRow());
    table.appendChild(this.createColumnHeaderRow(columns));

    for (let i = 0; i < this.rows.length; i++) {
      if (i > 0 && this.rows[i].block !== this.rows[i - 1].block) {
        table.appendChild(this.createSpacerRow(columns.length + 1));
      }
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
        cursor: pointer;
        ${this.selectedStyle(this.isSelected(null, column))}
      `;
      th.addEventListener('click', () => this.select(null, column));
      tr.appendChild(th);
    }
    return tr;
  }

  private createRow(rowIndex: number, columns: MatrixColumn[]): HTMLTableRowElement {
    const row = this.rows[rowIndex];
    const tr = document.createElement('tr');
    const header = this.createLabelCell(row.label, rgbCss(row.color));
    header.style.cursor = 'pointer';
    header.style.cssText += this.selectedStyle(this.isSelected(rowIndex, null));
    header.addEventListener('click', () => this.select(rowIndex, null));
    tr.appendChild(header);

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
      this.panel.replaceChildren(this.createText('Click a biome, a geology or a climate in the matrix.', '#888'));
      return;
    }

    const row = s.row !== null ? this.rows[s.row] : null;
    const column = s.column;
    const climate = column
      ? `${column.group.label} (${column.group.code}) › ${column.type.label} (${column.type.code})`
      : '';

    if (row && column) {
      this.panel.replaceChildren(
        this.createTitle(`${row.geology} × ${column.type.code}`),
        this.createField('Geology', row.geology),
        this.createField('Climate', climate),
        ...this.createSection('Biome parameters'),
        ...this.createGeologySection(`Geology parameters (${row.geology})`, row),
        ...this.createSection(`Climate parameters (${column.type.code})`),
      );
    } else if (row) {
      this.panel.replaceChildren(
        this.createTitle(row.geology),
        ...this.createGeologySection('Geology parameters', row),
      );
    } else if (column) {
      this.panel.replaceChildren(
        this.createTitle(`${column.type.code} ${column.type.label}`),
        this.createField('Climate', climate),
        ...this.createSection('Climate parameters'),
      );
    }
  }

  private createTitle(text: string): HTMLHeadingElement {
    const title = document.createElement('h3');
    title.textContent = text;
    title.style.cssText = 'margin: 0 0 16px 0; color: #fff;';
    return title;
  }

  private createSection(text: string): HTMLElement[] {
    const title = document.createElement('h4');
    title.textContent = text;
    title.style.cssText = 'margin: 24px 0 8px 0; color: #fff;';
    return [title, this.createText('None yet.', '#888')];
  }

  private createGeologySection(text: string, row: MatrixRow): HTMLElement[] {
    if (row.biomes.length === 0) return this.createSection(text);
    const title = document.createElement('h4');
    title.textContent = text;
    title.style.cssText = 'margin: 24px 0 8px 0; color: #fff;';
    return [title, this.createNoiseField(row.biomes)];
  }

  /** Noise type of the biomes (terrain Noise type "Biome"). */
  private createNoiseField(biomes: number[]): HTMLDivElement {
    const select = document.createElement('select');
    select.style.cssText = 'background: #2a2a44; color: #ddd; border: 1px solid #444; border-radius: 4px;';
    for (const [name, type] of Object.entries(BIOME_NOISE_OPTIONS)) {
      const option = document.createElement('option');
      option.value = String(type);
      option.textContent = name;
      select.appendChild(option);
    }
    select.value = String(terrainParams.biomeNoiseType[biomes[0]]);
    select.addEventListener('change', () => {
      for (const biome of biomes) terrainParams.biomeNoiseType[biome] = Number(select.value);
      terrainParams.notify('elevation');
    });

    const div = document.createElement('div');
    const label = this.createText('Noise: ', '#888');
    label.style.display = 'inline';
    div.appendChild(label);
    div.appendChild(select);
    return div;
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
