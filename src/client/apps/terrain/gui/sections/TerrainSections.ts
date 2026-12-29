/**
 * Terrain panel sections: the terrain recipe shared with the World tab —
 * real-world scale and location, elevation noise, erosion.
 *
 * Elevation and erosion parameters are split in two folders:
 *   Pattern    — define the noise itself (frequencies, octaves, lacunarities):
 *                one value for the whole patch.
 *   Paintable  — act on the noise values (amplitudes, gains, strengths…): the
 *                slider sets the value everywhere, and the ◆ opens a map where
 *                the value can be painted per location (see apps/terrain/paint).
 */

import { FolderApi } from 'tweakpane';
import { BIOME_STANDARD } from '@core/terrain/BiomeBoundaries';
import {
  NOISE_TYPE_GAUSSIAN,
  NOISE_TYPE_OPTIONS,
  NOISE_TYPE_RIFT,
  NOISE_TYPE_TRAPS,
  type FractalNoiseParams,
} from '../../../../shared/terrain/TerrainParams';
import {
  WORLD_RADIUS_KM,
  lodLevelForSizeKm,
  kmToArcDegrees,
} from '../../../../shared/world/World';
import type { GUIContext } from '../GUIContext';
import { attachPaintIcon } from '../PaintIcon';
import type { PaintLayerId } from '../../paint/PaintLayers';

// ── Scale & location ──────────────────────────────────────────────────────────
//
// Real-world size of what is on screen.  The flat patch is the terrain the
// planet has around the anchor point, so these numbers are exactly what the
// World tab shows for the same region.

export function addScaleSection(folder: FolderApi, ctx: GUIContext): void {
  const { P, terrain, upd } = ctx;

  const scaleParams = {
    amplitudeKm:  P.elevationAmplitudeKm,
    exaggeration: P.elevationDisplayScale,
    bandLimit:    P.bandLimit,
    sizeKm:       P.patchSizeKm,
    lat:          P.anchorLatDeg,
    lon:          P.anchorLonDeg,
  };

  folder.addBinding(scaleParams, 'amplitudeKm', { label: 'Relief (km)', min: 0.5, max: 30, step: 0.5 })
    .on('change', ({ value }) => { P.elevationAmplitudeKm = value; ctx.refreshScale(); upd.display(); upd.elevation(); });
  folder.addBinding(scaleParams, 'exaggeration', { label: 'Exaggeration', min: 1, max: 30, step: 0.5 })
    .on('change', ({ value }) => { P.elevationDisplayScale = value; ctx.refreshScale(); upd.display(); });
  folder.addBinding(scaleParams, 'sizeKm', { label: 'Patch (km)', min: 50, max: 800, step: 10 })
    .on('change', ({ value }) => { P.patchSize = value / P.kmPerUnit; ctx.refreshScale(); upd.elevation(); upd.bump(); });
  folder.addBinding(scaleParams, 'bandLimit', { label: 'Band-limit' })
    .on('change', ({ value }) => { P.bandLimit = value; upd.elevation(); upd.bump(); P.notify('detail'); });

  const anchorFolder = folder.addFolder({ title: 'Location on the planet', expanded: true });
  anchorFolder.addBinding(scaleParams, 'lat', { label: 'Latitude',  min: -90,  max: 90,  step: 0.1 })
    .on('change', ({ value }) => { P.anchorLatDeg = value; upd.elevation(); upd.bump(); });
  anchorFolder.addBinding(scaleParams, 'lon', { label: 'Longitude', min: -180, max: 180, step: 0.1 })
    .on('change', ({ value }) => { P.anchorLonDeg = value; upd.elevation(); upd.bump(); });

  const scaleInfo = {
    patchKm:     0,
    texelM:      0,
    peakRealKm:  0,
    peakShownKm: 0,
    featureKm:   0,
    arcDeg:      0,
    lodLevel:    0,
    planetShare: '',
  };
  const infoFolder = folder.addFolder({ title: 'Patch info', expanded: false });
  const fmt = (digits: number) => ({ readonly: true as const, format: (v: number) => v.toFixed(digits) });
  infoFolder.addBinding(scaleInfo, 'patchKm',     { label: 'Patch size (km)',   ...fmt(1) });
  infoFolder.addBinding(scaleInfo, 'texelM',      { label: 'Grid cell (m)',     ...fmt(0) });
  infoFolder.addBinding(scaleInfo, 'peakRealKm',  { label: 'Max height (km)',   ...fmt(2) });
  infoFolder.addBinding(scaleInfo, 'peakShownKm', { label: 'Shown height (km)', ...fmt(1) });
  infoFolder.addBinding(scaleInfo, 'featureKm',   { label: 'Feature size (km)', ...fmt(1) });
  infoFolder.addBinding(scaleInfo, 'arcDeg',      { label: 'Arc (deg)',         ...fmt(3) });
  infoFolder.addBinding(scaleInfo, 'lodLevel',    { label: 'Quadtree level',    ...fmt(2) });
  infoFolder.addBinding(scaleInfo, 'planetShare', { label: 'Planet radius',     readonly: true });

  /** Wavelength, in terrain units, of the coarsest octave of the active base noise. */
  const baseWavelengthUnits = (): number => {
    if (P.isOctaveNoise)                     return 1 / P.octaveNoiseParams.freq;
    if (P.isBiomeNoise)                      return 1 / P.biomeNoiseParams(BIOME_STANDARD).freq;
    if (P.noiseType === NOISE_TYPE_GAUSSIAN) return P.gaussianParams.sigma * P.patchSize;
    return 1 / P.noiseParams.scale;
  };

  ctx.refreshScale = () => {
    const patchesPerSide = Math.round(Math.sqrt(terrain.numPatches));
    const cells          = patchesPerSide * terrain.subdivisions;
    scaleInfo.patchKm     = P.patchSizeKm;
    scaleInfo.texelM      = (P.patchSizeKm / cells) * 1000;
    scaleInfo.peakRealKm  = (1 - P.seaLevel) * P.elevationAmplitudeKm;
    scaleInfo.peakShownKm = (1 - P.seaLevel) * P.elevationAmplitudeApparentKm;
    scaleInfo.featureKm   = baseWavelengthUnits() * P.kmPerUnit;
    scaleInfo.arcDeg      = kmToArcDegrees(P.patchSizeKm);
    scaleInfo.lodLevel    = lodLevelForSizeKm(P.patchSizeKm);
    scaleInfo.planetShare = `1 / ${(WORLD_RADIUS_KM / P.patchSizeKm).toFixed(1)}`;
    infoFolder.refresh();
  };
  ctx.refreshScale();
}

