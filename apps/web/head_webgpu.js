// Head 3D — WebGPU Anatomical Renderer (SSS Skin, Dynamic Wrinkles, Striated Muscles,
// Translucent Fresnel Ghost, Bone/Cartilage/Teeth/Iris Eyes, Strain Heatmap & Vectors)

import { SKIN_VERT_STRIDE, BONE_STRIDE } from './head_constants.js';
import { SOLID_STRIDE, MUSCLE_VERT_STRIDE, buildBoneMatrix, buildDynamicMuscles, buildOverlays } from './head_geometry.js';

const WGSL_COMMON = /* wgsl */ `
struct Globals {
  viewProj : mat4x4<f32>,
  eyePos   : vec4<f32>,
  params   : vec4<f32>, // x=skinMode(0/1/2), y=heatmap, z=time, w=ghostAlpha
  bones    : array<mat4x4<f32>, 12>,
};
@group(0) @binding(0) var<uniform> u : Globals;

fn studioLight(pos: vec3<f32>, nrm: vec3<f32>, albedo: vec3<f32>, specPow: f32, specStr: f32, sssAmt: f32) -> vec3<f32> {
  let N = normalize(nrm);
  let V = normalize(u.eyePos.xyz - pos);
  let L1 = normalize(vec3<f32>(0.55, 0.72, 0.85));
  let L2 = normalize(vec3<f32>(-0.78, 0.25, -0.55));
  let L3 = normalize(vec3<f32>(0.15, -0.75, 0.45));

  let ndl1 = dot(N, L1);
  let diff1 = max(ndl1, 0.0);
  // Wrap diffuse for organic SSS look on skin & muscle
  let wrap1 = max((ndl1 + sssAmt) / (1.0 + sssAmt), 0.0);
  let sssBand = pow(clamp(1.0 - abs(ndl1), 0.0, 1.0), 2.5) * sssAmt;

  let diff2 = max(dot(N, L2), 0.0);
  let diff3 = max(dot(N, L3), 0.0);
  let rim = pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 3.0);

  let H1 = normalize(L1 + V);
  let spec = pow(max(dot(N, H1), 0.0), specPow) * specStr;

  let keyCol = vec3<f32>(1.05, 0.98, 0.92);
  let rimCol = vec3<f32>(0.48, 0.64, 0.86);
  let fillCol = vec3<f32>(0.42, 0.16, 0.18);
  let sssCol = vec3<f32>(0.85, 0.20, 0.14);

  let amb = albedo * vec3<f32>(0.14, 0.11, 0.12);
  var col = amb;
  col += albedo * keyCol * mix(diff1, wrap1, 0.7) * 0.95;
  col += sssCol * sssBand * 0.45;
  col += albedo * rimCol * diff2 * 0.45;
  col += albedo * fillCol * diff3 * 0.42;
  col += rimCol * rim * 0.28;
  col += keyCol * spec;
  return col;
}
`;

