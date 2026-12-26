// Flock 3D — Opt-in AAA Enhanced Graphics Pipeline (Core-Spec WebGPU)
// Lazy-initialized ONLY when the user enables Ultra GFX.
// Zero optional WebGPU features required: rgba16float + depth24plus + rgba8unorm only.

import { BIRD_STRIDE, TREE_SEG_STRIDE, FISH_STRIDE, FISHER_LEN, BOAT_POS, BOAT_YAW, BOBBER_WORLD, LANTERN_WORLD } from './flock_constants.js';

const PI = Math.PI;

// Exact 9 tree trunk world (x, z) positions matching examples/flock/sim.blood generate_trees
const TREE_ROOTS_XZ = [
  [-34.0, 1.5],
  [-26.5, -3.4],
  [-17.2, 2.4],
  [-8.8, -1.6],
  [-1.2, 1.1],
  [6.6, -1.2],
  [2.2, -9.8],
  [16.8, 0.9],
  [25.4, 3.0],
];

// AAA Uniform layout: 116 floats = 464 bytes (16-byte aligned)
// [0..15]    viewProj (mat4, jittered for main scene pass)
// [16..31]   invViewProj (mat4, inverse of jittered viewProj)
// [32..47]   prevViewProj (mat4, previous frame unjittered viewProj)
// [48..63]   unjitViewProj (mat4, current frame unjittered viewProj)
// [64..79]   invUnjitViewProj (mat4, inverse of current unjittered viewProj)
// [80..83]   camTime (xyz = cameraPos, w = time)
// [84..87]   sunHawk (xyz = sunDir, w = hawkActive)
// [88..91]   viewport (w, h, fogDensity, followBirdIdx)
// [92..95]   fisherA (rodBend, bobberY, armPose, splashPulse)
// [96..99]   fisherB (bobberX, bobberZ, splashX, splashZ)
// [100..103] flightFx (speedFx, diveFx, windX, windZ)
// [104..107] flightVel (relVelX, relVelY, relVelZ, streakAlpha)
// [108..111] jitterInfo (currJitNdcX, currJitNdcY, prevJitNdcX, prevJitNdcY)
// [112..115] aaaParams (frameIndex, resetHistory, nearPlane, farPlane)
const AAA_UNIFORM_FLOATS = 116;
const AAA_UNIFORM_BYTES = AAA_UNIFORM_FLOATS * 4;

const ALPHA_BLEND = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

// 8-sample Halton(2, 3) sequence centered in [-0.5, 0.5]
const HALTON_8 = (() => {
  const radInv = (idx, base) => {
    let f = 1.0;
    let r = 0.0;
    let i = idx;
    while (i > 0) {
      f /= base;
      r += f * (i % base);
      i = Math.floor(i / base);
    }
    return r;
  };
  const out = [];
  for (let i = 1; i <= 8; i++) {
    out.push([radInv(i, 2) - 0.5, radInv(i, 3) - 0.5]);
  }
  return out;
})();

function nextPow2(n) {
  let v = Math.max(n | 0, 32);
  v -= 1;
  v |= v >> 1;
  v |= v >> 2;
  v |= v >> 4;
  v |= v >> 8;
  v |= v >> 16;
  return v + 1;
}

