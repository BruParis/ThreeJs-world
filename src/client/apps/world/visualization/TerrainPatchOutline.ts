/**
 * Outline, on the globe, of the Terrain-tab patch (same tangent-plane mapping,
 * core/terrain/PatchDomain).  Drawn at the highest possible relief.
 */

import * as THREE from 'three';
import { tangentFrameFromLatLon, tangentPlaneDir } from '@core/terrain/PatchDomain';
import type { TerrainParams } from '../../../shared/terrain/TerrainParams';
import { kmToDistance } from '../../../shared/world/World';
import { SURFACE_OFFSET } from '../lod/TileShaderPatchOperation';

const SAMPLES_PER_SIDE = 32;

export class TerrainPatchOutline {
  private readonly line: THREE.LineLoop;
  private readonly unsubscribe: () => void;

  constructor(scene: THREE.Scene, private readonly params: TerrainParams) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(4 * SAMPLES_PER_SIDE * 3), 3));
    this.line = new THREE.LineLoop(geometry, new THREE.LineBasicMaterial({ color: 0xffd933 }));
    this.line.visible = false;
    scene.add(this.line);

    this.update();
    this.unsubscribe = params.onChange(() => this.update());
  }

  get visible(): boolean { return this.line.visible; }
  set visible(v: boolean) { this.line.visible = v; }

  dispose(): void {
    this.unsubscribe();
    this.line.removeFromParent();
    this.line.geometry.dispose();
    (this.line.material as THREE.Material).dispose();
  }

  private update(): void {
    const p      = this.params;
    const frame  = tangentFrameFromLatLon(p.anchorLatDeg, p.anchorLonDeg);
    const half   = 0.5 * p.patchSize / p.planetRadiusUnits;   // tangent-plane units: planet radii
    const radius = SURFACE_OFFSET + kmToDistance((1 - p.seaLevel) * p.elevationAmplitudeApparentKm);

    // Corners in tangent-plane coordinates (x east, z south), in loop order.
    const corners = [[-half, -half], [half, -half], [half, half], [-half, half]];
    const pos = this.line.geometry.getAttribute('position') as THREE.BufferAttribute;
    const dir = new THREE.Vector3();
    let k = 0;
    for (let c = 0; c < 4; c++) {
      const [x0, z0] = corners[c];
      const [x1, z1] = corners[(c + 1) % 4];
      for (let i = 0; i < SAMPLES_PER_SIDE; i++) {
        const t = i / SAMPLES_PER_SIDE;
        tangentPlaneDir(frame, x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, dir).multiplyScalar(radius);
        pos.setXYZ(k++, dir.x, dir.y, dir.z);
      }
    }
    pos.needsUpdate = true;
    this.line.geometry.computeBoundingSphere();
  }
}
