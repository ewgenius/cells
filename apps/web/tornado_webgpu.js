// Tornado 3D — WebGPU Renderer
// Pass 1: Storm sky + patchwork farmland terrain + dynamic scour trail + cloud shadow
// Pass 2: Village buildings, trees, tools, vehicles, ragdolls & 1,600 debris particles
// Pass 3: Single-pass raymarched volumetric tornado funnel, debris skirt & wall cloud
//         with 64^3 3D Perlin-Worley noise, Beer-Powder, dual-lobe HG & depth compositing

import { BODY_PACK_STRIDE, PARTICLE_STRIDE, SCOUR_MAX } from './tornado_constants.js';
import { MESH_STRIDE, buildMeshAtlas, generateCloudNoise3D } from './tornado_meshes.js';

const MAX_BODY_INST = 200;

const WGSL_COMMON = /* wgsl */ `
struct Globals {
  viewProj    : mat4x4<f32>,
  invViewProj : mat4x4<f32>,
  eyePos      : vec4<f32>, // xyz, w=time
  sunDir      : vec4<f32>, // xyz, w=lightning
  resInfo     : vec4<f32>, // x=width, y=height, z=showVectors, w=scourCount
  spine0      : vec4<f32>, // xyz, w=coreRadius
  spine1      : vec4<f32>, // xyz, w=funnelHeight
  spine2      : vec4<f32>, // xyz, w=lclHeight
  spine3      : vec4<f32>, // xyz, w=swirlRatio
  vParam      : vec4<f32>, // x=vMax, y=moveSpeed, z=heading, w=subVortices
  scour       : array<vec4<f32>, 64>, // xy=(x,z), z=radius, w=0
};
@group(0) @binding(0) var<uniform> u : Globals;

fn qRot(q: vec4<f32>, v: vec3<f32>) -> vec3<f32> {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}

fn evalSpine(y: f32) -> vec3<f32> {
  let h = max(u.spine1.w, 10.0);
  let t = clamp(y / h, 0.0, 1.0);
  let omt = 1.0 - t;
  return u.spine0.xyz * (omt * omt * omt)
       + u.spine1.xyz * (3.0 * omt * omt * t)
       + u.spine2.xyz * (3.0 * omt * t * t)
       + u.spine3.xyz * (t * t * t);
}

fn stormFog(col: vec3<f32>, wPos: vec3<f32>) -> vec3<f32> {
  let dist = length(wPos - u.eyePos.xyz);
  let f = 1.0 - exp(-pow(max(dist / 500.0, 1e-4), 2.05));
  let fogCol = mix(vec3<f32>(0.50, 0.53, 0.54), vec3<f32>(0.24, 0.28, 0.31), smoothstep(0.0, 70.0, wPos.y));
  let litFog = fogCol + vec3<f32>(0.22, 0.25, 0.32) * u.sunDir.w * 0.4;
  return mix(col, litFog, clamp(f, 0.0, 0.88));
}

fn cloudShadow(xz: vec2<f32>) -> f32 {
  let c = u.spine0.xz;
  let d = length(xz - c);
  let rC = u.spine0.w;
  return mix(0.42, 1.0, smoothstep(rC * 1.4, rC * 6.8 + 48.0, d));
}

fn acesFilm(x: vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn wireColorForBody(idx: f32, mk: f32, posY: f32, intact: f32, hovIdx: f32, povIdx: f32) -> vec4<f32> {
  if (abs(idx - povIdx) < 0.5 && povIdx >= 0.0) { return vec4<f32>(1.0, 0.86, 0.24, 1.0); }
  if (abs(idx - hovIdx) < 0.5 && hovIdx >= 0.0) { return vec4<f32>(0.30, 0.96, 1.0, 1.0); }
  if (mk >= 9.5 && mk <= 12.5) { return vec4<f32>(1.0, 0.34, 0.72, 0.95); }
  if (posY > 4.2 && intact < 0.5) { return vec4<f32>(1.0, 0.56, 0.18, 0.95); }
  if (intact > 0.5) { return vec4<f32>(0.24, 0.92, 0.76, 0.65); }
  return vec4<f32>(0.96, 0.74, 0.28, 0.82);
}
`;

