// Tornado 3D — WebGL2 Renderer (100% feature parity with tornado_webgpu.js)
// Uses an offscreen RGBA8 + DEPTH_COMPONENT24 FBO for exact opaque-depth compositing
// with the raymarched 3D Perlin-Worley volumetric tornado funnel, debris skirt & wall cloud.

import { BODY_PACK_STRIDE, PARTICLE_STRIDE, SCOUR_MAX } from './tornado_constants.js';
import { MESH_STRIDE, buildMeshAtlas, generateCloudNoise3D } from './tornado_meshes.js';

const GLSL_COMMON = /* glsl */ `
uniform mat4 uViewProj;
uniform mat4 uInvViewProj;
uniform vec4 uEyePos;
uniform vec4 uSunDir;
uniform vec4 uResInfo;
uniform vec4 uSpine0;
uniform vec4 uSpine1;
uniform vec4 uSpine2;
uniform vec4 uSpine3;
uniform vec4 uVParam;
uniform vec4 uScour[64];

vec3 qRot(vec4 q, vec3 v) {
  vec3 t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}

vec3 evalSpine(float y) {
  float h = max(uSpine1.w, 10.0);
  float t = clamp(y / h, 0.0, 1.0);
  float omt = 1.0 - t;
  return uSpine0.xyz * (omt * omt * omt)
       + uSpine1.xyz * (3.0 * omt * omt * t)
       + uSpine2.xyz * (3.0 * omt * t * t)
       + uSpine3.xyz * (t * t * t);
}

vec3 stormFog(vec3 col, vec3 wPos) {
  float dist = length(wPos - uEyePos.xyz);
  float f = 1.0 - exp(-pow(max(dist / 500.0, 1e-4), 2.05));
  vec3 fogCol = mix(vec3(0.50, 0.53, 0.54), vec3(0.24, 0.28, 0.31), smoothstep(0.0, 70.0, wPos.y));
  vec3 litFog = fogCol + vec3(0.22, 0.25, 0.32) * uSunDir.w * 0.4;
  return mix(col, litFog, clamp(f, 0.0, 0.88));
}

float cloudShadow(vec2 xz) {
  float d = length(xz - uSpine0.xz);
  float rC = uSpine0.w;
  return mix(0.42, 1.0, smoothstep(rC * 1.4, rC * 6.8 + 48.0, d));
}

vec3 acesFilm(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
`;

