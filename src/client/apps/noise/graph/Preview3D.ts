/**
 * 3D preview of a float value: the [0, 1]² square of the view as a surface
 * z = value × height scale, with x (red), y (green) and z (blue) axes.
 *
 * The value and its gradient are rendered into a HEIGHT_GRID² float texture
 * (by the caller, with the preview shader's raw output); the surface reads
 * its heights from it and its normals from the gradient.  Click-drag rotates,
 * the wheel zooms, right-drag pans (OrbitControls on the preview canvas).
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const HEIGHT_GRID = 256;

const SURFACE_VERT = /* glsl */ `
uniform sampler2D uHeights;
uniform float uHeightScale;
out vec3 vNormal;
out float vValue;

void main() {
  vec4 h = texelFetch(uHeights, ivec2(round(uv * ${HEIGHT_GRID - 1}.0)), 0);
  vValue = h.x;
  vNormal = normalize(vec3(-uHeightScale * h.yz, 1.0));
  vec3 p = vec3(uv, h.x * uHeightScale);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`;

const SURFACE_FRAG = /* glsl */ `
in vec3 vNormal;
in float vValue;
out vec4 fragColor;

void main() {
  vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
  float light = 0.25 + 0.75 * max(dot(n, normalize(vec3(-0.4, -0.6, 0.7))), 0.0);
  vec3 base = vec3(0.35 + 0.4 * clamp(0.5 + 0.5 * vValue, 0.0, 1.0));
  fragColor = vec4(base * light, 1.0);
}
`;

export class Preview3D {
  /** Render target the caller fills with (value, dv/dx, dv/dy) before `render`. */
  readonly heightTarget = new THREE.WebGLRenderTarget(HEIGHT_GRID, HEIGHT_GRID, {
    type: THREE.FloatType,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
  });

  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
  private readonly controls: OrbitControls;
  private readonly material: THREE.ShaderMaterial;
  private readonly surface: THREE.Mesh;

  /** `onChange` is called when the camera moves. */
  constructor(domElement: HTMLElement, onChange: () => void) {
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(2.0, -1.4, 1.7);
    this.controls = new OrbitControls(this.camera, domElement);
    this.controls.target.set(0.5, 0.5, 0.0);
    this.controls.enabled = false;
    this.controls.update();
    this.controls.addEventListener('change', onChange);

    this.material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        uHeights:     { value: this.heightTarget.texture },
        uHeightScale: { value: 0.3 },
      },
      vertexShader: SURFACE_VERT,
      fragmentShader: SURFACE_FRAG,
      side: THREE.DoubleSide,
    });
    this.surface = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1, HEIGHT_GRID - 1, HEIGHT_GRID - 1),
      this.material,
    );
    this.scene.add(this.surface, new THREE.AxesHelper(1.25));
    this.scene.background = new THREE.Color(0x111111);
  }

  set enabled(enabled: boolean) {
    this.controls.enabled = enabled;
  }

  /** Renders the surface from `heightTarget` with z = value × `heightScale`. */
  render(renderer: THREE.WebGLRenderer, heightScale: number): void {
    const size = renderer.getSize(new THREE.Vector2());
    this.camera.aspect = size.x / size.y;
    this.camera.updateProjectionMatrix();
    this.material.uniforms.uHeightScale.value = heightScale;
    renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.controls.dispose();
    this.heightTarget.dispose();
    this.material.dispose();
    this.surface.geometry.dispose();
  }
}
