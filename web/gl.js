// Colours the raw kernel output (smooth iteration, normal, distance) and reprojects finished
// frames onto the current view, so motion stays at display rate while workers compute.
const VERTEX = `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0, 1); }`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D tex0, tex1;
uniform vec4 map0, map1;   // offset xy, scale, distance scale; in frame heights
uniform vec2 screen;
uniform float time;
uniform vec3 pal[3];
out vec4 color;

vec3 shade(vec4 s, float pixels) {
  if (s.x < 0.0) return vec3(0.004, 0.005, 0.012);
  float t = 0.42 * sqrt(max(s.x, 0.0)) - time * 0.025;
  vec3 c = pal[0] + pal[1] * cos(6.28318 * (t + pal[2]));
  float d = max(s.w, 0.0) * pixels;
  vec3 light = normalize(vec3(-0.65, -0.65, 0.75));
  vec3 n = normalize(vec3(s.yz, 1.1));
  float diffuse = max(dot(n, light), 0.0);
  float shine = pow(max(dot(reflect(-light, n), vec3(0, 0, 1)), 0.0), 24.0);
  c = c * (0.3 + 0.95 * diffuse) + shine * 0.35;
  c = mix(pal[0] * 0.35, c, smoothstep(0.0, 1.8, d));  // below a pixel the count is only noise
  return c + vec3(1.0, 0.75, 0.45) * 0.22 * exp(-d * 0.35);
}

bool look(sampler2D tex, vec4 map, vec2 p, out vec3 c) {
  vec2 size = vec2(textureSize(tex, 0));
  vec2 q = (p * map.z + map.xy) * size.y + size * 0.5;
  if (map.z <= 0.0 || any(lessThan(q, vec2(0))) || any(greaterThan(q, size))) return false;
  q -= 0.5;
  ivec2 i = ivec2(floor(q)), top = ivec2(size) - 1;
  vec2 f = q - floor(q);
  #define AT(x, y) shade(texelFetch(tex, clamp(i + ivec2(x, y), ivec2(0), top), 0), map.w)
  c = mix(mix(AT(0, 0), AT(1, 0), f.x), mix(AT(0, 1), AT(1, 1), f.x), f.y);
  return true;
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, screen.y - gl_FragCoord.y) - screen * 0.5;
  p /= screen.y;
  vec3 c = vec3(0.01, 0.01, 0.02);
  if (!look(tex0, map0, p, c)) look(tex1, map1, p, c);
  c *= 1.0 - 0.3 * dot(p, p);
  color = vec4(pow(clamp(c, 0.0, 1.0), vec3(0.9)), 1);
}`;

const PALETTES = [
  [[.5, .42, .4], [.5, .42, .42], [0, .1, .22]],       // ember to ice
  [[.5, .12, .12], [.5, .16, .13], [0, .04, .08]],     // blood
  [[.45, .5, .55], [.45, .45, .45], [.55, .62, .72]],  // deep sea
  [[.55, .45, .55], [.45, .45, .45], [.8, .33, .1]],   // neon
];

export function createPainter(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
  if (!gl) throw new Error('This demo needs WebGL 2.');
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  gl.useProgram(program);
  const loc = (name) => gl.getUniformLocation(program, name);
  const u = Object.fromEntries(['tex0', 'tex1', 'map0', 'map1', 'screen', 'time', 'pal'].map((n) => [n, loc(n)]));
  gl.uniform1i(u.tex0, 0);
  gl.uniform1i(u.tex1, 1);
  const free = [];

  return {
    palettes: PALETTES.length,
    texture(w, h) {
      const i = free.findIndex((t) => t.w === w && t.h === h);
      if (i >= 0) return free.splice(i, 1)[0];
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      return { tex, w, h };
    },
    release(t) {
      // Keep only small textures for reuse: a native frame can take hundreds of megabytes.
      if (t.w * t.h < 1e6) free.push(t);
      else gl.deleteTexture(t.tex);
      if (free.length > 4) gl.deleteTexture(free.shift().tex);
    },
    upload(t, x, y, w, h, pixels) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, w, h, gl.RGBA, gl.FLOAT, pixels);
    },
    /** `layers`: up to two { texture, x, y, zoom }, topmost first. */
    draw(layers, time, palette) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(u.screen, canvas.width, canvas.height);
      gl.uniform1f(u.time, time);
      gl.uniform3fv(u.pal, PALETTES[palette].flat());
      for (const i of [0, 1]) {
        const l = layers[i];
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, l?.texture.tex ?? null);
        gl.uniform4f(u['map' + i], l?.x ?? 0, l?.y ?? 0, l?.zoom ?? 0, l ? canvas.height / (l.texture.h * l.zoom) : 1);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}
