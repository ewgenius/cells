// Head 3D — WebGL2 Fallback Anatomical Renderer (mirrors HeadWebGPURenderer API & shaders)

import { SKIN_VERT_STRIDE, BONE_STRIDE } from './head_constants.js';
import { SOLID_STRIDE, buildBoneMatrix, buildDynamicMuscles, buildOverlays } from './head_geometry.js';

const GLSL_LIGHT = /* glsl */ `
vec3 studioLight(vec3 pos, vec3 nrm, vec3 albedo, float specPow, float specStr, float sssAmt) {
  vec3 N = normalize(nrm);
  vec3 V = normalize(uEyePos - pos);
  vec3 L1 = normalize(vec3(0.55, 0.72, 0.85));
  vec3 L2 = normalize(vec3(-0.78, 0.25, -0.55));
  vec3 L3 = normalize(vec3(0.15, -0.75, 0.45));
  float ndl1 = dot(N, L1);
  float diff1 = max(ndl1, 0.0);
  float wrap1 = max((ndl1 + sssAmt) / (1.0 + sssAmt), 0.0);
  float sssBand = pow(clamp(1.0 - abs(ndl1), 0.0, 1.0), 2.5) * sssAmt;
  float diff2 = max(dot(N, L2), 0.0);
  float diff3 = max(dot(N, L3), 0.0);
  float rim = pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 3.0);
  vec3 H1 = normalize(L1 + V);
  float spec = pow(max(dot(N, H1), 0.0), specPow) * specStr;
  vec3 keyCol = vec3(1.05, 0.98, 0.92);
  vec3 rimCol = vec3(0.48, 0.64, 0.86);
  vec3 fillCol = vec3(0.42, 0.16, 0.18);
  vec3 sssCol = vec3(0.85, 0.20, 0.14);
  vec3 col = albedo * vec3(0.14, 0.11, 0.12);
  col += albedo * keyCol * mix(diff1, wrap1, 0.7) * 0.95;
  col += sssCol * sssBand * 0.45;
  col += albedo * rimCol * diff2 * 0.45;
  col += albedo * fillCol * diff3 * 0.42;
  col += rimCol * rim * 0.28;
  col += keyCol * spec;
  return col;
}
`;