const TERR_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
uniform mat4 uViewProj;
out vec3 vWPos;
void main() {
  gl_Position = uViewProj * vec4(aPos, 1.0);
  vWPos = aPos;
}`;

const TERR_FS = `#version 300 es
precision highp float;
in vec3 vWPos;
out vec4 fragColor;
${GLSL_COMMON}
float hash21(vec2 p) {
  vec2 q = fract(p * vec2(127.1, 311.7));
  vec2 r = q + dot(q, q + 19.19);
  return fract(r.x * r.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 w = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), w.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), w.x),
    w.y
  );
}
void main() {
  vec2 xz = vWPos.xz;
  vec2 cell = floor((xz + vec2(20.0, 14.0)) / vec2(62.0, 56.0));
  vec2 cellUv = fract((xz + vec2(20.0, 14.0)) / vec2(62.0, 56.0));
  float hedgerow = 1.0 - smoothstep(0.0, 0.032, min(min(cellUv.x, 1.0 - cellUv.x), min(cellUv.y, 1.0 - cellUv.y)));

  float cid = hash21(cell);
  float n1 = vnoise(xz * 0.055);
  float n2 = vnoise(xz * 0.24);
  float n3 = vnoise(xz * 0.65);
  float furrow = 0.5 + 0.5 * sin((xz.x + xz.y * 0.35) * 1.35);
  float furrowSlope = cos((xz.x + xz.y * 0.35) * 1.35);

  vec3 alb = vec3(0.15, 0.26, 0.10);
  float wet = 0.18;
  if (cid < 0.28) { alb = mix(vec3(0.30, 0.22, 0.13), vec3(0.38, 0.28, 0.17), furrow * 0.55); wet = 0.28; }
  else if (cid < 0.52) { alb = mix(vec3(0.42, 0.35, 0.16), vec3(0.50, 0.42, 0.19), n1); wet = 0.10; }
  else if (cid < 0.72) { alb = mix(vec3(0.11, 0.21, 0.09), vec3(0.18, 0.29, 0.12), n2); wet = 0.20; }
  else { alb = mix(vec3(0.19, 0.29, 0.12), vec3(0.25, 0.34, 0.15), n1); }
  alb *= (0.82 + 0.26 * n2) * (0.94 + 0.12 * n3);
  alb = mix(alb, vec3(0.08, 0.13, 0.06), hedgerow * 0.55);

  float rCurve = abs(xz.x + sin(xz.y * 0.014) * 10.0);
  float zRoad = abs(xz.y + cos(xz.x * 0.012) * 5.0);
  float roadW = min(rCurve, zRoad);
  float onRoad = 1.0 - smoothstep(2.4, 3.6, roadW);
  float onShoulder = (1.0 - smoothstep(3.4, 4.5, roadW)) * (1.0 - onRoad);
  vec3 roadCol = mix(vec3(0.22, 0.22, 0.21), vec3(0.34, 0.33, 0.30), n2);
  float dashX = step(0.42, fract(xz.y * 0.14)) * (1.0 - smoothstep(0.08, 0.20, rCurve));
  float dashZ = step(0.42, fract(xz.x * 0.14)) * (1.0 - smoothstep(0.08, 0.20, zRoad));
  float centerLine = max(dashX, dashZ) * (1.0 - smoothstep(2.0, 2.5, max(rCurve, zRoad) * 0.2));
  alb = mix(alb, vec3(0.28, 0.25, 0.20), onShoulder * 0.72);
  alb = mix(alb, roadCol, onRoad);
  alb = mix(alb, vec3(0.76, 0.66, 0.32), centerLine * onRoad * 0.75);
  wet = mix(wet, 0.68, onRoad);

  float yardMask = (1.0 - smoothstep(14.0, 34.0, length(xz))) * 0.26;
  alb = mix(alb, vec3(0.30, 0.28, 0.21), yardMask * (1.0 - onRoad));
  float onRing = 1.0 - smoothstep(1.8, 3.2, abs(length(xz - vec2(0.0, -4.0)) - 96.0));
  alb = mix(alb, vec3(0.36, 0.35, 0.32), onRing * 0.88);

  int scCount = int(clamp(uResInfo.w, 0.0, 64.0));
  float scourAmt = 0.0;
  float scourRim = 0.0;
  for (int s = 0; s < 64; s++) {
    if (s >= scCount) break;
    vec4 pt = uScour[s];
    float d = length(xz - pt.xy);
    scourAmt = max(scourAmt, 1.0 - smoothstep(pt.z * 0.30, pt.z * 1.08, d));
    scourRim = max(scourRim, smoothstep(pt.z * 0.70, pt.z * 1.05, d) * (1.0 - smoothstep(pt.z * 1.05, pt.z * 1.48, d)));
  }
  alb = mix(alb, vec3(0.33, 0.26, 0.18), scourRim * 0.45);
  alb = mix(alb, mix(vec3(0.13, 0.09, 0.06), vec3(0.22, 0.16, 0.10), n2), scourAmt * 0.86);
  wet = max(wet, scourAmt * 0.72);

  float dustFoot = exp(-pow(max(length(xz - uSpine0.xz) / max(uSpine0.w * 2.1, 8.0), 0.0), 2.0));
  alb = mix(alb, vec3(0.38, 0.31, 0.24), dustFoot * 0.56);

  float puddle = smoothstep(0.62, 0.78, vnoise(xz * 0.09 + vec2(3.7, 9.1))) * (1.0 - onRoad * 0.3);
  vec3 N = normalize(vec3(furrowSlope * 0.14 * (1.0 - onRoad) + (n2 - 0.5) * 0.10, 1.0, (n3 - 0.5) * 0.08));
  float shadow = cloudShadow(xz);
  vec3 L = normalize(uSunDir.xyz);
  vec3 V = normalize(uEyePos.xyz - vWPos);
  float ndl = max(dot(N, L), 0.12);
  float spec = pow(max(dot(N, normalize(L + V)), 0.0), 34.0) * (wet * 0.28 + puddle * 0.38) * shadow;
  vec3 col = alb * (vec3(0.20, 0.24, 0.26) + vec3(0.92, 0.86, 0.76) * ndl * shadow) + vec3(0.72, 0.76, 0.80) * spec;
  col += vec3(0.16, 0.20, 0.28) * uSunDir.w * (1.0 - shadow * 0.5) * 0.9;
  col = stormFog(col, vWPos);
  col = acesFilm(col * 1.15);
  fragColor = vec4(pow(max(col, vec3(0.0)), vec3(1.0 / 2.2)), 1.0);
}`;

const PROP_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aLP;
layout(location=1) in vec3 aLN;
layout(location=2) in vec3 aLC;
uniform mat4 uViewProj;
uniform vec4 uEyePos;
uniform vec4 uSpine0;
uniform vec4 uVParam;
uniform vec4 uPosQ;
uniform vec4 uRotS;
uniform vec4 uScaleC;
uniform vec4 uExtra;
out vec3 vWPos;
out vec3 vWNorm;
out vec3 vCol;
vec3 qRot(vec4 q, vec3 v) {
  vec3 t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}
void main() {
  vec4 q = vec4(uPosQ.w, uRotS.xyz);
  vec3 sc = vec3(uRotS.w, uScaleC.xy);
  vec3 pLocal = aLP * sc;
  if (uExtra.w > 2.5 && uExtra.w < 3.5 && uExtra.y > 0.5) {
    float dC = length(uPosQ.xz - uSpine0.xz);
    float sway = exp(-dC / max(uSpine0.w * 3.0, 20.0)) * (uVParam.x / 80.0);
    float t = uEyePos.w;
    float hFac = clamp(aLP.y + 0.5, 0.0, 1.0);
    pLocal.x += sin(t * 5.2 + uPosQ.x) * sway * hFac * hFac * 1.15;
    pLocal.z += cos(t * 4.7 + uPosQ.z) * sway * hFac * hFac * 0.95;
  }
  vec3 wp = uPosQ.xyz + qRot(q, pLocal);
  vWPos = wp;
  vWNorm = normalize(qRot(q, aLN / max(sc, vec3(0.01))));
  vec3 tint = vec3(uScaleC.zw, uExtra.x);
  vCol = aLC.r < 0.0 ? vec3(-aLC.r, aLC.g, aLC.b) : tint * aLC;
  gl_Position = uViewProj * vec4(wp, 1.0);
}`;

