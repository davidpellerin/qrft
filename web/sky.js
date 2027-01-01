// The sky behind the page for choosing a file: a paper plane among clouds, which
// unfolds into the grid once there is a file to send. send.js says when to fly.
//
// Without WebGL 2 there is just the sky's colours. With reduced motion, it is a still picture.
const sky = (() => {
  const UNFOLD = 1600; // ms
  const PLANES = 20; // the first is the large one
  const MESH = 24; // squares along each side of a sheet of paper
  const canvas = $('sky'), picker = $('picker');
  const still = matchMedia('(prefers-reduced-motion: reduce)');

  const COMMON = `#version 300 es
    precision highp float; precision highp int;
    uniform vec2 size;     // of the canvas, in pixels
    uniform float time;    // in seconds
    uniform float over;    // 1 while a file is dragged over the page
    uniform float unfold;  // 0 is a plane, 1 is a sheet that covers the page
    uniform float cell;    // pixels per cell of the grid it ends up as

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
    mat2 turn(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
  `;

  const CLOUDS = [`${COMMON}
    void main() { // one triangle that covers everything
      gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0, 1);
    }`, `${COMMON}
    out vec4 colour;
    float billow(vec2 p) {
      float sum = 0., a = .5;
      for (int i = 0; i < 4; i++) { sum += a * noise(p); p = OCTAVE * p; a *= .5; }
      return sum * 1.033;
    }
    void main() {
      vec2 p = gl_FragCoord.xy / size.y;
      vec3 c = mix(vec3(1., .80, .62), vec3(.56, .80, .96), smoothstep(-.05, .5, p.y));
      c = mix(c, vec3(.20, .52, .90), smoothstep(.4, 1.15, p.y));
      c += vec3(.5, .34, .14) * exp(-3.2 * length(p - vec2(size.x / size.y * .8, .3))); // the sun
      for (int i = 0; i < 4; i++) { // layers of cloud, far to near
        float f = float(i), scale = 1.5 + 1.3 * (3. - f), base = .66 - .2 * f;
        vec2 q = p * vec2(scale, scale * 1.9) + vec2(time * (.018 + .022 * f) + f * 7.3, f * 3.1);
        float thick = billow(q);
        float here = smoothstep(.56, .68, thick + .34 * smoothstep(base + .25, base - .22, p.y));
        if (here <= 0.) continue;
        vec2 above = q + vec2(.09, .2); // thinner above means lit from there
        float shade = noise(above) * .5 + noise(OCTAVE * above) * .25 + .12;
        vec3 dark = mix(vec3(.62, .70, .90), vec3(.93, .72, .74), f / 3.);
        vec3 cloud = mix(dark, vec3(1., .985, .96), clamp(.62 + 3.2 * (thick - shade), 0., 1.));
        c = mix(c, cloud, here * (.55 + .13 * f));
      }
      colour = vec4(c, 1);
    }`];

  const PAPER = [`${COMMON}
    out vec3 spot;       // where this point is, seen from the camera
    out vec2 paper;      // where it is on the sheet
    flat out float large, haze;
    void main() {
      int corner = gl_VertexID % 6, square = gl_VertexID / 6, i = gl_InstanceID;
      vec2 g = (vec2(square % ${MESH}, square / ${MESH})
        + vec2(corner == 1 || corner == 2 || corner == 4, corner == 2 || corner == 4 || corner == 5)) / ${MESH}.;
      // The sheet is 2 wide and 2.6 long. Its columns are spaced so that some land on the folds, at .28.
      float across = g.x * 2. - 1., part = abs(across);
      float x = sign(across) * (part < 1. / 3. ? part * .84 : .28 + (part - 1. / 3.) * 1.08);
      float z = g.y * 2.6 - 1.3;
      paper = vec2(x, z);
      large = i == 0 ? 1. : 0.;

      // Folded, it narrows to the nose, with the middle hanging down as the keel.
      float open = i == 0 ? unfold : 0., s = (1.3 - z) / 2.6, ax = abs(x);
      vec3 folded = ax < .28
        ? vec3(sign(x) * ax * .10, (ax - .28) * s * 2.1, z)
        : vec3(sign(x) * (.028 + (ax - .28) * s * 1.35), (ax - .28) * s * .16, z);
      vec3 p = mix(folded, vec3(x, 0, z), smoothstep(.15, .75, open));

      float aspect = size.x / size.y, t = time * .6 + float(i) * 2.4;
      bool tall = aspect < 1.;
      float a = hash(ivec2(i, 1), 9), b = hash(ivec2(i, 2), 9), d = hash(ivec2(i, 3), 9);
      float yaw, pitch, roll, scale;
      vec3 at;
      if (i == 0) { // glides in place: the nose lifts as it climbs, and it banks as it drifts
        float room = tall ? .6 : 1.;
        at = tall ? vec3(-.12, -.75, -8.4) : vec3(1.05, 0, -4.6);
        at += vec3(.20 * sin(t * .5), .17 * sin(t), 0) * room;
        yaw = 1.04 + .12 * cos(t * .5);
        pitch = -.30 - .17 * cos(t);
        roll = .50 + .20 * sin(t * .5 + .6) + .3 * over * sin(time * 9.);
        scale = 1.12;
      } else { // crosses the sky, clear of the words
        float far = 8. + 22. * b;
        float height = tall ? mix(-.40, .10, d) : d < .5 ? mix(-.43, -.24, d * 2.) : mix(.25, .43, d * 2. - 1.);
        at = vec3(mod(a * 60. + time * (.9 + d), 60.) * .72 - 21., height * far + .15 * sin(t), -far);
        yaw = 1.37 + .22 * sin(t * .7);
        pitch = -.34 + .14 * sin(t);
        roll = .52 + .24 * sin(t * .8 + 1.);
        scale = .62;
      }
      p *= scale;
      p.xy = turn(roll) * p.xy;
      p.yz = turn(pitch) * p.yz;
      p.xz = turn(-yaw) * p.xz;
      spot = p + at;
      haze = i == 0 ? 0. : smoothstep(8., 30., -at.z);

      float w = -spot.z;
      vec3 seen = vec3(spot.x * 2.2 / aspect / w, spot.y * 2.2 / w, (w - 20.) / 20. * .99);
      float cover = smoothstep(0., 1., open);
      gl_Position = vec4(mix(seen, vec3(x * 1.02, z / 1.3 * 1.02, -.9), cover * cover), 1);
    }`, `${COMMON}
    in vec3 spot;
    in vec2 paper;
    flat in float large, haze;
    out vec4 colour;
    void main() {
      vec3 normal = normalize(cross(dFdx(spot), dFdy(spot)));
      if (normal.z < 0.) normal = -normal;
      float light = dot(normal, normalize(vec3(.15, .85, .5)));
      vec3 c = mix(vec3(.50, .58, .78), vec3(1., .995, .98), smoothstep(-.35, .85, light));
      c -= .05 * smoothstep(.012, 0., abs(abs(paper.x) - .28)); // the creases
      c *= .985 + .03 * noise(paper * 60.);
      c = mix(c, vec3(.80, .87, .95), haze * .72);
      ivec2 at = ivec2(floor(gl_FragCoord.xy / cell));
      if (large > .5 && hash(at, 4) < smoothstep(.35, .85, unfold)) { // becomes the grid
        int n = int(hash(at, int(floor(time * 8. + hash(at, 7) * 9.))) * 8.);
        c = vec3(n & 1, n >> 1 & 1, n >> 2 & 1);
      }
      colour = vec4(c, 1);
    }`];

  const gl = canvas.getContext('webgl2', { alpha: false });
  let programs = null;

  function compile([vertex, fragment]) {
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`Could not draw the sky: ${gl.getProgramInfoLog(program)}`);
    }
    const uniforms = ['size', 'time', 'over', 'unfold', 'cell'];
    return { program, at: Object.fromEntries(uniforms.map(u => [u, gl.getUniformLocation(program, u)])) };
  }

  let flying = false, leaving = false, request = 0;
  let time = 20, last = 0, over = 0, unfold = 0;
  let cell = 1; // device pixels per cell of the real grid
  let sharpness = 1, pace = 16; // pace is the usual time between frames, in ms

  function draw() {
    // The grid's cells need every pixel to come out even. Clouds alone don't.
    const full = unfold > 0 && sharpness === 1;
    const scale = full ? devicePixelRatio : Math.min(1.5, devicePixelRatio) * sharpness;
    const w = Math.round(canvas.clientWidth * scale), h = Math.round(canvas.clientHeight * scale);
    if (!w || !h || gl.isContextLost()) return;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    programs ??= [CLOUDS, PAPER].map(compile);
    gl.viewport(0, 0, w, h);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    programs.forEach(({ program, at }, paper) => {
      gl.useProgram(program);
      gl.uniform2f(at.size, w, h);
      gl.uniform1f(at.time, time);
      gl.uniform1f(at.over, over);
      gl.uniform1f(at.unfold, unfold);
      gl.uniform1f(at.cell, cell * scale / devicePixelRatio);
      if (paper) gl.enable(gl.DEPTH_TEST);
      else gl.disable(gl.DEPTH_TEST);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, paper ? MESH * MESH * 6 : 3, paper ? PLANES : 1);
    });
  }

  function frame(now) {
    request = 0;
    const ms = Math.min(50, now - last);
    last = now;
    if (still.matches) unfold = over = 0;
    else {
      time += ms / 1000;
      unfold = Math.max(0, Math.min(1, unfold + ms / UNFOLD * (leaving ? 1 : -1.3)));
      over += ((picker.classList.contains('over') ? 1 : 0) - over) * Math.min(1, ms * .006);
      // Draw fewer pixels on a computer that can't keep up, but not halfway through unfolding.
      pace = unfold ? 16 : pace + (ms - pace) * .04;
      if (pace > 36 && sharpness > .5) {
        sharpness = Math.max(.5, sharpness * .85);
        pace = 16;
      }
    }
    picker.style.setProperty('--words', Math.max(0, 1 - unfold * 4));
    draw();
    if (!still.matches) wake();
  }
  function wake() {
    if (gl && flying && !request) request = requestAnimationFrame(frame);
  }

  addEventListener('resize', wake);
  still.addEventListener('change', wake);
  canvas.addEventListener('webglcontextlost', e => e.preventDefault()); // so that it can come back
  canvas.addEventListener('webglcontextrestored', () => {
    programs = null;
    wake();
  });

  return {
    // Shows the sky. After sending, give the size of the grid's cells, and it folds
    // back up into the plane.
    fly(sent = 0) {
      flying = true;
      leaving = false;
      picker.inert = false;
      if (sent) {
        cell = sent;
        unfold = 1;
      }
      last = performance.now();
      document.body.classList.add('sky');
      wake();
    },
    stop() {
      flying = leaving = false;
      picker.inert = false;
      unfold = 0;
      cancelAnimationFrame(request);
      request = 0;
      document.body.classList.remove('sky');
    },
    // Unfolds the plane into cells of the size given, and resolves once it covers the page.
    leave(size) {
      if (!gl || !flying || still.matches || document.hidden) return Promise.resolve();
      cell = size;
      leaving = true;
      picker.inert = true;
      return new Promise(done => setTimeout(done, (1 - unfold) * UNFOLD + 50));
    },
  };
})();