const WGSL_TERRAIN = WGSL_COMMON + /* wgsl */ `
struct VSOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) wPos : vec3<f32>,
};

@vertex
fn vs_main(@location(0) p : vec3<f32>) -> VSOut {
  var o : VSOut;
  o.pos = u.viewProj * vec4<f32>(p, 1.0);
  o.wPos = p;
  return o;
}

fn hash21(p: vec2<f32>) -> f32 {
  let q = fract(p * vec2<f32>(127.1, 311.7));
  let r = q + dot(q, q + 19.19);
  return fract(r.x * r.y);
}

fn vnoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let w = f * f * (3.0 - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2<f32>(1.0, 0.0));
  let c = hash21(i + vec2<f32>(0.0, 1.0));
  let d = hash21(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}

@fragment
fn fs_main(i: VSOut) -> @location(0) vec4<f32> {
  let xz = i.wPos.xz;
  // Farmland patchwork grid matching Great Plains aerial photography
  let cell = floor((xz + vec2<f32>(20.0, 14.0)) / vec2<f32>(62.0, 56.0));
  let cellUv = fract((xz + vec2<f32>(20.0, 14.0)) / vec2<f32>(62.0, 56.0));
  let edgeD = min(min(cellUv.x, 1.0 - cellUv.x), min(cellUv.y, 1.0 - cellUv.y));
  let hedgerow = 1.0 - smoothstep(0.0, 0.032, edgeD);

  let cid = hash21(cell);
  let n1 = vnoise(xz * 0.055);
  let n2 = vnoise(xz * 0.24);
  let n3 = vnoise(xz * 0.65);
  let furrow = 0.5 + 0.5 * sin((xz.x + xz.y * 0.35) * 1.35);
  let furrowSlope = cos((xz.x + xz.y * 0.35) * 1.35);

  var alb = vec3<f32>(0.15, 0.26, 0.10); // rich green pasture
  var wet = 0.18;
  if (cid < 0.28) {
    alb = mix(vec3<f32>(0.30, 0.22, 0.13), vec3<f32>(0.38, 0.28, 0.17), furrow * 0.55); // plowed soil
    wet = 0.28;
  } else if (cid < 0.52) {
    alb = mix(vec3<f32>(0.42, 0.35, 0.16), vec3<f32>(0.50, 0.42, 0.19), n1); // golden wheat
    wet = 0.10;
  } else if (cid < 0.72) {
    alb = mix(vec3<f32>(0.11, 0.21, 0.09), vec3<f32>(0.18, 0.29, 0.12), n2); // dark crop rows
    wet = 0.20;
  } else {
    alb = mix(vec3<f32>(0.19, 0.29, 0.12), vec3<f32>(0.25, 0.34, 0.15), n1);
  }
  alb *= (0.82 + 0.26 * n2) * (0.94 + 0.12 * n3);
  alb = mix(alb, vec3<f32>(0.08, 0.13, 0.06), hedgerow * 0.55);

  // Curved village country crossroads around (0, 0) with gravel shoulders & dashed centerline
  let rCurve = abs(xz.x + sin(xz.y * 0.014) * 10.0);
  let zRoad = abs(xz.y + cos(xz.x * 0.012) * 5.0);
  let roadW = min(rCurve, zRoad);
  let onRoad = 1.0 - smoothstep(2.4, 3.6, roadW);
  let onShoulder = (1.0 - smoothstep(3.4, 4.5, roadW)) * (1.0 - onRoad);
  let roadCol = mix(vec3<f32>(0.22, 0.22, 0.21), vec3<f32>(0.34, 0.33, 0.30), n2);
  let dashX = step(0.42, fract(xz.y * 0.14)) * (1.0 - smoothstep(0.08, 0.20, rCurve));
  let dashZ = step(0.42, fract(xz.x * 0.14)) * (1.0 - smoothstep(0.08, 0.20, zRoad));
  let centerLine = max(dashX, dashZ) * (1.0 - smoothstep(2.0, 2.5, max(rCurve, zRoad) * 0.2));
  alb = mix(alb, vec3<f32>(0.28, 0.25, 0.20), onShoulder * 0.72);
  alb = mix(alb, roadCol, onRoad);
  alb = mix(alb, vec3<f32>(0.76, 0.66, 0.32), centerLine * onRoad * 0.75);
  wet = mix(wet, 0.68, onRoad);

  // Gravel village courtyard + subtle grounded village AO
  let yardDist = length(xz);
  let yardMask = (1.0 - smoothstep(14.0, 34.0, yardDist)) * 0.26;
  alb = mix(alb, vec3<f32>(0.30, 0.28, 0.21), yardMask * (1.0 - onRoad));

  // Curved outer ring road
  let ringR = abs(length(xz - vec2<f32>(0.0, -4.0)) - 96.0);
  let onRing = 1.0 - smoothstep(1.8, 3.2, ringR);
  alb = mix(alb, vec3<f32>(0.36, 0.35, 0.32), onRing * 0.88);

  // Dynamic churned-mud scour track with lighter scraped soil outer rim
  let scCount = i32(clamp(u.resInfo.w, 0.0, 64.0));
  var scourAmt = 0.0;
  var scourRim = 0.0;
  for (var s: i32 = 0; s < 64; s = s + 1) {
    if (s >= scCount) { break; }
    let pt = u.scour[s];
    let d = length(xz - pt.xy);
    let m = 1.0 - smoothstep(pt.z * 0.30, pt.z * 1.08, d);
    let rim = smoothstep(pt.z * 0.70, pt.z * 1.05, d) * (1.0 - smoothstep(pt.z * 1.05, pt.z * 1.48, d));
    scourAmt = max(scourAmt, m);
    scourRim = max(scourRim, rim);
  }
  let mudCol = mix(vec3<f32>(0.13, 0.09, 0.06), vec3<f32>(0.22, 0.16, 0.10), n2);
  alb = mix(alb, vec3<f32>(0.33, 0.26, 0.18), scourRim * 0.45);
  alb = mix(alb, mudCol, scourAmt * 0.86);
  wet = max(wet, scourAmt * 0.72);

  // Soft swirling dust haze clinging to ground directly under tornado base
  let baseD = length(xz - u.spine0.xz);
  let dustFoot = exp(-pow(baseD / max(u.spine0.w * 2.1, 8.0), 2.0));
  alb = mix(alb, vec3<f32>(0.38, 0.31, 0.24), dustFoot * 0.56);

  // Subtle wet storm puddles & furrow bump normal lighting
  let puddle = smoothstep(0.62, 0.78, vnoise(xz * 0.09 + vec2<f32>(3.7, 9.1))) * (1.0 - onRoad * 0.3);
  let N = normalize(vec3<f32>(furrowSlope * 0.14 * (1.0 - onRoad) + (n2 - 0.5) * 0.10, 1.0, (n3 - 0.5) * 0.08));
  let shadow = cloudShadow(xz);
  let L = normalize(u.sunDir.xyz);
  let V = normalize(u.eyePos.xyz - i.wPos);
  let H = normalize(L + V);
  let ndl = max(dot(N, L), 0.12);
  let spec = pow(max(dot(N, H), 0.0), 34.0) * (wet * 0.28 + puddle * 0.38) * shadow;
  var col = alb * (vec3<f32>(0.20, 0.24, 0.26) + vec3<f32>(0.92, 0.86, 0.76) * ndl * shadow) + vec3<f32>(0.72, 0.76, 0.80) * spec;
  col += vec3<f32>(0.16, 0.20, 0.28) * u.sunDir.w * (1.0 - shadow * 0.5) * 0.9;
  col = stormFog(col, i.wPos);
  col = acesFilm(col * 1.15);
  return vec4<f32>(pow(max(col, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2)), 1.0);
}
`;