function ensureSlot(device, slot, neededFloats) {
  if (neededFloats <= slot.floats) return false;
  const nextFloats = nextPow2(neededFloats);
  const old = slot.buffer;
  slot.buffer = device.createBuffer({
    label: slot.label,
    size: nextFloats * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  slot.floats = nextFloats;
  if (old && typeof old.destroy === 'function') old.destroy();
  return true;
}

// ── CPU Procedural PBR Material Map Generator (256x256, 4-layer 2d-array) ────

function fract(x) { return x - Math.floor(x); }
function hash2i(ix, iy, period, seed) {
  const x = ((ix % period) + period) % period;
  const y = ((iy % period) + period) % period;
  const n = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453123;
  return fract(n);
}
function tileNoise(u, v, period, seed) {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3.0 - 2.0 * fx);
  const sy = fy * fy * (3.0 - 2.0 * fy);
  const a = hash2i(ix, iy, period, seed);
  const b = hash2i(ix + 1, iy, period, seed);
  const c = hash2i(ix, iy + 1, period, seed);
  const d = hash2i(ix + 1, iy + 1, period, seed);
  return (a + (b - a) * sx) + ((c - a) + (a - b - c + d) * sx) * sy;
}
function tileFbm(u, v, basePeriod, octaves, seed) {
  let sum = 0.0;
  let amp = 0.5;
  let norm = 0.0;
  let p = basePeriod;
  for (let i = 0; i < octaves; i++) {
    sum += amp * tileNoise(u, v, p, seed + i * 19.31);
    norm += amp;
    amp *= 0.5;
    p *= 2;
  }
  return sum / norm;
}

function generateProceduralPBRTextures(device) {
  const S = 256;
  const LAYERS = 4;
  const normalData = new Uint8Array(S * S * 4 * LAYERS);
  const roughAoData = new Uint8Array(S * S * 4 * LAYERS);
  const heightBuf = new Float32Array(S * S);

  const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
  const toU8 = (x) => Math.max(0, Math.min(255, Math.round(x * 255)));

  const bakeLayer = (layer, strength, sampleFn) => {
    const baseOff = layer * S * S * 4;
    for (let y = 0; y < S; y++) {
      const v = y / S;
      for (let x = 0; x < S; x++) {
        const u = x / S;
        const r = sampleFn(u, v, x, y);
        heightBuf[y * S + x] = r.h;
        const i = baseOff + (y * S + x) * 4;
        roughAoData[i + 0] = toU8(clamp01(r.rough));
        roughAoData[i + 1] = toU8(clamp01(r.sheen));
        roughAoData[i + 2] = toU8(clamp01(r.ao));
        roughAoData[i + 3] = toU8(clamp01(r.h));
      }
    }
    for (let y = 0; y < S; y++) {
      const ym = (y - 1 + S) % S;
      const yp = (y + 1) % S;
      for (let x = 0; x < S; x++) {
        const xm = (x - 1 + S) % S;
        const xp = (x + 1) % S;
        const dx = (heightBuf[y * S + xp] - heightBuf[y * S + xm]) * strength;
        const dy = (heightBuf[yp * S + x] - heightBuf[ym * S + x]) * strength;
        let nx = -dx;
        let ny = -dy;
        let nz = 1.0;
        const inv = 1.0 / Math.hypot(nx, ny, nz);
        nx *= inv; ny *= inv; nz *= inv;
        const i = baseOff + (y * S + x) * 4;
        normalData[i + 0] = toU8(nx * 0.5 + 0.5);
        normalData[i + 1] = toU8(ny * 0.5 + 0.5);
        normalData[i + 2] = toU8(nz * 0.5 + 0.5);
        normalData[i + 3] = 255;
      }
    }
  };

  // Layer 0: Deep furrowed tree bark (anisotropic vertical ridges)
  bakeLayer(0, 7.5, (u, v) => {
    const warp = tileFbm(u, v, 4, 3, 1.3) * 0.08;
    const ridge1 = Math.sin((u + warp) * PI * 2 * 11.0);
    const ridge2 = Math.sin((u - warp * 0.7) * PI * 2 * 23.0 + tileNoise(u, v, 8, 5.1) * 2.5);
    const grain = tileFbm(u * 1.0, v * 0.5, 16, 3, 7.7);
    const crack = Math.pow(Math.max(0.0, 0.5 - ridge1 * 0.5), 2.2);
    const h = clamp01(0.56 + ridge1 * 0.24 + ridge2 * 0.10 + (grain - 0.5) * 0.22 - crack * 0.34);
    return {
      h,
      rough: clamp01(0.80 + crack * 0.16 + (1.0 - grain) * 0.08),
      sheen: 0.04,
      ao: clamp01(0.32 + h * 0.68),
    };
  });

  // Layer 1: Mossy loam / earth / grass tufts
  bakeLayer(1, 5.2, (u, v) => {
    const macro = tileFbm(u, v, 4, 4, 11.2);
    const tufts = tileFbm(u, v, 16, 3, 21.7);
    const blades = tileNoise(u, v, 64, 33.4);
    const pebble = Math.max(0.0, tileNoise(u, v, 24, 41.9) - 0.78) * 3.2;
    const h = clamp01(macro * 0.42 + tufts * 0.34 + blades * 0.16 + pebble * 0.22);
    const mossMask = clamp01((macro - 0.35) * 2.2);
    return {
      h,
      rough: clamp01(0.92 - mossMask * 0.14 - pebble * 0.18),
      sheen: clamp01(0.18 + mossMask * 0.36),
      ao: clamp01(0.45 + h * 0.55),
    };
  });

  // Layer 2: Weathered wooden boat planks & grain
  bakeLayer(2, 6.0, (u, v) => {
    const plankCount = 8;
    const pv = v * plankCount;
    const pIdx = Math.floor(pv);
    const pFrac = pv - pIdx;
    const seamDist = Math.min(pFrac, 1.0 - pFrac);
    const seam = seamDist < 0.045 ? seamDist / 0.045 : 1.0;
    const grain = tileFbm(u + pIdx * 0.17, v * 2.0, 8, 4, 51.3 + pIdx * 3.7);
    const ring = 0.5 + 0.5 * Math.sin((pFrac * 6.0 + grain * 4.2) * PI * 2);
    const nailU = fract(u * 2.0 + (pIdx % 2) * 0.5);
    const nail = Math.hypot(nailU - 0.06, pFrac - 0.22) < 0.032 || Math.hypot(nailU - 0.06, pFrac - 0.78) < 0.032 ? 1.0 : 0.0;
    const h = clamp01((0.35 + ring * 0.28 + grain * 0.25) * (0.28 + 0.72 * seam) - nail * 0.35);
    return {
      h,
      rough: clamp01(0.56 + (1.0 - ring) * 0.18 + (1.0 - seam) * 0.22 + nail * 0.10),
      sheen: nail > 0.5 ? 0.65 : 0.08,
      ao: clamp01((0.38 + 0.62 * seam) * (0.72 + 0.28 * grain) - nail * 0.25),
    };
  });

  // Layer 3: Fine feather barbules / iridescent scales
  bakeLayer(3, 4.5, (u, v) => {
    const rows = 16;
    const cols = 12;
    const ry = v * rows;
    const rowIdx = Math.floor(ry);
    const fy = ry - rowIdx;
    const rx = u * cols + (rowIdx & 1) * 0.5;
    const fx = fract(rx) - 0.5;
    const scaleDist = Math.hypot(fx * 1.15, fy - 0.35);
    const scaleRidge = clamp01(1.0 - scaleDist * 1.55);
    const barb = 0.5 + 0.5 * Math.sin((u * 64.0 + Math.abs(fx) * 18.0 - fy * 6.0) * PI);
    const h = clamp01(scaleRidge * 0.62 + barb * 0.26 + tileNoise(u, v, 32, 77.1) * 0.12);
    return {
      h,
      rough: clamp01(0.30 + (1.0 - scaleRidge) * 0.26 + (1.0 - barb) * 0.08),
      sheen: clamp01(0.45 + scaleRidge * 0.48),
      ao: clamp01(0.48 + scaleRidge * 0.42 + barb * 0.10),
    };
  });

  const desc = {
    size: [S, S, LAYERS],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  };
  const pbrNormalTex = device.createTexture({ label: 'aaa-pbr-normal', ...desc });
  const pbrRoughAoTex = device.createTexture({ label: 'aaa-pbr-rough-ao', ...desc });

  device.queue.writeTexture(
    { texture: pbrNormalTex },
    normalData,
    { bytesPerRow: S * 4, rowsPerImage: S },
    [S, S, LAYERS],
  );
  device.queue.writeTexture(
    { texture: pbrRoughAoTex },
    roughAoData,
    { bytesPerRow: S * 4, rowsPerImage: S },
    [S, S, LAYERS],
  );

  return { pbrNormalTex, pbrRoughAoTex };
}

// ── Shared WGSL Prelude ──────────────────────────────────────────────────────

const AAA_COMMON_WGSL = /* wgsl */ `
struct AAAUniforms {
  viewProj : mat4x4<f32>,
  invViewProj : mat4x4<f32>,
  prevViewProj : mat4x4<f32>,
  unjitViewProj : mat4x4<f32>,
  invUnjitViewProj : mat4x4<f32>,
  camTime : vec4<f32>,
  sunHawk : vec4<f32>,
  viewport : vec4<f32>,
  fisherA : vec4<f32>,
  fisherB : vec4<f32>,
  flightFx : vec4<f32>,
  flightVel : vec4<f32>,
  jitterInfo : vec4<f32>,
  aaaParams : vec4<f32>,
}

@group(0) @binding(0) var<uniform> u : AAAUniforms;

const PI : f32 = 3.14159265;
const TWO_PI : f32 = 6.28318531;
const LANTERN_POS : vec3<f32> = vec3<f32>(${LANTERN_WORLD[0].toFixed(3)}, 0.90, ${LANTERN_WORLD[1].toFixed(3)});

fn hash11(p_in : f32) -> f32 {
  var p = fract(p_in * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

fn hash21(p_in : vec2<f32>) -> f32 {
  var p = fract(p_in * vec2<f32>(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

fn rot2(p : vec2<f32>) -> vec2<f32> {
  return vec2<f32>(0.80 * p.x - 0.60 * p.y, 0.60 * p.x + 0.80 * p.y);
}

fn noise2(p : vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let s = f * f * (3.0 - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2<f32>(1.0, 0.0));
  let c = hash21(i + vec2<f32>(0.0, 1.0));
  let d = hash21(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, s.x), mix(c, d, s.x), s.y);
}

fn fbm(p_in : vec2<f32>) -> f32 {
  var v = 0.0;
  var a = 0.5;
  var p = p_in;
  for (var i = 0; i < 4; i++) {
    v += a * noise2(p);
    p = rot2(p) * 2.05 + vec2<f32>(17.1, 31.7);
    a *= 0.5;
  }
  return v;
}

fn fbm5(p_in : vec2<f32>) -> f32 {
  var v = 0.0;
  var a = 0.5;
  var p = p_in;
  for (var i = 0; i < 5; i++) {
    v += a * noise2(p);
    p = rot2(p) * 2.07 + vec2<f32>(19.3, 37.1);
    a *= 0.5;
  }
  return v;
}

fn equirect_uv(d : vec3<f32>) -> vec2<f32> {
  let dn = normalize(d);
  return vec2<f32>(atan2(dn.z, dn.x) / TWO_PI + 0.5, acos(clamp(dn.y, -1.0, 1.0)) / PI);
}

fn conifer_height(az : f32, freq : f32, seed : f32, baseH : f32, ampH : f32) -> f32 {
  let warped = az + 0.008 * sin(az * 7.3 + seed) + 0.004 * (noise2(vec2<f32>(az * 19.0, seed)) - 0.5);
  let x = warped * freq;
  let cell = floor(x);
  var hMax = baseH;
  for (var ox = -1; ox <= 1; ox++) {
    let id = cell + f32(ox);
    let r1 = hash11(id * 1.17 + seed * 13.7);
    let r2 = hash11(id * 2.93 + seed * 7.3);
    let r3 = hash11(id * 5.41 + seed * 3.1);
    let center = id + 0.18 + 0.64 * r1;
    let halfW = 0.42 + 0.58 * r2;
    let d = abs(x - center) / halfW;
    if (d < 1.0) {
      let notch = 0.84 + 0.16 * abs(fract((1.0 - d) * (3.5 + 2.5 * r3)) * 2.0 - 1.0);
      let spire = pow(max(0.0, 1.0 - d), 1.32) * notch;
      let treeH = baseH + ampH * (0.30 + 0.92 * r3 * r3) * spire;
      hMax = max(hMax, treeH);
    }
  }
  return hMax;
}

// Physically inspired linear HDR twilight sky with Rayleigh/Mie glow, sun disc & dusk clouds
fn twilight_sky_hdr(dir : vec3<f32>, time : f32, include_horizon : bool, include_sun_disc : bool) -> vec3<f32> {
  let elev = clamp(dir.y, -0.08, 1.0);
  let az = atan2(dir.x, -dir.z);
  let sunDir = normalize(u.sunHawk.xyz);
  let sunDot = max(0.0, dot(dir, sunDir));

  let colHorizon = vec3<f32>(1.08, 0.50, 0.25);
  let colPeach   = vec3<f32>(0.76, 0.30, 0.24);
  let colRose    = vec3<f32>(0.34, 0.15, 0.23);
  let colZenith  = vec3<f32>(0.082, 0.056, 0.132);

  var col = mix(colHorizon, colPeach, smoothstep(0.0, 0.16, elev));
  col = mix(col, colRose, smoothstep(0.11, 0.36, elev));
  col = mix(col, colZenith, smoothstep(0.28, 0.86, elev));

  // Henyey-Greenstein Mie forward scattering around the low dusk sun
  let g = 0.78;
  let hg = (1.0 - g * g) / (4.0 * PI * pow(max(1.0 + g * g - 2.0 * g * sunDot, 0.08), 1.5));
  let elevN = elev / 0.26;
  let horizFocus = exp(-(elevN * elevN));
  col += vec3<f32>(1.25, 0.54, 0.20) * pow(sunDot, 3.4) * horizFocus * 0.68;
  col += vec3<f32>(1.95, 0.96, 0.42) * min(hg * 0.22, 1.8) * (0.45 + 0.55 * horizFocus);

  if (include_sun_disc) {
    let disc = smoothstep(0.9990, 0.99975, sunDot) * smoothstep(-0.015, 0.025, dir.y);
    let halo = pow(sunDot, 96.0) * smoothstep(-0.03, 0.04, dir.y);
    col += vec3<f32>(14.0, 7.2, 3.2) * disc + vec3<f32>(2.4, 1.15, 0.48) * halo * 0.65;
  }

  // Painterly volumetric-lit dusk clouds
  if (elev > 0.008) {
    let cuv = dir.xz / (elev + 0.20);
    let flow = vec2<f32>(time * 0.007, -time * 0.0028);
    let diag = vec2<f32>(cuv.x * 0.62 + cuv.y * 0.34, cuv.y * 1.48 - cuv.x * 0.28) + flow;
    let warp = vec2<f32>(
      fbm(diag * 0.45 + vec2<f32>(1.7, 9.2)),
      fbm(diag * 0.45 + vec2<f32>(8.3, 2.8)),
    );
    let p = diag + (warp - vec2<f32>(0.5)) * 0.95;
    let cBase = fbm5(p);
    let cDetail = fbm5(vec2<f32>(p.x * 2.15 + 4.2, p.y * 2.65 - 1.9) - flow * 0.6);
    let density = cBase * 0.68 + cDetail * 0.32;
    let cloudMask = smoothstep(0.45, 0.80, density)
                  * smoothstep(0.015, 0.14, elev)
                  * (1.0 - smoothstep(0.58, 0.94, elev));

    let sOff = vec2<f32>(0.09, -0.14);
    let cSun = fbm5(p + sOff) * 0.68 + fbm5(vec2<f32>((p.x + sOff.x) * 2.15 + 4.2, (p.y + sOff.y) * 2.65 - 1.9) - flow * 0.6) * 0.32;
    let litEdge = clamp((density - cSun) * 4.5 + 0.52, 0.0, 1.0);
    let sunWarmth = clamp(pow(sunDot, 1.4) * 0.72 + (1.0 - elev) * 0.55, 0.0, 1.0);

    let cloudTopCol = mix(vec3<f32>(0.14, 0.085, 0.155), vec3<f32>(0.30, 0.145, 0.215), sunWarmth);
    let cloudBotCol = mix(vec3<f32>(0.84, 0.36, 0.24), vec3<f32>(1.95, 0.90, 0.44), sunWarmth);
    let silver = pow(sunDot, 7.0) * (1.0 - cloudMask * 0.5) * 1.15;
    let cloudCol = mix(cloudTopCol, cloudBotCol, smoothstep(0.16, 0.86, litEdge * (0.65 + 0.35 * sunWarmth)))
                 + vec3<f32>(1.65, 0.82, 0.36) * silver * 0.45;
    col = mix(col, cloudCol, cloudMask * 0.70);
  }

  if (include_horizon) {
    let r1 = 0.026 + 0.032 * (0.5 + 0.5 * sin(az * 2.3 + 0.8)) * (0.55 + 0.45 * cos(az * 1.15 - 0.35))
           + 0.022 * fbm(vec2<f32>(az * 4.1, 2.3));
    if (elev < r1) {
      let haze1 = exp(-0.55);
      let ridge1Col = mix(vec3<f32>(0.56, 0.29, 0.25), vec3<f32>(0.24, 0.13, 0.17), smoothstep(0.0, r1, elev));
      let m1Blend = mix(col, ridge1Col, haze1 * 0.80);
      col = mix(col, m1Blend, smoothstep(0.0, 0.004, r1 - elev));
    }
    let r2 = 0.017 + 0.018 * (0.5 + 0.5 * sin(az * 3.7 - 1.2))
           + 0.015 * fbm(vec2<f32>(az * 7.8 + 1.9, 5.4));
    if (elev < r2) {
      let ridge2Col = mix(vec3<f32>(0.34, 0.16, 0.16), vec3<f32>(0.15, 0.085, 0.105), smoothstep(0.0, r2, elev));
      col = mix(col, ridge2Col, smoothstep(0.0, 0.003, r2 - elev) * 0.86);
    }
    let pineFar = conifer_height(az, 175.0, 1.7, 0.006, 0.019);
    if (elev < pineFar && elev >= -0.002) {
      let farEdge = smoothstep(0.0, 0.0018, pineFar - elev);
      let farCol = mix(vec3<f32>(0.105, 0.056, 0.068), vec3<f32>(0.28, 0.13, 0.105), pow(sunDot, 3.0) * 0.58);
      col = mix(col, farCol, farEdge * 0.84);
    }
    let pineNear = conifer_height(az, 128.0, 4.9, 0.0035, 0.0165);
    if (elev < pineNear && elev >= -0.002) {
      let nearEdge = smoothstep(0.0, 0.0014, pineNear - elev);
      let nearCol = mix(vec3<f32>(0.022, 0.012, 0.016), vec3<f32>(0.09, 0.04, 0.032), pow(sunDot, 4.0) * 0.45);
      col = mix(col, nearCol, nearEdge * 0.95);
    }
    let mistN = abs(elev - 0.003) / 0.023;
    let mistBand = exp(-(mistN * mistN));
    let mistCol = mix(vec3<f32>(0.80, 0.42, 0.26), vec3<f32>(1.25, 0.66, 0.34), pow(sunDot, 2.5) * 0.65);
    col = mix(col, mistCol, mistBand * 0.46);
  }
  return col;
}

fn lantern_flicker(t : f32) -> f32 {
  return 0.88 + 0.12 * sin(t * 7.3) * sin(t * 11.7 + 0.9);
}

fn apply_aerial_perspective(col_in : vec3<f32>, dist : f32, viewDirW : vec3<f32>, worldY : f32) -> vec3<f32> {
  let sunDir = normalize(u.sunHawk.xyz);
  let sunDot = max(0.0, dot(normalize(vec3<f32>(viewDirW.x, 0.02, viewDirW.z)), sunDir));
  let rayleigh = vec3<f32>(0.42, 0.25, 0.28);
  let mie = vec3<f32>(1.22, 0.60, 0.30);
  let fogCol = mix(rayleigh, mie, pow(sunDot, 2.2) * 0.72 + 0.22);
  let lowMist = exp(-max(worldY, 0.0) * 0.14);
  let density = 0.0052 + lowMist * 0.0046;
  let fog = clamp(1.0 - exp(-dist * density), 0.0, 0.86);
  return mix(col_in, fogCol, fog * 0.82);
}

// Cook-Torrance GGX Microfacet BRDF
fn d_ggx(ndh : f32, rough : f32) -> f32 {
  let a = max(rough * rough, 0.0025);
  let a2 = a * a;
  let d = ndh * ndh * (a2 - 1.0) + 1.0;
  return a2 / max(PI * d * d, 1e-5);
}

fn g_schlick_ggx(ndv : f32, rough : f32) -> f32 {
  let r = rough + 1.0;
  let k = (r * r) / 8.0;
  return ndv / max(ndv * (1.0 - k) + k, 1e-4);
}

fn f_schlick(cosTheta : f32, f0 : vec3<f32>) -> vec3<f32> {
  return f0 + (vec3<f32>(1.0) - f0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

fn f_schlick_rough(cosTheta : f32, f0 : vec3<f32>, rough : f32) -> vec3<f32> {
  let m = max(vec3<f32>(1.0 - rough), f0);
  return f0 + (m - f0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

fn cook_torrance(n : vec3<f32>, v : vec3<f32>, l : vec3<f32>, albedo : vec3<f32>, rough : f32, metal : f32, radiance : vec3<f32>) -> vec3<f32> {
  let ndl = max(dot(n, l), 0.0);
  if (ndl <= 0.0) { return vec3<f32>(0.0); }
  let ndv = max(dot(n, v), 0.001);
  let h = normalize(v + l);
  let ndh = max(dot(n, h), 0.0);
  let hdv = max(dot(h, v), 0.0);
  let f0 = mix(vec3<f32>(0.04), albedo, metal);
  let d = d_ggx(ndh, rough);
  let g = g_schlick_ggx(ndv, rough) * g_schlick_ggx(ndl, rough);
  let f = f_schlick(hdv, f0);
  let spec = (d * g * f) / max(4.0 * ndv * ndl, 1e-4);
  let kd = (vec3<f32>(1.0) - f) * (1.0 - metal);
  return (kd * albedo / PI + spec) * radiance * ndl;
}

fn island_coast_scale(theta : f32) -> f32 {
  return 1.0
    + 0.16 * sin(theta * 2.0 + 0.55)
    + 0.12 * cos(theta * 3.0 - 0.85)
    - 0.08 * sin(theta * 4.0 + 1.4)
    + 0.055 * cos(theta * 5.0 + 0.3)
    + 0.035 * sin(theta * 7.0 - 1.1);
}
`;

// Shared PBR bind group declarations (group 1)
const AAA_PBR_BINDINGS_WGSL = /* wgsl */ `
@group(1) @binding(0) var hdriSpecTex : texture_2d<f32>;
@group(1) @binding(1) var hdriIrradTex : texture_2d<f32>;
@group(1) @binding(2) var pbrNormalTex : texture_2d_array<f32>;
@group(1) @binding(3) var pbrRoughAoTex : texture_2d_array<f32>;
@group(1) @binding(4) var hdriSamp : sampler;
@group(1) @binding(5) var pbrSamp : sampler;

fn sample_ibl_spec(dir : vec3<f32>, rough : f32) -> vec3<f32> {
  let uv = equirect_uv(dir);
  let sharp = textureSampleLevel(hdriSpecTex, hdriSamp, uv, 0.0).rgb;
  let blur = textureSampleLevel(hdriIrradTex, hdriSamp, uv, 0.0).rgb;
  let r2 = clamp(rough * rough, 0.0, 1.0);
  // Subtle roughness-driven multi-tap lobe softening before mixing into irradiance
  let off = vec2<f32>(0.012, 0.024) * rough;
  let soft = (sharp
    + textureSampleLevel(hdriSpecTex, hdriSamp, uv + vec2<f32>(off.x, 0.0), 0.0).rgb
    + textureSampleLevel(hdriSpecTex, hdriSamp, uv - vec2<f32>(off.x, 0.0), 0.0).rgb
    + textureSampleLevel(hdriSpecTex, hdriSamp, uv + vec2<f32>(0.0, off.y), 0.0).rgb
    + textureSampleLevel(hdriSpecTex, hdriSamp, uv - vec2<f32>(0.0, off.y), 0.0).rgb) * 0.2;
  return mix(mix(sharp, soft, clamp(rough * 1.4, 0.0, 1.0)), blur, r2 * 0.85);
}

fn perturb_normal(n_in : vec3<f32>, uv : vec2<f32>, layer : i32, strength : f32) -> vec3<f32> {
  let n = normalize(n_in);
  let refV = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(n.y) > 0.94);
  let t = normalize(cross(refV, n));
  let b = cross(n, t);
  let tn = textureSampleLevel(pbrNormalTex, pbrSamp, uv, layer, 0.0).xyz * 2.0 - vec3<f32>(1.0);
  let scaled = vec3<f32>(tn.x * strength, tn.y * strength, max(tn.z, 0.12));
  return normalize(t * scaled.x + b * scaled.y + n * scaled.z);
}

fn eval_pbr_lighting(worldPos : vec3<f32>, n : vec3<f32>, v : vec3<f32>, albedo : vec3<f32>, rough : f32, metal : f32, ao : f32) -> vec3<f32> {
  let sunDir = normalize(u.sunHawk.xyz);
  let sunRad = vec3<f32>(2.85, 1.42, 0.68);
  var col = cook_torrance(n, v, sunDir, albedo, rough, metal, sunRad);

  // Warm bow oil lantern PBR point light (HDR energy matching bloom)
  let toLan = LANTERN_POS - worldPos;
  let lanD2 = max(dot(toLan, toLan), 0.18);
  let lanL = toLan * inverseSqrt(lanD2);
  let lanAtten = 1.0 / (lanD2 + 0.35);
  let lanRad = vec3<f32>(5.4, 2.55, 0.85) * lantern_flicker(u.camTime.w) * lanAtten;
  col += cook_torrance(n, v, lanL, albedo, rough, metal, lanRad);

  // HDRI diffuse + specular Image-Based Lighting
  let ndv = clamp(dot(n, v), 0.0, 1.0);
  let f0 = mix(vec3<f32>(0.04), albedo, metal);
  let fIbl = f_schlick_rough(ndv, f0, rough);
  let kd = (vec3<f32>(1.0) - fIbl) * (1.0 - metal);
  let irrad = textureSampleLevel(hdriIrradTex, hdriSamp, equirect_uv(n), 0.0).rgb;
  let reflDir = reflect(-v, n);
  let specEnv = sample_ibl_spec(reflDir, rough);
  col += (kd * albedo * irrad * 0.65 + fIbl * specEnv * (1.0 - rough * 0.65) * 0.55) * ao;
  return col;
}
`;

// ── GPU HDRI Bake Shaders ────────────────────────────────────────────────────

const HDRI_SPEC_WGSL = AAA_COMMON_WGSL + /* wgsl */ `
struct FullOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv : vec2<f32>,
}

@vertex fn vs_full(@builtin(vertex_index) vid : u32) -> FullOut {
  var pts = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  let p = pts[vid];
  var out : FullOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

@fragment fn fs_hdri_spec(in : FullOut) -> @location(0) vec4<f32> {
  let phi = (in.uv.x - 0.5) * TWO_PI;
  let theta = clamp(in.uv.y, 0.001, 0.999) * PI;
  let sinT = sin(theta);
  let dir = vec3<f32>(cos(phi) * sinT, cos(theta), sin(phi) * sinT);
  if (dir.y >= 0.0) {
    return vec4<f32>(twilight_sky_hdr(dir, 0.0, false, true), 1.0);
  }
  // Reflected lake horizon bounce below equator
  let upDir = normalize(vec3<f32>(dir.x, max(-dir.y, 0.01), dir.z));
  let skyRefl = twilight_sky_hdr(upDir, 0.0, false, false);
  let groundBounce = mix(vec3<f32>(0.045, 0.032, 0.048), skyRefl * 0.36, exp(dir.y * 3.8));
  return vec4<f32>(groundBounce, 1.0);
}
`;

const HDRI_IRRAD_WGSL = AAA_COMMON_WGSL + /* wgsl */ `
@group(1) @binding(0) var hdriSpecTex : texture_2d<f32>;
@group(1) @binding(1) var hdriSamp : sampler;

struct FullOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv : vec2<f32>,
}

@vertex fn vs_full(@builtin(vertex_index) vid : u32) -> FullOut {
  var pts = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  let p = pts[vid];
  var out : FullOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

@fragment fn fs_hdri_irrad(in : FullOut) -> @location(0) vec4<f32> {
  let phi = (in.uv.x - 0.5) * TWO_PI;
  let theta = clamp(in.uv.y, 0.002, 0.998) * PI;
  let sinT = sin(theta);
  let n = normalize(vec3<f32>(cos(phi) * sinT, cos(theta), sin(phi) * sinT));
  let refV = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(n.y) > 0.94);
  let right = normalize(cross(refV, n));
  let up = cross(n, right);

  var acc = vec3<f32>(0.0);
  var wSum = 0.0;
  let phiSteps = 12;
  let thetaSteps = 6;
  for (var ip = 0; ip < phiSteps; ip++) {
    let sp = (f32(ip) + 0.5) / f32(phiSteps) * TWO_PI;
    let cp = cos(sp);
    let ssp = sin(sp);
    for (var it = 0; it < thetaSteps; it++) {
      let st = (f32(it) + 0.5) / f32(thetaSteps) * (PI * 0.49);
      let s = sin(st);
      let c = cos(st);
      let sampleDir = normalize(right * (s * cp) + up * (s * ssp) + n * c);
      let cSample = min(textureSampleLevel(hdriSpecTex, hdriSamp, equirect_uv(sampleDir), 0.0).rgb, vec3<f32>(6.0));
      let w = c * s;
      acc += cSample * w;
      wSum += w;
    }
  }
  return vec4<f32>(acc / max(wSum, 1e-4), 1.0);
}
`;

// ── AAA Scene Shaders (Linear HDR) ───────────────────────────────────────────

const AAA_SKY_WGSL = AAA_COMMON_WGSL + /* wgsl */ `
struct SkyOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) ndc : vec2<f32>,
}

@vertex fn vs_sky(@builtin(vertex_index) vid : u32) -> SkyOut {
  var pts = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  var out : SkyOut;
  out.pos = vec4<f32>(pts[vid], 0.9999, 1.0);
  out.ndc = pts[vid];
  return out;
}

@fragment fn fs_sky(in : SkyOut) -> @location(0) vec4<f32> {
  let farH = u.invViewProj * vec4<f32>(in.ndc, 1.0, 1.0);
  let farW = farH.xyz / max(abs(farH.w), 1e-5);
  let dir = normalize(farW - u.camTime.xyz);
  return vec4<f32>(twilight_sky_hdr(dir, u.camTime.w, true, true), 1.0);
}
`;

const AAA_ISLAND_WGSL = AAA_COMMON_WGSL + AAA_PBR_BINDINGS_WGSL + /* wgsl */ `
struct IslandOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) worldPos : vec3<f32>,
  @location(1) normal : vec3<f32>,
  @location(2) edge : f32,
}

@vertex fn vs_island(@location(0) p : vec3<f32>, @location(1) n : vec3<f32>, @location(2) edge : f32) -> IslandOut {
  var out : IslandOut;
  out.worldPos = p;
  out.normal = n;
  out.edge = edge;
  out.pos = u.viewProj * vec4<f32>(p, 1.0);
  return out;
}

fn tree_contact_shadow(xz : vec2<f32>) -> f32 {
  var roots = array<vec2<f32>, ${TREE_ROOTS_XZ.length}>(
    ${TREE_ROOTS_XZ.map(([x, z]) => `vec2<f32>(${x.toFixed(1)}, ${z.toFixed(1)})`).join(', ')},
  );
  var ao = 1.0;
  for (var i = 0; i < 9; i++) {
    let d = length(xz - roots[i]);
    let s = 1.0 - smoothstep(0.35, 3.2, d);
    ao *= 1.0 - s * 0.62;
  }
  return ao;
}

@fragment fn fs_island(in : IslandOut) -> @location(0) vec4<f32> {
  let wp = in.worldPos;
  let toCam = u.camTime.xyz - wp;
  let dist = length(toCam);
  let v = toCam / max(dist, 1e-4);

  let uv = wp.xz * 0.14;
  let mapRA = textureSampleLevel(pbrRoughAoTex, pbrSamp, uv, 1, 0.0);
  let n = perturb_normal(in.normal, uv, 1, 0.85);

  let macroTex = fbm(wp.xz * 0.16);
  let microTex = fbm5(rot2(wp.xz * 0.95) + vec2<f32>(4.2, -3.1));
  let tuft = macroTex * 0.55 + microTex * 0.45;
  let darkSoil = vec3<f32>(0.016, 0.011, 0.008);
  let mossTurf = vec3<f32>(0.042, 0.032, 0.018);
  let dryGrass = vec3<f32>(0.095, 0.056, 0.028);
  var albedo = mix(darkSoil, mossTurf, smoothstep(0.20, 0.72, tuft));
  let crest = smoothstep(0.55, 2.35, wp.y);
  albedo = mix(albedo, dryGrass, crest * (0.25 + 0.50 * microTex));

  // Wet low-roughness shoreline rim
  let wet = smoothstep(0.02, 0.42, wp.y);
  albedo *= mix(0.42, 1.0, wet);
  let rough = mix(0.20, clamp(mapRA.r, 0.62, 0.96), wet);
  let ao = clamp(mapRA.b, 0.35, 1.0) * tree_contact_shadow(wp.xz);

  var col = eval_pbr_lighting(wp, n, v, albedo, rough, 0.02, ao);

  // Subtle grass sheen grazing warm twilight rim
  let sheen = mapRA.g * pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 3.0) * wet;
  col += vec3<f32>(0.52, 0.24, 0.12) * sheen * (0.35 + crest * 0.65);

  col = apply_aerial_perspective(col, dist, -v, wp.y);
  return vec4<f32>(col, 1.0);
}
`;

const AAA_REED_WGSL = AAA_COMMON_WGSL + AAA_PBR_BINDINGS_WGSL + /* wgsl */ `
struct ReedOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) worldPos : vec3<f32>,
  @location(1) heightT : f32,
  @location(2) normal : vec3<f32>,
}

fn reed_spine(s : f32, h : f32, lean : f32, phase : f32, worldX : f32, t : f32) -> vec3<f32> {
  let sway = sin(t * 1.42 + phase + worldX * 0.32 + s * 1.15) * 0.20
           + sin(t * 2.55 + phase * 1.73 - s * 0.6) * 0.055;
  let bend = s * s;
  let reach = (lean * 0.46 + sway) * h * bend;
  let drop = reach * reach * 0.22 / max(h, 0.25);
  return vec3<f32>(reach, s * h - drop, 0.0);
}

@vertex fn vs_reed(@builtin(vertex_index) vid : u32, @location(0) instA : vec4<f32>, @location(1) instB : vec4<f32>) -> ReedOut {
  let t = u.camTime.w;
  let h = instA.w;
  let lean = instB.x;
  let phase = instB.y;
  let wBase = instB.z;
  let dir = vec3<f32>(cos(instB.w), 0.0, sin(instB.w));
  let side = vec3<f32>(-dir.z, 0.0, dir.x);
  var segS = array<f32, 15>(0.00, 0.00, 0.33, 0.00, 0.33, 0.33, 0.33, 0.33, 0.68, 0.33, 0.68, 0.68, 0.68, 0.68, 1.00);
  var segSide = array<f32, 15>(-1.0, 1.0, 1.0, -1.0, 1.0, -1.0, -1.0, 1.0, 1.0, -1.0, 1.0, -1.0, -1.0, 1.0, 0.0);
  let s = segS[vid];
  let lr = segSide[vid];
  let taper = mix(1.0, 0.04, pow(s, 1.15));
  let sp = reed_spine(s, h, lean, phase, instA.x, t);
  let wp = instA.xyz + dir * sp.x + vec3<f32>(0.0, sp.y, 0.0) + side * (lr * wBase * taper);

  var out : ReedOut;
  out.pos = u.viewProj * vec4<f32>(wp, 1.0);
  out.worldPos = wp;
  out.heightT = s;
  out.normal = normalize(dir + side * (lr * 0.35) + vec3<f32>(0.0, 0.35, 0.0));
  return out;
}

@fragment fn fs_reed(in : ReedOut) -> @location(0) vec4<f32> {
  let toCam = u.camTime.xyz - in.worldPos;
  let dist = length(toCam);
  let v = toCam / max(dist, 1e-4);
  let sunDir = normalize(u.sunHawk.xyz);
  let n = normalize(select(-in.normal, in.normal, dot(in.normal, v) >= 0.0));

  let baseCol = vec3<f32>(0.015, 0.010, 0.008);
  let tipCol = vec3<f32>(0.085, 0.044, 0.024);
  let albedo = mix(baseCol, tipCol, smoothstep(0.20, 1.0, in.heightT));
  let waterAo = smoothstep(0.0, 0.30, in.heightT) * 0.72 + 0.28;
  var col = eval_pbr_lighting(in.worldPos, n, v, albedo, 0.56, 0.04, waterAo);

  // Translucent sunset backlighting through thin dry stalks
  let back = pow(max(0.0, dot(-v, sunDir)), 3.2);
  col += vec3<f32>(1.15, 0.58, 0.24) * back * (0.25 + 0.75 * in.heightT) * 0.42;
  col = apply_aerial_perspective(col, dist, -v, in.worldPos.y);
  return vec4<f32>(col, 1.0);
}
`;

const AAA_TREE_WGSL = AAA_COMMON_WGSL + AAA_PBR_BINDINGS_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read> treeSegs : array<vec4<f32>>;

struct TreeOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) normal : vec3<f32>,
  @location(1) worldPos : vec3<f32>,
  @location(2) radius : f32,
  @location(3) reflFade : f32,
  @location(4) uv : vec2<f32>,
}