const PROP_FS = `#version 300 es
precision highp float;
in vec3 vWPos; in vec3 vWNorm; in vec3 vCol;
out vec4 fragColor;
${GLSL_COMMON}
void main() {
  vec3 N = normalize(vWNorm);
  vec3 L = normalize(uSunDir.xyz);
  vec3 V = normalize(uEyePos.xyz - vWPos);
  float ndl = max(dot(N, L), 0.0);
  float hemi = 0.5 + 0.5 * N.y;
  float fres = pow(1.0 - max(dot(N, V), 0.0), 3.2);
  float spec = pow(max(dot(N, normalize(L + V)), 0.0), 36.0) * 0.30 + fres * 0.12;
  float sh = cloudShadow(vWPos.xz);
  vec3 amb = mix(vec3(0.14, 0.13, 0.11), vec3(0.34, 0.40, 0.44), hemi);
  float isGlow = step(0.85, vCol.r) * step(0.60, vCol.g) * (1.0 - step(0.50, vCol.b));
  vec3 col = vCol * (amb + vec3(1.02, 0.96, 0.86) * ndl * (0.32 + 0.68 * sh)) + vec3(spec * sh);
  col += vCol * isGlow * 0.85;
  col += vCol * vec3(0.20, 0.25, 0.36) * uSunDir.w * hemi * 0.7;
  col = stormFog(col, vWPos);
  col = acesFilm(col * 1.15);
  fragColor = vec4(pow(max(col, vec3(0.0)), vec3(1.0 / 2.2)), 1.0);
}`;

const WIRE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aLP;
uniform mat4 uViewProj;
uniform vec4 uPosQ;
uniform vec4 uRotS;
uniform vec4 uScaleC;
vec3 qRot(vec4 q, vec3 v) {
  vec3 t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}
void main() {
  vec4 q = vec4(uPosQ.w, uRotS.xyz);
  vec3 sc = vec3(uRotS.w, uScaleC.xy) * 1.012;
  gl_Position = uViewProj * vec4(uPosQ.xyz + qRot(q, aLP * sc), 1.0);
}`;

const WIRE_FS = `#version 300 es
precision highp float;
uniform vec4 uWireCol;
out vec4 fragColor;
void main() {
  fragColor = uWireCol;
}`;

const PART_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aQuad;
layout(location=1) in vec3 aPPos;
layout(location=2) in vec3 aPVel;
layout(location=3) in vec4 aPMeta;
uniform mat4 uViewProj;
uniform vec4 uEyePos;
out vec3 vWPos; out vec2 vUV; out float vKind;
void main() {
  vec3 right = normalize(vec3(uViewProj[0][0], uViewProj[1][0], uViewProj[2][0]));
  vec3 up = normalize(vec3(uViewProj[0][1], uViewProj[1][1], uViewProj[2][1]));
  float sz = aPMeta.x, k = aPMeta.y, sp = aPMeta.z;
  float c = cos(sp), s = sin(sp);
  vec2 rOff = vec2(aQuad.x * c - aQuad.y * s, aQuad.x * s + aQuad.y * c);
  vec3 wp = aPPos;
  if (k > 2.5) {
    vec3 vDir = normalize(aPVel + vec3(0.0, -2.0, 0.0));
    vec3 side = normalize(cross(vDir, normalize(uEyePos.xyz - aPPos)));
    wp = aPPos + side * aQuad.x * sz * 0.25 + vDir * aQuad.y * sz * 4.5;
  } else {
    wp = aPPos + right * rOff.x * sz + up * rOff.y * sz;
  }
  vWPos = wp; vUV = aQuad; vKind = k;
  gl_Position = uViewProj * vec4(wp, 1.0);
}`;

