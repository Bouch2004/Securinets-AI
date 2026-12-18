// SwarmStage: ~65k particles simulated on the GPU (position + velocity textures).
//
// Every particle has a target point in the current shape (emblem, padlock, text...). A spring
// pulls it there, curl noise keeps it breathing, the cursor blows through it like wind, and a
// few global forces (vortex, bursts, jitter) are the swarm's moods. Switching shape = swapping
// the target texture: each particle flies from its old point to a random new one, which is
// what makes morphs look like a flock rather than a crossfade.
//
// The shape sits inside the last visible element with [data-badge-anchor]. With no anchor
// on screen, every particle drifts as dim dust across the whole view.

import * as THREE from 'three';
import { GPUComputationRenderer } from 'three/examples/jsm/misc/GPUComputationRenderer.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { emblemShape, lockShape, textShape, dustField, isDust } from './shapes.js';

const damp = (a, b, l, dt) => a + (b - a) * (1 - Math.exp(-l * dt));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const noiseGLSL = /* glsl */ `
  vec4 permute(vec4 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }
  vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
  float snoise(vec3 v) {
    const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
    const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
    vec3 i = floor(v + dot(v, C.yyy));
    vec3 x0 = v - i + dot(i, C.xxx);
    vec3 g = step(x0.yzx, x0.xyz);
    vec3 l = 1.0 - g;
    vec3 i1 = min(g.xyz, l.zxy);
    vec3 i2 = max(g.xyz, l.zxy);
    vec3 x1 = x0 - i1 + C.xxx;
    vec3 x2 = x0 - i2 + 2.0 * C.xxx;
    vec3 x3 = x0 - 1.0 + 3.0 * C.xxx;
    i = mod(i, 289.0);
    vec4 p = permute(permute(permute(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
    float n_ = 1.0 / 7.0;
    vec3 ns = n_ * D.wyz - D.xzx;
    vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
    vec4 x_ = floor(j * ns.z);
    vec4 y_ = floor(j - 7.0 * x_);
    vec4 x = x_ * ns.x + ns.yyyy;
    vec4 y = y_ * ns.x + ns.yyyy;
    vec4 h = 1.0 - abs(x) - abs(y);
    vec4 b0 = vec4(x.xy, y.xy);
    vec4 b1 = vec4(x.zw, y.zw);
    vec4 s0 = floor(b0) * 2.0 + 1.0;
    vec4 s1 = floor(b1) * 2.0 + 1.0;
    vec4 sh = -step(h, vec4(0.0));
    vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
    vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
    vec3 p0 = vec3(a0.xy, h.x);
    vec3 p1 = vec3(a0.zw, h.y);
    vec3 p2 = vec3(a1.xy, h.z);
    vec3 p3 = vec3(a1.zw, h.w);
    vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
    p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
    vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
    m = m * m;
    return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
  }
  vec3 curl(vec3 p) {
    const float e = 0.1;
    vec3 dx = vec3(e, 0.0, 0.0), dy = vec3(0.0, e, 0.0), dz = vec3(0.0, 0.0, e);
    float n1 = snoise(p + dy + vec3(17.1)), n2 = snoise(p - dy + vec3(17.1));
    float n3 = snoise(p + dz + vec3(31.7)), n4 = snoise(p - dz + vec3(31.7));
    float n5 = snoise(p + dz), n6 = snoise(p - dz);
    float n7 = snoise(p + dx + vec3(31.7)), n8 = snoise(p - dx + vec3(31.7));
    float n9 = snoise(p + dx + vec3(17.1)), n10 = snoise(p - dx + vec3(17.1));
    float n11 = snoise(p + dy), n12 = snoise(p - dy);
    return vec3((n1 - n2) - (n3 - n4), (n5 - n6) - (n7 - n8), (n9 - n10) - (n11 - n12)) / (2.0 * e);
  }
`;