const SKIN_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec2 aSZ;
uniform mat4 uViewProj;
out vec3 vPos; out vec3 vNorm; out float vStrain; out float vZone;
void main() {
  gl_Position = uViewProj * vec4(aPos, 1.0);
  vPos = aPos; vNorm = aNorm; vStrain = aSZ.x; vZone = aSZ.y;
}`;

const SKIN_FS = `#version 300 es
precision highp float;
in vec3 vPos; in vec3 vNorm; in float vStrain; in float vZone;
uniform vec3 uEyePos;
uniform vec4 uParams;
uniform mat4 uCranMat;
uniform mat4 uMandMat;
out vec4 fragColor;
${GLSL_LIGHT}
float hash21(vec2 p) { vec2 q = fract(p * vec2(123.34, 456.21)); return fract(q.x * (q.y + 34.12)); }
void main() {
  vec3 N = normalize(vNorm);
  vec3 V = normalize(uEyePos - vPos);
  if (uParams.x > 0.5 && uParams.x < 1.5) {
    float fres = pow(clamp(1.0 - abs(dot(N, V)), 0.0, 1.0), 2.2);
    vec3 gc = mix(vec3(0.55, 0.34, 0.34), vec3(0.98, 0.88, 0.84), fres);
    fragColor = vec4(gc, clamp(0.08 + fres * uParams.w, 0.05, 0.50));
    return;
  }
  vec3 dC = vPos - uCranMat[3].xyz;
  vec3 hPos = vec3(dot(dC, uCranMat[0].xyz), dot(dC, uCranMat[1].xyz), dot(dC, uCranMat[2].xyz));
  vec3 dM = vPos - uMandMat[3].xyz;
  vec3 mPos = vec3(dot(dM, uMandMat[0].xyz), dot(dM, uMandMat[1].xyz) - 0.016, dot(dM, uMandMat[2].xyz));
  float ax = abs(hPos.x);
  float front = smoothstep(0.015, 0.072, hPos.z);
  vec3 base = vec3(0.76, 0.56, 0.46);
  float grain = (hash21(hPos.xy * 520.0 + hPos.z * 210.0) - 0.5) * 0.022;
  base += vec3(grain, grain * 0.72, grain * 0.58);
  float specPow = 28.0, specStr = 0.14, sss = 0.44;
  float cheekW = exp(-0.5 * (pow((ax - 0.036) / 0.022, 2.0) + pow((hPos.y + 0.024) / 0.020, 2.0))) * front;
  float noseW = exp(-0.5 * (pow(ax / 0.014, 2.0) + pow((hPos.y + 0.028) / 0.016, 2.0))) * front;
  base = mix(base, vec3(0.78, 0.44, 0.38), cheekW * 0.24 + noseW * 0.18);
  float uLipSpan = smoothstep(0.026, 0.014, ax);
  float lLipSpan = smoothstep(0.026, 0.014, abs(mPos.x));
  float cupids = 0.0018 * exp(-0.5 * pow((ax - 0.0052) / 0.0038, 2.0)) - 0.0010 * exp(-0.5 * pow(ax / 0.0030, 2.0));
  float uLip = exp(-0.5 * pow((hPos.y + 0.0512 - cupids) / 0.0035, 2.0)) * uLipSpan * smoothstep(0.072, 0.090, hPos.z);
  float lLip = exp(-0.5 * pow((mPos.y + 0.0604) / 0.0040, 2.0)) * lLipSpan * smoothstep(0.072, 0.090, mPos.z);
  float lipMask = clamp((uLip + lLip) * 1.12, 0.0, 1.0);
  base = mix(base, vec3(0.62, 0.25, 0.24), lipMask * 0.80);
  specPow = mix(specPow, 52.0, lipMask);
  specStr = mix(specStr, 0.34, lipMask);
  float browY = 0.026 + 0.004 * exp(-0.5 * pow((ax - 0.029) / 0.014, 2.0));
  float bm = exp(-0.5 * pow((hPos.y - browY) / 0.0042, 2.0)) * smoothstep(0.008, 0.016, ax) * smoothstep(0.054, 0.042, ax) * smoothstep(0.058, 0.076, hPos.z);
  base = mix(base, vec3(0.24, 0.16, 0.12), bm * 0.56);
  float lidMask = exp(-0.5 * (pow((ax - 0.0288) / 0.014, 2.0) + pow((hPos.y - 0.0040) / 0.0085, 2.0))) * front;
  base = mix(base, vec3(0.62, 0.42, 0.36), lidMask * 0.24);
  float eu = (ax - 0.0288) / 0.0110;
  float eArch = sqrt(max(0.0, 1.0 - eu * eu));
  float lashY = 0.0040 + eu * 0.0009 + 0.0038 * eArch;
  float lashMask = exp(-0.5 * pow((hPos.y - lashY) / 0.0013, 2.0)) * smoothstep(1.04, 0.72, abs(eu)) * smoothstep(0.068, 0.076, hPos.z);
  base = mix(base, vec3(0.12, 0.08, 0.07), lashMask * 0.65);
  float comp = clamp(-vStrain, 0.0, 1.0);
  float fhEnv = smoothstep(0.048, 0.018, ax);
  float fhW = smoothstep(0.028, 0.040, hPos.y) * smoothstep(0.068, 0.052, hPos.y) * fhEnv * front;
  float glW = exp(-0.5 * (pow(ax / 0.012, 2.0) + pow((hPos.y - 0.022) / 0.009, 2.0))) * front;
  float foldD = abs((ax - 0.020) + (hPos.y + 0.036) * 0.45);
  float nlW = exp(-0.5 * pow(foldD / 0.0046, 2.0)) * smoothstep(-0.072, -0.050, hPos.y) * smoothstep(-0.024, -0.038, hPos.y) * front;
  float wc = pow(max(sin(hPos.y * 460.0 + ax * 18.0), 0.0), 2.0) * fhW * 0.65 + pow(max(cos(hPos.x * 620.0), 0.0), 2.0) * glW * 0.55 + nlW * 0.90;
  base *= (1.0 - clamp(wc * comp, 0.0, 1.0) * 0.13);
  vec3 col = studioLight(vPos, N, base, specPow, specStr, sss);
  if (uParams.y > 0.5) {
    float st = clamp(vStrain, 0.0, 1.0);
    col = mix(mix(col, vec3(0.15, 0.55, 1.0), st * 0.72), mix(vec3(1.0, 0.78, 0.12), vec3(1.0, 0.18, 0.12), comp), smoothstep(0.05, 0.85, comp) * 0.78);
  }
  fragColor = vec4(pow(max(col, vec3(0.0)), vec3(1.0 / 2.2)), 1.0);
}`;

const SOLID_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec2 aUV;
layout(location=3) in vec2 aME;
uniform mat4 uViewProj;
uniform mat4 uBones[12];
out vec3 vPos; out vec3 vNorm; out vec3 vLPos; out float vMat;
void main() {
  int bi = int(clamp(aME.y, 0.0, 11.0));
  mat4 m = uBones[bi];
  vec3 wp = (m * vec4(aPos, 1.0)).xyz;
  vPos = wp; vNorm = normalize((m * vec4(aNorm, 0.0)).xyz); vLPos = aPos; vMat = aME.x;
  gl_Position = uViewProj * vec4(wp, 1.0);
}`;