fn tree_vs_impl(ringXY : vec2<f32>, t : f32, iid : u32, mirror : f32) -> TreeOut {
  let a = treeSegs[iid * 2u];
  let b = treeSegs[iid * 2u + 1u];
  let p0 = a.xyz;
  let r0 = a.w;
  let p1 = b.xyz;
  let r1 = b.w;

  let axis = p1 - p0;
  let len = max(length(axis), 1e-4);
  let dir = axis / len;
  let refV = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(dir.y) > 0.94);
  let uAxis = normalize(cross(dir, refV));
  let vAxis = cross(dir, uAxis);

  let tExt = mix(-0.07, 1.07, t);
  let r = mix(r0, r1, clamp(tExt, 0.0, 1.0));
  let nDir = normalize(uAxis * ringXY.x + vAxis * ringXY.y);
  let center = mix(p0, p1, tExt);
  var wp = center + nDir * r;

  let time = u.camTime.w;
  let twigW = (1.0 - smoothstep(0.015, 0.085, r)) * smoothstep(2.0, 9.5, center.y);
  if (twigW > 0.001) {
    wp.x += (sin(time * 1.15 + center.x * 0.45 + center.y * 0.28) * 0.048
          + sin(time * 2.35 + center.z * 0.72) * 0.016) * twigW;
    wp.z += cos(time * 0.98 + center.z * 0.42 + center.y * 0.31) * 0.038 * twigW;
  }

  var reflFade = 1.0;
  if (mirror < 0.0) {
    let origY = wp.y;
    wp.y = -origY;
    reflFade = smoothstep(0.0, 0.45, origY) * (1.0 - smoothstep(2.0, 22.0, origY) * 0.42);
  }

  let ang = atan2(ringXY.y, ringXY.x) / TWO_PI + 0.5;
  var out : TreeOut;
  out.pos = u.viewProj * vec4<f32>(wp, 1.0);
  out.normal = vec3<f32>(nDir.x, nDir.y * mirror, nDir.z);
  out.worldPos = wp;
  out.radius = r;
  out.reflFade = reflFade;
  out.uv = vec2<f32>(ang * max(1.0, round(r * 6.0)), t * len * 0.72 + f32(iid % 7u) * 0.13);
  return out;
}

@vertex fn vs_tree(@location(0) ringXY : vec2<f32>, @location(1) t : f32, @builtin(instance_index) iid : u32) -> TreeOut {
  return tree_vs_impl(ringXY, t, iid, 1.0);
}

@vertex fn vs_tree_refl(@location(0) ringXY : vec2<f32>, @location(1) t : f32, @builtin(instance_index) iid : u32) -> TreeOut {
  return tree_vs_impl(ringXY, t, iid, -1.0);
}

@fragment fn fs_tree(in : TreeOut) -> @location(0) vec4<f32> {
  let toCam = u.camTime.xyz - in.worldPos;
  let dist = length(toCam);
  let v = toCam / max(dist, 1e-4);
  let sunDir = normalize(u.sunHawk.xyz);

  let mapRA = textureSampleLevel(pbrRoughAoTex, pbrSamp, in.uv, 0, 0.0);
  let n = perturb_normal(in.normal, in.uv, 0, 1.15);

  let albedo = mix(vec3<f32>(0.015, 0.009, 0.007), vec3<f32>(0.045, 0.025, 0.018), mapRA.a);
  let rootAo = smoothstep(0.0, 2.2, in.worldPos.y) * 0.65 + 0.35;
  let ao = clamp(mapRA.b, 0.28, 1.0) * rootAo;
  var col = eval_pbr_lighting(in.worldPos, n, v, albedo, clamp(mapRA.r, 0.72, 0.96), 0.0, ao);

  // Warm grazing sunset rim highlighting trunk & limb contours
  let rim = pow(max(0.0, 1.0 - clamp(dot(n, v), 0.0, 1.0)), 2.8);
  let back = max(0.0, dot(-v, sunDir));
  col += vec3<f32>(0.92, 0.42, 0.18) * rim * (0.20 + back * 0.68) * smoothstep(0.012, 0.12, in.radius);
  col = apply_aerial_perspective(col, dist, -v, in.worldPos.y);
  return vec4<f32>(col, 1.0);
}

@fragment fn fs_tree_refl(in : TreeOut) -> @location(0) vec4<f32> {
  let col = vec3<f32>(0.032, 0.018, 0.020);
  return vec4<f32>(col, clamp(in.reflFade * 0.85, 0.0, 1.0));
}
`;

const AAA_BIRD_WGSL = AAA_COMMON_WGSL + AAA_PBR_BINDINGS_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read> birds : array<vec4<f32>>;

struct BirdOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) normal : vec3<f32>,
  @location(1) worldPos : vec3<f32>,
  @location(2) tint : f32,
  @location(3) reflFade : f32,
  @location(4) isHawk : f32,
  @location(5) focusMask : f32,
  @location(6) uv : vec2<f32>,
  @location(7) wingWeight : f32,
}

fn bird_vertex_impl(
  lp_in : vec3<f32>, jointW : f32, wingSide : f32, ln_in : vec3<f32>,
  posScale : vec4<f32>, fwdBank : vec4<f32>, wingData : vec4<f32>,
  mirror : f32, isHawk : f32, focusMask : f32,
) -> BirdOut {
  var lp = lp_in;
  var ln = ln_in;
  let phase = wingData.x;
  let amp = wingData.y;
  let state = wingData.z;
  let isPerched = state > 0.5 && state < 1.5;
  let isHawkEff = select(isHawk, 1.0, state >= 2.95);
  let diveTuck = select(0.0, clamp(state - 3.0, 0.0, 1.0), state >= 2.95);

  if (abs(wingSide) > 0.1) {
    if (isPerched) {
      lp.x *= 0.22;
      lp.y = lp.y * 0.65 - 0.022 * jointW;
      lp.z = mix(lp.z, -0.145, jointW * 0.62);
    } else {
      let glideBlend = smoothstep(0.14, 0.34, amp);
      let flapAmp = max(0.0, amp) * glideBlend;
      let flutter = sin(phase * 0.85) * 0.018 * jointW;
      let glideY = abs(lp.x) * 0.14 + flutter;
      let glideZ = -0.024 * jointW;
      let beat = sin(phase) + 0.24 * sin(phase * 2.0 - 0.35);
      let tipLag = sin(phase - 0.65) + 0.18 * sin((phase - 0.65) * 2.0 - 0.35);
      let ang = mix(beat * 0.68, tipLag * 0.88, jointW) * flapAmp;
      let upstroke = smoothstep(-0.15, 0.85, beat);
      let wristTuck = upstroke * 0.24 * jointW * flapAmp;
      let rootX = wingSide * 0.044;
      let relX = lp.x - rootX;
      let ca = cos(ang);
      let sa = sin(ang);
      let rotX = relX * ca - lp.y * sa * wingSide;
      let rotY = relX * sa * wingSide + lp.y * ca;
      let flapX = rootX + rotX * (1.0 - wristTuck);
      let flapY = rotY + upstroke * 0.036 * jointW * flapAmp;
      let flapZ = lp.z + (1.0 - upstroke) * 0.032 * jointW * flapAmp - upstroke * 0.062 * jointW * flapAmp;
      lp.x = mix(lp.x, flapX, glideBlend);
      lp.y = mix(lp.y + glideY, flapY, glideBlend);
      lp.z = mix(lp.z + glideZ, flapZ, glideBlend);
      if (diveTuck > 0.001) {
        let tx = wingSide * (0.055 + abs(lp.x) * 0.34);
        lp.x = mix(lp.x, tx, diveTuck * (0.35 + 0.65 * jointW));
        lp.z = mix(lp.z, lp.z - (0.30 * jointW + 0.08), diveTuck);
        lp.y = mix(lp.y, lp.y * 0.50 - 0.028 * jointW, diveTuck);
      }
      let nAng = mix(wingSide * 0.14, wingSide * ang, glideBlend);
      let nca = cos(nAng);
      let nsa = sin(nAng);
      ln = normalize(vec3<f32>(ln.x * nca - ln.y * nsa, ln.x * nsa + ln.y * nca, ln.z));
    }
  }

  let fwd = normalize(fwdBank.xyz);
  let refUp = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), abs(fwd.y) > 0.95);
  let right0 = normalize(cross(refUp, fwd));
  let up0 = cross(fwd, right0);
  let bank = fwdBank.w;
  let cb = cos(bank);
  let sb = sin(bank);
  let right = right0 * cb + up0 * sb;
  let up = -right0 * sb + up0 * cb;

  let sc = posScale.w;
  var wp = posScale.xyz + (right * lp.x + up * lp.y + fwd * lp.z) * sc;
  var wn = normalize(right * ln.x + up * ln.y + fwd * ln.z);

  var reflFade = 1.0;
  if (mirror < 0.0) {
    let origY = wp.y;
    wp.y = -origY;
    wn.y = -wn.y;
    reflFade = smoothstep(0.12, 0.85, origY) * (1.0 - smoothstep(3.5, 22.0, origY) * 0.55);
  }

  var out : BirdOut;
  out.pos = u.viewProj * vec4<f32>(wp, 1.0);
  out.normal = wn;
  out.worldPos = wp;
  out.tint = wingData.w;
  out.reflFade = reflFade;
  out.isHawk = isHawkEff;
  out.focusMask = focusMask;
  out.uv = vec2<f32>(lp_in.x * 2.2 + 0.5, lp_in.z * 2.4 + 0.5);
  out.wingWeight = jointW;
  return out;
}

@vertex fn vs_bird(@location(0) lp : vec3<f32>, @location(1) jointW : f32, @location(2) wingSide : f32, @location(3) ln : vec3<f32>, @builtin(instance_index) iid : u32) -> BirdOut {
  let b = iid * 3u;
  let wd = birds[b + 2u];
  let isFocused = select(0.0, 1.0, u.viewport.w >= 0.0 && wd.z < 2.95 && abs(f32(iid) - u.viewport.w) < 0.25);
  return bird_vertex_impl(lp, jointW, wingSide, ln, birds[b], birds[b + 1u], wd, 1.0, 0.0, isFocused);
}

@vertex fn vs_bird_refl(@location(0) lp : vec3<f32>, @location(1) jointW : f32, @location(2) wingSide : f32, @location(3) ln : vec3<f32>, @builtin(instance_index) iid : u32) -> BirdOut {
  let b = iid * 3u;
  return bird_vertex_impl(lp, jointW, wingSide, ln, birds[b], birds[b + 1u], birds[b + 2u], -1.0, 0.0, 0.0);
}

@fragment fn fs_bird(in : BirdOut) -> @location(0) vec4<f32> {
  let toCam = u.camTime.xyz - in.worldPos;
  let dist = length(toCam);
  let v = toCam / max(dist, 1e-4);
  let sunDir = normalize(u.sunHawk.xyz);

  let mapRA = textureSampleLevel(pbrRoughAoTex, pbrSamp, in.uv, 3, 0.0);
  let nBase = normalize(select(-in.normal, in.normal, dot(in.normal, v) >= 0.0));
  let n = perturb_normal(nBase, in.uv, 3, 0.65);

  var albedo = mix(vec3<f32>(0.015, 0.011, 0.018), vec3<f32>(0.042, 0.024, 0.028), in.tint);
  var rough = clamp(mapRA.r * 0.9, 0.26, 0.54);
  var metal = 0.24 * mapRA.g;
  if (in.isHawk > 0.5) {
    albedo = mix(vec3<f32>(0.095, 0.044, 0.026), vec3<f32>(0.16, 0.088, 0.048), mapRA.a);
    rough = clamp(mapRA.r, 0.42, 0.68);
    metal = 0.06;
  }

  var col = eval_pbr_lighting(in.worldPos, n, v, albedo, rough, metal, clamp(mapRA.b, 0.45, 1.0));

  // Subtle starling iridescent sheen (green/purple oil-slick glint at grazing angles)
  let ndv = clamp(dot(n, v), 0.0, 1.0);
  let rim = pow(1.0 - ndv, 2.6);
  if (in.isHawk < 0.5) {
    let iridCol = mix(vec3<f32>(0.12, 0.36, 0.34), vec3<f32>(0.42, 0.16, 0.44), fract(in.tint * 3.1 + ndv * 1.4));
    col += iridCol * rim * mapRA.g * 0.28;
  }

  // Translucent backlit feather glow on outer wing edges
  let back = pow(max(0.0, dot(-v, sunDir)), 2.8);
  col += vec3<f32>(1.25, 0.56, 0.26) * (rim * 0.48 + in.wingWeight * back * 0.55);

  if (u.viewport.w >= 0.0) {
    if (in.focusMask > 0.5) {
      col += vec3<f32>(1.45, 0.92, 0.46) * (0.22 + rim * 1.15);
    } else if (in.isHawk < 0.5) {
      let bgFade = clamp(0.32 + smoothstep(2.2, 20.0, dist) * 0.32, 0.0, 0.68);
      col = mix(col, vec3<f32>(0.54, 0.31, 0.29), bgFade);
    }
  }

  col = apply_aerial_perspective(col, dist, -v, in.worldPos.y);
  return vec4<f32>(col, 1.0);
}

@fragment fn fs_bird_refl(in : BirdOut) -> @location(0) vec4<f32> {
  let col = select(vec3<f32>(0.032, 0.018, 0.024), vec3<f32>(0.085, 0.038, 0.028), in.isHawk > 0.5);
  return vec4<f32>(col, clamp(in.reflFade * 0.78, 0.0, 1.0));
}
`;