const WGSL_PROP = WGSL_COMMON + /* wgsl */ `
struct Inst {
  posQ   : vec4<f32>, // xyz, w=qx
  rotS   : vec4<f32>, // qy,qz,qw, sx
  scaleC : vec4<f32>, // sy,sz, r, g
  extra  : vec4<f32>, // b, intact, flags, meshKind
};
@group(0) @binding(1) var<uniform> inst : Inst;

struct VSOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) wPos  : vec3<f32>,
  @location(1) wNorm : vec3<f32>,
  @location(2) col   : vec3<f32>,
};

@vertex
fn vs_main(
  @location(0) lp : vec3<f32>,
  @location(1) ln : vec3<f32>,
  @location(2) lc : vec3<f32>,
) -> VSOut {
  let q = vec4<f32>(inst.posQ.w, inst.rotS.x, inst.rotS.y, inst.rotS.z);
  let sc = vec3<f32>(inst.rotS.w, inst.scaleC.x, inst.scaleC.y);
  var pLocal = lp * sc;
  // Subtle wind sway on intact trees
  if (inst.extra.w > 2.5 && inst.extra.w < 3.5 && inst.extra.y > 0.5) {
    let dC = length(inst.posQ.xz - u.spine0.xz);
    let sway = exp(-dC / max(u.spine0.w * 3.0, 20.0)) * (u.vParam.x / 80.0);
    let t = u.eyePos.w;
    let hFac = clamp((lp.y + 0.5), 0.0, 1.0);
    pLocal.x += sin(t * 5.2 + inst.posQ.x) * sway * hFac * hFac * 1.15;
    pLocal.z += cos(t * 4.7 + inst.posQ.z) * sway * hFac * hFac * 0.95;
  }
  let wp = inst.posQ.xyz + qRot(q, pLocal);
  let wn = normalize(qRot(q, ln / max(sc, vec3<f32>(0.01))));
  let tint = vec3<f32>(inst.scaleC.z, inst.scaleC.w, inst.extra.x);
  // Negative red encodes fixed material accent (windows, tires, steel heads, brown trunk)
  let finalCol = select(tint * lc, vec3<f32>(-lc.r, lc.g, lc.b), lc.r < 0.0);
  var o : VSOut;
  o.pos = u.viewProj * vec4<f32>(wp, 1.0);
  o.wPos = wp;
  o.wNorm = wn;
  o.col = finalCol;
  return o;
}

@fragment
fn fs_main(i: VSOut) -> @location(0) vec4<f32> {
  let N = normalize(i.wNorm);
  let L = normalize(u.sunDir.xyz);
  let V = normalize(u.eyePos.xyz - i.wPos);
  let ndl = max(dot(N, L), 0.0);
  let hemi = 0.5 + 0.5 * N.y;
  let H = normalize(L + V);
  let fres = pow(1.0 - max(dot(N, V), 0.0), 3.2);
  let spec = pow(max(dot(N, H), 0.0), 36.0) * 0.30 + fres * 0.12;
  let sh = cloudShadow(i.wPos.xz);
  let amb = mix(vec3<f32>(0.14, 0.13, 0.11), vec3<f32>(0.34, 0.40, 0.44), hemi);
  // Subtle warm emissive glow for lit amber house windows & headlights
  let isWindowGlow = step(0.85, i.col.r) * step(0.60, i.col.g) * (1.0 - step(0.50, i.col.b));
  var col = i.col * (amb + vec3<f32>(1.02, 0.96, 0.86) * ndl * (0.32 + 0.68 * sh)) + vec3<f32>(spec * sh);
  col += i.col * isWindowGlow * 0.85;
  col += i.col * vec3<f32>(0.20, 0.25, 0.36) * u.sunDir.w * hemi * 0.7;
  col = stormFog(col, i.wPos);
  col = acesFilm(col * 1.15);
  return vec4<f32>(pow(max(col, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2)), 1.0);
}
`;

const WGSL_WIRE = WGSL_COMMON + /* wgsl */ `
struct Inst {
  posQ   : vec4<f32>,
  rotS   : vec4<f32>,
  scaleC : vec4<f32>,
  extra  : vec4<f32>,
  wireC  : vec4<f32>,
};
@group(0) @binding(1) var<uniform> inst : Inst;

struct VSOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) col : vec4<f32>,
};

@vertex
fn vs_main(@location(0) lp : vec3<f32>) -> VSOut {
  let q = vec4<f32>(inst.posQ.w, inst.rotS.x, inst.rotS.y, inst.rotS.z);
  let sc = vec3<f32>(inst.rotS.w, inst.scaleC.x, inst.scaleC.y) * 1.012;
  let wp = inst.posQ.xyz + qRot(q, lp * sc);
  var o : VSOut;
  o.pos = u.viewProj * vec4<f32>(wp, 1.0);
  o.col = inst.wireC;
  return o;
}

@fragment
fn fs_main(i: VSOut) -> @location(0) vec4<f32> {
  return i.col;
}
`;

const WGSL_PARTICLE = WGSL_COMMON + /* wgsl */ `
struct VSOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) wPos : vec3<f32>,
  @location(1) uv   : vec2<f32>,
  @location(2) kind : f32,
};

@vertex
fn vs_main(
  @location(0) quad : vec2<f32>,
  @location(1) pPos : vec3<f32>,
  @location(2) pVel : vec3<f32>,
  @location(3) pMeta : vec4<f32>, // size, kind, spin, age
) -> VSOut {
  let right = normalize(vec3<f32>(u.viewProj[0][0], u.viewProj[1][0], u.viewProj[2][0]));
  let up = normalize(vec3<f32>(u.viewProj[0][1], u.viewProj[1][1], u.viewProj[2][1]));
  let sz = pMeta.x;
  let k = pMeta.y;
  let sp = pMeta.z;
  let c = cos(sp);
  let s = sin(sp);
  let rOff = vec2<f32>(quad.x * c - quad.y * s, quad.x * s + quad.y * c);
  var wp = pPos;
  if (k > 2.5) {
    // Rain streak stretched along velocity
    let vDir = normalize(pVel + vec3<f32>(0.0, -2.0, 0.0));
    let side = normalize(cross(vDir, normalize(u.eyePos.xyz - pPos)));
    wp = pPos + side * quad.x * sz * 0.25 + vDir * quad.y * sz * 4.5;
  } else {
    wp = pPos + right * rOff.x * sz + up * rOff.y * sz;
  }
  var o : VSOut;
  o.pos = u.viewProj * vec4<f32>(wp, 1.0);
  o.wPos = wp;
  o.uv = quad;
  o.kind = k;
  return o;
}

@fragment
fn fs_main(i: VSOut) -> @location(0) vec4<f32> {
  let d = length(i.uv);
  var alpha = 1.0 - smoothstep(0.15, 0.52, d);
  var col = vec3<f32>(0.36, 0.30, 0.22); // dust grit
  if (i.kind > 0.5 && i.kind < 1.5) {
    col = vec3<f32>(0.20, 0.34, 0.14); // leaf
    alpha *= 0.88;
  } else if (i.kind >= 1.5 && i.kind < 2.5) {
    col = vec3<f32>(0.58, 0.48, 0.26); // straw / splinter
    alpha *= 0.85;
  } else if (i.kind >= 2.5) {
    col = vec3<f32>(0.68, 0.72, 0.76); // rain streak
    alpha = (1.0 - smoothstep(0.0, 0.5, abs(i.uv.x))) * 0.28;
  } else {
    alpha *= 0.55;
  }
  if (alpha < 0.03) { discard; }
  col = stormFog(col, i.wPos);
  return vec4<f32>(pow(max(col, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2)), alpha);
}
`;