const PART_FS = `#version 300 es
precision highp float;
in vec3 vWPos; in vec2 vUV; in float vKind;
out vec4 fragColor;
${GLSL_COMMON}
void main() {
  float alpha = 1.0 - smoothstep(0.15, 0.52, length(vUV));
  vec3 col = vec3(0.36, 0.30, 0.22);
  if (vKind > 0.5 && vKind < 1.5) { col = vec3(0.20, 0.34, 0.14); alpha *= 0.88; }
  else if (vKind >= 1.5 && vKind < 2.5) { col = vec3(0.58, 0.48, 0.26); alpha *= 0.85; }
  else if (vKind >= 2.5) { col = vec3(0.68, 0.72, 0.76); alpha = (1.0 - smoothstep(0.0, 0.5, abs(vUV.x))) * 0.28; }
  else { alpha *= 0.55; }
  if (alpha < 0.03) discard;
  col = stormFog(col, vWPos);
  fragColor = vec4(pow(max(col, vec3(0.0)), vec3(1.0 / 2.2)), alpha);
}`;

const VOL_VS = `#version 300 es
precision highp float;
out vec2 vUV;
void main() {
  vec2 p[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  vUV = p[gl_VertexID];
  gl_Position = vec4(vUV, 0.0, 1.0);
}`;

const VOL_FS = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 vUV;
out vec4 fragColor;
uniform sampler3D uCloudTex;
uniform sampler2D uSceneColor;
uniform sampler2D uSceneDepth;
${GLSL_COMMON}

float hgPhase(float cosT, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * 3.14159265 * pow(max(1.0 + g2 - 2.0 * g * cosT, 1e-4), 1.5));
}
float beerPowder(float tau) {
  return 2.0 * exp(-tau) * (1.0 - exp(-2.0 * tau));
}