const velFrag = /* glsl */ `
  uniform float uTime;
  uniform float uDt;
  uniform float uK;
  uniform float uNoise;
  uniform float uVortex;
  uniform float uBurst;
  uniform float uJitter;
  uniform float uMouseR;
  uniform vec3 uCenter;
  uniform float uScale;
  uniform vec2 uRot;
  uniform vec3 uMouse;     // world xy, z = strength
  uniform vec2 uMouseV;    // world velocity of the cursor
  uniform vec3 uBurstAt;
  uniform sampler2D uTarget;
  ${noiseGLSL}
  void main() {
    vec2 uv = gl_FragCoord.xy / resolution.xy;
    vec4 p = texture2D(texturePosition, uv);
    vec3 v = texture2D(textureVelocity, uv).xyz;
    vec4 tg = texture2D(uTarget, uv);
    float seed = p.w;
    bool dust = tg.w < 0.5;

    vec3 l = tg.xyz;
    float cy = cos(uRot.x), sy = sin(uRot.x), cx = cos(uRot.y), sx = sin(uRot.y);
    l = vec3(cy * l.x + sy * l.z, l.y, -sy * l.x + cy * l.z);
    l = vec3(l.x, cx * l.y - sx * l.z, sx * l.y + cx * l.z);
    vec3 target = dust ? tg.xyz : uCenter + l * uScale;

    float k = (dust ? 0.25 : uK) * mix(0.5, 1.5, fract(seed * 7.13));
    vec3 acc = (target - p.xyz) * k;
    acc -= v * (dust ? 0.9 : 1.5 * sqrt(k));

    // at rest the noise is a shimmer, not a flow: small enough that the shape stays sharp
    float nAmt = (dust ? 0.6 : uNoise) * mix(0.6, 1.4, fract(seed * 3.7));
    acc += curl(p.xyz * 0.45 + vec3(0.0, 0.0, uTime * 0.08)) * nAmt;

    // the AI is thinking: the swarm turns around its centre and lifts off the shape
    vec3 rc = p.xyz - uCenter;
    float rl = length(rc.xy) + 0.05;
    acc.xy += vec2(-rc.y, rc.x) / rl * uVortex * (dust ? 0.15 : 1.0) * 2.2;
    acc += curl(p.xyz * 1.3 + uTime * 0.4) * uVortex * 0.9;

    // the cursor: wind in the direction it moves, plus a push away from it
    vec2 md = p.xy - uMouse.xy;
    float f = exp(-dot(md, md) / (uMouseR * uMouseR)) * uMouse.z;
    acc.xy += normalize(md + 1e-5) * f * 6.0 + uMouseV * f * 2.5;
    acc.z += f * (fract(seed * 13.1) - 0.5) * 6.0;

    // bursts: everything thrown outward from a point
    vec3 bd = p.xyz - uBurstAt;
    acc += normalize(bd + 1e-5) * uBurst * mix(0.4, 1.6, fract(seed * 11.3)) / (0.6 + length(bd) * 0.4);

    acc += (vec3(fract(seed * 91.7 + uTime * 13.0), fract(seed * 47.3 - uTime * 17.0), 0.5) - 0.5) * uJitter * 40.0;

    v += acc * uDt;
    gl_FragColor = vec4(v, 1.0);
  }
`;

const posFrag = /* glsl */ `
  uniform float uDt;
  void main() {
    vec2 uv = gl_FragCoord.xy / resolution.xy;
    vec4 p = texture2D(texturePosition, uv);
    vec3 v = texture2D(textureVelocity, uv).xyz;
    gl_FragColor = vec4(p.xyz + v * uDt, p.w);
  }
`;

const pointVert = /* glsl */ `
  uniform sampler2D uPos;
  uniform sampler2D uVel;
  uniform sampler2D uTarget;
  uniform float uSize;
  uniform float uTime;
  attribute vec2 ref;
  varying float vSpeed;
  varying float vSeed;
  varying float vDust;
  void main() {
    vec4 p = texture2D(uPos, ref);
    vec3 v = texture2D(uVel, ref).xyz;
    vDust = 1.0 - texture2D(uTarget, ref).w;
    vSpeed = length(v);
    vSeed = p.w;
    vec4 mv = modelViewMatrix * vec4(p.xyz, 1.0);
    gl_Position = projectionMatrix * mv;
    float s = mix(0.55, 1.5, fract(p.w * 5.31)) * (vDust > 0.5 ? 0.8 : 1.0);
    gl_PointSize = uSize * s * (10.0 / -mv.z);
  }
`;