const WGSL_SKIN = WGSL_COMMON + /* wgsl */ `
struct VSOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) wPos   : vec3<f32>,
  @location(1) wNorm  : vec3<f32>,
  @location(2) strain : f32,
  @location(3) zone   : f32,
};

@vertex
fn vs_main(
  @location(0) p : vec3<f32>,
  @location(1) n : vec3<f32>,
  @location(2) sz : vec2<f32>,
) -> VSOut {
  var o : VSOut;
  o.pos = u.viewProj * vec4<f32>(p, 1.0);
  o.wPos = p;
  o.wNorm = n;
  o.strain = sz.x;
  o.zone = sz.y;
  return o;
}

fn hash21(p: vec2<f32>) -> f32 {
  let q = fract(p * vec2<f32>(123.34, 456.21));
  return fract(q.x * (q.y + 34.12));
}

@fragment
fn fs_main(i: VSOut) -> @location(0) vec4<f32> {
  let N = normalize(i.wNorm);
  let V = normalize(u.eyePos.xyz - i.wPos);
  let strain = i.strain;

  // Translucent Fresnel Ghost mode
  if (u.params.x > 0.5 && u.params.x < 1.5) {
    let fres = pow(clamp(1.0 - abs(dot(N, V)), 0.0, 1.0), 2.2);
    let ghostCol = mix(vec3<f32>(0.55, 0.34, 0.34), vec3<f32>(0.98, 0.88, 0.84), fres);
    let alpha = clamp(0.08 + fres * u.params.w, 0.05, 0.50);
    return vec4<f32>(ghostCol, alpha);
  }

  // Smooth anatomical warm skin tone evaluated in Cranium-local & Mandible-local space
  // so brows, lips, eyelids, lashes, cheeks & wrinkles stay glued under head tilt & jaw drop!
  let cT = u.bones[3][3].xyz;
  let dC = i.wPos - cT;
  let hPos = vec3<f32>(dot(dC, u.bones[3][0].xyz), dot(dC, u.bones[3][1].xyz), dot(dC, u.bones[3][2].xyz));
  let mT = u.bones[4][3].xyz;
  let dM = i.wPos - mT;
  let mPos = vec3<f32>(dot(dM, u.bones[4][0].xyz), dot(dM, u.bones[4][1].xyz) - 0.016, dot(dM, u.bones[4][2].xyz));

  let ax = abs(hPos.x);
  let front = smoothstep(0.015, 0.072, hPos.z);
  var base = vec3<f32>(0.76, 0.56, 0.46);
  let grain = (hash21(hPos.xy * 520.0 + hPos.z * 210.0) - 0.5) * 0.022;
  base += vec3<f32>(grain, grain * 0.72, grain * 0.58);

  var specPow = 28.0;
  var specStr = 0.14;
  var sss = 0.44;

  // Soft natural cheek, nose tip & ear warmth
  let cheekW = exp(-0.5 * (pow((ax - 0.036) / 0.022, 2.0) + pow((hPos.y + 0.024) / 0.020, 2.0))) * front;
  let noseW = exp(-0.5 * (pow(ax / 0.014, 2.0) + pow((hPos.y + 0.028) / 0.016, 2.0))) * front;
  base = mix(base, vec3<f32>(0.78, 0.44, 0.38), cheekW * 0.24 + noseW * 0.18);

  // Smooth per-fragment Cupid's-bow vermilion lip mask synced to aligned scan lips (seam at y=-0.0554)
  let uLipSpan = smoothstep(0.026, 0.014, ax);
  let lLipSpan = smoothstep(0.026, 0.014, abs(mPos.x));
  let cupids = 0.0018 * exp(-0.5 * pow((ax - 0.0052) / 0.0038, 2.0)) - 0.0010 * exp(-0.5 * pow(ax / 0.0030, 2.0));
  let uLip = exp(-0.5 * pow((hPos.y + 0.0512 - cupids) / 0.0035, 2.0)) * uLipSpan * smoothstep(0.072, 0.090, hPos.z);
  let lLip = exp(-0.5 * pow((mPos.y + 0.0604) / 0.0040, 2.0)) * lLipSpan * smoothstep(0.072, 0.090, mPos.z);
  let lipMask = clamp((uLip + lLip) * 1.12, 0.0, 1.0);
  base = mix(base, vec3<f32>(0.62, 0.25, 0.24), lipMask * 0.80);
  specPow = mix(specPow, 52.0, lipMask);
  specStr = mix(specStr, 0.34, lipMask);

  // Soft brow shadow along superciliary arch (no hard cutoffs)
  let browY = 0.026 + 0.004 * exp(-0.5 * pow((ax - 0.029) / 0.014, 2.0));
  let browMask = exp(-0.5 * pow((hPos.y - browY) / 0.0042, 2.0))
               * smoothstep(0.008, 0.016, ax)
               * smoothstep(0.054, 0.042, ax)
               * smoothstep(0.058, 0.076, hPos.z);
  base = mix(base, vec3<f32>(0.24, 0.16, 0.12), browMask * 0.56);

  // Soft eyelid shadow crease + subtle upper lash-line darkening
  let lidMask = exp(-0.5 * (pow((ax - 0.0288) / 0.014, 2.0) + pow((hPos.y - 0.0040) / 0.0085, 2.0))) * front;
  base = mix(base, vec3<f32>(0.62, 0.42, 0.36), lidMask * 0.24);
  let eu = (ax - 0.0288) / 0.0110;
  let eArch = sqrt(max(0.0, 1.0 - eu * eu));
  let lashY = 0.0040 + eu * 0.0009 + 0.0038 * eArch;
  let lashMask = exp(-0.5 * pow((hPos.y - lashY) / 0.0013, 2.0)) * smoothstep(1.04, 0.72, abs(eu)) * smoothstep(0.068, 0.076, hPos.z);
  base = mix(base, vec3<f32>(0.12, 0.08, 0.07), lashMask * 0.65);

  // Soft, organic dynamic wrinkle crease shading driven by Blood ECS regional strain
  let comp = clamp(-strain, 0.0, 1.0);
  let fhEnv = smoothstep(0.048, 0.018, ax);
  let fhW = smoothstep(0.028, 0.040, hPos.y) * smoothstep(0.068, 0.052, hPos.y) * fhEnv * front;
  let glW = exp(-0.5 * (pow(ax / 0.012, 2.0) + pow((hPos.y - 0.022) / 0.009, 2.0))) * front;
  let foldD = abs((ax - 0.020) + (hPos.y + 0.036) * 0.45);
  let nlW = exp(-0.5 * pow(foldD / 0.0046, 2.0)) * smoothstep(-0.072, -0.050, hPos.y) * smoothstep(-0.024, -0.038, hPos.y) * front;
  var wCrease = pow(max(sin(hPos.y * 460.0 + ax * 18.0), 0.0), 2.0) * fhW * 0.65
              + pow(max(cos(hPos.x * 620.0), 0.0), 2.0) * glW * 0.55
              + nlW * 0.90;
  base *= (1.0 - clamp(wCrease * comp, 0.0, 1.0) * 0.13);

  var col = studioLight(i.wPos, N, base, specPow, specStr, sss);

  // Optional FACS Strain Heatmap overlay
  if (u.params.y > 0.5) {
    let stretch = clamp(strain, 0.0, 1.0);
    col = mix(
      mix(col, vec3<f32>(0.15, 0.55, 1.0), stretch * 0.72),
      mix(vec3<f32>(1.0, 0.78, 0.12), vec3<f32>(1.0, 0.18, 0.12), comp),
      smoothstep(0.05, 0.85, comp) * 0.78,
    );
  }

  return vec4<f32>(pow(max(col, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2)), 1.0);
}
`;