vec3 sampleTornado(vec3 p, float t) {
  float hTop = max(uSpine1.w, 10.0);
  float rC0 = max(uSpine0.w, 5.0);
  float swirl = uSpine3.w;
  if (p.y < -0.5 || p.y > hTop + 56.0) return vec3(0.0);

  vec3 c = evalSpine(min(p.y, hTop));
  vec2 d = p.xz - c.xz;
  float r = length(d);
  float hFrac = clamp(p.y / hTop, 0.0, 1.0);
  float beta = 0.28 + 1.18 * smoothstep(0.15, 1.12, swirl);
  float rCore = rC0 * (1.0 + beta * pow(max(hFrac, 1e-4), 1.3));
  float wallFlare = 1.0 + 1.65 * smoothstep(0.68, 1.0, hFrac);
  float rFunnel = rCore * (0.92 + 0.28 * smoothstep(0.15, 0.90, swirl)) * wallFlare;

  float theta = atan(d.y, d.x);
  float omega = 1.25 * (uVParam.x / 75.0) / pow(max(r / rC0, 0.45), 0.90);
  float tw = theta + hFrac * 3.1 - omega * t * 0.36;
  float ph0 = fract(t * 0.12);
  float ph1 = fract(t * 0.12 + 0.5);
  float wb = abs(ph0 * 2.0 - 1.0);
  vec3 uvw0 = vec3(cos(tw) * r * 0.015, p.y * 0.013 - ph0 * 0.55, sin(tw) * r * 0.015);
  vec3 uvw1 = vec3(cos(tw + 1.15) * r * 0.015, p.y * 0.013 - ph1 * 0.55, sin(tw + 1.15) * r * 0.015);
  vec4 n = mix(textureLod(uCloudTex, uvw1, 0.0), textureLod(uCloudTex, uvw0, 0.0), wb);
  vec4 nHi = textureLod(uCloudTex, uvw0 * 2.15 + vec3(0.31, -t * 0.18, 0.17), 0.0);
  float shapeN = n.r * 0.52 + n.g * 0.24 + n.b * 0.12 + nHi.g * 0.12;

  float nSub = uVParam.w;
  float lobe = 0.0;
  float subD = 0.0;
  if (nSub >= 0.5) {
    lobe = sin(nSub * (theta - t * 1.05) + hFrac * 3.2) * smoothstep(0.55, 1.15, swirl) * 0.17 * rFunnel;
    float subCount = min(nSub, 4.0);
    float subRing = rCore * 0.88;
    float sRad = max(rCore * 0.22, 2.2);
    for (int sv = 0; sv < 4; sv++) {
      if (float(sv) >= subCount) break;
      float sa = float(sv) * (6.2831853 / subCount) + t * 1.35 - hFrac * 2.4;
      vec2 sp = vec2(cos(sa), sin(sa)) * subRing;
      float sd = length(d - sp);
      subD += exp(-(sd * sd) / (sRad * sRad)) * smoothstep(hTop * 0.65, 2.0, p.y) * smoothstep(-0.2, 2.2, p.y) * (0.65 + 0.35 * nHi.b) * 0.075;
    }
  }
  float dispR = rFunnel + lobe + (shapeN - 0.46) * rCore * 0.72;
  float inFunnel = 1.0 - smoothstep(dispR * 0.58, dispR * 1.16, r);
  float funnelMask = inFunnel * smoothstep(-0.2, 3.6, p.y) * smoothstep(hTop + 16.0, hTop - 8.0, p.y);
  float funnelD = funnelMask * smoothstep(0.18, 0.72, shapeN + inFunnel * 0.34) * 0.138 + subD;

  float hSkirt = 22.0 + rC0 * 0.55;
  float rSkirt = rC0 * 2.25 + (n.g - 0.4) * rC0 * 0.85;
  float skirtD = smoothstep(hSkirt, 0.8, p.y) * smoothstep(-0.2, 0.8, p.y)
               * exp(-pow(max(r / max(rSkirt, 4.0), 0.0), 1.95))
               * (0.48 + 0.52 * n.b) * 0.115;

  float wallBase = hTop + 4.0 + (n.r - 0.5) * 20.0;
  float wallY = (p.y - wallBase) / 34.0;
  float wallR = r / max(rC0 * 8.5 + 160.0, 260.0);
  float wallD = exp(-wallY * wallY * 1.6) * (1.0 - smoothstep(0.35, 1.02, wallR))
              * smoothstep(0.24, 0.74, n.r * 0.65 + n.g * 0.35 + 0.18) * 0.068;

  float tot = funnelD + skirtD + wallD;
  if (tot <= 1e-4) return vec3(0.0);
  float debris = clamp((skirtD * 1.25 + funnelD * (1.0 - smoothstep(0.0, 0.34, hFrac)) * 0.58) / tot, 0.0, 1.0);
  float wall = clamp(wallD / tot, 0.0, 1.0);
  return vec3(tot, debris, wall);
}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec3 sceneCol = texelFetch(uSceneColor, px, 0).rgb;
  float dRaw = texelFetch(uSceneDepth, px, 0).r;

  vec4 nearW4 = uInvViewProj * vec4(vUV, -1.0, 1.0);
  vec4 farW4 = uInvViewProj * vec4(vUV, 1.0, 1.0);
  vec3 ro = nearW4.xyz / nearW4.w;
  vec3 rd = normalize(farW4.xyz / farW4.w - ro);

  float tScene = 480.0;
  if (dRaw < 0.99995) {
    vec4 hit4 = uInvViewProj * vec4(vUV, dRaw * 2.0 - 1.0, 1.0);
    tScene = length(hit4.xyz / hit4.w - ro);
  } else {
    float up = clamp(rd.y, 0.0, 1.0);
    vec3 sky = mix(vec3(0.68, 0.70, 0.71), vec3(0.22, 0.25, 0.28), smoothstep(0.0, 0.24, up));
    sky = mix(sky, vec3(0.09, 0.12, 0.14), smoothstep(0.18, 0.65, up));
    float sunAmt = max(dot(rd, normalize(uSunDir.xyz)), 0.0);
    sky += vec3(0.42, 0.36, 0.26) * pow(sunAmt, 5.0) * (1.0 - smoothstep(0.04, 0.42, up));
    sky += vec3(0.34, 0.40, 0.54) * uSunDir.w * smoothstep(0.06, 0.6, up);
    if (uSunDir.w > 0.18 && rd.y > -0.02 && rd.y < 0.62) {
      float jag = sin(rd.y * 42.0 + floor(uEyePos.w * 2.0) * 3.7) * 0.024
                + sin(rd.y * 108.0 + uEyePos.w * 5.0) * 0.009;
      float boltX = 0.26 + sin(floor(uEyePos.w * 0.5) * 1.9) * 0.18 + jag;
      float bx = abs(vUV.x - boltX);
      sky += vec3(0.85, 0.92, 1.0) * (exp(-bx * bx * 26000.0) * 4.5 + exp(-bx * 24.0) * 0.45) * uSunDir.w;
    }
    sky = acesFilm(sky * 1.12);
    sceneCol = pow(max(sky, vec3(0.0)), vec3(1.0 / 2.2));
  }

  vec2 cMid = (uSpine0.xz + uSpine3.xz) * 0.5;
  float boundR = max(uSpine0.w * 8.8 + 165.0, 290.0);
  vec2 oc = ro.xz - cMid;
  float a = max(dot(rd.xz, rd.xz), 1e-6);
  float b = 2.0 * dot(oc, rd.xz);
  float disc = b * b - 4.0 * a * (dot(oc, oc) - boundR * boundR);
  if (disc < 0.0) { fragColor = vec4(sceneCol, 1.0); return; }
  float sq = sqrt(max(disc, 0.0));
  float tMin = max(0.0, (-b - sq) / (2.0 * a));
  float tMax = min(min(tScene, 420.0), (-b + sq) / (2.0 * a));
  float yHi = max(uSpine1.w, 10.0) + 56.0;
  if (abs(rd.y) > 1e-4) {
    float ty0 = (-0.5 - ro.y) / rd.y;
    float ty1 = (yHi - ro.y) / rd.y;
    tMin = max(tMin, min(ty0, ty1));
    tMax = min(tMax, max(ty0, ty1));
  }
  if (tMax <= tMin + 0.5) { fragColor = vec4(sceneCol, 1.0); return; }

  float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float ds = (tMax - tMin) / 48.0;
  vec3 sunDir = normalize(uSunDir.xyz);
  float cosT = dot(rd, sunDir);
  float ph = mix(hgPhase(cosT, -0.25), hgPhase(cosT, 0.58), 0.62);

  vec3 accum = vec3(0.0);
  float trans = 1.0;
  float tCur = tMin + ds * (0.2 + 0.6 * ign);
  for (int s = 0; s < 48; s++) {
    if (tCur >= tMax || trans < 0.02) break;
    vec3 p = ro + rd * tCur;
    vec3 h = sampleTornado(p, uEyePos.w);
    if (h.x > 0.0018) {
      float d = h.x * clamp((tScene - tCur) / 5.0, 0.0, 1.0);
      float tauSun = sampleTornado(p + sunDir * 7.0, uEyePos.w).x * 9.0
                   + sampleTornado(p + sunDir * 20.0, uEyePos.w).x * 16.0
                   + sampleTornado(p + sunDir * 42.0, uEyePos.w).x * 24.0;
      float lum = (exp(-tauSun * 1.15) * ph * 1.65 + exp(-tauSun * 0.40) * 0.46)
                * mix(0.88, beerPowder(tauSun * 0.62 + d * 9.0), smoothstep(-0.35, 0.5, cosT));
      vec3 alb = mix(vec3(0.36, 0.37, 0.38), vec3(0.36, 0.27, 0.19), h.y);
      alb = mix(alb, vec3(0.18, 0.21, 0.23), h.z * 0.78);
      vec3 amb = mix(vec3(0.14, 0.12, 0.10), vec3(0.24, 0.29, 0.31), clamp(p.y / 110.0, 0.0, 1.0));
      vec3 flash = vec3(0.65, 0.76, 1.0) * uSunDir.w * (0.25 + 0.75 * h.z);
      vec3 src = alb * (vec3(1.28, 1.20, 1.08) * lum + amb * 1.15 + flash);
      float stepT = exp(-d * ds * 1.08);
      accum += trans * src * (1.0 - stepT);
      trans *= stepT;
    }
    tCur += ds;
  }

  float vig = 1.0 - smoothstep(0.65, 1.55, length(vUV)) * 0.22;
  vec3 volGamma = pow(max(acesFilm(accum * 1.18), vec3(0.0)), vec3(1.0 / 2.2));
  fragColor = vec4((volGamma + sceneCol * trans) * vig, 1.0);
}`;

function compile(gl, vsSrc, fsSrc) {
  const mk = (t, s) => {
    const sh = gl.createShader(t);
    gl.shaderSource(sh, s);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    return sh;
  };
  const p = gl.createProgram();
  gl.attachShader(p, mk(gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}

export class TornadoWebGLRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.kind = 'webgl2';
    this.gl = null;
    this.scour4 = new Float32Array(SCOUR_MAX * 4);
    this.width = 1;
    this.height = 1;
  }

  async init() {
    const gl = this.canvas.getContext('webgl2', { antialias: false, alpha: false });
    if (!gl) return false;
    this.gl = gl;

    this.pTerr = compile(gl, TERR_VS, TERR_FS);
    this.pProp = compile(gl, PROP_VS, PROP_FS);
    this.pWire = compile(gl, WIRE_VS, WIRE_FS);
    this.pPart = compile(gl, PART_VS, PART_FS);
    this.pVol = compile(gl, VOL_VS, VOL_FS);

    const grabCommon = (p) => ({
      vp: gl.getUniformLocation(p, 'uViewProj'),
      ivp: gl.getUniformLocation(p, 'uInvViewProj'),
      eye: gl.getUniformLocation(p, 'uEyePos'),
      sun: gl.getUniformLocation(p, 'uSunDir'),
      res: gl.getUniformLocation(p, 'uResInfo'),
      s0: gl.getUniformLocation(p, 'uSpine0'),
      s1: gl.getUniformLocation(p, 'uSpine1'),
      s2: gl.getUniformLocation(p, 'uSpine2'),
      s3: gl.getUniformLocation(p, 'uSpine3'),
      vp4: gl.getUniformLocation(p, 'uVParam'),
      sc: gl.getUniformLocation(p, 'uScour'),
    });
    this.uTerr = grabCommon(this.pTerr);
    this.uProp = {
      ...grabCommon(this.pProp),
      posQ: gl.getUniformLocation(this.pProp, 'uPosQ'),
      rotS: gl.getUniformLocation(this.pProp, 'uRotS'),
      scaleC: gl.getUniformLocation(this.pProp, 'uScaleC'),
      extra: gl.getUniformLocation(this.pProp, 'uExtra'),
    };
    this.uWire = {
      vp: gl.getUniformLocation(this.pWire, 'uViewProj'),
      posQ: gl.getUniformLocation(this.pWire, 'uPosQ'),
      rotS: gl.getUniformLocation(this.pWire, 'uRotS'),
      scaleC: gl.getUniformLocation(this.pWire, 'uScaleC'),
      col: gl.getUniformLocation(this.pWire, 'uWireCol'),
    };
    this.uPart = grabCommon(this.pPart);
    this.uVol = {
      ...grabCommon(this.pVol),
      cloudTex: gl.getUniformLocation(this.pVol, 'uCloudTex'),
      sceneCol: gl.getUniformLocation(this.pVol, 'uSceneColor'),
      sceneDepth: gl.getUniformLocation(this.pVol, 'uSceneDepth'),
    };

    // Terrain VAO
    const tz = 300;
    this.terrVao = gl.createVertexArray();
    gl.bindVertexArray(this.terrVao);
    const tvb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, tvb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-tz, 0, -tz, tz, 0, -tz, tz, 0, tz, -tz, 0, tz]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
    const tib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, tib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array([0, 2, 1, 0, 3, 2]), gl.STATIC_DRAW);

    // Prop atlas VAO
    this.atlas = buildMeshAtlas();
    this.propVao = gl.createVertexArray();
    gl.bindVertexArray(this.propVao);
    const pvb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pvb);
    gl.bufferData(gl.ARRAY_BUFFER, this.atlas.verts, gl.STATIC_DRAW);
    const pib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, pib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.atlas.indices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, MESH_STRIDE * 4, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, MESH_STRIDE * 4, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, MESH_STRIDE * 4, 24);

    // Wireframe VAO (shares prop vertex buffer, uses clean edge index buffer)
    this.wireVao = gl.createVertexArray();
    gl.bindVertexArray(this.wireVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, pvb);
    const wib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.atlas.wireIndices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, MESH_STRIDE * 4, 0);

    // Particle VAO (instanced)
    this.partVao = gl.createVertexArray();
    gl.bindVertexArray(this.partVao);
    const qvb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, qvb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    this.partInstBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.partInstBuf);
    gl.bufferData(gl.ARRAY_BUFFER, 1600 * PARTICLE_STRIDE * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, PARTICLE_STRIDE * 4, 0); gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, PARTICLE_STRIDE * 4, 12); gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, PARTICLE_STRIDE * 4, 24); gl.vertexAttribDivisor(3, 1);

    this.volVao = gl.createVertexArray();
    gl.bindVertexArray(null);

    // 64^3 3D cloud noise texture
    const noise = generateCloudNoise3D(64);
    this.cloudTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, this.cloudTex);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, noise.size, noise.size, noise.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, noise.data);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.REPEAT);

    this.resize(this.canvas.width || 1280, this.canvas.height || 720);
    return true;
  }

  resize(w, h) {
    const gl = this.gl;
    this.width = Math.max(1, Math.floor(w));
    this.height = Math.max(1, Math.floor(h));
    if (!gl) return;
    if (this.fbo) gl.deleteFramebuffer(this.fbo);
    if (this.sceneColTex) gl.deleteTexture(this.sceneColTex);
    if (this.sceneDepthTex) gl.deleteTexture(this.sceneDepthTex);

    this.sceneColTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.sceneColTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.width, this.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.sceneDepthTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.sceneDepthTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, this.width, this.height, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.sceneColTex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.sceneDepthTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  _uploadCommon(u, frame) {
    const gl = this.gl;
    const { viewProj, invViewProj, eyePos, time, lightning, vortex } = frame;
    if (u.vp) gl.uniformMatrix4fv(u.vp, false, viewProj);
    if (u.ivp) gl.uniformMatrix4fv(u.ivp, false, invViewProj);
    if (u.eye) gl.uniform4f(u.eye, eyePos[0], eyePos[1], eyePos[2], time);
    if (u.sun) gl.uniform4f(u.sun, 0.58, 0.42, -0.68, lightning);
    if (u.res) gl.uniform4f(u.res, this.width, this.height, 0, vortex[23] || 0);
    if (u.s0) gl.uniform4f(u.s0, vortex[0], vortex[1], vortex[2], vortex[3]);
    if (u.s1) gl.uniform4f(u.s1, vortex[4], vortex[5], vortex[6], vortex[7]);
    if (u.s2) gl.uniform4f(u.s2, vortex[8], vortex[9], vortex[10], vortex[11]);
    if (u.s3) gl.uniform4f(u.s3, vortex[12], vortex[13], vortex[14], vortex[15]);
    if (u.vp4) gl.uniform4f(u.vp4, vortex[16], vortex[17], vortex[18], vortex[19]);
    if (u.sc) gl.uniform4fv(u.sc, this.scour4);
  }

  render(frame) {
    const gl = this.gl;
    if (!gl || !this.fbo) return;
    const {
      viewProj, bodies, particles, scour,
      debugMode = false, xrayWireframe = false, hoveredIdx = -1, povIdx = -1, skipBodyIdx = -1,
    } = frame;
    for (let s = 0; s < SCOUR_MAX; s++) {
      this.scour4[s * 4] = scour[s * 3];
      this.scour4[s * 4 + 1] = scour[s * 3 + 1];
      this.scour4[s * 4 + 2] = scour[s * 3 + 2];
      this.scour4[s * 4 + 3] = 0;
    }

    // Pass 1: Opaque terrain + village + particles into FBO (color + DEPTH_COMPONENT24)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0.10, 0.12, 0.14, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    gl.disable(gl.CULL_FACE);
    gl.useProgram(this.pTerr);
    this._uploadCommon(this.uTerr, frame);
    gl.bindVertexArray(this.terrVao);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_INT, 0);

    const nBodies = Math.floor(bodies.length / BODY_PACK_STRIDE);
    if (!(debugMode && xrayWireframe)) {
      gl.enable(gl.CULL_FACE);
      gl.useProgram(this.pProp);
      this._uploadCommon(this.uProp, frame);
      gl.bindVertexArray(this.propVao);
      for (let i = 0; i < nBodies; i++) {
        if (i === skipBodyIdx) continue;
        const o = i * BODY_PACK_STRIDE;
        const mk = Math.round(bodies[o + 7]);
        const rng = this.atlas.ranges[mk] || this.atlas.ranges[0];
        gl.uniform4f(this.uProp.posQ, bodies[o], bodies[o + 1], bodies[o + 2], bodies[o + 3]);
        gl.uniform4f(this.uProp.rotS, bodies[o + 4], bodies[o + 5], bodies[o + 6], bodies[o + 8]);
        gl.uniform4f(this.uProp.scaleC, bodies[o + 9], bodies[o + 10], bodies[o + 11], bodies[o + 12]);
        gl.uniform4f(this.uProp.extra, bodies[o + 13], bodies[o + 14], bodies[o + 15], mk);
        gl.drawElements(gl.TRIANGLES, rng.idxCount, gl.UNSIGNED_INT, rng.firstIdx * 4);
      }
    }

    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.useProgram(this.pPart);
    this._uploadCommon(this.uPart, frame);
    gl.bindVertexArray(this.partVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.partInstBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, particles);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, Math.floor(particles.length / PARTICLE_STRIDE));
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    // Pass 2: Fullscreen volumetric tornado funnel + sky + debris skirt composited over FBO
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(this.pVol);
    this._uploadCommon(this.uVol, frame);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_3D, this.cloudTex); gl.uniform1i(this.uVol.cloudTex, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.sceneColTex); gl.uniform1i(this.uVol.sceneCol, 1);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.sceneDepthTex); gl.uniform1i(this.uVol.sceneDepth, 2);
    gl.bindVertexArray(this.volVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 3: Debug 3D wireframe overlay (drawn cleanly on top so every outline & hovered object stays crisp)
    if (debugMode) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(this.pWire);
      gl.uniformMatrix4fv(this.uWire.vp, false, viewProj);
      gl.bindVertexArray(this.wireVao);
      for (let i = 0; i < nBodies; i++) {
        if (i === skipBodyIdx) continue;
        const o = i * BODY_PACK_STRIDE;
        const mk = Math.round(bodies[o + 7]);
        const wr = this.atlas.wireRanges[mk] || this.atlas.wireRanges[0];
        if (!wr || !wr.idxCount) continue;
        const posY = bodies[o + 1];
        const intact = bodies[o + 14];
        if (i === povIdx) gl.uniform4f(this.uWire.col, 1.0, 0.86, 0.24, 1.0);
        else if (i === hoveredIdx) gl.uniform4f(this.uWire.col, 0.30, 0.96, 1.0, 1.0);
        else if (mk >= 9.5 && mk <= 12.5) gl.uniform4f(this.uWire.col, 1.0, 0.34, 0.72, 0.95);
        else if (posY > 4.2 && intact < 0.5) gl.uniform4f(this.uWire.col, 1.0, 0.56, 0.18, 0.92);
        else if (intact > 0.5) gl.uniform4f(this.uWire.col, 0.24, 0.92, 0.76, 0.62);
        else gl.uniform4f(this.uWire.col, 0.96, 0.74, 0.28, 0.80);
        gl.uniform4f(this.uWire.posQ, bodies[o], posY, bodies[o + 2], bodies[o + 3]);
        gl.uniform4f(this.uWire.rotS, bodies[o + 4], bodies[o + 5], bodies[o + 6], bodies[o + 8]);
        gl.uniform4f(this.uWire.scaleC, bodies[o + 9], bodies[o + 10], bodies[o + 11], bodies[o + 12]);
        gl.drawElements(gl.LINES, wr.idxCount, gl.UNSIGNED_INT, wr.firstIdx * 4);
      }
      gl.disable(gl.BLEND);
    }
    gl.enable(gl.DEPTH_TEST);
  }

  destroy() {
    this.gl = null;
  }
}