// Volumetric sky + supercell cloud deck + raymarched tornado funnel + debris skirt
const WGSL_VOLUME = WGSL_COMMON + /* wgsl */ `
@group(0) @binding(1) var cloudTex : texture_3d<f32>;
@group(0) @binding(2) var cloudSamp : sampler;
@group(0) @binding(3) var depthTex : texture_depth_2d;

struct VSOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv : vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid : u32) -> VSOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0),
  );
  var o : VSOut;
  let xy = p[vid];
  o.pos = vec4<f32>(xy, 0.0, 1.0);
  o.uv = xy;
  return o;
}

fn hgPhase(cosT: f32, g: f32) -> f32 {
  let g2 = g * g;
  return (1.0 - g2) / (4.0 * 3.14159265 * pow(max(1.0 + g2 - 2.0 * g * cosT, 1e-4), 1.5));
}

fn beerPowder(tau: f32) -> f32 {
  return 2.0 * exp(-tau) * (1.0 - exp(-2.0 * tau));
}

struct DensityHit {
  dens : f32,
  debris : f32,
  wall : f32,
};

fn sampleTornado(p: vec3<f32>, t: f32) -> DensityHit {
  var out : DensityHit;
  out.dens = 0.0;
  out.debris = 0.0;
  out.wall = 0.0;
  let hTop = max(u.spine1.w, 10.0);
  let rC0 = max(u.spine0.w, 5.0);
  let swirl = u.spine3.w;
  if (p.y < -0.5 || p.y > hTop + 56.0) { return out; }

  let c = evalSpine(min(p.y, hTop));
  let d = p.xz - c.xz;
  let r = length(d);
  let hFrac = clamp(p.y / hTop, 0.0, 1.0);
  let beta = 0.28 + 1.18 * smoothstep(0.15, 1.12, swirl);
  let rCore = rC0 * (1.0 + beta * pow(max(hFrac, 1e-4), 1.3));
  // Subtle flare into overhead wall cloud
  let wallFlare = 1.0 + 1.65 * smoothstep(0.68, 1.0, hFrac);
  let rFunnel = rCore * (0.92 + 0.28 * smoothstep(0.15, 0.90, swirl)) * wallFlare;

  // Dual-phase helical coordinate advection (large sculpted billows, seam-free)
  let theta = atan2(d.y, d.x);
  let omega = 1.25 * (u.vParam.x / 75.0) / pow(max(r / rC0, 0.45), 0.90);
  let tw = theta + hFrac * 3.1 - omega * t * 0.36;
  let ph0 = fract(t * 0.12);
  let ph1 = fract(t * 0.12 + 0.5);
  let wb = abs(ph0 * 2.0 - 1.0);
  let sR = 0.015;
  let sY = 0.013;
  let adv = 0.55;
  let uvw0 = vec3<f32>(cos(tw) * r * sR, p.y * sY - ph0 * adv, sin(tw) * r * sR);
  let uvw1 = vec3<f32>(cos(tw + 1.15) * r * sR, p.y * sY - ph1 * adv, sin(tw + 1.15) * r * sR);
  let n0 = textureSampleLevel(cloudTex, cloudSamp, uvw0, 0.0);
  let n1 = textureSampleLevel(cloudTex, cloudSamp, uvw1, 0.0);
  let n = mix(n1, n0, wb);
  let nHi = textureSampleLevel(cloudTex, cloudSamp, uvw0 * 2.15 + vec3<f32>(0.31, -t * 0.18, 0.17), 0.0);
  let shapeN = n.r * 0.52 + n.g * 0.24 + n.b * 0.12 + nHi.g * 0.12;

  // Multi-vortex cauliflower lobes + distinct orbiting suction sub-vortex tendrils
  let nSub = u.vParam.w;
  var lobe = 0.0;
  var subD = 0.0;
  if (nSub >= 0.5) {
    let lAmp = smoothstep(0.55, 1.15, swirl) * 0.17;
    lobe = sin(nSub * (theta - t * 1.05) + hFrac * 3.2) * lAmp * rFunnel;
    let subAng = theta - t * 1.35 + hFrac * 2.4;
    let subRing = rCore * 0.88;
    let subCount = min(nSub, 4.0);
    for (var sv: i32 = 0; sv < 4; sv = sv + 1) {
      if (f32(sv) >= subCount) { break; }
      let sa = f32(sv) * (6.2831853 / subCount) + t * 1.35 - hFrac * 2.4;
      let sp = vec2<f32>(cos(sa), sin(sa)) * subRing;
      let sd = length(d - sp);
      let sRad = max(rCore * 0.22, 2.2);
      subD += exp(-(sd * sd) / (sRad * sRad)) * smoothstep(hTop * 0.65, 2.0, p.y) * smoothstep(-0.2, 2.2, p.y) * (0.65 + 0.35 * nHi.b) * 0.075;
    }
  }

  // 1. Main turbulent condensation funnel with bold billowing folds
  let dispR = rFunnel + lobe + (shapeN - 0.46) * rCore * 0.72;
  let inFunnel = 1.0 - smoothstep(dispR * 0.58, dispR * 1.16, r);
  let funnelMask = inFunnel * smoothstep(-0.2, 3.6, p.y) * smoothstep(hTop + 16.0, hTop - 8.0, p.y);
  let funnelD = funnelMask * smoothstep(0.18, 0.72, shapeN + inFunnel * 0.34) * 0.138 + subD;

  // 2. Dense swirling ground debris skirt (warm ochre-brown soil foot)
  let hSkirt = 22.0 + rC0 * 0.55;
  let rSkirt = rC0 * 2.25 + (n.g - 0.4) * rC0 * 0.85;
  let skirtH = smoothstep(hSkirt, 0.8, p.y) * smoothstep(-0.2, 0.8, p.y);
  let skirtR = exp(-pow(r / max(rSkirt, 4.0), 1.95));
  let skirtD = skirtH * skirtR * (0.48 + 0.52 * n.b) * 0.115;

  // 3. Broad billowing supercell wall cloud deck (no hard lid cutoff)
  let wallBase = hTop + 4.0 + (n.r - 0.5) * 20.0;
  let wallY = (p.y - wallBase) / 34.0;
  let wallR = r / max(rC0 * 8.5 + 160.0, 260.0);
  let wallEnv = exp(-wallY * wallY * 1.6) * (1.0 - smoothstep(0.35, 1.02, wallR));
  let wallD = wallEnv * smoothstep(0.24, 0.74, n.r * 0.65 + n.g * 0.35 + 0.18) * 0.068;

  let tot = funnelD + skirtD + wallD;
  out.dens = tot;
  if (tot > 1e-4) {
    out.debris = clamp((skirtD * 1.25 + funnelD * (1.0 - smoothstep(0.0, 0.34, hFrac)) * 0.58) / tot, 0.0, 1.0);
    out.wall = clamp(wallD / tot, 0.0, 1.0);
  }
  return out;
}

@fragment
fn fs_main(i: VSOut) -> @location(0) vec4<f32> {
  // Reconstruct camera ray
  let nearW4 = u.invViewProj * vec4<f32>(i.uv, 0.0, 1.0);
  let farW4 = u.invViewProj * vec4<f32>(i.uv, 1.0, 1.0);
  let ro = nearW4.xyz / nearW4.w;
  let farP = farW4.xyz / farW4.w;
  let rd = normalize(farP - ro);

  // Reconstruct linear scene distance from opaque depth buffer
  let px = vec2<i32>(i.pos.xy);
  let dRaw = textureLoad(depthTex, px, 0);
  var tScene = 480.0;
  if (dRaw < 0.99995) {
    let hit4 = u.invViewProj * vec4<f32>(i.uv, dRaw, 1.0);
    let hitP = hit4.xyz / hit4.w;
    tScene = length(hitP - ro);
  }

  // Analytic supercell storm sky backdrop (only visible where opaque scene missed)
  var skyRGB = vec3<f32>(0.0);
  if (dRaw >= 0.99995) {
    let up = clamp(rd.y, 0.0, 1.0);
    let horizonCol = vec3<f32>(0.68, 0.70, 0.71);
    let midCol = vec3<f32>(0.22, 0.25, 0.28);
    let zenithCol = vec3<f32>(0.09, 0.12, 0.14);
    skyRGB = mix(horizonCol, midCol, smoothstep(0.0, 0.24, up));
    skyRGB = mix(skyRGB, zenithCol, smoothstep(0.18, 0.65, up));
    // Warm sunlit break along horizon behind storm
    let sunAmt = max(dot(rd, normalize(u.sunDir.xyz)), 0.0);
    skyRGB += vec3<f32>(0.42, 0.36, 0.26) * pow(sunAmt, 5.0) * (1.0 - smoothstep(0.04, 0.42, up));
    skyRGB += vec3<f32>(0.34, 0.40, 0.54) * u.sunDir.w * smoothstep(0.06, 0.6, up);
    // Procedural jagged cloud-to-ground lightning bolt during flash
    if (u.sunDir.w > 0.18 && rd.y > -0.02 && rd.y < 0.62) {
      let jag = sin(rd.y * 42.0 + floor(u.eyePos.w * 2.0) * 3.7) * 0.024
              + sin(rd.y * 108.0 + u.eyePos.w * 5.0) * 0.009;
      let boltX = 0.26 + sin(floor(u.eyePos.w * 0.5) * 1.9) * 0.18 + jag;
      let bx = abs(i.uv.x - boltX);
      let coreBolt = exp(-bx * bx * 26000.0) * u.sunDir.w;
      let glowBolt = exp(-bx * 24.0) * u.sunDir.w * 0.45;
      skyRGB += vec3<f32>(0.85, 0.92, 1.0) * (coreBolt * 4.5 + glowBolt);
    }
    skyRGB = acesFilm(skyRGB * 1.12);
    skyRGB = pow(max(skyRGB, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
  }

  // Bounding cylinder + Y-slab clip around tornado & supercell deck
  let cMid = (u.spine0.xz + u.spine3.xz) * 0.5;
  let boundR = max(u.spine0.w * 8.8 + 165.0, 290.0);
  let oc = ro.xz - cMid;
  let a = max(dot(rd.xz, rd.xz), 1e-6);
  let b = 2.0 * dot(oc, rd.xz);
  let cc = dot(oc, oc) - boundR * boundR;
  let disc = b * b - 4.0 * a * cc;
  var tMin = 0.0;
  var tMax = min(tScene, 420.0);
  if (disc < 0.0) {
    if (dRaw >= 0.99995) { return vec4<f32>(skyRGB, 1.0); }
    discard;
  }
  let sq = sqrt(max(disc, 0.0));
  tMin = max(0.0, (-b - sq) / (2.0 * a));
  tMax = min(tMax, (-b + sq) / (2.0 * a));
  // Clip ray to vertical slab [-0.5, hTop + 56] so zero steps are wasted in open air
  let yHi = max(u.spine1.w, 10.0) + 56.0;
  if (abs(rd.y) > 1e-4) {
    let ty0 = (-0.5 - ro.y) / rd.y;
    let ty1 = (yHi - ro.y) / rd.y;
    tMin = max(tMin, min(ty0, ty1));
    tMax = min(tMax, max(ty0, ty1));
  }
  if (tMax <= tMin + 0.5) {
    if (dRaw >= 0.99995) { return vec4<f32>(skyRGB, 1.0); }
    discard;
  }

  // Soft interleaved gradient noise jitter (eliminates slicing without stipple)
  let ign = fract(52.9829189 * fract(dot(i.pos.xy, vec2<f32>(0.06711056, 0.00583715))));
  let steps = 48;
  let ds = (tMax - tMin) / f32(steps);
  let sunDir = normalize(u.sunDir.xyz);
  let cosT = dot(rd, sunDir);
  let ph = mix(hgPhase(cosT, -0.25), hgPhase(cosT, 0.58), 0.62);

  var accum = vec3<f32>(0.0);
  var trans = 1.0;
  var tCur = tMin + ds * (0.2 + 0.6 * ign);

  for (var s: i32 = 0; s < 48; s = s + 1) {
    if (tCur >= tMax || trans < 0.02) { break; }
    let p = ro + rd * tCur;
    let h = sampleTornado(p, u.eyePos.w);
    if (h.dens > 0.0018) {
      let softFade = clamp((tScene - tCur) / 5.0, 0.0, 1.0);
      let d = h.dens * softFade;
      // 3-tap exponential sun shadow march (deeper relief on billowing folds)
      var tauSun = 0.0;
      tauSun += sampleTornado(p + sunDir * 7.0, u.eyePos.w).dens * 9.0;
      tauSun += sampleTornado(p + sunDir * 20.0, u.eyePos.w).dens * 16.0;
      tauSun += sampleTornado(p + sunDir * 42.0, u.eyePos.w).dens * 24.0;

      // Multi-scattering octave approximation (sculpted highlights + deep storm creases)
      let lum = (exp(-tauSun * 1.15) * ph * 1.65 + exp(-tauSun * 0.40) * 0.46)
              * mix(0.88, beerPowder(tauSun * 0.62 + d * 9.0), smoothstep(-0.35, 0.5, cosT));

      let vaporCol = vec3<f32>(0.36, 0.37, 0.38);
      let dirtCol = vec3<f32>(0.36, 0.27, 0.19);
      let wallCol = vec3<f32>(0.18, 0.21, 0.23);
      var alb = mix(vaporCol, dirtCol, h.debris);
      alb = mix(alb, wallCol, h.wall * 0.78);

      let amb = mix(vec3<f32>(0.14, 0.12, 0.10), vec3<f32>(0.24, 0.29, 0.31), clamp(p.y / 110.0, 0.0, 1.0));
      let flash = vec3<f32>(0.65, 0.76, 1.0) * u.sunDir.w * (0.25 + 0.75 * h.wall);
      let src = alb * (vec3<f32>(1.28, 1.20, 1.08) * lum + amb * 1.15 + flash);

      let stepT = exp(-d * ds * 1.08);
      accum += trans * src * (1.0 - stepT);
      trans *= stepT;
    }
    tCur += ds;
  }

  let vig = 1.0 - smoothstep(0.65, 1.55, length(i.uv)) * 0.22;
  let volCol = acesFilm(accum * 1.18) * vig;
  let volGamma = pow(max(volCol, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
  if (dRaw >= 0.99995) {
    return vec4<f32>(volGamma + skyRGB * vig * trans, 1.0);
  }
  return vec4<f32>(volGamma, 1.0 - trans);
}
`;

