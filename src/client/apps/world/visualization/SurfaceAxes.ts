/**
 * Distance reference axes at the point where the screen centre hits the
 * ground: east (red), north (green) and up (blue), each `lengthKm` long.
 * The up axis is scaled by the elevation display exaggeration, like the relief.
 */

import * as THREE from 'three';
import { kmToDistance } from '../../../shared/world/World';

/** Iterations of the ray / terrain intersection. */
const HIT_ITERATIONS = 4;

export class SurfaceAxes {
  enabled = false;
  lengthKm = 10;

  private readonly lines: THREE.LineSegments;
  private readonly ray    = new THREE.Ray();
  private readonly hit    = new THREE.Vector3();
  private readonly dir    = new THREE.Vector3();
  private readonly north  = new THREE.Vector3();
  private readonly east   = new THREE.Vector3();
  private readonly sphere = new THREE.Sphere(new THREE.Vector3(), 1);

  constructor(scene: THREE.Scene) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6 * 3), 3));
    const colors = [1, 0, 0, 1, 0, 0,  0, 1, 0, 0, 1, 0,  0, 0.4, 1, 0, 0.4, 1];
    geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
    const material = new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false });
    this.lines = new THREE.LineSegments(geometry, material);
    this.lines.renderOrder = 10;
    this.lines.frustumCulled = false;
    this.lines.visible = false;
    scene.add(this.lines);
  }

  /**
   * Places the axes where the camera's view axis hits the terrain.
   * `surfaceRadiusAt` gives the terrain radius in a unit direction.
   */
  update(
    camera: THREE.PerspectiveCamera,
    surfaceRadiusAt: (dir: THREE.Vector3) => number,
    elevationDisplayScale: number,
  ): void {
    this.lines.visible = this.enabled && this.findHit(camera, surfaceRadiusAt);
    if (!this.lines.visible) return;

    const up = this.dir.copy(this.hit).normalize();
    this.east.crossVectors(this.north.set(0, 1, 0), up);
    if (this.east.lengthSq() < 1e-12) this.east.set(0, 0, -1);
    this.east.normalize();
    this.north.crossVectors(up, this.east).normalize();

    const h = kmToDistance(this.lengthKm);
    const v = kmToDistance(this.lengthKm * elevationDisplayScale);
    const pos = this.lines.geometry.getAttribute('position') as THREE.BufferAttribute;
    const p = this.hit;
    pos.setXYZ(0, p.x, p.y, p.z);
    pos.setXYZ(1, p.x + this.east.x * h, p.y + this.east.y * h, p.z + this.east.z * h);
    pos.setXYZ(2, p.x, p.y, p.z);
    pos.setXYZ(3, p.x + this.north.x * h, p.y + this.north.y * h, p.z + this.north.z * h);
    pos.setXYZ(4, p.x, p.y, p.z);
    pos.setXYZ(5, p.x + up.x * v, p.y + up.y * v, p.z + up.z * v);
    pos.needsUpdate = true;
  }

  dispose(): void {
    this.lines.removeFromParent();
    this.lines.geometry.dispose();
    (this.lines.material as THREE.Material).dispose();
  }

  /**
   * Intersects the view axis with the sphere of the terrain radius, then with
   * the sphere of the terrain radius at that hit, and so on.
   * Returns false when the view axis misses the planet.
   */
  private findHit(camera: THREE.PerspectiveCamera, surfaceRadiusAt: (dir: THREE.Vector3) => number): boolean {
    camera.getWorldPosition(this.ray.origin);
    camera.getWorldDirection(this.ray.direction);

    this.sphere.radius = surfaceRadiusAt(this.dir.copy(this.ray.origin).normalize());
    for (let i = 0; i < HIT_ITERATIONS; i++) {
      if (!this.ray.intersectSphere(this.sphere, this.hit)) return false;
      this.sphere.radius = surfaceRadiusAt(this.dir.copy(this.hit).normalize());
    }
    return this.ray.intersectSphere(this.sphere, this.hit) !== null;
  }
}