const pointFrag = /* glsl */ `
  uniform float uBright;
  uniform float uDim;
  uniform float uTime;
  uniform float uHot;
  varying float vSpeed;
  varying float vSeed;
  varying float vDust;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = smoothstep(0.5, 0.0, d);
    a *= a;
    // speed is temperature: resting particles are deep red, fast ones burn to white
    float sp = vSpeed + uHot * 1.5;
    vec3 c = mix(vec3(0.45, 0.0, 0.015), vec3(0.88, 0.02, 0.0), smoothstep(0.0, 0.5, sp));
    c = mix(c, vec3(1.0, 0.28, 0.2), smoothstep(0.9, 3.0, sp));
    c = mix(c, vec3(1.0, 0.86, 0.82), smoothstep(3.5, 8.0, sp));
    // a few glints
    float glint = step(0.985, fract(vSeed * 37.0)) * (0.5 + 0.5 * sin(uTime * 3.0 + vSeed * 50.0));
    c += vec3(1.0, 0.5, 0.45) * glint * 0.8;
    float b = uBright * (vDust > 0.5 ? 0.35 : 1.0) * uDim;
    gl_FragColor = vec4(c * a * b, 1.0);
  }
`;

// Behind the swarm: the smoke the embers make. It rises slowly, is lit red from inside by the
// swarm (with faint rays breaking out of it), and the cursor stirs it like a hand through smoke.
const hazeVert = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.999, 1.0); }
`;
const hazeFrag = /* glsl */ `
  uniform float uTime;
  uniform vec2 uRes;
  uniform vec2 uMouse;
  uniform vec2 uMouseV;
  uniform float uStir;
  uniform vec2 uFire;      // swarm centre, px
  uniform float uFireR;    // swarm size, px
  uniform float uHeat;
  uniform float uDim;
  varying vec2 vUv;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.03 + 7.1; a *= 0.5; }
    return v;
  }
  void main() {
    vec2 px = vUv * uRes;
    // the cursor stirs: a swirl around it, dragged along with its motion
    vec2 md = px - uMouse;
    float mf = exp(-dot(md, md) / (uRes.y * uRes.y * 0.02)) * uStir;
    float ang = mf * 2.4;
    md = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * md;
    vec2 spx = uMouse + md - uMouseV * mf * 0.06;
    spx = mix(px, spx, step(0.0001, uStir));

    vec2 p = spx / uRes.y * 2.2;
    float t = uTime * (0.05 + uHeat * 0.08);
    p.y -= t * 1.4;                                   // smoke rises
    vec2 q = vec2(fbm(p + vec2(0.0, t)), fbm(p + vec2(5.2, 1.3) - t * 0.5));
    float smoke = fbm(p + 2.4 * q);
    smoke = smoothstep(0.3, 0.9, smoke);

    // light from the fire: falls off with distance, with rays breaking out through the smoke
    vec2 fd = px - uFire;
    float dist = length(fd) / max(uFireR, 1.0);
    float a = atan(fd.y, fd.x);
    float rays = fbm(vec2(a * 3.0, uTime * 0.15)) * fbm(vec2(a * 9.0 + 3.0, -uTime * 0.1));
    float light = 1.2 / (1.0 + dist * dist * 1.6) + smoothstep(0.2, 0.5, rays) * 0.9 / (1.0 + dist * 0.8);
    light *= 0.75 + uHeat * 0.35;

    vec3 ash = vec3(0.022, 0.016, 0.016);
    vec3 lit = mix(vec3(0.35, 0.025, 0.01), vec3(0.85, 0.22, 0.06), smoothstep(0.6, 1.6, light));
    vec3 col = smoke * (ash + lit * light * 0.55);
    col *= mix(0.55, 1.0, uDim);
    gl_FragColor = vec4(col, 1.0);
  }