const AAA_FISH_WGSL = AAA_COMMON_WGSL + AAA_PBR_BINDINGS_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read> fishData : array<vec4<f32>>;

struct FishOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) worldPos : vec3<f32>,
  @location(1) normal : vec3<f32>,
  @location(2) kind : f32,
  @location(3) uv : vec2<f32>,
}

fn fish_vs_impl(lp_in : vec3<f32>, wagW : f32, ln_in : vec3<f32>, iid : u32, wantAbove : bool) -> FishOut {
  let a = fishData[iid * 2u];
  let b = fishData[iid * 2u + 1u];
  let kind = b.w;
  let isAbove = kind >= 0.5;
  var out : FishOut;
  if (isAbove != wantAbove) {
    out.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.worldPos = vec3<f32>(0.0);
    out.normal = vec3<f32>(0.0, 1.0, 0.0);
    out.kind = kind;
    out.uv = vec2<f32>(0.0);
    return out;
  }

  var lp = lp_in;
  var ln = ln_in;
  let sc = a.w;
  let isBread = kind >= 2.5;
  let isCaught = kind >= 1.5 && kind < 2.5;
  let isHooked = kind >= 0.5 && kind < 1.5;

  if (isBread) {
    lp = vec3<f32>(lp.x * 1.45, lp.y * 0.72, lp.z * 0.58);
  } else {
    let wagAmp = select(0.11, 0.24, isHooked);
    let wag = select(sin(b.z - lp.z * 3.8) * wagAmp * wagW, 0.02 * sin(b.z), isCaught);
    lp.x += wag;
    if (isCaught) {
      lp = vec3<f32>(lp.y, lp.x, lp.z);
      ln = vec3<f32>(ln.y, ln.x, ln.z);
    }
  }

  let fl = max(length(b.xy), 1e-4);
  let fwd = vec3<f32>(b.x / fl, 0.0, b.y / fl);
  let right = vec3<f32>(-fwd.z, 0.0, fwd.x);
  var wp = a.xyz + (right * lp.x + vec3<f32>(0.0, 1.0, 0.0) * lp.y + fwd * lp.z) * sc;
  if (isCaught) {
    wp.y += sin(u.camTime.w * 1.12) * 0.045;
  }
  out.pos = u.viewProj * vec4<f32>(wp, 1.0);
  out.worldPos = wp;
  out.normal = normalize(right * ln.x + vec3<f32>(0.0, 1.0, 0.0) * ln.y + fwd * ln.z);
  out.kind = kind;
  out.uv = vec2<f32>(lp_in.z * 2.5 + 0.5, lp_in.y * 3.0 + 0.5);
  return out;
}

@vertex fn vs_fish_under(@location(0) lp : vec3<f32>, @location(1) wagW : f32, @location(2) ln : vec3<f32>, @builtin(instance_index) iid : u32) -> FishOut {
  return fish_vs_impl(lp, wagW, ln, iid, false);
}

@vertex fn vs_fish_above(@location(0) lp : vec3<f32>, @location(1) wagW : f32, @location(2) ln : vec3<f32>, @builtin(instance_index) iid : u32) -> FishOut {
  return fish_vs_impl(lp, wagW, ln, iid, true);
}

@fragment fn fs_fish_under(in : FishOut) -> @location(0) vec4<f32> {
  let toCam = u.camTime.xyz - in.worldPos;
  let dist = length(toCam);
  let v = toCam / max(dist, 1e-4);
  let mapRA = textureSampleLevel(pbrRoughAoTex, pbrSamp, in.uv, 3, 0.0);
  let n = perturb_normal(in.normal, in.uv, 3, 0.55);
  let albedo = mix(vec3<f32>(0.08, 0.14, 0.15), vec3<f32>(0.38, 0.34, 0.28), clamp(n.y * 0.5 + 0.5, 0.0, 1.0));
  let col = eval_pbr_lighting(in.worldPos, n, v, albedo, 0.18, 0.45, mapRA.b);
  return vec4<f32>(col, 1.0);
}

@fragment fn fs_fish_above(in : FishOut) -> @location(0) vec4<f32> {
  let toCam = u.camTime.xyz - in.worldPos;
  let dist = length(toCam);
  let v = toCam / max(dist, 1e-4);
  if (in.kind >= 2.5) {
    // Matte porous bread crumb
    let mapRA = textureSampleLevel(pbrRoughAoTex, pbrSamp, in.uv * 2.0, 1, 0.0);
    let n = perturb_normal(in.normal, in.uv * 2.0, 1, 0.7);
    let albedo = vec3<f32>(0.82, 0.58, 0.30) * (0.78 + 0.22 * mapRA.a);
    let col = eval_pbr_lighting(in.worldPos, n, v, albedo, 0.92, 0.0, mapRA.b);
    return vec4<f32>(col, 1.0);
  }
  // Wet iridescent silver-rose fish scales
  let mapRA = textureSampleLevel(pbrRoughAoTex, pbrSamp, in.uv, 3, 0.0);
  let n = perturb_normal(in.normal, in.uv, 3, 0.75);
  let albedo = vec3<f32>(0.54, 0.58, 0.62);
  let col = eval_pbr_lighting(in.worldPos, n, v, albedo, 0.14, 0.78, mapRA.b);
  return vec4<f32>(apply_aerial_perspective(col, dist, -v, in.worldPos.y), 1.0);
}
`;

const AAA_BOAT_WGSL = AAA_COMMON_WGSL + AAA_PBR_BINDINGS_WGSL + /* wgsl */ `
struct BoatOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) worldPos : vec3<f32>,
  @location(1) normal : vec3<f32>,
  @location(2) matId : f32,
  @location(3) reflFade : f32,
  @location(4) localPos : vec3<f32>,
}

fn boat_to_world(p_in : vec3<f32>, t : f32) -> vec3<f32> {
  let bob = sin(t * 1.12) * 0.045;
  let roll = sin(t * 0.85 + 0.6) * 0.032;
  let pitch = cos(t * 0.72) * 0.022;
  var p = p_in;
  let cr = cos(roll); let sr = sin(roll);
  let cp = cos(pitch); let sp = sin(pitch);
  p = vec3<f32>(p.x * cr - p.y * sr, p.x * sr + p.y * cr, p.z);
  p = vec3<f32>(p.x, p.y * cp - p.z * sp, p.y * sp + p.z * cp);
  let cy = cos(${BOAT_YAW.toFixed(4)});
  let sy = sin(${BOAT_YAW.toFixed(4)});
  return vec3<f32>(p.x * cy + p.z * sy, p.y + bob, -p.x * sy + p.z * cy)
       + vec3<f32>(${BOAT_POS[0].toFixed(2)}, ${BOAT_POS[1].toFixed(2)}, ${BOAT_POS[2].toFixed(2)});
}

fn animate_rod_tip(rodBend : f32, armPose : f32) -> vec3<f32> {
  let flex = 0.90;
  let tilt = -armPose * 0.14;
  var p = vec3<f32>(0.0, 1.56, 4.35);
  let piv = vec3<f32>(0.0, 0.88, 0.16);
  let d = p - piv;
  let ca = cos(tilt); let sa = sin(tilt);
  p = piv + vec3<f32>(d.x, d.y * ca - d.z * sa, d.y * sa + d.z * ca);
  p.y -= flex * flex * rodBend * 0.92;
  p.z -= flex * flex * rodBend * 0.34;
  return p;
}

fn boat_vs_impl(lp : vec3<f32>, ln : vec3<f32>, matId : f32, mirror : f32) -> BoatOut {
  let t = u.camTime.w;
  let rodBend = u.fisherA.x;
  let bobberY = u.fisherA.y;
  let armPose = u.fisherA.z;
  let bobberXZ = u.fisherB.xy;

  let bob = sin(t * 1.12) * 0.045;
  let roll = sin(t * 0.85 + 0.6) * 0.032;
  let pitch = cos(t * 0.72) * 0.022;
  let cr = cos(roll); let sr = sin(roll);
  let cp = cos(pitch); let sp = sin(pitch);
  let cy = cos(${BOAT_YAW.toFixed(4)});
  let sy = sin(${BOAT_YAW.toFixed(4)});

  var wp : vec3<f32>;
  var wn : vec3<f32>;
  if (matId > 3.5 && matId < 4.5) {
    wp = vec3<f32>(bobberXZ.x + lp.x, bobberY + lp.y, bobberXZ.y + lp.z);
    wn = ln;
  } else if (matId > 5.25) {
    wp = vec3<f32>(bobberXZ.x + lp.x, bobberY + 0.04, bobberXZ.y + lp.z);
    wn = ln;
  } else if (matId > 4.75) {
    let tip = animate_rod_tip(rodBend, armPose);
    wp = boat_to_world(vec3<f32>(lp.x + tip.x, tip.y, (lp.z - 4.35) + tip.z), t);
    wn = ln;
  } else {
    var p = lp;
    var n = ln;
    if (matId > 1.25 && matId < 1.75) {
      let piv = vec3<f32>(0.0, 0.55, -0.45);
      let a = armPose * 0.24;
      let ca = cos(a); let sa = sin(a);
      let d = p - piv;
      p = piv + vec3<f32>(d.x, d.y * ca - d.z * sa, d.y * sa + d.z * ca);
      n = vec3<f32>(n.x, n.y * ca - n.z * sa, n.y * sa + n.z * ca);
    } else if (matId >= 1.95 && matId < 2.96) {
      let flex = clamp(matId - 2.0, 0.0, 1.0);
      let piv = vec3<f32>(0.0, 0.88, 0.16);
      let tilt = -armPose * 0.14;
      let ca = cos(tilt); let sa = sin(tilt);
      let d = p - piv;
      p = piv + vec3<f32>(d.x, d.y * ca - d.z * sa, d.y * sa + d.z * ca);
      p.y -= flex * flex * rodBend * 0.92;
      p.z -= flex * flex * rodBend * 0.34;
    }
    p = vec3<f32>(p.x * cr - p.y * sr, p.x * sr + p.y * cr, p.z);
    p = vec3<f32>(p.x, p.y * cp - p.z * sp, p.y * sp + p.z * cp);
    n = vec3<f32>(n.x * cr - n.y * sr, n.x * sr + n.y * cr, n.z);
    n = vec3<f32>(n.x, n.y * cp - n.z * sp, n.y * sp + n.z * cp);
    wp = vec3<f32>(p.x * cy + p.z * sy, p.y + bob, -p.x * sy + p.z * cy)
       + vec3<f32>(${BOAT_POS[0].toFixed(2)}, ${BOAT_POS[1].toFixed(2)}, ${BOAT_POS[2].toFixed(2)});
    wn = normalize(vec3<f32>(n.x * cy + n.z * sy, n.y, -n.x * sy + n.z * cy));
  }

  var reflFade = 1.0;
  if (mirror < 0.0) {
    let origY = wp.y;
    wp.y = -origY;
    wn.y = -wn.y;
    reflFade = smoothstep(-0.05, 0.25, origY) * 0.88;
  }

  var out : BoatOut;
  out.pos = u.viewProj * vec4<f32>(wp, 1.0);
  out.worldPos = wp;
  out.normal = wn;
  out.matId = matId;
  out.reflFade = reflFade;
  out.localPos = lp;
  return out;
}

@vertex fn vs_boat(@location(0) p : vec3<f32>, @location(1) n : vec3<f32>, @location(2) mat : f32) -> BoatOut {
  return boat_vs_impl(p, n, mat, 1.0);
}

@vertex fn vs_boat_refl(@location(0) p : vec3<f32>, @location(1) n : vec3<f32>, @location(2) mat : f32) -> BoatOut {
  return boat_vs_impl(p, n, mat, -1.0);
}

@fragment fn fs_boat(in : BoatOut) -> @location(0) vec4<f32> {
  let t = u.camTime.w;
  if (in.matId > 2.96 && in.matId < 3.5) {
    // HDR emissive oil lantern (energy > 4.0 triggers gentle bloom halo)
    let glow = vec3<f32>(6.8, 3.2, 0.92) * lantern_flicker(t);
    return vec4<f32>(glow, 1.0);
  }
  let toCam = u.camTime.xyz - in.worldPos;
  let dist = length(toCam);
  let v = toCam / max(dist, 1e-4);
  if (in.matId > 3.5 && in.matId < 4.5) {
    // Glossy lacquered red bobber
    let n = normalize(in.normal);
    let col = eval_pbr_lighting(in.worldPos, n, v, vec3<f32>(0.92, 0.14, 0.10), 0.12, 0.04, 1.0);
    return vec4<f32>(apply_aerial_perspective(col, dist, -v, in.worldPos.y), 1.0);
  }
  if (in.matId > 4.5) {
    let n = normalize(in.normal);
    let col = eval_pbr_lighting(in.worldPos, n, v, vec3<f32>(0.68, 0.62, 0.56), 0.40, 0.1, 1.0);
    return vec4<f32>(col, 1.0);
  }

  let uv = vec2<f32>(in.localPos.z * 0.45 + 0.5, (in.localPos.y + in.localPos.x * 0.5) * 0.85 + 0.5);
  var n = normalize(in.normal);
  var albedo = vec3<f32>(0.068, 0.038, 0.026);
  var rough = 0.65;
  var metal = 0.0;
  var ao = 1.0;

  if (in.matId < 0.5) {
    // Layer 2 weathered wooden boat planks & oar
    let mapRA = textureSampleLevel(pbrRoughAoTex, pbrSamp, uv, 2, 0.0);
    n = perturb_normal(n, uv, 2, 0.92);
    albedo = mix(vec3<f32>(0.036, 0.020, 0.014), vec3<f32>(0.095, 0.056, 0.036), mapRA.a);
    rough = clamp(mapRA.r, 0.42, 0.86);
    metal = mapRA.g * 0.35;
    ao = clamp(mapRA.b, 0.35, 1.0);
  } else if (in.matId > 0.5 && in.matId < 1.8) {
    // Matte wool/canvas fabric coat & hat
    let mapRA = textureSampleLevel(pbrRoughAoTex, pbrSamp, uv * 2.0, 1, 0.0);
    n = perturb_normal(n, uv * 2.0, 1, 0.32);
    albedo = vec3<f32>(0.032, 0.026, 0.034);
    rough = 0.90;
    ao = clamp(mapRA.b * 0.8 + 0.2, 0.45, 1.0);
  } else if (in.matId >= 1.95 && in.matId <= 2.96) {
    // Lacquered bamboo rod
    albedo = vec3<f32>(0.14, 0.088, 0.042);
    rough = 0.26;
    metal = 0.08;
  }

  var col = eval_pbr_lighting(in.worldPos, n, v, albedo, rough, metal, ao);
  if (in.matId > 0.5 && in.matId < 1.8) {
    // Soft cloth fuzz sheen on coat silhouette
    let fuzz = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 3.4);
    col += vec3<f32>(0.36, 0.24, 0.20) * fuzz * 0.38;
  }
  col = apply_aerial_perspective(col, dist, -v, in.worldPos.y);
  return vec4<f32>(col, 1.0);
}

@fragment fn fs_boat_refl(in : BoatOut) -> @location(0) vec4<f32> {
  if (in.matId > 2.96 && in.matId < 3.5) {
    return vec4<f32>(vec3<f32>(5.4, 2.5, 0.72) * lantern_flicker(u.camTime.w), 0.95);
  }
  return vec4<f32>(vec3<f32>(0.022, 0.014, 0.018), clamp(in.reflFade, 0.0, 1.0));
}
`;

// Physically based water with Fresnel, Beer-Lambert depth absorption, planar reflection sampling & live ripples
const AAA_WATER_WGSL = AAA_COMMON_WGSL + AAA_PBR_BINDINGS_WGSL + /* wgsl */ `
@group(2) @binding(0) var reflTex : texture_2d<f32>;
@group(2) @binding(1) var reflSamp : sampler;

