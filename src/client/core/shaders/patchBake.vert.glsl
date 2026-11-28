// Vertex shader of every terrain bake pass: a clip-space fullscreen quad.
// See patchBake.glsl.

void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
