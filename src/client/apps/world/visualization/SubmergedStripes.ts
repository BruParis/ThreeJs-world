import * as THREE from 'three';

/** Period of the screen-space stripes drawn on submerged tiles (CSS pixels) */
export const SUBMERGED_STRIPE_PERIOD_PX = 8;

/**
 * Makes a vertex-colored MeshBasicMaterial draw diagonal screen-space stripes of stripeColor on
 * the vertices with attribute stripe = 1 (see assignStripeToTriangle), when enabled
 * (see setSubmergedStripesEnabled).
 */
export function enableSubmergedStripes(material: THREE.MeshBasicMaterial, stripeColor: [number, number, number]): void {
  const uniforms = {
    uStripeEnabled: { value: false },
    uStripePeriodPx: { value: SUBMERGED_STRIPE_PERIOD_PX * window.devicePixelRatio },
    uStripeColor: { value: new THREE.Color(...stripeColor) },
  };
  material.userData.stripeUniforms = uniforms;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader =
      'attribute float stripe;\nvarying float vStripe;\n' +
      shader.vertexShader.replace('#include <color_vertex>', '#include <color_vertex>\nvStripe = stripe;');
    shader.fragmentShader =
      'varying float vStripe;\nuniform bool uStripeEnabled;\nuniform float uStripePeriodPx;\nuniform vec3 uStripeColor;\n' +
      shader.fragmentShader.replace(
        '#include <color_fragment>',
        '#include <color_fragment>\n' +
        'if (uStripeEnabled && vStripe > 0.5 && fract((gl_FragCoord.x + gl_FragCoord.y) / uStripePeriodPx) >= 0.5) {\n' +
        '  diffuseColor.rgb = uStripeColor;\n' +
        '}'
      );
  };
}

export function setSubmergedStripesEnabled(material: THREE.Material, enabled: boolean): void {
  const uniforms = material.userData.stripeUniforms;
  if (uniforms) {
    uniforms.uStripeEnabled.value = enabled;
  }
}

/**
 * Sets the stripe attribute (created on first use) of the three vertices of a triangle.
 */
export function assignStripeToTriangle(geometry: THREE.BufferGeometry, faceIndex: number, value: number): void {
  const indexAttr = geometry.index;
  if (!indexAttr) return;
  if (!geometry.attributes.stripe) {
    geometry.setAttribute('stripe', new THREE.BufferAttribute(new Float32Array(geometry.attributes.position.count), 1));
  }
  const stripes = geometry.attributes.stripe as THREE.BufferAttribute;
  for (let k = 0; k < 3; k++) {
    stripes.setX(indexAttr.getX(faceIndex * 3 + k), value);
  }
  stripes.needsUpdate = true;
}