export class TornadoWebGPURenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.kind = 'webgpu';
    this.device = null;
    this.ctx = null;
    this.globals = new Float32Array(16 + 16 + 4 * 8 + 64 * 4);
    this.instData = new Float32Array(16);
    this.width = 1;
    this.height = 1;
  }

  async init() {
    if (!navigator.gpu) return false;
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
      || await navigator.gpu.requestAdapter();
    if (!adapter) return false;
    this.device = await adapter.requestDevice();
    this.ctx = this.canvas.getContext('webgpu');
    if (!this.ctx) return false;
    this.format = navigator.gpu.getPreferredCanvasFormat ? navigator.gpu.getPreferredCanvasFormat() : 'bgra8unorm';
    this.ctx.configure({ device: this.device, format: this.format, alphaMode: 'opaque' });
    const dev = this.device;

    this.globalsBuf = dev.createBuffer({ size: this.globals.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    // Instanced uniform slots (256-byte aligned) for dynamic village props
    this.instStride = 256;
    this.instBuf = dev.createBuffer({ size: MAX_BODY_INST * this.instStride, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.instStaging = new Float32Array((MAX_BODY_INST * this.instStride) / 4);

    // Terrain quad
    const tz = 300;
    const terrVerts = new Float32Array([-tz, 0, -tz, tz, 0, -tz, tz, 0, tz, -tz, 0, tz]);
    const terrIdx = new Uint32Array([0, 2, 1, 0, 3, 2]);
    this.terrVb = dev.createBuffer({ size: terrVerts.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.terrIb = dev.createBuffer({ size: terrIdx.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    dev.queue.writeBuffer(this.terrVb, 0, terrVerts);
    dev.queue.writeBuffer(this.terrIb, 0, terrIdx);

    // Mesh atlas + clean architectural wireframe index buffer
    this.atlas = buildMeshAtlas();
    this.propVb = dev.createBuffer({ size: this.atlas.verts.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.propIb = dev.createBuffer({ size: this.atlas.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    this.wireIb = dev.createBuffer({ size: this.atlas.wireIndices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    dev.queue.writeBuffer(this.propVb, 0, this.atlas.verts);
    dev.queue.writeBuffer(this.propIb, 0, this.atlas.indices);
    dev.queue.writeBuffer(this.wireIb, 0, this.atlas.wireIndices);

    // Particle billboard quad + dynamic instance buffer
    const qVerts = new Float32Array([-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5]);
    this.quadVb = dev.createBuffer({ size: qVerts.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    dev.queue.writeBuffer(this.quadVb, 0, qVerts);
    this.partVb = dev.createBuffer({ size: 1600 * PARTICLE_STRIDE * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });

    // 64^3 3D cloud noise texture
    const noise = generateCloudNoise3D(64);
    this.cloudTex = dev.createTexture({
      size: [noise.size, noise.size, noise.size],
      dimension: '3d',
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    dev.queue.writeTexture(
      { texture: this.cloudTex },
      noise.data,
      { bytesPerRow: noise.size * 4, rowsPerImage: noise.size },
      [noise.size, noise.size, noise.size],
    );
    this.cloudSamp = dev.createSampler({
      magFilter: 'linear', minFilter: 'linear',
      addressModeU: 'repeat', addressModeV: 'repeat', addressModeW: 'repeat',
    });

    const terrMod = dev.createShaderModule({ label: 'torn-terr', code: WGSL_TERRAIN });
    const propMod = dev.createShaderModule({ label: 'torn-prop', code: WGSL_PROP });
    const wireMod = dev.createShaderModule({ label: 'torn-wire', code: WGSL_WIRE });
    const partMod = dev.createShaderModule({ label: 'torn-part', code: WGSL_PARTICLE });
    const volMod = dev.createShaderModule({ label: 'torn-vol', code: WGSL_VOLUME });
    for (const [label, mod] of [['terr', terrMod], ['prop', propMod], ['wire', wireMod], ['part', partMod], ['vol', volMod]]) {
      if (typeof mod.getCompilationInfo === 'function') {
        const info = await mod.getCompilationInfo();
        const errs = info.messages.filter((m) => m.type === 'error');
        if (errs.length) {
          console.warn(`[tornado/webgpu] WGSL error (${label}):`, errs.map((m) => `L${m.lineNum}:${m.linePos} ${m.message}`).join('\n'));
          return false;
        }
      }
    }

    this.bglGlobal = dev.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
    });
    this.bgGlobal = dev.createBindGroup({
      layout: this.bglGlobal,
      entries: [{ binding: 0, resource: { buffer: this.globalsBuf } }],
    });

    this.bglProp = dev.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true } },
      ],
    });
    this.bgProp = dev.createBindGroup({
      layout: this.bglProp,
      entries: [
        { binding: 0, resource: { buffer: this.globalsBuf } },
        { binding: 1, resource: { buffer: this.instBuf, size: 80 } },
      ],
    });

    this.bglVol = dev.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth', viewDimension: '2d' } },
      ],
    });

    this.pipeTerr = dev.createRenderPipeline({
      layout: dev.createPipelineLayout({ bindGroupLayouts: [this.bglGlobal] }),
      vertex: { module: terrMod, entryPoint: 'vs_main', buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }] },
      fragment: { module: terrMod, entryPoint: 'fs_main', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    });

    this.pipeProp = dev.createRenderPipeline({
      layout: dev.createPipelineLayout({ bindGroupLayouts: [this.bglProp] }),
      vertex: {
        module: propMod, entryPoint: 'vs_main',
        buffers: [{
          arrayStride: MESH_STRIDE * 4,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x3' },
            { shaderLocation: 2, offset: 24, format: 'float32x3' },
          ],
        }],
      },
      fragment: { module: propMod, entryPoint: 'fs_main', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    });

    this.pipeWire = dev.createRenderPipeline({
      layout: dev.createPipelineLayout({ bindGroupLayouts: [this.bglProp] }),
      vertex: {
        module: wireMod, entryPoint: 'vs_main',
        buffers: [{
          arrayStride: MESH_STRIDE * 4,
          attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
        }],
      },
      fragment: {
        module: wireMod, entryPoint: 'fs_main',
        targets: [{
          format: this.format,
          blend: {
            color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'line-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'less-equal' },
    });

    this.pipePart = dev.createRenderPipeline({
      layout: dev.createPipelineLayout({ bindGroupLayouts: [this.bglGlobal] }),
      vertex: {
        module: partMod, entryPoint: 'vs_main',
        buffers: [
          { arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] },
          {
            arrayStride: PARTICLE_STRIDE * 4, stepMode: 'instance',
            attributes: [
              { shaderLocation: 1, offset: 0, format: 'float32x3' },
              { shaderLocation: 2, offset: 12, format: 'float32x3' },
              { shaderLocation: 3, offset: 24, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: {
        module: partMod, entryPoint: 'fs_main',
        targets: [{
          format: this.format,
          blend: {
            color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'less' },
    });

    this.pipeVol = dev.createRenderPipeline({
      layout: dev.createPipelineLayout({ bindGroupLayouts: [this.bglVol] }),
      vertex: { module: volMod, entryPoint: 'vs_main' },
      fragment: {
        module: volMod, entryPoint: 'fs_main',
        targets: [{
          format: this.format,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    this.resize(this.canvas.width || 1280, this.canvas.height || 720);
    return true;
  }

  resize(w, h) {
    this.width = Math.max(1, Math.floor(w));
    this.height = Math.max(1, Math.floor(h));
    if (!this.device) return;
    if (this.depthTex) this.depthTex.destroy();
    this.depthTex = this.device.createTexture({
      size: [this.width, this.height],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.bgVol = this.device.createBindGroup({
      layout: this.bglVol,
      entries: [
        { binding: 0, resource: { buffer: this.globalsBuf } },
        { binding: 1, resource: this.cloudTex.createView() },
        { binding: 2, resource: this.cloudSamp },
        { binding: 3, resource: this.depthTex.createView() },
      ],
    });
  }

  render(frame) {
    if (!this.device || !this.ctx || !this.bgVol) return;
    const {
      viewProj, invViewProj, eyePos, time, lightning, bodies, particles, vortex, scour,
      debugMode = false, xrayWireframe = false, hoveredIdx = -1, povIdx = -1, skipBodyIdx = -1,
    } = frame;

    const g = this.globals;
    g.set(viewProj, 0);
    g.set(invViewProj, 16);
    g[32] = eyePos[0]; g[33] = eyePos[1]; g[34] = eyePos[2]; g[35] = time;
    g[36] = 0.58; g[37] = 0.42; g[38] = -0.68; g[39] = lightning;
    g[40] = this.width; g[41] = this.height; g[42] = debugMode ? 1 : 0; g[43] = vortex[23] || 0;
    for (let k = 0; k < 20; k++) g[44 + k] = vortex[k];
    for (let s = 0; s < SCOUR_MAX; s++) {
      g[64 + s * 4] = scour[s * 3];
      g[64 + s * 4 + 1] = scour[s * 3 + 1];
      g[64 + s * 4 + 2] = scour[s * 3 + 2];
      g[64 + s * 4 + 3] = 0;
    }
    this.device.queue.writeBuffer(this.globalsBuf, 0, g);

    const nBodies = Math.min(MAX_BODY_INST, Math.floor(bodies.length / BODY_PACK_STRIDE));
    const st = this.instStaging;
    for (let i = 0; i < nBodies; i++) {
      const sOff = i * BODY_PACK_STRIDE;
      const dOff = (i * this.instStride) / 4;
      const mk = bodies[sOff + 7];
      const posY = bodies[sOff + 1];
      const intact = bodies[sOff + 14];
      st[dOff + 0] = bodies[sOff + 0];
      st[dOff + 1] = posY;
      st[dOff + 2] = bodies[sOff + 2];
      st[dOff + 3] = bodies[sOff + 3];
      st[dOff + 4] = bodies[sOff + 4];
      st[dOff + 5] = bodies[sOff + 5];
      st[dOff + 6] = bodies[sOff + 6];
      st[dOff + 7] = bodies[sOff + 8];
      st[dOff + 8] = bodies[sOff + 9];
      st[dOff + 9] = bodies[sOff + 10];
      st[dOff + 10] = bodies[sOff + 11];
      st[dOff + 11] = bodies[sOff + 12];
      st[dOff + 12] = bodies[sOff + 13];
      st[dOff + 13] = intact;
      st[dOff + 14] = bodies[sOff + 15];
      st[dOff + 15] = mk;
      if (i === povIdx) {
        st[dOff + 16] = 1.0; st[dOff + 17] = 0.86; st[dOff + 18] = 0.24; st[dOff + 19] = 1.0;
      } else if (i === hoveredIdx) {
        st[dOff + 16] = 0.30; st[dOff + 17] = 0.96; st[dOff + 18] = 1.0; st[dOff + 19] = 1.0;
      } else if (mk >= 9.5 && mk <= 12.5) {
        st[dOff + 16] = 1.0; st[dOff + 17] = 0.34; st[dOff + 18] = 0.72; st[dOff + 19] = 0.95;
      } else if (posY > 4.2 && intact < 0.5) {
        st[dOff + 16] = 1.0; st[dOff + 17] = 0.56; st[dOff + 18] = 0.18; st[dOff + 19] = 0.95;
      } else if (intact > 0.5) {
        st[dOff + 16] = 0.24; st[dOff + 17] = 0.92; st[dOff + 18] = 0.76; st[dOff + 19] = 0.65;
      } else {
        st[dOff + 16] = 0.96; st[dOff + 17] = 0.74; st[dOff + 18] = 0.28; st[dOff + 19] = 0.82;
      }
    }
    if (nBodies > 0) {
      this.device.queue.writeBuffer(this.instBuf, 0, st.buffer, 0, nBodies * this.instStride);
    }
    this.device.queue.writeBuffer(this.partVb, 0, particles);

    const outView = this.ctx.getCurrentTexture().createView();
    const enc = this.device.createCommandEncoder();

    // Opaque pass: terrain + village + particles writing depth32float
    const p1 = enc.beginRenderPass({
      colorAttachments: [{
        view: outView,
        clearValue: { r: 0.10, g: 0.12, b: 0.14, a: 1.0 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
      depthStencilAttachment: {
        view: this.depthTex.createView(),
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    p1.setPipeline(this.pipeTerr);
    p1.setBindGroup(0, this.bgGlobal);
    p1.setVertexBuffer(0, this.terrVb);
    p1.setIndexBuffer(this.terrIb, 'uint32');
    p1.drawIndexed(6);

    if (!(debugMode && xrayWireframe)) {
      p1.setPipeline(this.pipeProp);
      p1.setVertexBuffer(0, this.propVb);
      p1.setIndexBuffer(this.propIb, 'uint32');
      for (let i = 0; i < nBodies; i++) {
        if (i === skipBodyIdx) continue;
        const mk = Math.round(bodies[i * BODY_PACK_STRIDE + 7]);
        const rng = this.atlas.ranges[mk] || this.atlas.ranges[0];
        p1.setBindGroup(0, this.bgProp, [i * this.instStride]);
        p1.drawIndexed(rng.idxCount, 1, rng.firstIdx, 0, 0);
      }
    }

    p1.setPipeline(this.pipePart);
    p1.setBindGroup(0, this.bgGlobal);
    p1.setVertexBuffer(0, this.quadVb);
    p1.setVertexBuffer(1, this.partVb);
    p1.draw(6, Math.floor(particles.length / PARTICLE_STRIDE));
    p1.end();

    // Volumetric pass: sky + supercell wall cloud + raymarched tornado funnel + debris skirt
    const p2 = enc.beginRenderPass({
      colorAttachments: [{
        view: outView,
        loadOp: 'load',
        storeOp: 'store',
      }],
    });
    p2.setPipeline(this.pipeVol);
    p2.setBindGroup(0, this.bgVol);
    p2.draw(3);
    p2.end();

    // Debug 3D wireframe overlay (rendered cleanly after volumetrics so hovered/airborne outlines stay razor-sharp!)
    if (debugMode) {
      const p3 = enc.beginRenderPass({
        colorAttachments: [{
          view: outView,
          loadOp: 'load',
          storeOp: 'store',
        }],
        depthStencilAttachment: {
          view: this.depthTex.createView(),
          depthLoadOp: 'load',
          depthStoreOp: 'store',
        },
      });
      p3.setPipeline(this.pipeWire);
      p3.setVertexBuffer(0, this.propVb);
      p3.setIndexBuffer(this.wireIb, 'uint32');
      for (let i = 0; i < nBodies; i++) {
        if (i === skipBodyIdx) continue;
        const mk = Math.round(bodies[i * BODY_PACK_STRIDE + 7]);
        const wr = this.atlas.wireRanges[mk] || this.atlas.wireRanges[0];
        if (!wr || !wr.idxCount) continue;
        p3.setBindGroup(0, this.bgProp, [i * this.instStride]);
        p3.drawIndexed(wr.idxCount, 1, wr.firstIdx, 0, 0);
      }
      p3.end();
    }

    this.device.queue.submit([enc.finish()]);
  }

  destroy() {
    if (this.depthTex) this.depthTex.destroy();
    if (this.cloudTex) this.cloudTex.destroy();
    if (this.device) this.device.destroy();
  }
}
