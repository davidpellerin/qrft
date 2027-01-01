// The sky behind the page for choosing a file: a paper plane among clouds.
// send.js says when to fly.
const sky = (() => {
  const PLANES = 20; // the first is the large one
  const canvas = $('sky'), picker = $('picker');

  const clouds = `
    out vec4 colour;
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
    }`;

  const planes = `${GLSL.FOLD}
    uniform float over; // 1 while a file is dragged over the page
    out vec3 spot;
    out vec2 paper;
    flat out float haze;
    void main() {
      int i = gl_InstanceID;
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
      vec3 p = pose(fold(paper) * scale, yaw, pitch, roll);
      spot = p + at;
      haze = i == 0 ? 0. : smoothstep(8., 30., -at.z);

      float w = -spot.z;
      gl_Position = vec4(spot.x * 2.2 / aspect / w, spot.y * 2.2 / w, (w - 20.) / 20. * .99, 1);
    }`;

  const paper = `${GLSL.PAPER}
    flat in float haze;
    out vec4 colour;
    void main() {
      vec3 c = shade(vec3(.50, .58, .78), vec3(1., .995, .98), vec3(.15, .85, .5));
      colour = vec4(mix(c, vec3(.80, .87, .95), haze * .72), 1);
    }`;

  let over = 0;
  const scene = makeScene(canvas, [
    { vertex: GLSL.COVER, fragment: clouds, points: 3 },
    { vertex: planes, fragment: paper, points: SHEET, copies: PLANES, depth: true },
  ], ms => {
    if (still.matches) over = 0;
    else over += ((picker.classList.contains('over') ? 1 : 0) - over) * Math.min(1, ms * .006);
    return { over };
  });
  return { fly: scene.start, stop: scene.stop };
})();
