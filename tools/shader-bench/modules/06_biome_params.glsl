// base: elevation
// biomeParams: transition width / edge noise / λ at the texel (3 snoise pairs).
void main() {
  vec3 up = patchBakeDir();
  fragColor = vec4(biomeParams(up), 1.0);
  fragAttr  = vec4(0.0);
  fragBase  = vec4(0.0);
}