const WGSL_SOLID = WGSL_COMMON + /* wgsl */ `
struct VSOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) wPos  : vec3<f32>,
  @location(1) wNorm : vec3<f32>,
  @location(2) lPos  : vec3<f32>,
  @location(3) matId : f32,
};

@vertex
fn vs_main(
  @location(0) p : vec3<f32>,
  @location(1) n : vec3<f32>,
  @location(2) uv : vec2<f32>,
  @location(3) me : vec2<f32>,
) -> VSOut {
  let bi = u32(clamp(me.y, 0.0, 11.0));
  let m = u.bones[bi];
  let wp = (m * vec4<f32>(p, 1.0)).xyz;
  let wn = normalize((m * vec4<f32>(n, 0.0)).xyz);
  var o : VSOut;
  o.pos = u.viewProj * vec4<f32>(wp, 1.0);
  o.wPos = wp;
  o.wNorm = wn;
  o.lPos = p;
  o.matId = me.x;
  return o;
}

@fragment
fn fs_main(i: VSOut) -> @location(0) vec4<f32> {
  let mid = i.matId;
  var col = vec3<f32>(0.0);

  if (mid < 0.5) { // Bone (ivory cranium/mandible/vertebrae)
    let grain = 0.94 + 0.06 * sin(i.lPos.x * 240.0) * cos(i.lPos.y * 180.0);
    col = studioLight(i.wPos, i.wNorm, vec3<f32>(0.86, 0.80, 0.69) * grain, 22.0, 0.16, 0.18);
  } else if (mid < 1.5) { // Cartilage
    col = studioLight(i.wPos, i.wNorm, vec3<f32>(0.55, 0.72, 0.80), 26.0, 0.18, 0.25);
  } else if (mid < 2.5) { // Tooth enamel
    col = studioLight(i.wPos, i.wNorm, vec3<f32>(0.94, 0.91, 0.84), 68.0, 0.45, 0.22);
  } else if (mid < 3.5) { // Eyeball (sclera + radial iris + pupil)
    let dir = normalize(i.lPos);
    let r = length(dir.xy);
    var eyeAlb = vec3<f32>(0.94, 0.92, 0.90);
    if (dir.z > 0.35 && r < 0.50) {
      let ang = atan2(dir.y, dir.x);
      let fiber = 0.80 + 0.20 * sin(ang * 26.0 + r * 18.0);
      let iris = mix(vec3<f32>(0.14, 0.38, 0.42), vec3<f32>(0.42, 0.28, 0.16), smoothstep(0.18, 0.45, r)) * fiber;
      // Limbal dark ring
      let limbus = smoothstep(0.42, 0.50, r);
      eyeAlb = mix(iris, vec3<f32>(0.08, 0.10, 0.12), limbus * 0.75);
      // Pupil
      if (r < 0.20) {
        eyeAlb = vec3<f32>(0.02, 0.02, 0.03);
      }
    }
    col = studioLight(i.wPos, i.wNorm, eyeAlb, 140.0, 0.88, 0.18);
  } else if (mid < 5.5) { // Dark oral / orbital cavity
    col = vec3<f32>(0.08, 0.02, 0.025);
  } else if (mid < 6.5) { // Joint pivot cyan
    col = vec3<f32>(0.05, 0.88, 0.98);
  } else if (mid < 7.5) { // TMJ eminence rail
    col = vec3<f32>(0.10, 0.76, 1.0);
  } else if (mid < 8.5) { // Force vector arrow amber-red
    col = vec3<f32>(1.0, 0.72, 0.12);
  } else if (mid < 9.5) { // Modiolus magenta
    col = vec3<f32>(1.0, 0.18, 0.52);
  } else if (mid < 10.5) { // Retaining ligament gold
    col = vec3<f32>(1.0, 0.82, 0.36);
  } else { // Landmark marker ivory
    col = vec3<f32>(0.92, 0.95, 1.0);
  }

  return vec4<f32>(pow(max(col, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2)), 1.0);
}
`;