// ── Elevation ─────────────────────────────────────────────────────────────────

export function addElevationSection(folder: FolderApi, ctx: GUIContext): void {
  const { P, upd, paint } = ctx;

  const isOctave   = () => P.isOctaveNoise;
  const isRift     = () => P.noiseType === NOISE_TYPE_RIFT;
  const isTraps    = () => P.noiseType === NOISE_TYPE_TRAPS;
  const isGaussian = () => P.noiseType === NOISE_TYPE_GAUSSIAN;
  const isStdNoise = () => !isOctave() && !isGaussian() && !P.isBiomeNoise;

  const elevParams = { type: P.noiseType, elevationOffset: P.elevationOffset };
  folder.addBinding(elevParams, 'type', {
    label: 'Noise type',
    options: NOISE_TYPE_OPTIONS,
  }).on('change', ({ value }) => {
    P.noiseType = Number(value);
    Object.assign(octaveParams, P.octaveNoiseParams);
    for (const b of octave) b.refresh();
    updateVisibility();
    upd.elevation();
  });
  folder.addBinding(elevParams, 'elevationOffset', { label: 'Elev. Offset', min: -0.4, max: 0.5, step: 0.01 })
    // The ocean floor is baked to stay below sea level whatever the offset, so
    // the offset also needs an elevation re-bake (debounced).
    .on('change', ({ value }) => { P.elevationOffset = value; P.notify('trees'); upd.elevation(); });

  // Sliders of the active octave noise: a copy of its parameters, reloaded when
  // the noise type changes.
  const octaveParams: FractalNoiseParams = { ...P.octaveNoiseParams };
  const setOctaveParam = (key: keyof FractalNoiseParams) => ({ value }: { value: number }) => {
    P.octaveNoiseParams[key] = value;
    upd.elevation();
  };

  // Bindings shown for some noise types only.
  const std: { hidden: boolean }[]     = [];
  const octave: { hidden: boolean; refresh(): void }[] = [];
  const gauss: { hidden: boolean }[]   = [];
  const rift: { hidden: boolean }[]    = [];
  const traps: { hidden: boolean }[]   = [];
  const paintable = (b: { element: HTMLElement }, id: PaintLayerId) => attachPaintIcon(b.element, id, paint);

  // ── Pattern ───────────────────────────────────────────────────────────────
  const pattern = folder.addFolder({ title: 'Pattern', expanded: true });
  std.push(
    pattern.addBinding(P.noiseParams, 'scale',      { label: 'Scale',      min: 0.5, max: 10.0, step: 0.1 }).on('change', upd.elevation),
    pattern.addBinding(P.noiseParams, 'octaves',    { label: 'Octaves',    min: 1,   max: 8,    step: 1   }).on('change', upd.elevation),
    pattern.addBinding(P.noiseParams, 'lacunarity', { label: 'Lacunarity', min: 1.0, max: 4.0,  step: 0.1 }).on('change', upd.elevation),
  );
  octave.push(
    pattern.addBinding(octaveParams, 'freq',       { label: 'Frequency',  min: 0.1, max: 10.0, step: 0.1 }).on('change', setOctaveParam('freq')),
    pattern.addBinding(octaveParams, 'octaves',    { label: 'Octaves',    min: 1,   max: 8,    step: 1   }).on('change', setOctaveParam('octaves')),
    pattern.addBinding(octaveParams, 'lacunarity', { label: 'Lacunarity', min: 1.0, max: 4.0,  step: 0.1 }).on('change', setOctaveParam('lacunarity')),
  );
  const riftParams = {
    spacingKm:    P.riftSpacingKm,
    levels:       P.riftLevels,
    widthMinKm:   P.riftWidthMinKm,
    widthMaxKm:   P.riftWidthMaxKm,
    steepnessMin: P.riftSteepnessMin,
    steepnessMax: P.riftSteepnessMax,
    depthMinKm:   P.riftDepthMinKm,
    depthMaxKm:   P.riftDepthMaxKm,
    plateauRelief: P.riftPlateauRelief,
  };
  rift.push(
    pattern.addBinding(riftParams, 'spacingKm', { label: 'Rift spacing (km)', min: 10, max: 1000, step: 1 })
      .on('change', ({ value }) => { P.riftSpacingKm = value; upd.elevation(); }),
    pattern.addBinding(riftParams, 'levels', { label: 'Rift levels', min: 1, max: 4, step: 1 })
      .on('change', ({ value }) => { P.riftLevels = value; upd.elevation(); }),
    pattern.addBinding(riftParams, 'widthMinKm', { label: 'Rift width min (km)', min: 1, max: 150, step: 1 })
      .on('change', ({ value }) => { P.riftWidthMinKm = value; upd.elevation(); }),
    pattern.addBinding(riftParams, 'widthMaxKm', { label: 'Rift width max (km)', min: 1, max: 150, step: 1 })
      .on('change', ({ value }) => { P.riftWidthMaxKm = value; upd.elevation(); }),
    pattern.addBinding(riftParams, 'steepnessMin', { label: 'Wall steepness min', min: 0.5, max: 8, step: 0.1 })
      .on('change', ({ value }) => { P.riftSteepnessMin = value; upd.elevation(); }),
    pattern.addBinding(riftParams, 'steepnessMax', { label: 'Wall steepness max', min: 0.5, max: 8, step: 0.1 })
      .on('change', ({ value }) => { P.riftSteepnessMax = value; upd.elevation(); }),
    pattern.addBinding(riftParams, 'depthMinKm', { label: 'Rift depth min (km)', min: 0, max: 5, step: 0.05 })
      .on('change', ({ value }) => { P.riftDepthMinKm = value; upd.elevation(); }),
    pattern.addBinding(riftParams, 'depthMaxKm', { label: 'Rift depth max (km)', min: 0, max: 5, step: 0.05 })
      .on('change', ({ value }) => { P.riftDepthMaxKm = value; upd.elevation(); }),
    pattern.addBinding(riftParams, 'plateauRelief', { label: 'Plateau relief', min: 0, max: 1, step: 0.05 })
      .on('change', ({ value }) => { P.riftPlateauRelief = value; upd.elevation(); }),
  );
  const trapsParams = {
    thicknessKm: P.trapsThicknessKm,
    riserWidth:  P.trapsRiserWidth,
    tread:       P.trapsTreadSlope,
    strengthMin: P.trapsStrengthMin,
    strengthMax: P.trapsStrengthMax,
    tiltDeg:     P.trapsTiltDeg,
    jaggednessKm: P.trapsJaggednessKm,
    treadErosion: P.trapsTreadErosion,
    riserErosion: P.trapsRiserErosion,
  };
  traps.push(
    pattern.addBinding(trapsParams, 'thicknessKm', { label: 'Layer height (km)', min: 0.05, max: 1, step: 0.05 })
      .on('change', ({ value }) => { P.trapsThicknessKm = value; upd.elevation(); }),
    pattern.addBinding(trapsParams, 'riserWidth', { label: 'Riser width', min: 0.05, max: 1, step: 0.05 })
      .on('change', ({ value }) => { P.trapsRiserWidth = value; upd.elevation(); }),
    pattern.addBinding(trapsParams, 'tread', { label: 'Tread slope (x)', min: 0, max: 0.95, step: 0.05 })
      .on('change', ({ value }) => { P.trapsTreadSlope = value; upd.elevation(); }),
    pattern.addBinding(trapsParams, 'strengthMin', { label: 'Layering min', min: 0, max: 1, step: 0.05 })
      .on('change', ({ value }) => { P.trapsStrengthMin = value; upd.elevation(); }),
    pattern.addBinding(trapsParams, 'strengthMax', { label: 'Layering max', min: 0, max: 1, step: 0.05 })
      .on('change', ({ value }) => { P.trapsStrengthMax = value; upd.elevation(); }),
    pattern.addBinding(trapsParams, 'tiltDeg', { label: 'Layer tilt (deg)', min: 0, max: 3, step: 0.1 })
      .on('change', ({ value }) => { P.trapsTiltDeg = value; upd.elevation(); }),
    pattern.addBinding(trapsParams, 'jaggednessKm', { label: 'Jaggedness (km)', min: 0, max: 12, step: 0.5 })
      .on('change', ({ value }) => { P.trapsJaggednessKm = value; upd.elevation(); }),
    pattern.addBinding(trapsParams, 'treadErosion', { label: 'Erosion on treads', min: 0, max: 1, step: 0.05 })
      .on('change', ({ value }) => { P.trapsTreadErosion = value; upd.elevation(); }),
    pattern.addBinding(trapsParams, 'riserErosion', { label: 'Erosion on risers', min: 0, max: 1, step: 0.05 })
      .on('change', ({ value }) => { P.trapsRiserErosion = value; upd.elevation(); }),
  );
  const gaussParams = { sigma: P.gaussianParams.sigma, amplitude: P.gaussianParams.amplitude };
  gauss.push(
    pattern.addBinding(gaussParams, 'sigma', { label: 'Sigma', min: 0.05, max: 2.0, step: 0.01 })
      .on('change', ({ value }) => { P.gaussianParams.sigma = value; upd.elevation(); }),
  );

  // ── Paintable ─────────────────────────────────────────────────────────────
  const paintFolder = folder.addFolder({ title: 'Paintable', expanded: true });
  // The base elevation has no slider: its unpainted value is the noise itself.
  const baseElevation = paintFolder.addButton({ title: 'Paint the elevation', label: 'Base elevation' })
    .on('click', () => paint.focus('baseElevation'));
  paintable(baseElevation, 'baseElevation');

  const persistence = paintFolder.addBinding(P.noiseParams, 'persistence', { label: 'Persistence', min: 0.1, max: 1.0, step: 0.05 })
    .on('change', upd.elevation);
  paintable(persistence, 'noisePersistence');
  std.push(persistence);

  const gain = paintFolder.addBinding(octaveParams, 'gain', { label: 'Gain', min: 0.01, max: 1.0, step: 0.01 })
    .on('change', setOctaveParam('gain'));
  const amp = paintFolder.addBinding(octaveParams, 'amp', { label: 'Amp', min: 0.001, max: 0.6, step: 0.01 })
    .on('change', setOctaveParam('amp'));
  paintable(gain, 'fractalGain');
  paintable(amp, 'fractalAmp');
  octave.push(gain, amp);

  const gaussAmp = paintFolder.addBinding(gaussParams, 'amplitude', { label: 'Amplitude', min: 0.0, max: 1.0, step: 0.01 })
    .on('change', ({ value }) => { P.gaussianParams.amplitude = value; upd.elevation(); });
  paintable(gaussAmp, 'gaussAmplitude');
  gauss.push(gaussAmp);

  const updateVisibility = () => {
    for (const b of std)     b.hidden = !isStdNoise();
    for (const b of octave)  b.hidden = !isOctave();
    for (const b of gauss)   b.hidden = !isGaussian();
    for (const b of rift)    b.hidden = !isRift();
    for (const b of traps)   b.hidden = !isTraps();
  };
  updateVisibility();

  const detailFolder = folder.addFolder({ title: 'Detail Noise', expanded: false });
  const detailParams = { enabled: P.detailNoiseEnabled, strength: P.detailNoiseStrength };
  detailFolder.addBinding(detailParams, 'enabled', { label: 'Enabled' })
    .on('change', ({ value }) => { P.detailNoiseEnabled = value; P.notify('detail'); });
  detailFolder.addBinding(detailParams, 'strength', { label: 'Strength', min: 0.0, max: 2.0, step: 0.05 })
    .on('change', ({ value }) => { P.detailNoiseStrength = value; P.notify('display'); });
}

