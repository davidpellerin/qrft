// What the two moving pictures share: the sky on the page for choosing a file, and the
// runway on the page for receiving one.
//
// Without WebGL 2 there is just the colours from the style sheet. With reduced motion, it
// is a still picture.
const still = matchMedia('(prefers-reduced-motion: reduce)');
const MESH = 24; // squares along each side of a sheet of paper
const SHEET = MESH * MESH * 6; // points to draw for one

const GLSL = {
  COMMON: `#version 300 es
    precision highp float; precision highp int;
    uniform vec2 size;     // of the canvas, in pixels
    uniform float time;    // in seconds

    float hash(ivec2 p, int s) {
      uvec3 q = uvec3(ivec3(p, s)) * uvec3(1597334673u, 3812015801u, 2798796415u);
      uint n = (q.x ^ q.y ^ q.z) * 1597334673u;
      n ^= n >> 15; n *= 2246822519u; n ^= n >> 13;
      return float(n >> 8) / 16777216.;
    }
    float noise(vec2 p) {
      ivec2 i = ivec2(floor(p));
      vec2 f = fract(p);
      f = f * f * (3. - 2. * f);
      return mix(mix(hash(i, 0), hash(i + ivec2(1, 0), 0), f.x),
                 mix(hash(i + ivec2(0, 1), 0), hash(i + ivec2(1, 1), 0), f.x), f.y);
    }
    const mat2 OCTAVE = mat2(1.6, 1.2, -1.2, 1.6);
    float billow(vec2 p) {
      float sum = 0., a = .5;
      for (int i = 0; i < 4; i++) { sum += a * noise(p); p = OCTAVE * p; a *= .5; }
      return sum * 1.033;
    }
    mat2 turn(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
  `,

  // One triangle that covers everything.
  COVER: `
    void main() {
      gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0, 1);
    }`,

  // A sheet of paper folded into a plane, with its nose towards +z.
  FOLD: `
    vec3 fold(out vec2 paper) { // paper is where the point is on the sheet
      int corner = gl_VertexID % 6, square = gl_VertexID / 6;
      vec2 g = (vec2(square % ${MESH}, square / ${MESH})
        + vec2(corner == 1 || corner == 2 || corner == 4, corner == 2 || corner == 4 || corner == 5)) / ${MESH}.;
      // The sheet is 2 wide and 2.6 long. Its columns are spaced so that some land on the folds, at .28.
      float across = g.x * 2. - 1., part = abs(across);
      float x = sign(across) * (part < 1. / 3. ? part * .84 : .28 + (part - 1. / 3.) * 1.08);
      float z = g.y * 2.6 - 1.3;
      paper = vec2(x, z);

      // Folded, it narrows to the nose, with the middle hanging down as the keel.
      float s = (1.3 - z) / 2.6, ax = abs(x);
      return ax < .28
        ? vec3(sign(x) * ax * .10, (ax - .28) * s * 2.1, z)
        : vec3(sign(x) * (.028 + (ax - .28) * s * 1.35), (ax - .28) * s * .16, z);
    }
    vec3 pose(vec3 p, float yaw, float pitch, float roll) {
      p.xy = turn(roll) * p.xy;
      p.yz = turn(pitch) * p.yz;
      p.xz = turn(-yaw) * p.xz;
      return p;
    }`,

  // Colours the paper. The light comes from sun.
  PAPER: `
    in vec3 spot;  // where this point is, seen from the camera
    in vec2 paper;
    vec3 shade(vec3 dark, vec3 lit, vec3 sun) {
      vec3 normal = normalize(cross(dFdx(spot), dFdy(spot)));
      if (normal.z < 0.) normal = -normal;
      vec3 c = mix(dark, lit, smoothstep(-.35, .85, dot(normal, normalize(sun))));
      c -= .05 * smoothstep(.012, 0., abs(abs(paper.x) - .28)); // the creases
      return c * (.985 + .03 * noise(paper * 60.));
    }`,
};

// Draws layers on a canvas, over and over. Each has a vertex and a fragment shader, how many
// points to draw, and optionally how many copies and whether nearer parts hide others.
// update gets the milliseconds since the last frame and returns the values of the uniforms
// besides size and time, all single numbers.
function makeScene(canvas, layers, update) {
  const gl = canvas.getContext('webgl2', { alpha: false });
  let programs = null;

  function compile({ vertex, fragment }) {
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, GLSL.COMMON + source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`Could not draw the ${canvas.id}: ${gl.getProgramInfoLog(program)}`);
    }
    const places = {};
    return { program, at: name => places[name] ??= gl.getUniformLocation(program, name) };
  }

  let moving = false, request = 0;
  let time = 20, last = 0, values = {};
  let sharpness = 1, pace = 16; // pace is the usual time between frames, in ms

  function draw() {
    const scale = Math.min(1.5, devicePixelRatio) * sharpness;
    const w = Math.round(canvas.clientWidth * scale), h = Math.round(canvas.clientHeight * scale);
    if (!w || !h || gl.isContextLost()) return;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    programs ??= layers.map(compile);
    gl.viewport(0, 0, w, h);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    layers.forEach(({ points, copies = 1, depth }, i) => {
      const { program, at } = programs[i];
      gl.useProgram(program);
      gl.uniform2f(at('size'), w, h);
      gl.uniform1f(at('time'), time);
      for (const [name, value] of Object.entries(values)) gl.uniform1f(at(name), value);
      if (depth) gl.enable(gl.DEPTH_TEST);
      else gl.disable(gl.DEPTH_TEST);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, points, copies);
    });
  }

  function frame(now) {
    request = 0;
    const ms = Math.min(50, now - last);
    last = now;
    values = update(ms);
    if (!still.matches) {
      time += ms / 1000;
      // Draw fewer pixels on a device that can't keep up.
      pace += (ms - pace) * .04;
      if (pace > 36 && sharpness > .5) {
        sharpness = Math.max(.5, sharpness * .85);
        pace = 16;
      }
    }
    draw();
    if (!still.matches) wake();
  }
  function wake() {
    if (gl && moving && !request) request = requestAnimationFrame(frame);
  }

  addEventListener('resize', wake);
  still.addEventListener('change', wake);
  canvas.addEventListener('webglcontextlost', e => e.preventDefault()); // so that it can come back
  canvas.addEventListener('webglcontextrestored', () => {
    programs = null;
    wake();
  });

  // The body gets the canvas's name as a class while the scene is on.
  return {
    start() {
      moving = true;
      last = performance.now();
      document.body.classList.add(canvas.id);
      wake();
    },
    stop() {
      moving = false;
      cancelAnimationFrame(request);
      request = 0;
      document.body.classList.remove(canvas.id);
    },
  };
}