const SOLID_FS = `#version 300 es
precision highp float;
in vec3 vPos; in vec3 vNorm; in vec3 vLPos; in float vMat;
uniform vec3 uEyePos;
out vec4 fragColor;
${GLSL_LIGHT}
void main() {
  float m = vMat; vec3 col;
  if (m < 0.5) { float g = 0.94 + 0.06 * sin(vLPos.x * 240.0) * cos(vLPos.y * 180.0); col = studioLight(vPos, vNorm, vec3(0.86, 0.80, 0.69) * g, 22.0, 0.16, 0.18); }
  else if (m < 1.5) col = studioLight(vPos, vNorm, vec3(0.55, 0.72, 0.80), 26.0, 0.18, 0.25);
  else if (m < 2.5) col = studioLight(vPos, vNorm, vec3(0.94, 0.91, 0.84), 68.0, 0.45, 0.22);
  else if (m < 3.5) {
    vec3 d = normalize(vLPos); float r = length(d.xy); vec3 alb = vec3(0.94, 0.92, 0.90);
    if (d.z > 0.35 && r < 0.50) {
      float f = 0.80 + 0.20 * sin(atan(d.y, d.x) * 26.0 + r * 18.0);
      vec3 ir = mix(vec3(0.14, 0.38, 0.42), vec3(0.42, 0.28, 0.16), smoothstep(0.18, 0.45, r)) * f;
      alb = mix(ir, vec3(0.08, 0.10, 0.12), smoothstep(0.42, 0.50, r) * 0.75);
      if (r < 0.20) alb = vec3(0.02, 0.02, 0.03);
    }
    col = studioLight(vPos, vNorm, alb, 140.0, 0.88, 0.18);
  }
  else if (m < 5.5) col = vec3(0.08, 0.02, 0.025);
  else if (m < 6.5) col = vec3(0.05, 0.88, 0.98);
  else if (m < 7.5) col = vec3(0.10, 0.76, 1.0);
  else if (m < 8.5) col = vec3(1.0, 0.72, 0.12);
  else if (m < 9.5) col = vec3(1.0, 0.18, 0.52);
  else if (m < 10.5) col = vec3(1.0, 0.82, 0.36);
  else col = vec3(0.92, 0.95, 1.0);
  fragColor = vec4(pow(max(col, vec3(0.0)), vec3(1.0 / 2.2)), 1.0);
}`;