// ── Erosion ───────────────────────────────────────────────────────────────────

export function addErosionSection(folder: FolderApi, ctx: GUIContext): void {
  const { P, upd, paint } = ctx;

  const e = {
    enabled:        P.erosionEnabled,
    scale:          P.erosionScale,
    strength:       P.erosionStrength,
    gullyWeight:    P.erosionGullyWeight,
    detail:         P.erosionDetail,
    octaves:        P.erosionOctaves,
    lacunarity:     P.erosionLacunarity,
    gain:           P.erosionGain,
    cellScale:      P.erosionCellScale,
    normalization:  P.erosionNormalization,
    ridgeRounding:  P.erosionRidgeRounding,
    creaseRounding: P.erosionCreaseRounding,
    lowering:       P.erosionLowering,
    gullyMinSlope:  P.gullyMinSlopeDeg,
  };

  folder.addBinding(e, 'enabled', { label: 'Enabled' })
    .on('change', ({ value }) => { P.erosionEnabled = value; upd.elevation(); });

  // ── Pattern ───────────────────────────────────────────────────────────────
  const pattern = folder.addFolder({ title: 'Pattern', expanded: true });
  pattern.addBinding(e, 'scale',      { label: 'Scale',      min: 0.02, max: 0.5, step: 0.01 })
    .on('change', ({ value }) => { P.erosionScale = value; upd.elevation(); });
  pattern.addBinding(e, 'octaves',    { label: 'Octaves',    min: 1,    max: 8,   step: 1    })
    .on('change', ({ value }) => { P.erosionOctaves = value; upd.elevation(); });
  pattern.addBinding(e, 'lacunarity', { label: 'Lacunarity', min: 1.0,  max: 4.0, step: 0.1  })
    .on('change', ({ value }) => { P.erosionLacunarity = value; upd.elevation(); });
  pattern.addBinding(e, 'cellScale',  { label: 'Cell Scale', min: 0.2,  max: 2.0, step: 0.05 })
    .on('change', ({ value }) => { P.erosionCellScale = value; upd.elevation(); });
  pattern.addBinding(e, 'lowering',   { label: 'Lowering',   min: 0.0,  max: 1.0, step: 0.05 })
    .on('change', ({ value }) => { P.erosionLowering = value; upd.elevation(); });
  pattern.addBinding(e, 'gullyMinSlope', { label: 'Gully min slope°', min: 0.0, max: 3.0, step: 0.05 })
    .on('change', ({ value }) => { P.gullyMinSlopeDeg = value; upd.elevation(); });

  // ── Paintable ─────────────────────────────────────────────────────────────
  const paintFolder = folder.addFolder({ title: 'Paintable', expanded: true });
  const add = (
    f: FolderApi, key: keyof typeof e, id: PaintLayerId, label: string,
    min: number, max: number, step: number, set: (v: number) => void,
  ) => {
    const b = f.addBinding(e, key, { label, min, max, step })
      .on('change', ({ value }) => { set(value as number); upd.elevation(); });
    attachPaintIcon(b.element, id, paint);
  };
  add(paintFolder, 'strength',    'erosionStrength',    'Strength',     0.0, 0.5, 0.01, (v) => { P.erosionStrength = v; });
  add(paintFolder, 'gullyWeight', 'erosionGullyWeight', 'Gully Weight', 0.0, 1.0, 0.01, (v) => { P.erosionGullyWeight = v; });
  add(paintFolder, 'detail',      'erosionDetail',      'Detail',       0.3, 3.0, 0.05, (v) => { P.erosionDetail = v; });
  add(paintFolder, 'gain',        'erosionGain',        'Gain',         0.1, 1.0, 0.05, (v) => { P.erosionGain = v; });

  const adv = paintFolder.addFolder({ title: 'Advanced', expanded: false });
  add(adv, 'normalization',  'erosionNormalization',  'Normalization',   0.0, 1.0, 0.05, (v) => { P.erosionNormalization = v; });
  add(adv, 'ridgeRounding',  'erosionRidgeRounding',  'Ridge Rounding',  0.0, 1.0, 0.05, (v) => { P.erosionRidgeRounding = v; });
  add(adv, 'creaseRounding', 'erosionCreaseRounding', 'Crease Rounding', 0.0, 1.0, 0.05, (v) => { P.erosionCreaseRounding = v; });
}