struct WaterOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) worldPos : vec3<f32>,
  @location(1) screenUv : vec2<f32>,
}

@vertex fn vs_water(@location(0) p : vec3<f32>) -> WaterOut {
  let clip = u.viewProj * vec4<f32>(p, 1.0);
  let ndc = clip.xy / max(clip.w, 1e-5);
  var out : WaterOut;
  out.worldPos = p;
  out.pos = clip;
  out.screenUv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  return out;
}

fn water_normal(wp : vec2<f32>, t : f32, dist : f32) -> vec3<f32> {
  let atten = 1.0 / (1.0 + dist * 0.025 + dist * dist * 0.00024);
  let d0 = vec2<f32>(0.84, 0.54);
  let d1 = vec2<f32>(-0.46, 0.89);
  let d2 = vec2<f32>(0.29, -0.96);
  let d3 = vec2<f32>(-0.91, -0.41);
  let d4 = vec2<f32>(0.62, -0.78);

  var grad = d0 * (cos(dot(wp, d0) * 1.18 + t * 0.62) * 0.012)
           + d1 * (cos(dot(wp, d1) * 1.73 - t * 0.78) * 0.009)
           + d2 * (cos(dot(wp, d2) * 2.91 + t * 1.05) * 0.006)
           + d3 * (cos(dot(wp, d3) * 4.37 - t * 1.32) * 0.0042)
           + d4 * (cos(dot(wp, d4) * 6.85 + t * 1.65) * 0.0026);

  let eps = 0.22;
  let baseUV = rot2(wp * 0.34) + vec2<f32>(t * 0.06, -t * 0.09);
  let hC = fbm(baseUV);
  let hX = fbm(baseUV + vec2<f32>(eps, 0.0));
  let hZ = fbm(baseUV + vec2<f32>(0.0, eps));
  grad += vec2<f32>(hX - hC, hZ - hC) * (0.048 / eps) * 0.17;

  // Live bobber concentric wave normal perturbation
  let toBob = wp - u.fisherB.xy;
  let bobD = length(toBob);
  let bobInWater = smoothstep(0.45, 0.05, abs(u.fisherA.y));
  if (bobD > 0.05 && bobD < 8.5 && bobInWater > 0.01) {
    let dipBoost = 1.0 + clamp(-u.fisherA.y * 5.0, 0.0, 1.8);
    let slope = cos(bobD * 7.4 - t * 3.8) * exp(-bobD * 0.56) * 0.065 * bobInWater * dipBoost;
    grad += (toBob / bobD) * slope;
  }

  // Live splash ring normal perturbation
  let spPulse = u.fisherA.w;
  if (spPulse > 0.01) {
    let toSp = wp - u.fisherB.zw;
    let spD = length(toSp);
    if (spD > 0.05 && spD < 9.0) {
      let ringR = (1.0 - spPulse) * 2.8 + 0.18;
      let diff = spD - ringR;
      let slope = -diff * exp(-(diff * diff) * 9.0) * spPulse * 0.55;
      grad += (toSp / spD) * slope;
    }
  }

  let gust = 0.58 + 0.42 * noise2(wp * 0.09 + vec2<f32>(t * 0.04, -t * 0.025));
  grad *= atten * gust;
  return normalize(vec3<f32>(-grad.x, 1.0, -grad.y));
}

@fragment fn fs_water(in : WaterOut) -> @location(0) vec4<f32> {
  let t = u.camTime.w;
  let toFrag = in.worldPos - u.camTime.xyz;
  let dist = length(toFrag);
  let viewDir = toFrag / max(dist, 1e-4);
  let v = -viewDir;
  let wp = in.worldPos.xz;

  let n = water_normal(wp, t, dist);
  let reflDir = reflect(viewDir, n);
  let safeRefl = normalize(vec3<f32>(reflDir.x, max(0.004, abs(reflDir.y)), reflDir.z));
  var reflCol = twilight_sky_hdr(safeRefl, t, true, true);

  // Sample half-res planar reflection texture with ripple distortion & soft 5-tap blur
  let distort = n.xz * (0.042 / (1.0 + dist * 0.014));
  let ruv = clamp(in.screenUv + distort, vec2<f32>(0.002), vec2<f32>(0.998));
  let blurStep = vec2<f32>(0.0028, 0.0048) * clamp(dist * 0.02, 0.45, 1.8);
  let rc0 = textureSampleLevel(reflTex, reflSamp, ruv, 0.0);
  let rc1 = textureSampleLevel(reflTex, reflSamp, clamp(ruv + vec2<f32>(blurStep.x, 0.0), vec2<f32>(0.002), vec2<f32>(0.998)), 0.0);
  let rc2 = textureSampleLevel(reflTex, reflSamp, clamp(ruv - vec2<f32>(blurStep.x, 0.0), vec2<f32>(0.002), vec2<f32>(0.998)), 0.0);
  let rc3 = textureSampleLevel(reflTex, reflSamp, clamp(ruv + vec2<f32>(0.0, blurStep.y), vec2<f32>(0.002), vec2<f32>(0.998)), 0.0);
  let rc4 = textureSampleLevel(reflTex, reflSamp, clamp(ruv - vec2<f32>(0.0, blurStep.y), vec2<f32>(0.002), vec2<f32>(0.998)), 0.0);
  let planar = (rc0 * 2.0 + rc1 + rc2 + rc3 + rc4) * (1.0 / 6.0);
  reflCol = mix(reflCol, planar.rgb, clamp(planar.a, 0.0, 0.92));

  // Crisp GGX sun sparkle on ripples
  let sunDir = normalize(u.sunHawk.xyz);
  let h = normalize(sunDir + v);
  let ndh = max(dot(n, h), 0.0);
  let ndv = clamp(dot(n, v), 0.0, 1.0);
  let sparkle = d_ggx(ndh, 0.036) * 0.08 + d_ggx(ndh, 0.14) * 0.05;
  reflCol += vec3<f32>(2.4, 1.18, 0.50) * sparkle * smoothstep(6.0, 22.0, dist);

  // HDR bow oil-lantern water shimmer
  let toLan = wp - LANTERN_POS.xz;
  let lanD = length(toLan);
  let lanGlow = exp(-lanD * 0.38) * lantern_flicker(t);
  let lanSpec = pow(max(0.0, dot(n, normalize(normalize(LANTERN_POS - in.worldPos) + v))), 48.0);
  reflCol += vec3<f32>(3.2, 1.48, 0.44) * (lanGlow * 0.24 + lanSpec * lanGlow * 2.2);

  // Exact irregular coastline distance for Beer-Lambert depth absorption
  let ix = wp.x / 48.0;
  let iz = wp.y / 22.0;
  let itheta = atan2(iz, ix);
  let ir = sqrt(ix * ix + iz * iz) / max(island_coast_scale(itheta), 0.4);
  let depthMeters = clamp((ir - 0.94) * 14.0, 0.05, 8.0);
  let absorb = exp(-vec3<f32>(0.48, 0.30, 0.22) * depthMeters);
  let shallowTint = vec3<f32>(0.095, 0.068, 0.054);
  let deepTint = vec3<f32>(0.018, 0.020, 0.032);
  let bodyCol = mix(deepTint, shallowTint, absorb.g);

  // Soft boat-hull contact shadow on the lake surface
  let bdx = wp.x - (${BOAT_POS[0].toFixed(2)});
  let bdz = wp.y - (${BOAT_POS[2].toFixed(2)});
  let cy = cos(${BOAT_YAW.toFixed(4)});
  let sy = sin(${BOAT_YAW.toFixed(4)});
  let lx = bdx * cy - bdz * sy;
  let lz = bdx * sy + bdz * cy;
  let hullDist = length(vec2<f32>(lx / 1.15, lz / 2.65));
  let boatAo = mix(0.28, 1.0, smoothstep(0.65, 1.42, hullDist));

  // Shore AO & wet rim shadowing
  let shoreAO = smoothstep(0.95, 1.32, ir);
  let fresnel = clamp(0.02 + 0.98 * pow(1.0 - ndv, 5.0), 0.04, 0.96);

  var col = mix(bodyCol, reflCol, clamp(fresnel * 0.92 + 0.16, 0.16, 0.96));
  col *= mix(0.32, 1.0, shoreAO) * boatAo;

  // Dynamic bobber ring & splash crest luminance
  let bobD = length(wp - u.fisherB.xy);
  let bobInWater = smoothstep(0.45, 0.05, abs(u.fisherA.y));
  let bobRing = max(0.0, sin(bobD * 7.4 - t * 3.8)) * exp(-bobD * 0.56) * smoothstep(0.04, 0.36, bobD) * bobInWater;
  col += vec3<f32>(0.85, 0.54, 0.38) * bobRing * 0.32;
  let spPulse = u.fisherA.w;
  if (spPulse > 0.01) {
    let spD = length(wp - u.fisherB.zw);
    let ringR = (1.0 - spPulse) * 2.8 + 0.18;
    let ring = exp(-pow((spD - ringR) * 3.2, 2.0)) * spPulse;
    col += vec3<f32>(1.65, 1.05, 0.72) * ring * 0.65;
  }

  col = apply_aerial_perspective(col, dist, viewDir, 0.0);
  let fog = clamp(1.0 - exp(-dist * 0.009), 0.0, 0.85);
  let alpha = clamp(mix(0.48, 0.95, fresnel) + fog * 0.45 + (1.0 - boatAo) * 0.25, 0.44, 0.98);
  return vec4<f32>(col, alpha);
}
`;

// Slipstream & Speed FX (linear HDR compatible)
const AAA_SLIPSTREAM_WGSL = AAA_COMMON_WGSL + /* wgsl */ `
struct SlipOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv : vec2<f32>,
  @location(1) alpha : f32,
}

@vertex fn vs_slipstream(@builtin(vertex_index) vid : u32, @builtin(instance_index) iid : u32) -> SlipOut {
  let fi = f32(iid);
  let h0 = hash11(fi * 1.37 + 0.13);
  let h1 = hash11(fi * 2.91 + 0.47);
  let h2 = hash11(fi * 4.73 + 0.89);
  let boxSize = 20.0;
  let relV = u.flightVel.xyz;
  let spd = length(relV);
  let airDir = select(vec3<f32>(0.0, 0.0, -1.0), relV / max(spd, 1e-4), spd > 0.05);
  let t = u.camTime.w;
  let cam = u.camTime.xyz;
  let seed = vec3<f32>(h0, h1, h2) * boxSize;
  let local = (fract((seed - relV * t - cam) / boxSize) - vec3<f32>(0.5)) * boxSize;
  let center = cam + local;
  let streakLen = clamp(0.25 + spd * 0.055, 0.25, 1.8);
  let halfW = mix(0.006, 0.011, clamp(u.flightFx.x, 0.0, 1.0));
  let toCam = normalize(cam - center);
  var side = cross(airDir, toCam);
  let sl = length(side);
  side = select(vec3<f32>(1.0, 0.0, 0.0), side / max(sl, 1e-4), sl > 1e-3);
  var along = array<f32, 6>(-0.5, 0.5, 0.5, -0.5, 0.5, -0.5);
  var across = array<f32, 6>(-1.0, -1.0, 1.0, -1.0, 1.0, 1.0);
  let uA = along[vid];
  let uS = across[vid];
  let wp = center + airDir * (uA * streakLen) + side * (uS * halfW);
  let edgeFade = (1.0 - smoothstep(7.2, 10.0, max(abs(local.x), max(abs(local.y), abs(local.z)))))
               * smoothstep(1.2, 3.0, length(local));
  var out : SlipOut;
  out.pos = u.viewProj * vec4<f32>(wp, 1.0);
  out.uv = vec2<f32>(uA + 0.5, uS);
  out.alpha = u.flightVel.w * edgeFade * (0.55 + 0.45 * h2);
  return out;
}

@fragment fn fs_slipstream(in : SlipOut) -> @location(0) vec4<f32> {
  let tail = sin(clamp(in.uv.x, 0.0, 1.0) * PI);
  let core = max(0.0, 1.0 - abs(in.uv.y));
  let dive = clamp(u.flightFx.y, 0.0, 1.0);
  let col = mix(vec3<f32>(1.15, 0.92, 0.78), vec3<f32>(1.45, 0.96, 0.54), dive * 0.7);
  return vec4<f32>(col, clamp(tail * core * in.alpha * 0.20, 0.0, 0.22));
}
`;

const AAA_SPEED_FX_WGSL = AAA_COMMON_WGSL + /* wgsl */ `
struct FxOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) ndc : vec2<f32>,
}

@vertex fn vs_speed_fx(@builtin(vertex_index) vid : u32) -> FxOut {
  var pts = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  var out : FxOut;
  out.pos = vec4<f32>(pts[vid], 0.0, 1.0);
  out.ndc = pts[vid];
  return out;
}

@fragment fn fs_speed_fx(in : FxOut) -> @location(0) vec4<f32> {
  let speedFx = clamp(u.flightFx.x, 0.0, 1.0);
  let diveFx = clamp(u.flightFx.y, 0.0, 1.0);
  if (speedFx <= 0.01) { return vec4<f32>(0.0); }
  let aspect = u.viewport.x / max(u.viewport.y, 1.0);
  let p = vec2<f32>(in.ndc.x * aspect * 0.72, in.ndc.y);
  let r = length(p);
  let ang = atan2(p.y, p.x);
  let band = floor((ang + PI) * 22.0);
  let rnd = hash11(band * 1.73 + 0.31);
  let seg = fract(r * (2.6 + rnd * 1.8) - u.camTime.w * (5.2 + speedFx * 6.5) + rnd * TWO_PI);
  let angLocal = fract((ang + PI) * 22.0) - 0.5;
  let rayThin = exp(-angLocal * angLocal * (95.0 + rnd * 55.0));
  let segMask = smoothstep(0.55, 0.88, seg) * smoothstep(1.0, 0.90, seg);
  let lines = rayThin * segMask * smoothstep(0.56, 1.08, r) * step(0.66, rnd);
  let vig = smoothstep(0.72, 1.45, r) * (0.04 + diveFx * 0.06) * speedFx;
  let lineCol = mix(vec3<f32>(1.25, 0.96, 0.78), vec3<f32>(1.65, 0.98, 0.48), diveFx * 0.65);
  let col = mix(vec3<f32>(0.02, 0.01, 0.02), lineCol, clamp(lines * 2.2, 0.0, 1.0));
  return vec4<f32>(col, clamp(vig + lines * speedFx * (0.09 + diveFx * 0.09), 0.0, 0.18));
}
`;

// ── Post-Processing Shaders ──────────────────────────────────────────────────

const FULLSCREEN_VS_WGSL = /* wgsl */ `
struct FullOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv : vec2<f32>,
}

@vertex fn vs_full(@builtin(vertex_index) vid : u32) -> FullOut {
  var pts = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  let p = pts[vid];
  var out : FullOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}
`;

const SSCS_AO_WGSL = AAA_COMMON_WGSL + FULLSCREEN_VS_WGSL + /* wgsl */ `
@group(1) @binding(0) var hdrTex : texture_2d<f32>;
@group(1) @binding(1) var depthTex : texture_depth_2d;
@group(1) @binding(2) var linSamp : sampler;

fn load_world(uv : vec2<f32>, dims : vec2<i32>) -> vec4<f32> {
  let px = clamp(vec2<i32>(uv * vec2<f32>(dims)), vec2<i32>(0), dims - vec2<i32>(1));
  let d = textureLoad(depthTex, px, 0);
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let h = u.invViewProj * vec4<f32>(ndc, d, 1.0);
  return vec4<f32>(h.xyz / max(h.w, 1e-5), d);
}

