import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { InstancedInterleavedBuffer, InterleavedBufferAttribute } from 'three';

/**
 * Makes a vertex-colored LineMaterial multiply its opacity by a per-vertex alpha,
 * read from the instanceAlphaStart / instanceAlphaEnd attributes (see setLineSegmentsAlphas).
 */
function enableLineVertexAlpha(material: LineMaterial): void {
  material.transparent = true;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader =
      'attribute float instanceAlphaStart;\nattribute float instanceAlphaEnd;\nvarying float vInstanceAlpha;\n' +
      shader.vertexShader.replace(
        'vColor.xyz = ( position.y < 0.5 ) ? instanceColorStart : instanceColorEnd;',
        'vColor.xyz = ( position.y < 0.5 ) ? instanceColorStart : instanceColorEnd;\n' +
        'vInstanceAlpha = ( position.y < 0.5 ) ? instanceAlphaStart : instanceAlphaEnd;'
      );
    shader.fragmentShader =
      'varying float vInstanceAlpha;\n' +
      shader.fragmentShader.replace(
        'gl_FragColor = vec4( diffuseColor.rgb, alpha );',
        'gl_FragColor = vec4( diffuseColor.rgb, alpha * vInstanceAlpha );'
      );
  };
}

/**
 * Sets the per-vertex alphas of a line segments geometry: two values (start, end) per segment,
 * in the same order as its positions.
 */
function setLineSegmentsAlphas(geometry: LineSegmentsGeometry, alphas: number[]): void {
  const buffer = new InstancedInterleavedBuffer(new Float32Array(alphas), 2, 1);
  geometry.setAttribute('instanceAlphaStart', new InterleavedBufferAttribute(buffer, 1, 0));
  geometry.setAttribute('instanceAlphaEnd', new InterleavedBufferAttribute(buffer, 1, 1));
}

export { enableLineVertexAlpha, setLineSegmentsAlphas };
