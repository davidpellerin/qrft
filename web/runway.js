// The runway behind the page for receiving a file: a paper plane coming in at dusk, which
// lands once the file has arrived. receive.js says when.
const runway = (() => {
  const LANDING = 1600; // ms

  const PLACE = `
    uniform float landed;  // from 0 to 1 as the plane comes down
    const float H = 1.6;   // the camera's height above the ground
    // Where the far end of the runway is, in window heights. In a wide window it makes room
    // for the words on the left.
    float horizon(float aspect) { return aspect < 1. ? .44 : .48; }
    float middle(float aspect) { return aspect < 1. ? 0. : aspect * .22; }`;

  const view = `${PLACE}
    out vec4 colour;
    void main() {
      vec2 p = gl_FragCoord.xy / size.y;
      float aspect = size.x / size.y, up = p.y - horizon(aspect), mid = aspect * .5 + middle(aspect);
      vec3 c = mix(vec3(1., .66, .34), vec3(.90, .42, .36), smoothstep(0., .13, up));
      c = mix(c, vec3(.30, .30, .47), smoothstep(.08, .30, up));
      c = mix(c, vec3(.055, .11, .24), smoothstep(.22, .55, up));
      c += vec3(.45, .25, .08) * exp(-5. * length((p - vec2(mid, horizon(aspect))) * vec2(.7, 1.6)));
      float streak = billow(vec2(p.x * 1.6 + time * .006, up * 11.));
      c = mix(c, vec3(.98, .52, .42), smoothstep(.52, .74, streak) * smoothstep(.02, .1, up) * smoothstep(.42, .16, up) * .6);
      for (int i = 0; i < 2; i++) { // hills
        float f = float(i), ridge = (.062 - .03 * f) * (.35 + billow(vec2(p.x * (3.2 + 2. * f) + f * 9. + 2., 1.)));
        c = mix(c, mix(vec3(.44, .27, .36), vec3(.16, .14, .25), f), smoothstep(ridge + .0015, ridge, up));
      }
      if (up < 0.) { // the ground: x across and w away
        float w = 1.1 * H / max(-up, .0005), x = (p.x - mid) * w / 1.1, far = smoothstep(4., 70., w);
        vec3 grass = vec3(.085, .105, .12) * (.75 + .5 * noise(vec2(x, w) * 3.));
        float wet = billow(vec2(x * 1.2, w * .35) + 3.);
        vec3 tar = vec3(.105, .11, .15) * (.85 + .3 * noise(vec2(x * 30., w * 12.)));
        tar += vec3(.95, .50, .32) * (.06 + .42 * smoothstep(.45, .75, wet)) * (.25 + .75 * smoothstep(3., 24., w)) * .8;
        float aa = w * .0022;
        c = mix(grass, tar, smoothstep(1.55 + aa, 1.55 - aa, abs(x)));
        float line = smoothstep(.035 + aa, .035 - aa, abs(abs(x) - 1.38)) + smoothstep(.07 + aa, .07 - aa, abs(x)) * step(.45, fract(w * .16));
        c = mix(c, vec3(.92, .90, .90), clamp(line, 0., 1.) * .8 * (1. - far));
        c = mix(c, vec3(.80, .45, .36), far * .55);
        c *= 1. - .62 * landed * smoothstep(1.25, .1, length(vec2(x, w - 6.3) / .9)); // the plane's shadow
      }
      // The lights chase towards the camera. Once the plane is down, they are all on and green.
      for (int i = 0; i < 18; i++) for (int k = -1; k < 2; k += 2) {
        float w = 4.4 + float(i) * 2.1;
        vec2 at = vec2(mid + 1.1 * float(k) * 1.68 / w, horizon(aspect) - 1.1 * H * .97 / w), d = p - at;
        float chase = pow(fract(time * .55 + float(i) / 18.), 5.);
        float on = mix(.28 + 1.1 * chase, 1., landed), r = .020 / sqrt(w) + .010 / w;
        vec3 tint = mix(vec3(1., .80, .42), vec3(.45, 1., .68), landed);
        c += tint * on * (r * r * .30 / (dot(d, d) + r * r * .10)) * .55;
        if (d.y < 0.) c += tint * on * .30 * exp(-abs(d.x) * 260.) * exp(d.y * 24.);
      }
      c += (hash(ivec2(gl_FragCoord.xy), 1) - .5) / 128.; // or the sky shows bands
      colour = vec4(c, 1);
    }`;

  const plane = `${PLACE} ${GLSL.FOLD}
    out vec3 spot;
    out vec2 paper;
    void main() {
      float aspect = size.x / size.y, t = time;
      bool tall = aspect < 1.;
      vec3 at = vec3(.14 * sin(t * .8), (tall ? -.28 : .05) + .10 * sin(t), tall ? -8.5 : -6.5);
      vec3 turned = vec3(.30 + .1 * sin(t * .5), .14 + .05 * cos(t), .12 * sin(t * .8 + .8)); // yaw, pitch, roll
      at = mix(at, vec3(0, -1.27, -6.3), landed);
      turned = mix(turned, vec3(.50, .06, .30), landed);
      spot = pose(fold(paper) * mix(.95, .9, landed), turned.x, turned.y, turned.z) + at;
      float w = -spot.z;
      gl_Position = vec4((spot.x * 2.2 / w + 2. * middle(aspect)) / aspect,
        spot.y * 2.2 / w + 2. * horizon(aspect) - 1., (w - 20.) / 20. * .99, 1);
    }`;

  const paper = `${GLSL.PAPER}
    out vec4 colour;
    void main() { colour = vec4(shade(vec3(.33, .27, .42), vec3(1., .90, .80), vec3(.25, .75, .45)), 1); }`;

  let down = false, since = 0; // since is how long ago it started landing, in ms
  const scene = makeScene($('runway'), [
    { vertex: GLSL.COVER, fragment: view, points: 3 },
    { vertex: plane, fragment: paper, points: SHEET, depth: true },
  ], ms => {
    since = !down ? 0 : still.matches ? LANDING : Math.min(LANDING, since + ms);
    return { landed: 1 - (1 - since / LANDING) ** 3 };
  });

  // The progress bar while receiving: the same runway, whose lights come on in pairs.
  // Drawn only when there is progress, so it takes next to nothing from decoding.
  const lights = $('lights'), PAIRS = 14;
  function progress(part) {
    const scale = Math.min(2, devicePixelRatio), w = lights.clientWidth, h = lights.clientHeight;
    const ctx = lights.getContext('2d');
    lights.width = Math.round(w * scale); // clears it too
    lights.height = Math.round(h * scale);
    ctx.scale(scale, scale);
    ctx.fillStyle = '#25252d';
    ctx.beginPath();
    for (const [x, y] of [[.47, 5], [.53, 5], [.88, h], [.12, h]]) ctx.lineTo(w * x, y);
    ctx.fill();
    for (let i = 0; i < PAIRS; i++) {
      const near = (i / (PAIRS - 1)) ** 1.7, y = 6 + near * (h - 15), r = 1.3 + 3 * near;
      const on = Math.max(0, Math.min(1, part * PAIRS - i));
      if (i % 2 && i < PAIRS - 1) { // the line down the middle
        ctx.fillStyle = '#85858f';
        ctx.fillRect(w / 2 - .5 - near * 2, y, 1 + near * 4, 1 + 5 * near);
      }
      for (const side of [-1, 1]) {
        const x = w / 2 + side * w * (.035 + .345 * near);
        const disc = (radius, colour, alpha) => {
          ctx.globalAlpha = alpha;
          ctx.fillStyle = colour;
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, 7);
          ctx.fill();
        };
        disc(r, '#5a5a66', 1);
        disc(r * 2.6, '#ffc86e', on * .18);
        disc(r * 1.7, '#ffc86e', on * .3);
        disc(r, '#fff0cf', on);
      }
    }
    ctx.globalAlpha = 1;
  }

  return {
    fly(landed) {
      down = landed;
      scene.start();
    },
    stop: scene.stop,
    progress,
  };
})();
