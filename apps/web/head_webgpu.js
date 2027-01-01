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
  let z = i.zone;
  let strain = i.strain;

  // Translucent Fresnel Ghost mode
  if (u.params.x > 0.5 && u.params.x < 1.5) {
    let fres = pow(clamp(1.0 - abs(dot(N, V)), 0.0, 1.0), 2.2);
    let ghostCol = mix(vec3<f32>(0.55, 0.34, 0.34), vec3<f32>(0.98, 0.88, 0.84), fres);
    let alpha = clamp(0.08 + fres * u.params.w, 0.05, 0.52);
    return vec4<f32>(ghostCol, alpha);
  }

  // Natural warm anatomical skin tone + zone pigmentation
  var base = vec3<f32>(0.78, 0.59, 0.50);
  let grain = (hash21(i.wPos.xy * 420.0) - 0.5) * 0.025;
  base += vec3<f32>(grain, grain * 0.7, grain * 0.6);

  var specPow = 28.0;
  var specStr = 0.14;
  var sss = 0.42;

  if (abs(z - 9.0) < 0.4) { // Vermilion lips
    base = vec3<f32>(0.68, 0.25, 0.26);
    specPow = 54.0;
    specStr = 0.36;
    sss = 0.55;
  } else if (abs(z - 0.0) < 0.4) { // Scalp subtle dark tone
    base = mix(vec3<f32>(0.38, 0.27, 0.24), base, smoothstep(0.09, 0.04, i.wPos.y) * smoothstep(-0.02, 0.04, i.wPos.z));
    specPow = 18.0;
    specStr = 0.08;
  } else if (abs(z - 6.0) < 0.4 || abs(z - 7.0) < 0.4) { // Cheek blush warmth
    base = mix(base, vec3<f32>(0.80, 0.50, 0.44), 0.28);
  } else if (abs(z - 4.0) < 0.4) { // Eyelids slightly warmer/thinner
    base = mix(base, vec3<f32>(0.70, 0.46, 0.40), 0.32);
    sss = 0.52;
  }

  // Subtle eyebrow tint along brow ridge
  let ax = abs(i.wPos.x);
  let browY = 0.024 + 0.004 * exp(-0.5 * pow((ax - 0.032) / 0.015, 2.0));
  let browMask = exp(-0.5 * pow((i.wPos.y - browY) / 0.0040, 2.0))
               * smoothstep(0.010, 0.016, ax)
               * smoothstep(0.056, 0.045, ax)
               * smoothstep(0.055, 0.072, i.wPos.z);
  base = mix(base, vec3<f32>(0.22, 0.14, 0.11), browMask * 0.72);

  // Dynamic wrinkle crease shading driven by Blood ECS regional strain
  let comp = clamp(-strain, 0.0, 1.0);
  var wCrease = 0.0;
  if (abs(z - 1.0) < 0.4) { // Forehead horizontal
    wCrease = pow(max(sin(i.wPos.y * 580.0), 0.0), 4.0) * comp;
  } else if (abs(z - 2.0) < 0.4) { // Glabella vertical "11"s
    wCrease = pow(max(cos(i.wPos.x * 760.0), 0.0), 4.0) * comp;
  } else if (abs(z - 3.0) < 0.4) { // Periorbital crow's feet radial
    let ang = atan2(i.wPos.y - 0.004, max(0.002, ax - 0.032));
    wCrease = pow(max(sin(ang * 14.0), 0.0), 4.0) * comp;
  } else if (abs(z - 5.0) < 0.4) { // Nasal bunny lines
    wCrease = pow(max(sin((i.wPos.y + ax * 0.5) * 650.0), 0.0), 4.0) * comp;
  } else if (abs(z - 7.0) < 0.4) { // Nasolabial fold groove
    let foldD = abs((ax - 0.020) + (i.wPos.y + 0.036) * 0.45);
    wCrease = exp(-0.5 * pow(foldD / 0.004, 2.0)) * comp * 1.15;
  } else if (abs(z - 11.0) < 0.4) { // Chin peau d'orange
    wCrease = (0.5 + 0.5 * sin(i.wPos.x * 1100.0) * sin(i.wPos.y * 1100.0)) * comp * 0.55;
  } else {
    wCrease = pow(max(sin((i.wPos.x + i.wPos.y) * 520.0), 0.0), 4.0) * comp * 0.4;
  }
  base *= (1.0 - wCrease * 0.34);

  var col = studioLight(i.wPos, N, base, specPow, specStr, sss);

  // Optional FACS Strain Heatmap overlay
  if (u.params.y > 0.5) {
    let stretch = clamp(strain, 0.0, 1.0);
    let heatCol = mix(
      mix(col, vec3<f32>(0.15, 0.55, 1.0), stretch * 0.72),
      mix(vec3<f32>(1.0, 0.78, 0.12), vec3<f32>(1.0, 0.18, 0.12), comp),
      smoothstep(0.05, 0.85, comp) * 0.78,
    );
    col = heatCol;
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
  let isSel = i.flags > 2.5;
  let isDeep = (i.flags - select(0.0, 4.0, isSel)) > 0.5;
  let a = clamp(i.act, 0.0, 1.0);

  // Longitudinal myofibril striations + pearlescent tendon ends
  let striation = 0.80 + 0.20 * sin(i.uv.y * 62.83 + sin(i.uv.x * 12.0) * 0.4);
  let tendon = smoothstep(0.14, 0.01, i.uv.x) + smoothstep(0.86, 0.99, i.uv.x);
  let restCol = select(vec3<f32>(0.58, 0.14, 0.15), vec3<f32>(0.40, 0.11, 0.18), isDeep);
  let hotCol  = select(vec3<f32>(1.00, 0.36, 0.18), vec3<f32>(1.00, 0.72, 0.08), isDeep);
  var alb = mix(restCol, hotCol, a) * striation;
  alb = mix(alb, vec3<f32>(0.88, 0.82, 0.74), clamp(tendon, 0.0, 1.0) * 0.78);
  if (isSel) {
    alb = mix(alb, vec3<f32>(0.35, 0.96, 1.0), 0.55);
  }
  let col = studioLight(i.wPos, i.wNorm, alb, 36.0, 0.26, 0.35);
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
      primitive: { topology: 'triangle-list', cullMode: 'none' },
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
      const mGeo = buildDynamicMuscles(muscles, layers.superficial, layers.deep, hoveredMuscle, selectedMuscle);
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