@fragment fn fs_sscs_ao(in : FullOut) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  let px = clamp(vec2<i32>(in.uv * vec2<f32>(dims)), vec2<i32>(0), dims - vec2<i32>(1));
  let centerCol = textureLoad(hdrTex, px, 0).rgb;
  let d0 = textureLoad(depthTex, px, 0);
  if (d0 >= 0.99985) {
    return vec4<f32>(centerCol, 1.0);
  }

  let wp0 = load_world(in.uv, dims).xyz;
  let viewDist = length(wp0 - u.camTime.xyz);
  if (viewDist > 135.0) {
    return vec4<f32>(centerCol, 1.0);
  }

  let sunDir = normalize(u.sunHawk.xyz);
  let jitter = hash21(in.pos.xy + vec2<f32>(u.aaaParams.x * 0.73, 0.19));

  // 1. Short-range directional sun contact shadow march (6 taps)
  var shadow = 1.0;
  let maxLen = clamp(viewDist * 0.045, 0.25, 2.2);
  for (var i = 1; i <= 6; i++) {
    let f = (f32(i) - 0.35 + jitter * 0.5) / 6.0;
    let testW = wp0 + sunDir * (f * maxLen);
    let clip = u.viewProj * vec4<f32>(testW, 1.0);
    if (clip.w <= 0.1) { continue; }
    let ndc = clip.xyz / clip.w;
    let suv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) { continue; }
    let spx = clamp(vec2<i32>(suv * vec2<f32>(dims)), vec2<i32>(0), dims - vec2<i32>(1));
    let sceneD = textureLoad(depthTex, spx, 0);
    let diff = ndc.z - sceneD;
    if (diff > 0.00018 && diff < 0.0085) {
      shadow = min(shadow, mix(0.62, 1.0, f * 0.85));
    }
  }

  // 2. 6-tap screen-space hemisphere contact AO
  let texel = 1.0 / max(vec2<f32>(dims), vec2<f32>(1.0));
  let aoRad = clamp(34.0 / max(viewDist, 4.0), 2.5, 11.0);
  var occ = 0.0;
  let baseAng = jitter * TWO_PI;
  for (var i = 0; i < 6; i++) {
    let ang = baseAng + f32(i) * (TWO_PI / 6.0);
    let r = aoRad * (0.45 + 0.55 * (f32((i % 2) + 1) * 0.5));
    let suv = clamp(in.uv + vec2<f32>(cos(ang), sin(ang)) * r * texel, vec2<f32>(0.001), vec2<f32>(0.999));
    let sW = load_world(suv, dims);
    if (sW.w >= 0.99985) { continue; }
    let dVec = sW.xyz - wp0;
    let dLen = length(dVec);
    let rangeW = smoothstep(3.2, 0.15, dLen);
    let depthGap = smoothstep(0.06, 0.35, viewDist - length(sW.xyz - u.camTime.xyz));
    occ += depthGap * rangeW;
  }
  let ao = clamp(1.0 - occ * 0.095, 0.62, 1.0);
  let distFade = smoothstep(135.0, 55.0, viewDist);
  let mult = mix(1.0, shadow * ao, distFade);
  return vec4<f32>(centerCol * mult, 1.0);
}
`;

const TAA_WGSL = AAA_COMMON_WGSL + FULLSCREEN_VS_WGSL + /* wgsl */ `
@group(1) @binding(0) var currTex : texture_2d<f32>;
@group(1) @binding(1) var histTex : texture_2d<f32>;
@group(1) @binding(2) var depthTex : texture_depth_2d;
@group(1) @binding(3) var linSamp : sampler;

fn rgb_to_ycocg(c : vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    0.25 * c.r + 0.5 * c.g + 0.25 * c.b,
    0.5 * c.r - 0.5 * c.b,
    -0.25 * c.r + 0.5 * c.g - 0.25 * c.b,
  );
}

fn ycocg_to_rgb(c : vec3<f32>) -> vec3<f32> {
  let tmp = c.x - c.z;
  return max(vec3<f32>(tmp + c.y, c.x + c.z, tmp - c.y), vec3<f32>(0.0));
}

@fragment fn fs_taa(in : FullOut) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(currTex, 0));
  let texel = 1.0 / max(vec2<f32>(dims), vec2<f32>(1.0));
  let jitUv = vec2<f32>(u.jitterInfo.x * 0.5, -u.jitterInfo.y * 0.5);
  let unjitUv = clamp(in.uv + jitUv, vec2<f32>(0.0005), vec2<f32>(0.9995));
  let curr = textureSampleLevel(currTex, linSamp, unjitUv, 0.0).rgb;

  if (u.aaaParams.y > 0.5) {
    return vec4<f32>(curr, 1.0);
  }

  let px = clamp(vec2<i32>(in.uv * vec2<f32>(dims)), vec2<i32>(0), dims - vec2<i32>(1));
  let depth = textureLoad(depthTex, px, 0);
  let ndc = vec2<f32>(in.uv.x * 2.0 - 1.0, 1.0 - in.uv.y * 2.0);
  let worldH = u.invUnjitViewProj * vec4<f32>(ndc, depth, 1.0);
  let worldP = worldH.xyz / max(worldH.w, 1e-5);
  let prevClip = u.prevViewProj * vec4<f32>(worldP, 1.0);
  let prevNdc = prevClip.xy / max(prevClip.w, 1e-5);
  let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);

  if (prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0) {
    return vec4<f32>(curr, 1.0);
  }

  // 3x3 YCoCg variance-clipped neighborhood clamp prevents ghosting on moving birds
  var m1 = vec3<f32>(0.0);
  var m2 = vec3<f32>(0.0);
  for (var oy = -1; oy <= 1; oy++) {
    for (var ox = -1; ox <= 1; ox++) {
      let suv = clamp(unjitUv + vec2<f32>(f32(ox), f32(oy)) * texel, vec2<f32>(0.0005), vec2<f32>(0.9995));
      let s = rgb_to_ycocg(textureSampleLevel(currTex, linSamp, suv, 0.0).rgb);
      m1 += s;
      m2 += s * s;
    }
  }
  let mean = m1 / 9.0;
  let variance = max(m2 / 9.0 - mean * mean, vec3<f32>(0.0));
  let sigma = sqrt(variance) * 1.35;
  let minC = mean - sigma;
  let maxC = mean + sigma;

  let histRaw = textureSampleLevel(histTex, linSamp, prevUv, 0.0).rgb;
  let histY = clamp(rgb_to_ycocg(histRaw), minC, maxC);
  let histClamped = ycocg_to_rgb(histY);

  let velPx = length((in.uv - prevUv) * vec2<f32>(dims));
  let motionT = clamp(velPx / 18.0, 0.0, 1.0);
  let diffLum = abs(rgb_to_ycocg(curr).x - rgb_to_ycocg(histRaw).x) / max(mean.x + 0.12, 0.12);
  let disocc = clamp((diffLum - 0.18) * 1.5, 0.0, 1.0);
  let weight = mix(0.88, 0.15, max(motionT, disocc * 0.72));
  return vec4<f32>(mix(curr, histClamped, weight), 1.0);
}
`;

const MOTION_BLUR_WGSL = AAA_COMMON_WGSL + FULLSCREEN_VS_WGSL + /* wgsl */ `
@group(1) @binding(0) var srcTex : texture_2d<f32>;
@group(1) @binding(1) var depthTex : texture_depth_2d;
@group(1) @binding(2) var linSamp : sampler;