const WGSL_MUSCLE = WGSL_COMMON + /* wgsl */ `
struct VSOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) wPos  : vec3<f32>,
  @location(1) wNorm : vec3<f32>,
  @location(2) uv    : vec2<f32>,
  @location(3) act   : f32,
  @location(4) flags : f32,
};

@vertex
fn vs_main(
  @location(0) p : vec3<f32>,
  @location(1) n : vec3<f32>,
  @location(2) uv : vec2<f32>,
  @location(3) am : vec2<f32>,
) -> VSOut {
  var o : VSOut;
  o.pos = u.viewProj * vec4<f32>(p, 1.0);
  o.wPos = p;
  o.wNorm = n;
  o.uv = uv;
  o.act = am.x;
  o.flags = am.y;
  return o;
}

@fragment
fn fs_main(i: VSOut) -> @location(0) vec4<f32> {
  let V = normalize(u.eyePos.xyz - i.wPos);
  let N = select(-i.wNorm, i.wNorm, dot(i.wNorm, V) >= 0.0);
  let isLowTendon = i.flags >= 15.5;
  let fBase = i.flags - select(0.0, 16.0, isLowTendon);
  let isGalea = fBase > 7.5 && fBase < 12.0;

  // Galea Aponeurotica (ivory fibrous cranial cap, bit 8)
  if (isGalea) {
    let grain = 0.90 + 0.06 * sin(i.uv.x * 110.0 + sin(i.uv.y * 18.0) * 1.4) + 0.04 * sin(i.uv.y * 85.0);
    let albG = vec3<f32>(0.84, 0.74, 0.64) * grain;
    let colG = studioLight(i.wPos, N, albG, 24.0, 0.16, 0.22);
    return vec4<f32>(pow(max(colG, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2)), 1.0);
  }

  let isSel = fBase > 2.5;
  let isDeep = (fBase - select(0.0, 4.0, isSel)) > 0.5;
  let a = clamp(i.act, 0.0, 1.0);

  // Fine multi-frequency longitudinal myofibril striations matching studio anatomical écorché
  let f1 = 0.5 + 0.5 * sin(i.uv.y * 108.0 + sin(i.uv.x * 10.0) * 0.45);
  let f2 = 0.5 + 0.5 * sin(i.uv.y * 260.0 + cos(i.uv.x * 16.0) * 0.35);
  let striation = 0.58 + 0.28 * f1 + 0.14 * f2;

  // Subtle tapered edge darkening (endomysium groove between adjacent sheets)
  let edgeAO = 0.66 + 0.34 * sin(clamp(i.uv.y, 0.0, 1.0) * 3.14159);
  // Subtle natural pale tendon transition only near true origins/insertions
  let tendonAmt = select(0.36, 0.14, isLowTendon);
  let tendon = (smoothstep(0.08, 0.0, i.uv.x) + smoothstep(0.92, 1.0, i.uv.x)) * tendonAmt;

  let restCol = select(vec3<f32>(0.44, 0.052, 0.046), vec3<f32>(0.30, 0.045, 0.075), isDeep);
  let hotCol  = select(vec3<f32>(0.90, 0.22, 0.10), vec3<f32>(0.88, 0.48, 0.08), isDeep);
  var alb = mix(restCol, hotCol, a) * striation * edgeAO;
  alb = mix(alb, vec3<f32>(0.82, 0.72, 0.60), clamp(tendon, 0.0, 1.0));
  if (isSel) {
    alb = mix(alb, vec3<f32>(0.35, 0.96, 1.0), 0.52);
  }
  let col = studioLight(i.wPos, N, alb, 46.0, 0.28, 0.26);
  return vec4<f32>(pow(max(col, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2)), 1.0);
}
`;