`;

export class SwarmStage {
  constructor(canvas) {
    this.canvas = canvas;
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setClearColor(0x050203, 1);
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    const small = Math.min(window.innerWidth, window.innerHeight) < 600;
    this.S = small ? 160 : 256; // texture side: S*S particles
    this.N = this.S * this.S;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
    this.camera.position.set(0, 0, 10);

    this.s = { dim: 1, active: 0, k: 0.2, noise: 0.35, vortex: 0, burst: 0, jitter: 0, scale: 1, cx: 0, cy: 0, rx: 0, ry: 0, hot: 0, mouseOn: 0 };
    this.t = { dim: 1, active: 0, k: 7 };
    this.mouse = { x: -9999, y: -9999, wx: 0, wy: 0, vx: 0, vy: 0, px: 0, py: 0, on: false };
    this.burstAt = new THREE.Vector3();
    this.hover = false;
    this.override = null; // { shape, anchorless }

    this.resize = this.resize.bind(this);
    this.measure();
    this.buildSim();
    this.buildHaze();
    this.buildPoints();

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.9, 0.3, 0.25);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.onMove = this.onMove.bind(this);
    window.addEventListener('pointermove', this.onMove, { passive: true });
    window.addEventListener('pointerdown', this.onMove, { passive: true });
    this.onLeave = () => { this.mouse.on = false; };
    document.addEventListener('pointerleave', this.onLeave);
    this.ro = new ResizeObserver(this.resize);
    this.ro.observe(canvas);
    this.resize();

    this.clock = new THREE.Clock();
    this.running = true;
    this.frame = this.frame.bind(this);
    this.raf = requestAnimationFrame(this.frame);
  }

  measure() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.w = w; this.h = h;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.hW = 2 * this.camera.position.z * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    this.wW = this.hW * this.camera.aspect;
  }

  // ------------------------------------------------------------------------------ build
  buildSim() {
    const S = this.S;
    this.gpu = new GPUComputationRenderer(S, S, this.renderer);
    if (!this.renderer.extensions.has('EXT_color_buffer_float')) this.gpu.setDataType(THREE.HalfFloatType);
    const pos0 = this.gpu.createTexture();
    const vel0 = this.gpu.createTexture();
    const p = pos0.image.data;
    for (let i = 0; i < this.N; i++) {
      // start as a wide, deep cloud
      const r = 4 + Math.random() * 9, th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1);
      p[i * 4] = r * Math.sin(ph) * Math.cos(th);
      p[i * 4 + 1] = r * Math.sin(ph) * Math.sin(th);
      p[i * 4 + 2] = r * Math.cos(ph) - 4;
      p[i * 4 + 3] = Math.random();
    }
    this.velVar = this.gpu.addVariable('textureVelocity', velFrag, vel0);
    this.posVar = this.gpu.addVariable('texturePosition', posFrag, pos0);
    this.gpu.setVariableDependencies(this.velVar, [this.posVar, this.velVar]);
    this.gpu.setVariableDependencies(this.posVar, [this.posVar, this.velVar]);

    this.target = this.makeTargetTexture();
    this.velU = this.velVar.material.uniforms;
    Object.assign(this.velU, {
      uTime: { value: 0 }, uDt: { value: 0.016 }, uK: { value: 0.2 }, uNoise: { value: 0.35 },
      uVortex: { value: 0 }, uBurst: { value: 0 }, uJitter: { value: 0 }, uMouseR: { value: 0.5 },
      uCenter: { value: new THREE.Vector3() }, uScale: { value: 1 }, uRot: { value: new THREE.Vector2() },
      uMouse: { value: new THREE.Vector3() }, uMouseV: { value: new THREE.Vector2() },
      uBurstAt: { value: new THREE.Vector3() }, uTarget: { value: this.target },
    });
    this.posVar.material.uniforms.uDt = { value: 0.016 };
    const err = this.gpu.init();
    if (err) throw new Error(err);
  }

  makeTargetTexture() {
    const t = new THREE.DataTexture(new Float32Array(this.N * 4), this.S, this.S, THREE.RGBAFormat, THREE.FloatType);
    t.needsUpdate = true;
    return t;
  }

  buildHaze() {
    this.hazeMat = new THREE.ShaderMaterial({
      vertexShader: hazeVert, fragmentShader: hazeFrag, depthTest: false, depthWrite: false,
      uniforms: {
        uTime: { value: 0 }, uRes: { value: new THREE.Vector2(1, 1) }, uMouse: { value: new THREE.Vector2(-9999, -9999) },
        uMouseV: { value: new THREE.Vector2() }, uStir: { value: 0 }, uFire: { value: new THREE.Vector2() },
        uFireR: { value: 100 }, uHeat: { value: 0 }, uDim: { value: 1 },
      },
    });
    const haze = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.hazeMat);
    haze.frustumCulled = false;
    haze.renderOrder = -1;
    this.scene.add(haze);
  }

  buildPoints() {
    const g = new THREE.BufferGeometry();
    const ref = new Float32Array(this.N * 2);
    for (let i = 0; i < this.N; i++) {
      ref[i * 2] = ((i % this.S) + 0.5) / this.S;
      ref[i * 2 + 1] = (Math.floor(i / this.S) + 0.5) / this.S;
    }
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.N * 3), 3));
    g.setAttribute('ref', new THREE.BufferAttribute(ref, 2));
    this.pointMat = new THREE.ShaderMaterial({
      vertexShader: pointVert,
      fragmentShader: pointFrag,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uPos: { value: null }, uVel: { value: null }, uTarget: { value: this.target },
        uSize: { value: 2.2 }, uTime: { value: 0 }, uBright: { value: 0.85 }, uDim: { value: 1 }, uHot: { value: 0 },
      },
    });
    this.points = new THREE.Points(g, this.pointMat);
    this.points.frustumCulled = false;
    this.scene.add(this.points);
  }

  async ready() {
    await Promise.all([
      document.fonts.load('800 60px "Bricolage Grotesque Variable"'),
      document.fonts.load('700 60px "JetBrains Mono Variable"'),
    ]).catch(() => {});
    this.shapes = {
      emblem: emblemShape(this.N),
      lock: lockShape(this.N, false),
      lockOpen: lockShape(this.N, true),
    };
    this.dust = dustField(this.N, this.wW, this.hW);
    this.setShape('emblem');
  }

  // write a shape (with the dust particles mixed in) into the target texture
  writeTarget(shape) {
    const d = this.target.image.data;
    const all = shape === 'dust';
    const src = all ? null : (typeof shape === 'string' ? this.shapes[shape] : shape);
    for (let i = 0; i < this.N; i++) {
      const from = all || isDust(i) ? this.dust : src;
      d[i * 4] = from[i * 4]; d[i * 4 + 1] = from[i * 4 + 1]; d[i * 4 + 2] = from[i * 4 + 2];
      d[i * 4 + 3] = all || isDust(i) ? 0 : 1;
    }
    this.target.needsUpdate = true;
  }

  setShape(shape) {
    this.shapeName = typeof shape === 'string' ? shape : 'custom';
    this.writeTarget(shape);
  }

  // ------------------------------------------------------------------------------ layout
  resize() {
    this.measure();
    this.renderer.setSize(this.w, this.h, false);
    this.composer.setPixelRatio(this.dpr);
    this.composer.setSize(this.w, this.h);
    this.pointMat.uniforms.uSize.value = (this.w < 700 ? 2.6 : 2.2) * this.dpr;
    if (this.dust) {
      this.dust = dustField(this.N, this.wW, this.hW);
      this.writeTarget(this.anchorless ? 'dust' : this.currentShape());
    }
  }
  currentShape() { return this.lastShape || 'emblem'; }

  toWorld(px, py) { return [(px / this.w - 0.5) * this.wW, -(py / this.h - 0.5) * this.hW]; }

  anchor() {
    let el = null;
    for (const e of document.querySelectorAll('[data-badge-anchor]')) {
      const r = e.getBoundingClientRect();
      if (r.width > 20 && r.height > 20 && getComputedStyle(e).display !== 'none') el = e;
    }
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const fill = parseFloat(el.dataset.badgeFill || '0.8');
    const [cx, cy] = this.toWorld(r.left + r.width / 2, r.top + r.height / 2);
    const scale = Math.min((r.height * fill / this.h) * this.hW, (r.width * fill / this.w) * this.wW / 1.4);
    return { cx, cy, scale };
  }

  onMove(e) {
    const m = this.mouse;
    m.x = e.clientX; m.y = e.clientY; m.on = true;
    const [wx, wy] = this.toWorld(e.clientX, e.clientY);
    m.wx = wx; m.wy = wy;
  }

  // ------------------------------------------------------------------------------ moods
  setDim(v) { this.t.dim = v; }
  setActivity(v) { this.t.active = v; }
  burst(strength = 6, at) {
    this.s.burst = Math.max(this.s.burst, strength);
    this.burstAt.set(at?.x ?? this.s.cx, at?.y ?? this.s.cy, 0);
  }
  nudge() { this.s.jitter = Math.min(0.25, this.s.jitter + 0.06); }
  token() { this.s.hot = Math.min(1, this.s.hot + 0.12); this.burst(1.2); }
  pulse(v = 0.6) { this.burst(4 * v); this.s.hot = Math.min(1.2, this.s.hot + v); }
  shiver() { this.s.jitter = 1; }
  impulse() { this.burst(3); }
  spinBy() { this.s.ry += Math.PI * 2; }
  setUV() {}
  setTeam(name) { this.team = name; }
  clearTeam() { this.team = null; this.lastShape = 'emblem'; this.setShape('emblem'); }

  async meltdown() {
    this.burst(14);
    this.s.hot = 1.5;
    this.s.k = 0;
    await wait(900);
  }

  // spell anything for a while, then go back to the logo
  async say(text, ms = 2600) {
    const shape = textShape(this.N, text, { mono: /[{}_0-9]/.test(text) });
    this.lastShape = shape;
    this.setShape(shape);
    this.burst(3);
    await wait(ms);
    this.lastShape = 'emblem';
    this.setShape('emblem');
  }

  // intro: the cloud condenses into the emblem
  async intro() {
    this.s.k = 0.05;
    this.t.k = 7;
    this.setShape('emblem');
    await wait(1900);
    this.burst(2.5);
  }

  // login: the token is being checked -> a padlock
  lock() {
    this.lastShape = 'lock';
    this.lockedAt = performance.now();
    this.setShape('lock');
    this.burst(3);
  }
  unlockFailed() {
    this.shiver();
    setTimeout(() => { this.lastShape = 'emblem'; this.setShape('emblem'); }, 900);
  }
  async grant(team) {
    this.team = team;
    if (this.lastShape !== 'lock') this.lock();
    // let the padlock be seen: it holds closed for at least 1.6s, then opens and holds again
    await wait(Math.max(0, 1600 - (performance.now() - this.lockedAt)));
    this.lastShape = 'lockOpen';
    this.setShape('lockOpen');
    this.burst(1.5); // the click
    await wait(2000);
    this.burst(8);
    this.s.hot = 0.8;
    const name = textShape(this.N, team);
    this.lastShape = name;
    this.setShape(name);
    await wait(1900);
    this.lastShape = 'emblem';
    this.setShape('emblem');
    this.burst(4);
  }

  // ------------------------------------------------------------------------------ frame
  frame() {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.frame);
    if (document.hidden) { this.clock.getDelta(); return; }
    const dt = Math.min(this.clock.getDelta(), 1 / 30);
    if (dt < 1e-4 || !this.shapes) return;
    const time = this.clock.elapsedTime;
    const s = this.s, t = this.t, m = this.mouse;

    s.dim = damp(s.dim, t.dim, 3, dt);
    s.active = damp(s.active, t.active, 2.5, dt);
    s.k = damp(s.k, t.k, 0.9, dt);
    s.burst = damp(s.burst, 0, 7, dt);
    s.jitter = damp(s.jitter, 0, 5, dt);
    s.hot = damp(s.hot, 0, 1.8, dt);

    const a = this.anchor();
    const anchorless = !a;
    if (anchorless !== this.anchorless) {
      this.anchorless = anchorless;
      this.writeTarget(anchorless ? 'dust' : this.currentShape());
    }
    if (a) {
      s.cx = damp(s.cx, a.cx, 3, dt);
      s.cy = damp(s.cy, a.cy, 3, dt);
      s.scale = damp(s.scale, a.scale, 3, dt);
    }

    // the shape turns a little toward the cursor, and breathes
    const motion = this.reduced ? 0.3 : 1;
    const tx = m.on ? (m.wx - s.cx) / this.wW * 0.9 : 0;
    const ty = m.on ? -(m.wy - s.cy) / this.hW * 0.6 : 0;
    s.rx = damp(s.rx, tx * motion + Math.sin(time * 0.4) * 0.12 * motion, 2, dt);
    s.ry = damp(s.ry, ty * motion, 2, dt);

    // cursor velocity in world units
    const mvx = (m.wx - m.px) / dt, mvy = (m.wy - m.py) / dt;
    m.vx = damp(m.vx, mvx, 12, dt); m.vy = damp(m.vy, mvy, 12, dt);
    m.px = m.wx; m.py = m.wy;
    s.mouseOn = damp(s.mouseOn, m.on ? 1 : 0, 6, dt);

    const u = this.velU;
    u.uTime.value = time;
    u.uDt.value = dt;
    this.posVar.material.uniforms.uDt.value = dt;
    u.uK.value = s.k * (1 - s.active * 0.35);
    u.uNoise.value = (0.12 + s.active * 0.55) * motion;
    u.uVortex.value = s.active * 0.55 * motion;
    u.uBurst.value = s.burst;
    u.uJitter.value = s.jitter;
    u.uBurstAt.value.copy(this.burstAt);
    u.uCenter.value.set(s.cx, s.cy, 0);
    u.uScale.value = s.scale;
    u.uRot.value.set(s.rx, s.ry);
    u.uMouse.value.set(m.wx, m.wy, s.mouseOn * Math.min(1, 0.25 + Math.hypot(m.vx, m.vy) * 0.08));
    u.uMouseV.value.set(Math.max(-8, Math.min(8, m.vx)), Math.max(-8, Math.min(8, m.vy)));
    u.uMouseR.value = Math.max(0.25, s.scale * 0.22);
    this.gpu.compute();

    const pu = this.pointMat.uniforms;
    pu.uPos.value = this.gpu.getCurrentRenderTarget(this.posVar).texture;
    pu.uVel.value = this.gpu.getCurrentRenderTarget(this.velVar).texture;
    pu.uTime.value = time;
    pu.uDim.value = s.dim;
    pu.uHot.value = Math.min(1, s.hot) * 0.6 + s.active * 0.25;
    const hz = this.hazeMat.uniforms;
    hz.uTime.value = time;
    hz.uRes.value.set(this.w * this.dpr, this.h * this.dpr);
    hz.uMouse.value.set(m.x * this.dpr, (this.h - m.y) * this.dpr);
    const pxPerWorld = (this.h * this.dpr) / this.hW;
    hz.uMouseV.value.set(m.vx * pxPerWorld, m.vy * pxPerWorld);
    this.stir = damp(this.stir || 0, s.mouseOn * Math.min(1, Math.hypot(m.vx, m.vy) * 0.25), 3, dt);
    hz.uStir.value = this.stir;
    if (this.anchorless) {
      hz.uFireR.value = damp(hz.uFireR.value, 1, 2, dt);
    } else {
      hz.uFire.value.set((s.cx / this.wW + 0.5) * this.w * this.dpr, (s.cy / this.hW + 0.5) * this.h * this.dpr);
      hz.uFireR.value = s.scale * 0.6 * pxPerWorld;
    }
    hz.uHeat.value = s.active + Math.min(1, s.hot) * 0.5;
    hz.uDim.value = s.dim;
    this.bloom.strength = 0.75 + s.active * 0.2 + s.hot * 0.2;

    this.composer.render(dt);
  }

  destroy() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerdown', this.onMove);
    document.removeEventListener('pointerleave', this.onLeave);
    this.gpu.dispose?.();
    this.renderer.dispose();
  }
}