@fragment fn fs_motion_blur(in : FullOut) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  let px = clamp(vec2<i32>(in.uv * vec2<f32>(dims)), vec2<i32>(0), dims - vec2<i32>(1));
  let depth = textureLoad(depthTex, px, 0);
  let base = textureSampleLevel(srcTex, linSamp, in.uv, 0.0).rgb;

  if (u.aaaParams.y > 0.5 || depth >= 0.9999) {
    return vec4<f32>(base, 1.0);
  }

  let ndc = vec2<f32>(in.uv.x * 2.0 - 1.0, 1.0 - in.uv.y * 2.0);
  let worldH = u.invUnjitViewProj * vec4<f32>(ndc, depth, 1.0);
  let worldP = worldH.xyz / max(worldH.w, 1e-5);
  let prevClip = u.prevViewProj * vec4<f32>(worldP, 1.0);
  let prevNdc = prevClip.xy / max(prevClip.w, 1e-5);
  let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);

  let diveBoost = 1.0 + clamp(u.flightFx.x * 0.55 + u.flightFx.y * 0.85, 0.0, 1.4);
  var vel = (in.uv - prevUv) * 0.42 * diveBoost;
  let vLen = length(vel);
  if (vLen < 0.0008) {
    return vec4<f32>(base, 1.0);
  }
  let maxR = 0.022;
  if (vLen > maxR) {
    vel *= maxR / vLen;
  }

  var acc = base;
  var wSum = 1.0;
  for (var i = 1; i <= 4; i++) {
    let f = f32(i) / 4.0;
    let w = 1.0 - f * 0.45;
    acc += textureSampleLevel(srcTex, linSamp, clamp(in.uv + vel * f, vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb * w;
    acc += textureSampleLevel(srcTex, linSamp, clamp(in.uv - vel * f, vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb * w;
    wSum += w * 2.0;
  }
  return vec4<f32>(acc / wSum, 1.0);
}
`;

const BLOOM_WGSL = FULLSCREEN_VS_WGSL + /* wgsl */ `
struct BloomParams {
  dir : vec2<f32>,
  threshold : f32,
  knee : f32,
}

@group(0) @binding(0) var<uniform> bp : BloomParams;
@group(0) @binding(1) var srcTex : texture_2d<f32>;
@group(0) @binding(2) var linSamp : sampler;

@fragment fn fs_extract(in : FullOut) -> @location(0) vec4<f32> {
  let col = min(textureSampleLevel(srcTex, linSamp, in.uv, 0.0).rgb, vec3<f32>(16.0));
  let lum = dot(col, vec3<f32>(0.2126, 0.7152, 0.0722));
  let soft = clamp(lum - bp.threshold + bp.knee, 0.0, 2.0 * bp.knee);
  let contrib = max(lum - bp.threshold, (soft * soft) / max(4.0 * bp.knee, 1e-4));
  let factor = contrib / max(lum, 1e-4);
  return vec4<f32>(col * max(factor, 0.0), 1.0);
}

@fragment fn fs_downsample(in : FullOut) -> @location(0) vec4<f32> {
  let t = bp.dir;
  let c0 = textureSampleLevel(srcTex, linSamp, clamp(in.uv + vec2<f32>(-t.x, -t.y), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb;
  let c1 = textureSampleLevel(srcTex, linSamp, clamp(in.uv + vec2<f32>( t.x, -t.y), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb;
  let c2 = textureSampleLevel(srcTex, linSamp, clamp(in.uv + vec2<f32>(-t.x,  t.y), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb;
  let c3 = textureSampleLevel(srcTex, linSamp, clamp(in.uv + vec2<f32>( t.x,  t.y), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb;
  return vec4<f32>((c0 + c1 + c2 + c3) * 0.25, 1.0);
}

@fragment fn fs_blur(in : FullOut) -> @location(0) vec4<f32> {
  let d = bp.dir;
  var acc = textureSampleLevel(srcTex, linSamp, in.uv, 0.0).rgb * 0.227027;
  acc += textureSampleLevel(srcTex, linSamp, clamp(in.uv + d * 1.384615, vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb * 0.316216;
  acc += textureSampleLevel(srcTex, linSamp, clamp(in.uv - d * 1.384615, vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb * 0.316216;
  acc += textureSampleLevel(srcTex, linSamp, clamp(in.uv + d * 3.230769, vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb * 0.070270;
  acc += textureSampleLevel(srcTex, linSamp, clamp(in.uv - d * 3.230769, vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb * 0.070270;
  return vec4<f32>(acc, 1.0);
}
`;

const COMPOSITE_WGSL = FULLSCREEN_VS_WGSL + /* wgsl */ `
@group(0) @binding(0) var mbTex : texture_2d<f32>;
@group(0) @binding(1) var bloomHalfTex : texture_2d<f32>;
@group(0) @binding(2) var bloomQuarterTex : texture_2d<f32>;
@group(0) @binding(3) var linSamp : sampler;

fn aces_filmic(x : vec3<f32>) -> vec3<f32> {
  let c = max(x, vec3<f32>(0.0));
  return clamp((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}

// Interleaved gradient noise dither (Jorge Jimenez) to eliminate sky banding
fn ign_dither(px : vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(px, vec2<f32>(0.06711056, 0.00583715)))) - 0.5;
}

@fragment fn fs_composite(in : FullOut) -> @location(0) vec4<f32> {
  let centered = in.uv - vec2<f32>(0.5);
  let r2 = dot(centered, centered);

  // Subtle corner-only micro chromatic aberration
  let caOff = centered * (r2 * 0.0042);
  let rCh = textureSampleLevel(mbTex, linSamp, clamp(in.uv + caOff, vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).r;
  let gCh = textureSampleLevel(mbTex, linSamp, in.uv, 0.0).g;
  let bCh = textureSampleLevel(mbTex, linSamp, clamp(in.uv - caOff, vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).b;
  var hdr = vec3<f32>(rCh, gCh, bCh);

  // Subtle multi-scale HDR bloom combine (~0.22 total)
  let bloomH = textureSampleLevel(bloomHalfTex, linSamp, in.uv, 0.0).rgb;
  let bloomQ = textureSampleLevel(bloomQuarterTex, linSamp, in.uv, 0.0).rgb;
  hdr += bloomH * 0.13 + bloomQ * 0.09;

  // Exposure + ACES filmic tone map
  var col = aces_filmic(hdr * 1.12);

  // Subtle warm-dusk / cool-shadow split-tone grading
  let lum = dot(col, vec3<f32>(0.2126, 0.7152, 0.0722));
  let shadowTint = vec3<f32>(0.96, 0.96, 1.05);
  let highlightTint = vec3<f32>(1.04, 1.00, 0.95);
  col *= mix(shadowTint, highlightTint, smoothstep(0.18, 0.82, lum));

  // Gentle cinematic lens vignette
  col *= 1.0 - smoothstep(0.28, 0.82, r2) * 0.22;

  // Linear -> sRGB + interleaved gradient dither
  var srgb = pow(max(col, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
  srgb += vec3<f32>(ign_dither(in.pos.xy) * (1.0 / 255.0));
  return vec4<f32>(clamp(srgb, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
`;

// ── Pipeline Class ───────────────────────────────────────────────────────────

export class FlockAAAPipeline {
  constructor(renderer) {
    this.renderer = renderer;
    this.device = renderer.device;
    this.ready = false;
    this.disposed = false;
    this.width = 0;
    this.height = 0;
    this.frameIndex = 0;
    this.histFlip = false;
    this.historyResetPending = true;
    this.prevViewProj = new Float32Array(16);
    this.prevCamPos = [0, 0, 0];
    this.prevJitter = [0, 0];
    this.uniformArr = new Float32Array(AAA_UNIFORM_FLOATS);
    this.jitVP = new Float32Array(16);
    this.invJitVP = new Float32Array(16);
    this._lastBirdBuf = null;
    this._lastHawkBuf = null;
    this._lastTreeBuf = null;
    this._lastFishBuf = null;

    // Render targets (allocated in resize())
    this.hdrTex = null;
    this.hdrPostTex = null;
    this.depthTex = null;
    this.reflTex = null;
    this.reflDepthTex = null;
    this.histA = null;
    this.histB = null;
    this.mbTex = null;
    this.bloomA = null;
    this.bloomB = null;
    this.bloomQ1 = null;
    this.bloomQ2 = null;

    this._initResources();
    this.resize();
    this.ready = true;
  }

  _initResources() {
    const device = this.device;

    this.uniformBuf = device.createBuffer({
      label: 'aaa-uniforms',
      size: AAA_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    // Separate uniform buffers for each bloom pass (no overwrite hazard inside one encoder)
    const mkBloomBuf = (label) => device.createBuffer({
      label,
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.bloomExtractBuf = mkBloomBuf('aaa-bloom-extract');
    this.bloomHalfHBuf = mkBloomBuf('aaa-bloom-hh');
    this.bloomHalfVBuf = mkBloomBuf('aaa-bloom-hv');
    this.bloomDownBuf = mkBloomBuf('aaa-bloom-down');
    this.bloomQtrHBuf = mkBloomBuf('aaa-bloom-qh');
    this.bloomQtrVBuf = mkBloomBuf('aaa-bloom-qv');

    this.linSamp = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    this.hdriSamp = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat', addressModeV: 'clamp-to-edge' });
    this.pbrSamp = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' });

    // Procedural CPU PBR material maps (256x256, 4-layer 2d-array)
    const pbr = generateProceduralPBRTextures(device);
    this.pbrNormalTex = pbr.pbrNormalTex;
    this.pbrRoughAoTex = pbr.pbrRoughAoTex;

    // Procedural HDRI environment targets
    this.hdriSpecTex = device.createTexture({
      label: 'aaa-hdri-spec',
      size: [256, 128],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.hdriIrradTex = device.createTexture({
      label: 'aaa-hdri-irrad',
      size: [64, 32],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });

    // Bind group layouts
    this.bglUniform = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
    });
    this.bglStorage = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    this.bglPbr = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.bglRefl = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.bglHdriBake = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.bglSscs = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.bglTaa = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.bglBloom = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.bglComposite = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    this.bgUniform = device.createBindGroup({
      layout: this.bglUniform,
      entries: [{ binding: 0, resource: { buffer: this.uniformBuf } }],
    });
    this.bgPbr = device.createBindGroup({
      layout: this.bglPbr,
      entries: [
        { binding: 0, resource: this.hdriSpecTex.createView() },
        { binding: 1, resource: this.hdriIrradTex.createView() },
        { binding: 2, resource: this.pbrNormalTex.createView({ dimension: '2d-array' }) },
        { binding: 3, resource: this.pbrRoughAoTex.createView({ dimension: '2d-array' }) },
        { binding: 4, resource: this.hdriSamp },
        { binding: 5, resource: this.pbrSamp },
      ],
    });

    // Bake HDRI specular & irradiance maps once on GPU
    const hdriSpecMod = device.createShaderModule({ code: HDRI_SPEC_WGSL });
    const hdriSpecPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform] }),
      vertex: { module: hdriSpecMod, entryPoint: 'vs_full' },
      fragment: { module: hdriSpecMod, entryPoint: 'fs_hdri_spec', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    });
    const hdriIrradMod = device.createShaderModule({ code: HDRI_IRRAD_WGSL });
    const hdriIrradPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform, this.bglHdriBake] }),
      vertex: { module: hdriIrradMod, entryPoint: 'vs_full' },
      fragment: { module: hdriIrradMod, entryPoint: 'fs_hdri_irrad', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    });
    const bgHdriBake = device.createBindGroup({
      layout: this.bglHdriBake,
      entries: [
        { binding: 0, resource: this.hdriSpecTex.createView() },
        { binding: 1, resource: this.hdriSamp },
      ],
    });
    // Write dusk sun direction so HDRI bake matches scene
    this.uniformArr[84] = 0.36; this.uniformArr[85] = 0.14; this.uniformArr[86] = -0.92;
    device.queue.writeBuffer(this.uniformBuf, 0, this.uniformArr);
    const bakeEnc = device.createCommandEncoder();
    const pSpec = bakeEnc.beginRenderPass({
      colorAttachments: [{ view: this.hdriSpecTex.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    pSpec.setPipeline(hdriSpecPipe);
    pSpec.setBindGroup(0, this.bgUniform);
    pSpec.draw(3);
    pSpec.end();
    const pIrr = bakeEnc.beginRenderPass({
      colorAttachments: [{ view: this.hdriIrradTex.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    pIrr.setPipeline(hdriIrradPipe);
    pIrr.setBindGroup(0, this.bgUniform);
    pIrr.setBindGroup(1, bgHdriBake);
    pIrr.draw(3);
    pIrr.end();
    device.queue.submit([bakeEnc.finish()]);

    // Scene render pipelines (all targeting rgba16float + depth24plus, sampleCount: 1)
    const hdrTarget = [{ format: 'rgba16float' }];
    const hdrBlendTarget = [{ format: 'rgba16float', blend: ALPHA_BLEND }];
    const dsWrite = { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' };
    const dsNoWrite = { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' };

    const skyMod = device.createShaderModule({ code: AAA_SKY_WGSL });
    this.skyPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform] }),
      vertex: { module: skyMod, entryPoint: 'vs_sky' },
      fragment: { module: skyMod, entryPoint: 'fs_sky', targets: hdrTarget },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
    });

    const islandMod = device.createShaderModule({ code: AAA_ISLAND_WGSL });
    this.islandPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform, this.bglPbr] }),
      vertex: {
        module: islandMod,
        entryPoint: 'vs_island',
        buffers: [{ arrayStride: 28, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }, { shaderLocation: 2, offset: 24, format: 'float32' }] }],
      },
      fragment: { module: islandMod, entryPoint: 'fs_island', targets: hdrTarget },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: dsWrite,
    });

    const reedMod = device.createShaderModule({ code: AAA_REED_WGSL });
    this.reedPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform, this.bglPbr] }),
      vertex: {
        module: reedMod,
        entryPoint: 'vs_reed',
        buffers: [{ arrayStride: 32, stepMode: 'instance', attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }, { shaderLocation: 1, offset: 16, format: 'float32x4' }] }],
      },
      fragment: { module: reedMod, entryPoint: 'fs_reed', targets: hdrTarget },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: dsWrite,
    });

    const treeMod = device.createShaderModule({ code: AAA_TREE_WGSL });
    const treeLayout = device.createPipelineLayout({ bindGroupLayouts: [this.bglStorage, this.bglPbr] });
    const treeVBL = [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }, { shaderLocation: 1, offset: 8, format: 'float32' }] }];
    this.treePipe = device.createRenderPipeline({
      layout: treeLayout,
      vertex: { module: treeMod, entryPoint: 'vs_tree', buffers: treeVBL },
      fragment: { module: treeMod, entryPoint: 'fs_tree', targets: hdrTarget },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: dsWrite,
    });
    this.treeReflPipe = device.createRenderPipeline({
      layout: treeLayout,
      vertex: { module: treeMod, entryPoint: 'vs_tree_refl', buffers: treeVBL },
      fragment: { module: treeMod, entryPoint: 'fs_tree_refl', targets: hdrTarget },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: dsWrite,
    });

    const birdMod = device.createShaderModule({ code: AAA_BIRD_WGSL });
    const birdLayout = device.createPipelineLayout({ bindGroupLayouts: [this.bglStorage, this.bglPbr] });
    const birdVBL = [{ arrayStride: 32, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32' }, { shaderLocation: 2, offset: 16, format: 'float32' }, { shaderLocation: 3, offset: 20, format: 'float32x3' }] }];
    this.birdPipe = device.createRenderPipeline({
      layout: birdLayout,
      vertex: { module: birdMod, entryPoint: 'vs_bird', buffers: birdVBL },
      fragment: { module: birdMod, entryPoint: 'fs_bird', targets: hdrTarget },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: dsWrite,
    });
    this.birdReflPipe = device.createRenderPipeline({
      layout: birdLayout,
      vertex: { module: birdMod, entryPoint: 'vs_bird_refl', buffers: birdVBL },
      fragment: { module: birdMod, entryPoint: 'fs_bird_refl', targets: hdrTarget },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: dsWrite,
    });

    const fishMod = device.createShaderModule({ code: AAA_FISH_WGSL });
    const fishLayout = device.createPipelineLayout({ bindGroupLayouts: [this.bglStorage, this.bglPbr] });
    const fishVBL = [{ arrayStride: 28, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32' }, { shaderLocation: 2, offset: 16, format: 'float32x3' }] }];
    this.fishUnderPipe = device.createRenderPipeline({
      layout: fishLayout,
      vertex: { module: fishMod, entryPoint: 'vs_fish_under', buffers: fishVBL },
      fragment: { module: fishMod, entryPoint: 'fs_fish_under', targets: hdrTarget },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: dsWrite,
    });
    this.fishAbovePipe = device.createRenderPipeline({
      layout: fishLayout,
      vertex: { module: fishMod, entryPoint: 'vs_fish_above', buffers: fishVBL },
      fragment: { module: fishMod, entryPoint: 'fs_fish_above', targets: hdrTarget },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: dsWrite,
    });

    const boatMod = device.createShaderModule({ code: AAA_BOAT_WGSL });
    const boatLayout = device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform, this.bglPbr] });
    const boatVBL = [{ arrayStride: 28, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }, { shaderLocation: 2, offset: 24, format: 'float32' }] }];
    this.boatPipe = device.createRenderPipeline({
      layout: boatLayout,
      vertex: { module: boatMod, entryPoint: 'vs_boat', buffers: boatVBL },
      fragment: { module: boatMod, entryPoint: 'fs_boat', targets: hdrTarget },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: dsWrite,
    });
    this.boatReflPipe = device.createRenderPipeline({
      layout: boatLayout,
      vertex: { module: boatMod, entryPoint: 'vs_boat_refl', buffers: boatVBL },
      fragment: { module: boatMod, entryPoint: 'fs_boat_refl', targets: hdrTarget },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: dsWrite,
    });

    const waterMod = device.createShaderModule({ code: AAA_WATER_WGSL });
    this.waterPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform, this.bglPbr, this.bglRefl] }),
      vertex: { module: waterMod, entryPoint: 'vs_water', buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }] },
      fragment: { module: waterMod, entryPoint: 'fs_water', targets: hdrBlendTarget },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: dsWrite,
    });

    const slipMod = device.createShaderModule({ code: AAA_SLIPSTREAM_WGSL });
    this.slipstreamPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform] }),
      vertex: { module: slipMod, entryPoint: 'vs_slipstream' },
      fragment: { module: slipMod, entryPoint: 'fs_slipstream', targets: hdrBlendTarget },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: dsNoWrite,
    });

    const speedFxMod = device.createShaderModule({ code: AAA_SPEED_FX_WGSL });
    this.speedFxPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform] }),
      vertex: { module: speedFxMod, entryPoint: 'vs_speed_fx' },
      fragment: { module: speedFxMod, entryPoint: 'fs_speed_fx', targets: hdrBlendTarget },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
    });

    // Post-processing pipelines
    const sscsMod = device.createShaderModule({ code: SSCS_AO_WGSL });
    this.sscsPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform, this.bglSscs] }),
      vertex: { module: sscsMod, entryPoint: 'vs_full' },
      fragment: { module: sscsMod, entryPoint: 'fs_sscs_ao', targets: hdrTarget },
      primitive: { topology: 'triangle-list' },
    });

    const taaMod = device.createShaderModule({ code: TAA_WGSL });
    this.taaPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform, this.bglTaa] }),
      vertex: { module: taaMod, entryPoint: 'vs_full' },
      fragment: { module: taaMod, entryPoint: 'fs_taa', targets: hdrTarget },
      primitive: { topology: 'triangle-list' },
    });

    const mbMod = device.createShaderModule({ code: MOTION_BLUR_WGSL });
    this.mbPipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform, this.bglSscs] }),
      vertex: { module: mbMod, entryPoint: 'vs_full' },
      fragment: { module: mbMod, entryPoint: 'fs_motion_blur', targets: hdrTarget },
      primitive: { topology: 'triangle-list' },
    });

    const bloomMod = device.createShaderModule({ code: BLOOM_WGSL });
    const bloomLayout = device.createPipelineLayout({ bindGroupLayouts: [this.bglBloom] });
    this.bloomExtractPipe = device.createRenderPipeline({
      layout: bloomLayout,
      vertex: { module: bloomMod, entryPoint: 'vs_full' },
      fragment: { module: bloomMod, entryPoint: 'fs_extract', targets: hdrTarget },
      primitive: { topology: 'triangle-list' },
    });
    this.bloomDownPipe = device.createRenderPipeline({
      layout: bloomLayout,
      vertex: { module: bloomMod, entryPoint: 'vs_full' },
      fragment: { module: bloomMod, entryPoint: 'fs_downsample', targets: hdrTarget },
      primitive: { topology: 'triangle-list' },
    });
    this.bloomBlurPipe = device.createRenderPipeline({
      layout: bloomLayout,
      vertex: { module: bloomMod, entryPoint: 'vs_full' },
      fragment: { module: bloomMod, entryPoint: 'fs_blur', targets: hdrTarget },
      primitive: { topology: 'triangle-list' },
    });

    const compMod = device.createShaderModule({ code: COMPOSITE_WGSL });
    this.compositePipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglComposite] }),
      vertex: { module: compMod, entryPoint: 'vs_full' },
      fragment: { module: compMod, entryPoint: 'fs_composite', targets: [{ format: this.renderer.format }] },
      primitive: { topology: 'triangle-list' },
    });

    this._syncStorageBindGroups();
  }

  _syncStorageBindGroups() {
    const r = this.renderer;
    const d = this.device;
    if (this._lastBirdBuf !== r.birdSlot.buffer) {
      this._lastBirdBuf = r.birdSlot.buffer;
      this.bgBirds = d.createBindGroup({
        layout: this.bglStorage,
        entries: [{ binding: 0, resource: { buffer: this.uniformBuf } }, { binding: 1, resource: { buffer: r.birdSlot.buffer } }],
      });
    }
    if (this._lastHawkBuf !== r.hawkSlot.buffer) {
      this._lastHawkBuf = r.hawkSlot.buffer;
      this.bgHawk = d.createBindGroup({
        layout: this.bglStorage,
        entries: [{ binding: 0, resource: { buffer: this.uniformBuf } }, { binding: 1, resource: { buffer: r.hawkSlot.buffer } }],
      });
    }
    if (this._lastTreeBuf !== r.treeSlot.buffer) {
      this._lastTreeBuf = r.treeSlot.buffer;
      this.bgTrees = d.createBindGroup({
        layout: this.bglStorage,
        entries: [{ binding: 0, resource: { buffer: this.uniformBuf } }, { binding: 1, resource: { buffer: r.treeSlot.buffer } }],
      });
    }
    if (this._lastFishBuf !== r.fishSlot.buffer) {
      this._lastFishBuf = r.fishSlot.buffer;
      this.bgFish = d.createBindGroup({
        layout: this.bglStorage,
        entries: [{ binding: 0, resource: { buffer: this.uniformBuf } }, { binding: 1, resource: { buffer: r.fishSlot.buffer } }],
      });
    }
  }

  _destroyTargets() {
    for (const tex of [
      this.hdrTex, this.hdrPostTex, this.depthTex,
      this.reflTex, this.reflDepthTex,
      this.histA, this.histB, this.mbTex,
      this.bloomA, this.bloomB, this.bloomQ1, this.bloomQ2,
    ]) {
      if (tex) tex.destroy();
    }
    this.hdrTex = this.hdrPostTex = this.depthTex = null;
    this.reflTex = this.reflDepthTex = null;
    this.histA = this.histB = this.mbTex = null;
    this.bloomA = this.bloomB = this.bloomQ1 = this.bloomQ2 = null;
  }

  resetHistory() {
    this.historyResetPending = true;
  }

  resize() {
    const r = this.renderer;
    const w = Math.max(1, r.width);
    const h = Math.max(1, r.height);
    if (w === this.width && h === this.height && this.hdrTex) return;
    this._destroyTargets();
    this.width = w;
    this.height = h;
    const hw = Math.max(1, w >> 1);
    const hh = Math.max(1, h >> 1);
    const qw = Math.max(1, w >> 2);
    const qh = Math.max(1, h >> 2);
    const d = this.device;

    const rtUsage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    const histUsage = rtUsage | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST;

    this.hdrTex = d.createTexture({ label: 'aaa-hdr', size: [w, h], format: 'rgba16float', usage: rtUsage });
    this.hdrPostTex = d.createTexture({ label: 'aaa-hdr-post', size: [w, h], format: 'rgba16float', usage: rtUsage });
    this.depthTex = d.createTexture({ label: 'aaa-depth', size: [w, h], format: 'depth24plus', usage: rtUsage });
    this.reflTex = d.createTexture({ label: 'aaa-refl', size: [hw, hh], format: 'rgba16float', usage: rtUsage });
    this.reflDepthTex = d.createTexture({ label: 'aaa-refl-depth', size: [hw, hh], format: 'depth24plus', usage: rtUsage });
    this.histA = d.createTexture({ label: 'aaa-hist-a', size: [w, h], format: 'rgba16float', usage: histUsage });
    this.histB = d.createTexture({ label: 'aaa-hist-b', size: [w, h], format: 'rgba16float', usage: histUsage });
    this.mbTex = d.createTexture({ label: 'aaa-mb', size: [w, h], format: 'rgba16float', usage: rtUsage });
    this.bloomA = d.createTexture({ label: 'aaa-bloom-a', size: [hw, hh], format: 'rgba16float', usage: rtUsage });
    this.bloomB = d.createTexture({ label: 'aaa-bloom-b', size: [hw, hh], format: 'rgba16float', usage: rtUsage });
    this.bloomQ1 = d.createTexture({ label: 'aaa-bloom-q1', size: [qw, qh], format: 'rgba16float', usage: rtUsage });
    this.bloomQ2 = d.createTexture({ label: 'aaa-bloom-q2', size: [qw, qh], format: 'rgba16float', usage: rtUsage });

    // Rebuild screen-size bind groups
    this.bgRefl = d.createBindGroup({
      layout: this.bglRefl,
      entries: [{ binding: 0, resource: this.reflTex.createView() }, { binding: 1, resource: this.linSamp }],
    });
    this.bgSscs = d.createBindGroup({
      layout: this.bglSscs,
      entries: [
        { binding: 0, resource: this.hdrTex.createView() },
        { binding: 1, resource: this.depthTex.createView() },
        { binding: 2, resource: this.linSamp },
      ],
    });
    this.bgTaaA = d.createBindGroup({
      layout: this.bglTaa,
      entries: [
        { binding: 0, resource: this.hdrPostTex.createView() },
        { binding: 1, resource: this.histB.createView() },
        { binding: 2, resource: this.depthTex.createView() },
        { binding: 3, resource: this.linSamp },
      ],
    });
    this.bgTaaB = d.createBindGroup({
      layout: this.bglTaa,
      entries: [
        { binding: 0, resource: this.hdrPostTex.createView() },
        { binding: 1, resource: this.histA.createView() },
        { binding: 2, resource: this.depthTex.createView() },
        { binding: 3, resource: this.linSamp },
      ],
    });
    this.bgMbFromA = d.createBindGroup({
      layout: this.bglSscs,
      entries: [
        { binding: 0, resource: this.histA.createView() },
        { binding: 1, resource: this.depthTex.createView() },
        { binding: 2, resource: this.linSamp },
      ],
    });
    this.bgMbFromB = d.createBindGroup({
      layout: this.bglSscs,
      entries: [
        { binding: 0, resource: this.histB.createView() },
        { binding: 1, resource: this.depthTex.createView() },
        { binding: 2, resource: this.linSamp },
      ],
    });

    // Bloom uniform data & bind groups
    d.queue.writeBuffer(this.bloomExtractBuf, 0, new Float32Array([1.0 / hw, 1.0 / hh, 1.05, 0.45]));
    d.queue.writeBuffer(this.bloomHalfHBuf, 0, new Float32Array([1.0 / hw, 0.0, 0.0, 0.0]));
    d.queue.writeBuffer(this.bloomHalfVBuf, 0, new Float32Array([0.0, 1.0 / hh, 0.0, 0.0]));
    d.queue.writeBuffer(this.bloomDownBuf, 0, new Float32Array([0.5 / hw, 0.5 / hh, 0.0, 0.0]));
    d.queue.writeBuffer(this.bloomQtrHBuf, 0, new Float32Array([1.0 / qw, 0.0, 0.0, 0.0]));
    d.queue.writeBuffer(this.bloomQtrVBuf, 0, new Float32Array([0.0, 1.0 / qh, 0.0, 0.0]));

    this.bgBloomExtract = d.createBindGroup({
      layout: this.bglBloom,
      entries: [{ binding: 0, resource: { buffer: this.bloomExtractBuf } }, { binding: 1, resource: this.mbTex.createView() }, { binding: 2, resource: this.linSamp }],
    });
    this.bgBloomHalfH = d.createBindGroup({
      layout: this.bglBloom,
      entries: [{ binding: 0, resource: { buffer: this.bloomHalfHBuf } }, { binding: 1, resource: this.bloomA.createView() }, { binding: 2, resource: this.linSamp }],
    });
    this.bgBloomHalfV = d.createBindGroup({
      layout: this.bglBloom,
      entries: [{ binding: 0, resource: { buffer: this.bloomHalfVBuf } }, { binding: 1, resource: this.bloomB.createView() }, { binding: 2, resource: this.linSamp }],
    });
    this.bgBloomDown = d.createBindGroup({
      layout: this.bglBloom,
      entries: [{ binding: 0, resource: { buffer: this.bloomDownBuf } }, { binding: 1, resource: this.bloomA.createView() }, { binding: 2, resource: this.linSamp }],
    });
    this.bgBloomQtrH = d.createBindGroup({
      layout: this.bglBloom,
      entries: [{ binding: 0, resource: { buffer: this.bloomQtrHBuf } }, { binding: 1, resource: this.bloomQ1.createView() }, { binding: 2, resource: this.linSamp }],
    });
    this.bgBloomQtrV = d.createBindGroup({
      layout: this.bglBloom,
      entries: [{ binding: 0, resource: { buffer: this.bloomQtrVBuf } }, { binding: 1, resource: this.bloomQ2.createView() }, { binding: 2, resource: this.linSamp }],
    });
    this.bgComposite = d.createBindGroup({
      layout: this.bglComposite,
      entries: [
        { binding: 0, resource: this.mbTex.createView() },
        { binding: 1, resource: this.bloomA.createView() },
        { binding: 2, resource: this.bloomQ1.createView() },
        { binding: 3, resource: this.linSamp },
      ],
    });

    this.historyResetPending = true;
  }

  render({ viewProj, invViewProj, camPos, time, birds, birdCount, trees, treeSegCount, telemetry, hawkPose = null, fish = null, fishCount = 0, fisher = null, followBirdIdx = -1, flightFx = null, flightVel = null }) {
    if (this.disposed || !this.ready) return;
    const r = this.renderer;
    const device = this.device;
    this.resize();

    // Update shared storage buffers identically to standard mode
    const birdFloats = birdCount * BIRD_STRIDE;
    const treeFloats = treeSegCount * TREE_SEG_STRIDE;
    const fishFloats = fishCount * FISH_STRIDE;
    let rebindStd = false;
    if (ensureSlot(device, r.birdSlot, birdFloats)) rebindStd = true;
    if (ensureSlot(device, r.fishSlot, fishFloats)) rebindStd = true;
    if (ensureSlot(device, r.treeSlot, treeFloats)) {
      rebindStd = true;
      r.uploadedTreeLen = 0;
    }
    if (rebindStd) {
      r._rebuildStorageBindGroups();
    }
    this._syncStorageBindGroups();

    if (birds && birdFloats > 0) {
      device.queue.writeBuffer(r.birdSlot.buffer, 0, birds.buffer, birds.byteOffset, Math.min(birdFloats, birds.length) * 4);
    }
    if (fish && fishFloats > 0) {
      device.queue.writeBuffer(r.fishSlot.buffer, 0, fish.buffer, fish.byteOffset, Math.min(fishFloats, fish.length) * 4);
    }
    if (trees && treeFloats > 0 && r.uploadedTreeLen !== treeFloats) {
      device.queue.writeBuffer(r.treeSlot.buffer, 0, trees.buffer, trees.byteOffset, Math.min(treeFloats, trees.length) * 4);
      r.uploadedTreeLen = treeFloats;
    }

    const hawkActive = hawkPose || (telemetry && telemetry[6] > 0.5) ? 1.0 : 0.0;
    if (hawkActive > 0.5) {
      const ha = r.hawkArr;
      if (hawkPose) {
        const fl = Math.hypot(hawkPose.fx, hawkPose.fy, hawkPose.fz) || 1;
        const dtuck = Math.max(0, Math.min(1, Number(hawkPose.diveTuck) || 0));
        ha[0] = hawkPose.x; ha[1] = hawkPose.y; ha[2] = hawkPose.z; ha[3] = 1.42;
        ha[4] = hawkPose.fx / fl; ha[5] = hawkPose.fy / fl; ha[6] = hawkPose.fz / fl; ha[7] = hawkPose.bank;
        ha[8] = hawkPose.wingPhase; ha[9] = hawkPose.wingAmp; ha[10] = 3.0 + dtuck; ha[11] = 0.5;
      } else if (telemetry) {
        const hvx = telemetry[10], hvy = telemetry[11], hvz = telemetry[12];
        const hlen = Math.hypot(hvx, hvy, hvz) || 1;
        const aiDive = Math.max(0, Math.min(1, (-hvy / hlen - 0.12) / 0.55));
        ha[0] = telemetry[7]; ha[1] = telemetry[8]; ha[2] = telemetry[9]; ha[3] = 1.42;
        ha[4] = hvx / hlen; ha[5] = hvy / hlen; ha[6] = hvz / hlen; ha[7] = 0.25 * Math.sin(time * 2.1);
        ha[8] = time * 6.5; ha[9] = aiDive > 0.35 ? 0.18 : 0.88; ha[10] = 3.0 + aiDive; ha[11] = 0.5;
      }
      device.queue.writeBuffer(r.hawkSlot.buffer, 0, ha);
    }

    // Detect camera cuts for clean TAA/motion-blur history reset
    const dx = camPos[0] - this.prevCamPos[0];
    const dy = camPos[1] - this.prevCamPos[1];
    const dz = camPos[2] - this.prevCamPos[2];
    const jump = Math.hypot(dx, dy, dz) > 12.0;
    const resetHistory = this.historyResetPending || jump;
    if (resetHistory) {
      this.prevViewProj.set(viewProj);
      this.historyResetPending = false;
    }

    // Halton(2, 3) sub-pixel projection jitter (NEVER mutates caller matrices!)
    const hSample = HALTON_8[this.frameIndex & 7];
    const jx = (hSample[0] * 2.0) / Math.max(1, this.width);
    const jy = (hSample[1] * 2.0) / Math.max(1, this.height);
    const jitVP = this.jitVP;
    const invJitVP = this.invJitVP;
    for (let c = 0; c < 4; c++) {
      const o = c * 4;
      jitVP[o + 0] = viewProj[o + 0] + jx * viewProj[o + 3];
      jitVP[o + 1] = viewProj[o + 1] + jy * viewProj[o + 3];
      jitVP[o + 2] = viewProj[o + 2];
      jitVP[o + 3] = viewProj[o + 3];
    }
    invJitVP.set(invViewProj);
    invJitVP[12] = invViewProj[12] - jx * invViewProj[0] - jy * invViewProj[4];
    invJitVP[13] = invViewProj[13] - jx * invViewProj[1] - jy * invViewProj[5];
    invJitVP[14] = invViewProj[14] - jx * invViewProj[2] - jy * invViewProj[6];
    invJitVP[15] = invViewProj[15] - jx * invViewProj[3] - jy * invViewProj[7];

    const u = this.uniformArr;
    u.set(jitVP, 0);
    u.set(invJitVP, 16);
    u.set(this.prevViewProj, 32);
    u.set(viewProj, 48);
    u.set(invViewProj, 64);
    u[80] = camPos[0]; u[81] = camPos[1]; u[82] = camPos[2]; u[83] = time;
    u[84] = 0.36; u[85] = 0.14; u[86] = -0.92; u[87] = hawkActive;
    u[88] = this.width; u[89] = this.height; u[90] = 0.008; u[91] = followBirdIdx >= 0 ? followBirdIdx : -1.0;
    if (fisher && fisher.length >= FISHER_LEN) {
      u[92] = fisher[2]; u[93] = fisher[4]; u[94] = fisher[7]; u[95] = fisher[8];
      u[96] = fisher[3]; u[97] = fisher[5]; u[98] = fisher[9]; u[99] = fisher[10];
    } else {
      u[92] = 0.05; u[93] = 0.02; u[94] = 0.0; u[95] = 0.0;
      u[96] = BOBBER_WORLD[0]; u[97] = BOBBER_WORLD[1];
      u[98] = BOBBER_WORLD[0]; u[99] = BOBBER_WORLD[1];
    }
    if (flightFx && flightFx.length >= 4) {
      u[100] = flightFx[0]; u[101] = flightFx[1]; u[102] = flightFx[2]; u[103] = flightFx[3];
    } else {
      u[100] = 0; u[101] = 0; u[102] = 0; u[103] = 0;
    }
    if (flightVel && flightVel.length >= 4) {
      u[104] = flightVel[0]; u[105] = flightVel[1]; u[106] = flightVel[2]; u[107] = flightVel[3];
    } else {
      u[104] = 0; u[105] = 0; u[106] = -1; u[107] = 0;
    }
    u[108] = jx; u[109] = jy; u[110] = this.prevJitter[0]; u[111] = this.prevJitter[1];
    u[112] = this.frameIndex; u[113] = resetHistory ? 1.0 : 0.0; u[114] = 0.2; u[115] = 420.0;
    device.queue.writeBuffer(this.uniformBuf, 0, u);

    const enc = device.createCommandEncoder();

    // 1. Half-res HDR planar reflection pass (depth-tested inverted-Y geometry)
    {
      const pRefl = enc.beginRenderPass({
        colorAttachments: [{ view: this.reflTex.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: { view: this.reflDepthTex.createView(), depthClearValue: 1.0, depthLoadOp: 'clear', depthStoreOp: 'discard' },
      });
      if (treeSegCount > 0) {
        pRefl.setPipeline(this.treeReflPipe);
        pRefl.setBindGroup(0, this.bgTrees);
        pRefl.setBindGroup(1, this.bgPbr);
        pRefl.setVertexBuffer(0, r.branchVB);
        pRefl.draw(r.branchVertCount, treeSegCount);
      }
      if (birdCount > 0) {
        pRefl.setPipeline(this.birdReflPipe);
        pRefl.setBindGroup(0, this.bgBirds);
        pRefl.setBindGroup(1, this.bgPbr);
        pRefl.setVertexBuffer(0, r.birdVB);
        pRefl.draw(r.birdVertCount, birdCount);
      }
      if (hawkActive > 0.5) {
        pRefl.setPipeline(this.birdReflPipe);
        pRefl.setBindGroup(0, this.bgHawk);
        pRefl.setBindGroup(1, this.bgPbr);
        pRefl.setVertexBuffer(0, r.birdVB);
        pRefl.draw(r.birdVertCount, 1);
      }
      pRefl.setPipeline(this.boatReflPipe);
      pRefl.setBindGroup(0, this.bgUniform);
      pRefl.setBindGroup(1, this.bgPbr);
      pRefl.setVertexBuffer(0, r.boatVB);
      pRefl.draw(r.boatVertCount);
      pRefl.end();
    }

    // 2. Main linear HDR scene pass
    {
      const pass = enc.beginRenderPass({
        colorAttachments: [{ view: this.hdrTex.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: { view: this.depthTex.createView(), depthClearValue: 1.0, depthLoadOp: 'clear', depthStoreOp: 'store' },
      });
      pass.setPipeline(this.skyPipe);
      pass.setBindGroup(0, this.bgUniform);
      pass.draw(3);

      pass.setPipeline(this.islandPipe);
      pass.setBindGroup(0, this.bgUniform);
      pass.setBindGroup(1, this.bgPbr);
      pass.setVertexBuffer(0, r.islandVB);
      pass.draw(r.islandVertCount);

      pass.setPipeline(this.reedPipe);
      pass.setBindGroup(0, this.bgUniform);
      pass.setBindGroup(1, this.bgPbr);
      pass.setVertexBuffer(0, r.reedInstVB);
      pass.draw(15, r.reedCount);

      pass.setPipeline(this.boatPipe);
      pass.setBindGroup(0, this.bgUniform);
      pass.setBindGroup(1, this.bgPbr);
      pass.setVertexBuffer(0, r.boatVB);
      pass.draw(r.boatVertCount);

      if (treeSegCount > 0) {
        pass.setPipeline(this.treePipe);
        pass.setBindGroup(0, this.bgTrees);
        pass.setBindGroup(1, this.bgPbr);
        pass.setVertexBuffer(0, r.branchVB);
        pass.draw(r.branchVertCount, treeSegCount);
      }

      if (birdCount > 0) {
        pass.setPipeline(this.birdPipe);
        pass.setBindGroup(0, this.bgBirds);
        pass.setBindGroup(1, this.bgPbr);
        pass.setVertexBuffer(0, r.birdVB);
        pass.draw(r.birdVertCount, birdCount);
      }
      if (hawkActive > 0.5) {
        pass.setPipeline(this.birdPipe);
        pass.setBindGroup(0, this.bgHawk);
        pass.setBindGroup(1, this.bgPbr);
        pass.setVertexBuffer(0, r.birdVB);
        pass.draw(r.birdVertCount, 1);
      }

      // Underwater fish before water so translucent water blends over them
      if (fishCount > 0) {
        pass.setPipeline(this.fishUnderPipe);
        pass.setBindGroup(0, this.bgFish);
        pass.setBindGroup(1, this.bgPbr);
        pass.setVertexBuffer(0, r.fishVB);
        pass.draw(r.fishVertCount, fishCount);
      }

      // Physically based Fresnel lake water
      pass.setPipeline(this.waterPipe);
      pass.setBindGroup(0, this.bgUniform);
      pass.setBindGroup(1, this.bgPbr);
      pass.setBindGroup(2, this.bgRefl);
      pass.setVertexBuffer(0, r.waterVB);
      pass.draw(r.waterVertCount);

      // Above-water fish & bread crumbs
      if (fishCount > 0) {
        pass.setPipeline(this.fishAbovePipe);
        pass.setBindGroup(0, this.bgFish);
        pass.setBindGroup(1, this.bgPbr);
        pass.setVertexBuffer(0, r.fishVB);
        pass.draw(r.fishVertCount, fishCount);
      }

      if (u[107] > 0.01) {
        pass.setPipeline(this.slipstreamPipe);
        pass.setBindGroup(0, this.bgUniform);
        pass.draw(6, 32);
      }
      if (u[100] > 0.01) {
        pass.setPipeline(this.speedFxPipe);
        pass.setBindGroup(0, this.bgUniform);
        pass.draw(3);
      }
      pass.end();
    }

    // 3. Screen-Space Contact Shadows + AO (hdrTex -> hdrPostTex)
    {
      const p = enc.beginRenderPass({
        colorAttachments: [{ view: this.hdrPostTex.createView(), loadOp: 'clear', storeOp: 'store' }],
      });
      p.setPipeline(this.sscsPipe);
      p.setBindGroup(0, this.bgUniform);
      p.setBindGroup(1, this.bgSscs);
      p.draw(3);
      p.end();
    }

    // 4. Temporal Anti-Aliasing (hdrPostTex + prevHist -> currHist)
    const writeA = !this.histFlip;
    {
      const currHist = writeA ? this.histA : this.histB;
      const p = enc.beginRenderPass({
        colorAttachments: [{ view: currHist.createView(), loadOp: 'clear', storeOp: 'store' }],
      });
      p.setPipeline(this.taaPipe);
      p.setBindGroup(0, this.bgUniform);
      p.setBindGroup(1, writeA ? this.bgTaaA : this.bgTaaB);
      p.draw(3);
      p.end();
    }

    // 5. Velocity-Based Motion Blur (currHist -> mbTex)
    {
      const p = enc.beginRenderPass({
        colorAttachments: [{ view: this.mbTex.createView(), loadOp: 'clear', storeOp: 'store' }],
      });
      p.setPipeline(this.mbPipe);
      p.setBindGroup(0, this.bgUniform);
      p.setBindGroup(1, writeA ? this.bgMbFromA : this.bgMbFromB);
      p.draw(3);
      p.end();
    }

    // 6. Multi-Scale HDR Bloom (mbTex -> bloomA/B -> bloomQ1/Q2)
    const runBloom = (pipe, target, bg) => {
      const p = enc.beginRenderPass({
        colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }],
      });
      p.setPipeline(pipe);
      p.setBindGroup(0, bg);
      p.draw(3);
      p.end();
    };
    runBloom(this.bloomExtractPipe, this.bloomA, this.bgBloomExtract);
    runBloom(this.bloomBlurPipe, this.bloomB, this.bgBloomHalfH);
    runBloom(this.bloomBlurPipe, this.bloomA, this.bgBloomHalfV);
    runBloom(this.bloomDownPipe, this.bloomQ1, this.bgBloomDown);
    runBloom(this.bloomBlurPipe, this.bloomQ2, this.bgBloomQtrH);
    runBloom(this.bloomBlurPipe, this.bloomQ1, this.bgBloomQtrV);

    // 7. Cinematic Tone Mapping & Swapchain Composite
    {
      const swapView = r.context.getCurrentTexture().createView();
      const p = enc.beginRenderPass({
        colorAttachments: [{ view: swapView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
      });
      p.setPipeline(this.compositePipe);
      p.setBindGroup(0, this.bgComposite);
      p.draw(3);
      p.end();
    }

    device.queue.submit([enc.finish()]);

    this.prevViewProj.set(viewProj);
    this.prevCamPos[0] = camPos[0];
    this.prevCamPos[1] = camPos[1];
    this.prevCamPos[2] = camPos[2];
    this.prevJitter[0] = jx;
    this.prevJitter[1] = jy;
    this.histFlip = !this.histFlip;
    this.frameIndex = (this.frameIndex + 1) | 0;
  }

  dispose() {
    this.disposed = true;
    this.ready = false;
    this._destroyTargets();
    if (this.hdriSpecTex) this.hdriSpecTex.destroy();
    if (this.hdriIrradTex) this.hdriIrradTex.destroy();
    if (this.pbrNormalTex) this.pbrNormalTex.destroy();
    if (this.pbrRoughAoTex) this.pbrRoughAoTex.destroy();
    for (const buf of [
      this.uniformBuf,
      this.bloomExtractBuf, this.bloomHalfHBuf, this.bloomHalfVBuf,
      this.bloomDownBuf, this.bloomQtrHBuf, this.bloomQtrVBuf,
    ]) {
      if (buf) buf.destroy();
    }
  }
}