const MUSCLE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec2 aUV;
layout(location=3) in vec2 aAM;
uniform mat4 uViewProj;
out vec3 vPos; out vec3 vNorm; out vec2 vUV; out float vAct; out float vMeta;
void main() {
  gl_Position = uViewProj * vec4(aPos, 1.0);
  vPos = aPos; vNorm = aNorm; vUV = aUV; vAct = aAM.x; vMeta = aAM.y;
}`;

const MUSCLE_FS = `#version 300 es
precision highp float;
in vec3 vPos; in vec3 vNorm; in vec2 vUV; in float vAct; in float vMeta;
uniform vec3 uEyePos;
out vec4 fragColor;
${GLSL_LIGHT}
void main() {
  vec3 V = normalize(uEyePos - vPos);
  vec3 N = dot(vNorm, V) >= 0.0 ? vNorm : -vNorm;
  bool isLowTendon = vMeta >= 15.5;
  float fBase = vMeta - (isLowTendon ? 16.0 : 0.0);
  bool isGalea = fBase > 7.5 && fBase < 12.0;
  if (isGalea) {
    float grain = 0.90 + 0.06 * sin(vUV.x * 110.0 + sin(vUV.y * 18.0) * 1.4) + 0.04 * sin(vUV.y * 85.0);
    vec3 colG = studioLight(vPos, N, vec3(0.84, 0.74, 0.64) * grain, 24.0, 0.16, 0.22);
    fragColor = vec4(pow(max(colG, vec3(0.0)), vec3(1.0 / 2.2)), 1.0);
    return;
  }
  bool sel = fBase > 2.5;
  bool deep = (fBase - (sel ? 4.0 : 0.0)) > 0.5;
  float a = clamp(vAct, 0.0, 1.0);
  float f1 = 0.5 + 0.5 * sin(vUV.y * 108.0 + sin(vUV.x * 10.0) * 0.45);
  float f2 = 0.5 + 0.5 * sin(vUV.y * 260.0 + cos(vUV.x * 16.0) * 0.35);
  float str = 0.58 + 0.28 * f1 + 0.14 * f2;
  float edgeAO = 0.66 + 0.34 * sin(clamp(vUV.y, 0.0, 1.0) * 3.14159);
  float tdAmt = isLowTendon ? 0.14 : 0.36;
  float td = (smoothstep(0.08, 0.0, vUV.x) + smoothstep(0.92, 1.0, vUV.x)) * tdAmt;
  vec3 rC = deep ? vec3(0.30, 0.045, 0.075) : vec3(0.44, 0.052, 0.046);
  vec3 hC = deep ? vec3(0.88, 0.48, 0.08) : vec3(0.90, 0.22, 0.10);
  vec3 alb = mix(mix(rC, hC, a) * str * edgeAO, vec3(0.82, 0.72, 0.60), clamp(td, 0.0, 1.0));
  if (sel) alb = mix(alb, vec3(0.35, 0.96, 1.0), 0.52);
  vec3 col = studioLight(vPos, N, alb, 46.0, 0.28, 0.26);
  fragColor = vec4(pow(max(col, vec3(0.0)), vec3(1.0 / 2.2)), 1.0);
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

export class HeadWebGLRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.kind = 'webgl2';
    this.gl = null;
    this.boneMats = new Float32Array(12 * 16);
    this.skinEnvelope = null;
  }

  setSkinEnvelope(env) {
    this.skinEnvelope = env;
  }

  async init() {
    const gl = this.canvas.getContext('webgl2', { antialias: true, alpha: false });
    if (!gl) return false;
    this.gl = gl;
    this.pSkin = compile(gl, SKIN_VS, SKIN_FS);
    this.pSolid = compile(gl, SOLID_VS, SOLID_FS);
    this.pMuscle = compile(gl, MUSCLE_VS, MUSCLE_FS);
    this.uSkin = {
      vp: gl.getUniformLocation(this.pSkin, 'uViewProj'),
      eye: gl.getUniformLocation(this.pSkin, 'uEyePos'),
      prm: gl.getUniformLocation(this.pSkin, 'uParams'),
      cran: gl.getUniformLocation(this.pSkin, 'uCranMat'),
      mand: gl.getUniformLocation(this.pSkin, 'uMandMat'),
    };
    this.uSolid = { vp: gl.getUniformLocation(this.pSolid, 'uViewProj'), eye: gl.getUniformLocation(this.pSolid, 'uEyePos'), bones: gl.getUniformLocation(this.pSolid, 'uBones') };
    this.uMus = { vp: gl.getUniformLocation(this.pMuscle, 'uViewProj'), eye: gl.getUniformLocation(this.pMuscle, 'uEyePos') };
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0.016, 0.008, 0.012, 1.0);
    return true;
  }

  resize(w, h) {
    if (!this.gl) return;
    this.gl.viewport(0, 0, Math.max(1, Math.floor(w)), Math.max(1, Math.floor(h)));
  }

  _mkSolidVao(geo) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, geo.verts, gl.STATIC_DRAW);
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geo.indices, gl.STATIC_DRAW);
    const st = SOLID_STRIDE * 4;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, st, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, st, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, st, 24);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 2, gl.FLOAT, false, st, 32);
    gl.bindVertexArray(null);
    return { vao, vb, ib, count: geo.indices.length };
  }

  setStaticGeometry(skinIndices, staticGeo) {
    const gl = this.gl;
    this.skinVao = gl.createVertexArray();
    gl.bindVertexArray(this.skinVao);
    this.skinVb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.skinVb);
    this.skinIb = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.skinIb);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, skinIndices, gl.STATIC_DRAW);
    const st = SKIN_VERT_STRIDE * 4;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, st, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, st, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, st, 24);
    this.skinIdxCount = skinIndices.length;

    this.skel = this._mkSolidVao(staticGeo.skeleton);
    this.eyes = this._mkSolidVao(staticGeo.eyesTeeth);
    this.rails = this._mkSolidVao(staticGeo.tmjRails);
    this.mus = this._mkSolidVao({ verts: new Float32Array(0), indices: new Uint32Array(0) });
    this.ov = this._mkSolidVao({ verts: new Float32Array(0), indices: new Uint32Array(0) });
  }

  render(frame) {
    const gl = this.gl;
    if (!gl || !this.skinVao) return;
    const { viewProj, eyePos, layers, skinVerts, bones, muscles, joints, anchors, hoveredMuscle, selectedMuscle, time } = frame;

    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const bc = Math.min(12, Math.floor(bones.length / BONE_STRIDE));
    for (let b = 0; b < bc; b++) this.boneMats.set(buildBoneMatrix(bones, b), b * 16);

    gl.useProgram(this.pSolid);
    gl.uniformMatrix4fv(this.uSolid.vp, false, viewProj);
    gl.uniform3f(this.uSolid.eye, eyePos[0], eyePos[1], eyePos[2]);
    gl.uniformMatrix4fv(this.uSolid.bones, false, this.boneMats);
    gl.enable(gl.CULL_FACE);
    if (layers.skeleton) { gl.bindVertexArray(this.skel.vao); gl.drawElements(gl.TRIANGLES, this.skel.count, gl.UNSIGNED_INT, 0); }
    if (layers.eyesTeeth) { gl.bindVertexArray(this.eyes.vao); gl.drawElements(gl.TRIANGLES, this.eyes.count, gl.UNSIGNED_INT, 0); }
    gl.disable(gl.CULL_FACE);

    if (layers.superficial || layers.deep) {
      const mGeo = buildDynamicMuscles(muscles, bones, layers.superficial, layers.deep, hoveredMuscle, selectedMuscle, this.skinEnvelope);
      if (mGeo.indices.length > 0) {
        gl.useProgram(this.pMuscle);
        gl.uniformMatrix4fv(this.uMus.vp, false, viewProj);
        gl.uniform3f(this.uMus.eye, eyePos[0], eyePos[1], eyePos[2]);
        gl.bindVertexArray(this.mus.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.mus.vb); gl.bufferData(gl.ARRAY_BUFFER, mGeo.verts, gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.mus.ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mGeo.indices, gl.DYNAMIC_DRAW);
        gl.drawElements(gl.TRIANGLES, mGeo.indices.length, gl.UNSIGNED_INT, 0);
      }
    }

    if (layers.skinMode !== 2) {
      gl.useProgram(this.pSkin);
      gl.uniformMatrix4fv(this.uSkin.vp, false, viewProj);
      gl.uniform3f(this.uSkin.eye, eyePos[0], eyePos[1], eyePos[2]);
      gl.uniform4f(this.uSkin.prm, layers.skinMode, layers.heatmap ? 1 : 0, time, layers.ghostAlpha ?? 0.34);
      gl.uniformMatrix4fv(this.uSkin.cran, false, this.boneMats.subarray(48, 64));
      gl.uniformMatrix4fv(this.uSkin.mand, false, this.boneMats.subarray(64, 80));
      gl.bindVertexArray(this.skinVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.skinVb);
      gl.bufferData(gl.ARRAY_BUFFER, skinVerts, gl.DYNAMIC_DRAW);
      if (layers.skinMode === 1) {
        gl.disable(gl.CULL_FACE);
        gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      } else {
        gl.enable(gl.CULL_FACE);
      }
      gl.drawElements(gl.TRIANGLES, this.skinIdxCount, gl.UNSIGNED_INT, 0);
      if (layers.skinMode === 1) {
        gl.depthMask(true); gl.disable(gl.BLEND);
      } else {
        gl.disable(gl.CULL_FACE);
      }
    }

    if (layers.joints || layers.landmarks) {
      gl.useProgram(this.pSolid);
      gl.uniformMatrix4fv(this.uSolid.vp, false, viewProj);
      gl.uniform3f(this.uSolid.eye, eyePos[0], eyePos[1], eyePos[2]);
      gl.uniformMatrix4fv(this.uSolid.bones, false, this.boneMats);
      gl.disable(gl.DEPTH_TEST);
      if (layers.joints) { gl.bindVertexArray(this.rails.vao); gl.drawElements(gl.TRIANGLES, this.rails.count, gl.UNSIGNED_INT, 0); }
      const oGeo = buildOverlays(joints, muscles, anchors, layers.joints, layers.landmarks);
      if (oGeo.indices.length > 0) {
        gl.bindVertexArray(this.ov.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.ov.vb); gl.bufferData(gl.ARRAY_BUFFER, oGeo.verts, gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ov.ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, oGeo.indices, gl.DYNAMIC_DRAW);
        gl.drawElements(gl.TRIANGLES, oGeo.indices.length, gl.UNSIGNED_INT, 0);
      }
      gl.enable(gl.DEPTH_TEST);
    }
  }

  destroy() {
    this.gl = null;
  }
}