export class HeadWebGPURenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.kind = 'webgpu';
    this.device = null;
    this.ctx = null;
    this.format = 'bgra8unorm';
    this.depthTex = null;
    this.width = 1;
    this.height = 1;
    this.globalsData = new Float32Array(16 + 4 + 4 + 12 * 16);
    this.skinIdxBuf = null;
    this.skinVertBuf = null;
    this.skinIdxCount = 0;
    this.skelVertBuf = null;
    this.skelIdxBuf = null;
    this.skelIdxCount = 0;
    this.eyesVertBuf = null;
    this.eyesIdxBuf = null;
    this.eyesIdxCount = 0;
    this.railVertBuf = null;
    this.railIdxBuf = null;
    this.railIdxCount = 0;
    this.muscleVertBuf = null;
    this.muscleIdxBuf = null;
    this.muscleVertCap = 0;
    this.muscleIdxCap = 0;
    this.ovVertBuf = null;
    this.ovIdxBuf = null;
    this.ovVertCap = 0;
    this.ovIdxCap = 0;
    this.skinEnvelope = null;
  }

  setSkinEnvelope(env) {
    this.skinEnvelope = env;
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
    this.globalsBuf = dev.createBuffer({
      size: this.globalsData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.bgl = dev.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
    });
    this.bg = dev.createBindGroup({
      layout: this.bgl,
      entries: [{ binding: 0, resource: { buffer: this.globalsBuf } }],
    });
    const pl = dev.createPipelineLayout({ bindGroupLayouts: [this.bgl] });

    const skinMod = dev.createShaderModule({ label: 'head-skin', code: WGSL_SKIN });
    const solidMod = dev.createShaderModule({ label: 'head-solid', code: WGSL_SOLID });
    const musMod = dev.createShaderModule({ label: 'head-muscle', code: WGSL_MUSCLE });
    for (const [label, mod] of [['skin', skinMod], ['solid', solidMod], ['muscle', musMod]]) {
      if (typeof mod.getCompilationInfo === 'function') {
        const info = await mod.getCompilationInfo();
        const errs = info.messages.filter((m) => m.type === 'error');
        if (errs.length > 0) {
          console.warn(`[head/webgpu] WGSL error (${label}):`, errs.map((m) => `L${m.lineNum}:${m.linePos} ${m.message}`).join('\n'));
          return false;
        }
      }
    }

    const skinLayout = [{
      arrayStride: SKIN_VERT_STRIDE * 4,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x2' },
      ],
    }];
    const solidLayout = [{
      arrayStride: SOLID_STRIDE * 4,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x2' },
        { shaderLocation: 3, offset: 32, format: 'float32x2' },
      ],
    }];

    this.pipeSolid = dev.createRenderPipeline({
      layout: pl,
      vertex: { module: solidMod, entryPoint: 'vs_main', buffers: solidLayout },
      fragment: { module: solidMod, entryPoint: 'fs_main', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    });
    this.pipeMuscle = dev.createRenderPipeline({
      layout: pl,
      vertex: { module: musMod, entryPoint: 'vs_main', buffers: solidLayout },
      fragment: { module: musMod, entryPoint: 'fs_main', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    });
    this.pipeSkinOpaque = dev.createRenderPipeline({
      layout: pl,
      vertex: { module: skinMod, entryPoint: 'vs_main', buffers: skinLayout },
      fragment: { module: skinMod, entryPoint: 'fs_main', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    });
    this.pipeSkinGhost = dev.createRenderPipeline({
      layout: pl,
      vertex: { module: skinMod, entryPoint: 'vs_main', buffers: skinLayout },
      fragment: {
        module: skinMod,
        entryPoint: 'fs_main',
        targets: [{
          format: this.format,
          blend: {
            color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' },
    });
    this.pipeOverlay = dev.createRenderPipeline({
      layout: pl,
      vertex: { module: solidMod, entryPoint: 'vs_main', buffers: solidLayout },
      fragment: { module: solidMod, entryPoint: 'fs_main', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'always' },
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
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
  }

  setStaticGeometry(skinIndices, staticGeo) {
    const dev = this.device;
    this.skinIdxCount = skinIndices.length;
    this.skinIdxBuf = dev.createBuffer({ size: Math.max(4, skinIndices.byteLength), usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    dev.queue.writeBuffer(this.skinIdxBuf, 0, skinIndices);

    const makePair = (geo) => {
      const vb = dev.createBuffer({ size: Math.max(16, geo.verts.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      const ib = dev.createBuffer({ size: Math.max(4, geo.indices.byteLength), usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      dev.queue.writeBuffer(vb, 0, geo.verts);
      dev.queue.writeBuffer(ib, 0, geo.indices);
      return { vb, ib, count: geo.indices.length };
    };
    const sk = makePair(staticGeo.skeleton);
    this.skelVertBuf = sk.vb; this.skelIdxBuf = sk.ib; this.skelIdxCount = sk.count;
    const ey = makePair(staticGeo.eyesTeeth);
    this.eyesVertBuf = ey.vb; this.eyesIdxBuf = ey.ib; this.eyesIdxCount = ey.count;
    const rl = makePair(staticGeo.tmjRails);
    this.railVertBuf = rl.vb; this.railIdxBuf = rl.ib; this.railIdxCount = rl.count;
  }

  _uploadDynamic(kind, verts, indices) {
    const dev = this.device;
    if (kind === 'skin') {
      if (!this.skinVertBuf || this.skinVertBuf.size < verts.byteLength) {
        if (this.skinVertBuf) this.skinVertBuf.destroy();
        this.skinVertBuf = dev.createBuffer({ size: verts.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      }
      dev.queue.writeBuffer(this.skinVertBuf, 0, verts);
    } else if (kind === 'muscle') {
      if (verts.byteLength === 0 || indices.byteLength === 0) return 0;
      if (this.muscleVertCap < verts.byteLength) {
        if (this.muscleVertBuf) this.muscleVertBuf.destroy();
        this.muscleVertCap = Math.max(verts.byteLength * 2, 65536);
        this.muscleVertBuf = dev.createBuffer({ size: this.muscleVertCap, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      }
      if (this.muscleIdxCap < indices.byteLength) {
        if (this.muscleIdxBuf) this.muscleIdxBuf.destroy();
        this.muscleIdxCap = Math.max(indices.byteLength * 2, 65536);
        this.muscleIdxBuf = dev.createBuffer({ size: this.muscleIdxCap, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      }
      dev.queue.writeBuffer(this.muscleVertBuf, 0, verts);
      dev.queue.writeBuffer(this.muscleIdxBuf, 0, indices);
      return indices.length;
    } else {
      if (verts.byteLength === 0 || indices.byteLength === 0) return 0;
      if (this.ovVertCap < verts.byteLength) {
        if (this.ovVertBuf) this.ovVertBuf.destroy();
        this.ovVertCap = Math.max(verts.byteLength * 2, 32768);
        this.ovVertBuf = dev.createBuffer({ size: this.ovVertCap, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      }
      if (this.ovIdxCap < indices.byteLength) {
        if (this.ovIdxBuf) this.ovIdxBuf.destroy();
        this.ovIdxCap = Math.max(indices.byteLength * 2, 32768);
        this.ovIdxBuf = dev.createBuffer({ size: this.ovIdxCap, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      }
      dev.queue.writeBuffer(this.ovVertBuf, 0, verts);
      dev.queue.writeBuffer(this.ovIdxBuf, 0, indices);
      return indices.length;
    }
    return 0;
  }

  render(frame) {
    if (!this.device || !this.ctx || !this.skinIdxBuf) return;
    const { viewProj, eyePos, layers, skinVerts, bones, muscles, joints, anchors, hoveredMuscle, selectedMuscle, time } = frame;

    const g = this.globalsData;
    g.set(viewProj, 0);
    g[16] = eyePos[0]; g[17] = eyePos[1]; g[18] = eyePos[2]; g[19] = 1;
    g[20] = layers.skinMode; g[21] = layers.heatmap ? 1 : 0; g[22] = time; g[23] = layers.ghostAlpha ?? 0.34;
    const boneCount = Math.min(12, Math.floor(bones.length / BONE_STRIDE));
    for (let b = 0; b < boneCount; b++) {
      g.set(buildBoneMatrix(bones, b), 24 + b * 16);
    }
    this.device.queue.writeBuffer(this.globalsBuf, 0, g);

    this._uploadDynamic('skin', skinVerts, null);
    let mCount = 0;
    if (layers.superficial || layers.deep) {
      const mGeo = buildDynamicMuscles(muscles, bones, layers.superficial, layers.deep, hoveredMuscle, selectedMuscle, this.skinEnvelope);
      mCount = this._uploadDynamic('muscle', mGeo.verts, mGeo.indices);
    }
    let ovCount = 0;
    if (layers.joints || layers.landmarks) {
      const oGeo = buildOverlays(joints, muscles, anchors, layers.joints, layers.landmarks);
      ovCount = this._uploadDynamic('overlay', oGeo.verts, oGeo.indices);
    }

    const enc = this.device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view: this.ctx.getCurrentTexture().createView(),
        clearValue: { r: 0.016, g: 0.008, b: 0.012, a: 1.0 },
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
    pass.setBindGroup(0, this.bg);

    if (layers.skeleton) {
      pass.setPipeline(this.pipeSolid);
      pass.setVertexBuffer(0, this.skelVertBuf);
      pass.setIndexBuffer(this.skelIdxBuf, 'uint32');
      pass.drawIndexed(this.skelIdxCount);
    }
    if (layers.eyesTeeth) {
      pass.setPipeline(this.pipeSolid);
      pass.setVertexBuffer(0, this.eyesVertBuf);
      pass.setIndexBuffer(this.eyesIdxBuf, 'uint32');
      pass.drawIndexed(this.eyesIdxCount);
    }
    if (mCount > 0) {
      pass.setPipeline(this.pipeMuscle);
      pass.setVertexBuffer(0, this.muscleVertBuf);
      pass.setIndexBuffer(this.muscleIdxBuf, 'uint32');
      pass.drawIndexed(mCount);
    }
    if (layers.skinMode === 0) {
      pass.setPipeline(this.pipeSkinOpaque);
      pass.setVertexBuffer(0, this.skinVertBuf);
      pass.setIndexBuffer(this.skinIdxBuf, 'uint32');
      pass.drawIndexed(this.skinIdxCount);
    } else if (layers.skinMode === 1) {
      pass.setPipeline(this.pipeSkinGhost);
      pass.setVertexBuffer(0, this.skinVertBuf);
      pass.setIndexBuffer(this.skinIdxBuf, 'uint32');
      pass.drawIndexed(this.skinIdxCount);
    }
    if (layers.joints) {
      pass.setPipeline(this.pipeOverlay);
      pass.setVertexBuffer(0, this.railVertBuf);
      pass.setIndexBuffer(this.railIdxBuf, 'uint32');
      pass.drawIndexed(this.railIdxCount);
    }
    if (ovCount > 0) {
      pass.setPipeline(this.pipeOverlay);
      pass.setVertexBuffer(0, this.ovVertBuf);
      pass.setIndexBuffer(this.ovIdxBuf, 'uint32');
      pass.drawIndexed(ovCount);
    }

    pass.end();
    this.device.queue.submit([enc.finish()]);
  }

  destroy() {
    if (this.depthTex) this.depthTex.destroy();
    if (this.device) this.device.destroy();
  }
}
