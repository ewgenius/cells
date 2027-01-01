// Head 3D — Zero-import WASM client + WebGPU/WebGL2 + Orbit Camera + Anatomy Inspector

import {
  SKIN_VERT_STRIDE,
  BONE_STRIDE,
  MUSCLE_STRIDE,
  JOINT_STRIDE,
  ANCHOR_STRIDE,
  TELEMETRY_LEN,
  MUSCLE_DEFS,
  MUSCLE_GROUPS,
  PRESET_DEFS,
  AU_DEFS,
  VIEW_PRESETS,
  ANCHOR_NAMES,
  JOINT_NAMES,
} from './head_constants.js';
import { buildStaticAnatomy, buildSkinEnvelope, loadHeadScanGlb, loadHeadSkullGlb } from './head_geometry.js';
import { HeadWebGPURenderer } from './head_webgpu.js';
import { HeadWebGLRenderer } from './head_webgl.js';
import { HeadAudioEngine } from './head_audio.js';
import { createWasmEcsBridge, EcsWorldExplorer } from './ecs_explorer.js';

const DEFAULT_SEED = 0x484541442027n;
const DEG2RAD = Math.PI / 180;

function mat4Perspective(fovRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovRad * 0.5);
  const nf = 1.0 / (near - far);
  const out = new Float32Array(16);
  out[0] = f / aspect; out[5] = f; out[10] = far * nf; out[11] = -1; out[14] = far * near * nf;
  return out;
}

function mat4LookAt(eye, target, up) {
  let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
  let zl = Math.hypot(zx, zy, zz) || 1; zx /= zl; zy /= zl; zz /= zl;
  let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
  let xl = Math.hypot(xx, xy, xz) || 1; xx /= xl; xy /= xl; xz /= xl;
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
    1,
  ]);
}

function mat4Mul(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
    out[c * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

function projectPoint(vp, x, y, z, w, h) {
  const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12];
  const cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
  const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
  if (cw <= 0.001) return null;
  const ndcX = cx / cw;
  const ndcY = cy / cw;
  if (ndcX < -1.1 || ndcX > 1.1 || ndcY < -1.1 || ndcY > 1.1) return null;
  return [(ndcX * 0.5 + 0.5) * w, (0.5 - ndcY * 0.5) * h, cw];
}

class HeadWasm {
  static async load(url = '/head.wasm') {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
    const bytes = await res.arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    const ex = instance.exports;
    if (ex.__wasm_call_ctors) ex.__wasm_call_ctors();
    return new HeadWasm(ex);
  }

  constructor(ex) {
    this.ex = ex;
    this.mem = ex.memory;
    this.handle = ex.head_init(DEFAULT_SEED);
    if (!this.handle) throw new Error('head_init failed');

    const cPtr = ex.blood_alloc(28, 16) >>> 0;
    ex.head_counts(this.handle, cPtr, 7);
    const counts = Array.from(new Uint32Array(this.mem.buffer, cPtr, 7));
    ex.blood_free(cPtr, 28);

    this.nSkinVerts = counts[0];
    this.nSkinIdx = counts[1];
    this.nBones = counts[2];
    this.nMuscles = counts[3];
    this.nJoints = counts[4];
    this.nAnchors = counts[5];
    this.nTel = counts[6];

    this.skinIndices = new Uint32Array(this.nSkinIdx);
    this.skinVerts = new Float32Array(this.nSkinVerts * SKIN_VERT_STRIDE);
    this.bones = new Float32Array(this.nBones * BONE_STRIDE);
    this.muscles = new Float32Array(this.nMuscles * MUSCLE_STRIDE);
    this.joints = new Float32Array(this.nJoints * JOINT_STRIDE);
    this.anchors = new Float32Array(this.nAnchors * ANCHOR_STRIDE);
    this.telemetry = new Float32Array(this.nTel || TELEMETRY_LEN);

    const maxBytes = Math.max(this.skinVerts.byteLength, this.skinIndices.byteLength, 16384);
    this.scratchPtr = ex.blood_alloc(maxBytes, 16) >>> 0;
    this.scratchBytes = maxBytes;

    ex.head_read_skin_indices(this.handle, this.scratchPtr, this.nSkinIdx);
    this.skinIndices.set(new Uint32Array(this.mem.buffer, this.scratchPtr, this.nSkinIdx));
    // Cache procedural fallback mesh bytes for instant switching
    this.procCounts = [this.nSkinVerts, this.nSkinIdx];
    this.pullAll();
  }

  _ensureScratch(bytes) {
    if (bytes <= this.scratchBytes) return;
    if (this.scratchPtr) this.ex.blood_free(this.scratchPtr, this.scratchBytes);
    this.scratchBytes = Math.ceil(bytes * 1.25);
    this.scratchPtr = this.ex.blood_alloc(this.scratchBytes, 16) >>> 0;
  }

  loadCustomSkinMesh(positions, indices) {
    const posBytes = positions.byteLength;
    const idxBytes = indices.byteLength;
    const posPtr = this.ex.blood_alloc(posBytes, 16) >>> 0;
    const idxPtr = this.ex.blood_alloc(idxBytes, 16) >>> 0;
    new Float32Array(this.mem.buffer, posPtr, positions.length).set(positions);
    new Uint32Array(this.mem.buffer, idxPtr, indices.length).set(indices);
    const vc = this.ex.head_load_skin_mesh(this.handle, posPtr, positions.length, idxPtr, indices.length) >>> 0;
    this.ex.blood_free(posPtr, posBytes);
    this.ex.blood_free(idxPtr, idxBytes);
    if (!vc) return false;

    this._ensureScratch(28);
    this.ex.head_counts(this.handle, this.scratchPtr, 7);
    const counts = Array.from(new Uint32Array(this.mem.buffer, this.scratchPtr, 7));
    this.nSkinVerts = counts[0];
    this.nSkinIdx = counts[1];
    this.skinIndices = new Uint32Array(this.nSkinIdx);
    this.skinVerts = new Float32Array(this.nSkinVerts * SKIN_VERT_STRIDE);
    this._ensureScratch(Math.max(this.skinVerts.byteLength, this.skinIndices.byteLength));
    this.ex.head_read_skin_indices(this.handle, this.scratchPtr, this.nSkinIdx);
    this.skinIndices.set(new Uint32Array(this.mem.buffer, this.scratchPtr, this.nSkinIdx));
    this.pullAll();
    return true;
  }

  _readF32(fnName, dst) {
    this._ensureScratch(dst.byteLength);
    this.ex[fnName](this.handle, this.scratchPtr, dst.length);
    dst.set(new Float32Array(this.mem.buffer, this.scratchPtr, dst.length));
  }

  pullAll() {
    this._readF32('head_read_skin_vertices', this.skinVerts);
    this._readF32('head_read_bones', this.bones);
    this._readF32('head_read_muscles', this.muscles);
    this._readF32('head_read_joints', this.joints);
    this._readF32('head_read_anchors', this.anchors);
    this._readF32('head_read_telemetry', this.telemetry);
  }

  step(dt) {
    this.ex.head_step(this.handle, dt);
    this.pullAll();
  }
}

const $ = (id) => document.getElementById(id);

async function boot() {
  const canvas = $('head-canvas');
  const overlay = $('label-overlay');
  const ctx2d = overlay.getContext('2d');
  const badge = $('renderer-badge');

  let sim;
  let renderer = null;
  let staticGeo = null;
  let scanData = null;
  let skullData = null;
  let skinEnvelope = null;
  const audio = new HeadAudioEngine();
  try {
    sim = await HeadWasm.load('/head.wasm');
    try {
      skullData = await loadHeadSkullGlb('/head_skull.glb');
    } catch (skErr) {
      console.warn('[head/skull] falling back to procedural skull:', skErr);
      skullData = null;
    }
    staticGeo = buildStaticAnatomy(skullData);
    try {
      scanData = await loadHeadScanGlb('/head_scan.glb');
      if (scanData && scanData.positions && scanData.indices) {
        sim.loadCustomSkinMesh(scanData.positions, scanData.indices);
        skinEnvelope = buildSkinEnvelope(scanData.positions, scanData.indices);
      }
    } catch (scanErr) {
      console.warn('[head/scan] falling back to procedural mesh:', scanErr);
      scanData = null;
    }
    if (!skinEnvelope) skinEnvelope = buildSkinEnvelope(null, null);
    try {
      const gpu = new HeadWebGPURenderer(canvas);
      if (await gpu.init()) renderer = gpu;
    } catch (err) {
      console.warn('[head/webgpu] unavailable, falling back to WebGL2:', err);
    }
    if (!renderer) {
      const gl = new HeadWebGLRenderer(canvas);
      if (!(await gl.init())) throw new Error('Neither WebGPU nor WebGL2 is available.');
      renderer = gl;
    }
    renderer.setSkinEnvelope(skinEnvelope);
    renderer.setStaticGeometry(sim.skinIndices, staticGeo);
    badge.textContent = renderer.kind === 'webgpu' ? 'WebGPU' : 'WebGL2';
    badge.classList.add(renderer.kind);
  } catch (err) {
    $('boot-error').classList.add('show');
    $('boot-error-msg').textContent = String(err?.message || err);
    return;
  }

  // Interactive state (optional ?view=...&preset=... query params for direct sharing/QA)
  const params = new URLSearchParams(window.location.search);
  const qView = params.get('view');
  const initialView = qView && Object.prototype.hasOwnProperty.call(VIEW_PRESETS, qView) ? qView : 'ecorche';
  const qPresetRaw = params.get('preset');
  const qPreset = qPresetRaw !== null && /^\d+$/.test(qPresetRaw) ? Number(qPresetRaw) : NaN;
  const initialPreset = Number.isInteger(qPreset) && qPreset >= 0 && qPreset < PRESET_DEFS.length ? qPreset : 1;

  const state = {
    viewPreset: initialView,
    layers: { ...VIEW_PRESETS[initialView], ghostAlpha: 0.30 },
    preset: initialPreset, // Default: Duchenne Smile for instant expressiveness!
    autoBlink: true,
    autoBreathe: true,
    gazeFollow: true,
    soundOn: false,
    phonating: false,
    pitchHz: 128,
    meshMode: scanData ? 'scan' : 'proc',
    sideMask: 3, // 3=both, 1=L, 2=R
    paused: false,
    camYaw: 0.36,
    camPitch: 0.08,
    camDist: 0.44,
    camTarget: [0, -0.024, 0.022],
    hoveredMuscle: -1,
    selectedMuscle: -1,
    mouseX: -999,
    mouseY: -999,
    dragging: false,
    panning: false,
    lastX: 0,
    lastY: 0,
    lastVp: new Float32Array(16),
    viewW: window.innerWidth,
    viewH: window.innerHeight,
    dpr: Math.min(window.devicePixelRatio || 1, 2),
    ecsExplorer: null,
  };
  sim.ex.head_set_preset(sim.handle, state.preset);
  const qPitch = Number(params.get('pitch'));
  const qYaw = Number(params.get('yaw'));
  const qRoll = Number(params.get('roll'));
  if (params.has('pitch') || params.has('yaw') || params.has('roll')) {
    const pRad = Number.isFinite(qPitch) ? qPitch * DEG2RAD : 0;
    const yRad = Number.isFinite(qYaw) ? qYaw * DEG2RAD : 0;
    const rRad = Number.isFinite(qRoll) ? qRoll * DEG2RAD : 0;
    sim.ex.head_set_joint_target(sim.handle, 0, pRad, yRad, rRad);
  }
  for (let i = 0; i < 45; i++) sim.ex.head_step(sim.handle, 1 / 60);
  sim.pullAll();

  function resize() {
    state.viewW = Math.max(1, window.innerWidth);
    state.viewH = Math.max(1, window.innerHeight);
    state.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.round(state.viewW * state.dpr);
    const ph = Math.round(state.viewH * state.dpr);
    canvas.width = pw; canvas.height = ph;
    overlay.width = pw; overlay.height = ph;
    renderer.resize(pw, ph);
  }
  window.addEventListener('resize', resize);
  resize();

  // ── Build UI controls ──────────────────────────────────────────────────────
  const viewRow = $('view-presets');
  for (const [key, def] of Object.entries(VIEW_PRESETS)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pill-btn' + (key === state.viewPreset ? ' active' : '');
    b.textContent = def.label;
    b.addEventListener('click', () => {
      state.viewPreset = key;
      state.layers = { ...def, ghostAlpha: state.layers.ghostAlpha };
      syncLayerCheckboxes();
      for (const el of viewRow.querySelectorAll('button')) el.classList.toggle('active', el === b);
    });
    viewRow.appendChild(b);
  }

  const layerIds = [
    ['chk-sup', 'superficial'],
    ['chk-deep', 'deep'],
    ['chk-skel', 'skeleton'],
    ['chk-eyes', 'eyesTeeth'],
    ['chk-joints', 'joints'],
    ['chk-land', 'landmarks'],
    ['chk-heat', 'heatmap'],
  ];
  function syncLayerCheckboxes() {
    for (const [id, key] of layerIds) $(id).checked = Boolean(state.layers[key]);
    $('sel-skin').value = String(state.layers.skinMode);
  }
  syncLayerCheckboxes();
  for (const [id, key] of layerIds) {
    $(id).addEventListener('change', (e) => {
      state.layers[key] = e.target.checked;
    });
  }
  $('sel-skin').addEventListener('change', (e) => {
    state.layers.skinMode = Number(e.target.value);
  });
  $('rng-ghost').addEventListener('input', (e) => {
    state.layers.ghostAlpha = Number(e.target.value);
  });

  // Expression preset buttons
  const presetGrid = $('preset-grid');
  function setActivePreset(id) {
    state.preset = id;
    sim.ex.head_set_preset(sim.handle, id);
    for (const el of presetGrid.querySelectorAll('button')) {
      el.classList.toggle('active', Number(el.dataset.id) === id);
    }
    for (const s of document.querySelectorAll('.au-slider')) s.value = '0';
    for (const s of document.querySelectorAll('.au-val')) s.textContent = '0%';
  }
  for (const p of PRESET_DEFS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'expr-btn' + (p.id === state.preset ? ' active' : '');
    b.dataset.id = String(p.id);
    b.title = p.desc;
    b.textContent = p.name;
    b.addEventListener('click', () => setActivePreset(p.id));
    presetGrid.appendChild(b);
  }

  // Flags & actions
  $('chk-blink').addEventListener('change', (e) => {
    state.autoBlink = e.target.checked;
    sim.ex.head_set_flags(sim.handle, state.autoBlink ? 1 : 0, state.autoBreathe ? 1 : 0, state.gazeFollow ? 1 : 0);
  });
  $('chk-breathe').addEventListener('change', (e) => {
    state.autoBreathe = e.target.checked;
    sim.ex.head_set_flags(sim.handle, state.autoBlink ? 1 : 0, state.autoBreathe ? 1 : 0, state.gazeFollow ? 1 : 0);
  });
  $('chk-gaze').addEventListener('change', (e) => {
    state.gazeFollow = e.target.checked;
    sim.ex.head_set_flags(sim.handle, state.autoBlink ? 1 : 0, state.autoBreathe ? 1 : 0, state.gazeFollow ? 1 : 0);
  });
  $('btn-blink').addEventListener('click', () => sim.ex.head_trigger_blink(sim.handle));
  $('btn-pause').addEventListener('click', (e) => {
    state.paused = !state.paused;
    e.target.textContent = state.paused ? 'Resume' : 'Pause';
  });
  $('btn-reset').addEventListener('click', () => {
    sim.ex.head_reset(sim.handle, DEFAULT_SEED);
    sim.pullAll();
    state.camYaw = 0.36; state.camPitch = 0.08; state.camDist = 0.44;
    state.selectedMuscle = -1;
    state.phonating = false;
    sim.ex.head_set_phonation(sim.handle, 0, state.pitchHz);
    $('btn-phonate').textContent = 'Phonate';
    $('btn-phonate').classList.remove('active');
    setActivePreset(0);
  });

  // Sound, Phonate & Pitch controls
  $('btn-sound').addEventListener('click', async (e) => {
    state.soundOn = !state.soundOn;
    await audio.setEnabled(state.soundOn);
    e.target.textContent = state.soundOn ? 'Sound: On' : 'Sound';
    e.target.classList.toggle('active', state.soundOn);
  });
  $('btn-phonate').addEventListener('click', async (e) => {
    state.phonating = !state.phonating;
    if (state.phonating && !state.soundOn) {
      state.soundOn = true;
      await audio.setEnabled(true);
      $('btn-sound').textContent = 'Sound: On';
      $('btn-sound').classList.add('active');
    }
    sim.ex.head_set_phonation(sim.handle, state.phonating ? 1 : 0, state.pitchHz);
    e.target.textContent = state.phonating ? 'Phonate: On' : 'Phonate';
    e.target.classList.toggle('active', state.phonating);
  });
  $('rng-pitch').addEventListener('input', (e) => {
    state.pitchHz = Number(e.target.value);
    $('pitch-v').textContent = `${state.pitchHz} Hz`;
    sim.ex.head_set_phonation(sim.handle, state.phonating ? 1 : 0, state.pitchHz);
  });
  const selMesh = $('sel-mesh');
  if (scanData) {
    selMesh.value = 'scan';
  } else {
    selMesh.value = 'proc';
    selMesh.querySelector('option[value="scan"]').disabled = true;
  }
  selMesh.addEventListener('change', async (e) => {
    const mode = e.target.value;
    if (mode === 'scan' && scanData) {
      sim.loadCustomSkinMesh(scanData.positions, scanData.indices);
      renderer.setStaticGeometry(sim.skinIndices, staticGeo);
      state.meshMode = 'scan';
    } else if (mode === 'proc') {
      // Rebuild fresh procedural WASM instance retaining current preset
      const curPreset = state.preset;
      sim.ex.head_destroy(sim.handle);
      sim.handle = sim.ex.head_init(DEFAULT_SEED);
      sim.ex.head_set_preset(sim.handle, curPreset);
      const cPtr = sim.ex.blood_alloc(28, 16) >>> 0;
      sim.ex.head_counts(sim.handle, cPtr, 7);
      const counts = Array.from(new Uint32Array(sim.mem.buffer, cPtr, 7));
      sim.ex.blood_free(cPtr, 28);
      sim.nSkinVerts = counts[0]; sim.nSkinIdx = counts[1];
      sim.skinIndices = new Uint32Array(sim.nSkinIdx);
      sim.skinVerts = new Float32Array(sim.nSkinVerts * SKIN_VERT_STRIDE);
      sim._ensureScratch(Math.max(sim.skinVerts.byteLength, sim.skinIndices.byteLength));
      sim.ex.head_read_skin_indices(sim.handle, sim.scratchPtr, sim.nSkinIdx);
      sim.skinIndices.set(new Uint32Array(sim.mem.buffer, sim.scratchPtr, sim.nSkinIdx));
      sim.pullAll();
      renderer.setStaticGeometry(sim.skinIndices, staticGeo);
      state.meshMode = 'proc';
    }
  });

  // Side mask buttons (Both / L / R)
  for (const btn of document.querySelectorAll('.side-btn')) {
    btn.addEventListener('click', () => {
      state.sideMask = Number(btn.dataset.mask);
      for (const b of document.querySelectorAll('.side-btn')) b.classList.toggle('active', b === btn);
    });
  }

  // FACS AU sliders
  const auList = $('au-list');
  for (const au of AU_DEFS) {
    const row = document.createElement('div');
    row.className = 'slider-row';
    row.innerHTML = `<div class="sr-top"><span class="sr-name"><b>${au.code}</b> ${au.name}</span><span class="au-val" id="au-v-${au.idx}">0%</span></div><input class="au-slider" type="range" min="0" max="1" step="0.01" value="0" title="${au.muscles}">`;
    const inp = row.querySelector('input');
    const lbl = row.querySelector('.au-val');
    inp.addEventListener('input', () => {
      const val = Number(inp.value);
      lbl.textContent = `${Math.round(val * 100)}%`;
      sim.ex.head_set_au(sim.handle, au.idx, val, state.sideMask);
    });
    auList.appendChild(row);
  }

  // Joint sliders
  const jSliders = [
    ['j-hp', 0, 'x', 'deg'], ['j-hy', 0, 'y', 'deg'], ['j-hr', 0, 'z', 'deg'],
    ['j-jp', 1, 'x', 'deg'], ['j-jg', 1, 'y', 'mm'], ['j-jl', 1, 'z', 'mm'],
    ['j-gp', 2, 'x', 'deg'], ['j-gy', 2, 'y', 'deg'], ['j-gv', 2, 'z', 'deg'],
  ];
  const jVals = { 0: [0, 0, 0], 1: [0, 0, 0], 2: [0, 0, 0] };
  for (const [id, kind, axis, unit] of jSliders) {
    const el = $(id);
    const out = $(`${id}-v`);
    el.addEventListener('input', () => {
      const raw = Number(el.value);
      out.textContent = unit === 'deg' ? `${raw.toFixed(0)}deg` : `${raw.toFixed(1)}mm`;
      const v = unit === 'deg' ? raw * DEG2RAD : raw * 0.001;
      const ai = axis === 'x' ? 0 : (axis === 'y' ? 1 : 2);
      jVals[kind][ai] = v;
      sim.ex.head_set_joint_target(sim.handle, kind, jVals[kind][0], jVals[kind][1], jVals[kind][2]);
    });
  }
  $('j-clear').addEventListener('click', () => {
    sim.ex.head_clear_overrides(sim.handle);
    for (const [id, , , unit] of jSliders) {
      $(id).value = '0';
      $(`${id}-v`).textContent = unit === 'deg' ? '0deg' : '0.0mm';
    }
    jVals[0] = [0, 0, 0]; jVals[1] = [0, 0, 0]; jVals[2] = [0, 0, 0];
  });

  // All 93 muscles searchable list
  const muscleList = $('muscle-list');
  const muscleRows = [];
  for (const m of MUSCLE_DEFS) {
    const row = document.createElement('div');
    row.className = 'm-row';
    row.dataset.idx = String(m.idx);
    row.dataset.search = `${m.name} ${m.au} ${MUSCLE_GROUPS[m.group]} ${m.origin} ${m.insertion}`.toLowerCase();
    row.innerHTML = `<div class="m-top"><span class="m-name">${m.name}</span><span class="m-meta">${m.au} · <b class="m-f">0N</b></span></div><div class="m-bar-wrap"><div class="m-bar"></div></div><input type="range" class="m-ov" min="0" max="1" step="0.02" value="0" title="Manual override">`;
    row.addEventListener('click', (e) => {
      if (e.target.tagName === 'INPUT') return;
      state.selectedMuscle = state.selectedMuscle === m.idx ? -1 : m.idx;
      for (const r of muscleRows) r.row.classList.toggle('selected', Number(r.row.dataset.idx) === state.selectedMuscle);
    });
    const ov = row.querySelector('.m-ov');
    ov.addEventListener('input', () => {
      const val = Number(ov.value);
      sim.ex.head_set_muscle(sim.handle, m.idx, val <= 0.01 ? -1 : val);
    });
    muscleList.appendChild(row);
    muscleRows.push({ m, row, bar: row.querySelector('.m-bar'), fEl: row.querySelector('.m-f') });
  }
  $('muscle-search').addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    for (const r of muscleRows) {
      r.row.style.display = (!q || r.row.dataset.search.includes(q)) ? '' : 'none';
    }
  });

  // Panel tabs
  for (const tab of document.querySelectorAll('.tab-btn')) {
    tab.addEventListener('click', () => {
      for (const t of document.querySelectorAll('.tab-btn')) t.classList.toggle('active', t === tab);
      for (const p of document.querySelectorAll('.tab-pane')) p.classList.toggle('active', p.id === tab.dataset.pane);
    });
  }

  // ECS Explorer Drawer
  const ecsDrawer = $('ecs-drawer');
  $('btn-ecs').addEventListener('click', () => {
    const open = ecsDrawer.classList.toggle('open');
    if (open && !state.ecsExplorer) {
      const bridge = createWasmEcsBridge({
        getExports: () => sim.ex,
        getHandle: () => sim.handle,
        prefix: 'head_',
        onMutated: () => sim.pullAll(),
      });
      state.ecsExplorer = new EcsWorldExplorer({
        containerEl: $('ecs-mount'),
        bridge,
        accent: '#ff3547',
      });
    }
    state.ecsExplorer?.setVisible?.(open);
  });

  // ── Orbit / Pan / Zoom & Hover Picking ─────────────────────────────────────
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    state.dragging = true;
    state.panning = (e.button === 1 || e.button === 2 || e.shiftKey);
    state.lastX = e.clientX;
    state.lastY = e.clientY;
    state._moved = false;
  });
  canvas.addEventListener('pointermove', (e) => {
    state.mouseX = e.clientX;
    state.mouseY = e.clientY;
    if (state.dragging) {
      const dx = e.clientX - state.lastX;
      const dy = e.clientY - state.lastY;
      state.lastX = e.clientX; state.lastY = e.clientY;
      if (Math.hypot(dx, dy) > 2) state._moved = true;
      if (state.panning) {
        const s = state.camDist * 0.0014;
        state.camTarget[0] -= Math.cos(state.camYaw) * dx * s;
        state.camTarget[1] += dy * s;
      } else {
        state.camYaw -= dx * 0.0075;
        state.camPitch = Math.max(-1.1, Math.min(1.1, state.camPitch + dy * 0.007));
      }
    } else if (state.gazeFollow) {
      const nx = (e.clientX / state.viewW) * 2 - 1;
      const ny = (e.clientY / state.viewH) * 2 - 1;
      sim.ex.head_set_joint_target(sim.handle, 2, ny * 0.30, nx * 0.42, 0);
    }
  });
  canvas.addEventListener('pointerup', (e) => {
    state.dragging = false;
    state.panning = false;
    if (!state._moved && state.hoveredMuscle >= 0) {
      state.selectedMuscle = state.selectedMuscle === state.hoveredMuscle ? -1 : state.hoveredMuscle;
      for (const r of muscleRows) r.row.classList.toggle('selected', Number(r.row.dataset.idx) === state.selectedMuscle);
    }
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    state.camDist = Math.max(0.20, Math.min(1.10, state.camDist * (1 + Math.sign(e.deltaY) * 0.08)));
  }, { passive: false });

  function pickHoveredMuscle() {
    if (!(state.layers.superficial || state.layers.deep) || state.dragging) {
      state.hoveredMuscle = -1;
      return;
    }
    let best = -1;
    let bestD = 18;
    for (let i = 0; i < sim.nMuscles; i++) {
      const o = i * MUSCLE_STRIDE;
      const layer = sim.muscles[o + 16];
      if (layer < 0.5 && !state.layers.superficial) continue;
      if (layer >= 0.5 && !state.layers.deep) continue;
      const p = projectPoint(state.lastVp, sim.muscles[o + 3], sim.muscles[o + 4], sim.muscles[o + 5], state.viewW, state.viewH);
      if (!p) continue;
      const d = Math.hypot(p[0] - state.mouseX, p[1] - state.mouseY);
      if (d < bestD) { bestD = d; best = i; }
    }
    state.hoveredMuscle = best;
  }

  function drawOverlay() {
    const w = state.viewW, h = state.viewH;
    ctx2d.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx2d.clearRect(0, 0, w, h);

    if (state.layers.landmarks) {
      ctx2d.font = '10px "OpenMono", monospace';
      for (const idx of [0, 1, 16, 18, 19]) {
        const o = idx * ANCHOR_STRIDE;
        const p = projectPoint(state.lastVp, sim.anchors[o], sim.anchors[o + 1], sim.anchors[o + 2], w, h);
        if (!p) continue;
        const isMod = idx <= 1;
        ctx2d.fillStyle = isMod ? '#ff3c88' : '#ffd166';
        ctx2d.beginPath(); ctx2d.arc(p[0], p[1], 3, 0, Math.PI * 2); ctx2d.fill();
        ctx2d.fillStyle = 'rgba(255,240,242,0.88)';
        ctx2d.fillText(ANCHOR_NAMES[idx], p[0] + 6, p[1] + 3);
      }
    }

    if (state.layers.joints) {
      ctx2d.font = '10px "OpenMono", monospace';
      for (const idx of [0, 1, 2, 3, 4]) {
        const o = idx * JOINT_STRIDE;
        const p = projectPoint(state.lastVp, sim.joints[o], sim.joints[o + 1], sim.joints[o + 2], w, h);
        if (!p) continue;
        ctx2d.fillStyle = '#00e5ff';
        ctx2d.fillText(JOINT_NAMES[idx], p[0] + 8, p[1] - 4);
      }
    }

    const focusIdx = state.selectedMuscle >= 0 ? state.selectedMuscle : state.hoveredMuscle;
    if (focusIdx >= 0) {
      const o = focusIdx * MUSCLE_STRIDE;
      const meta = MUSCLE_DEFS[focusIdx];
      const p = projectPoint(state.lastVp, sim.muscles[o + 3], sim.muscles[o + 4], sim.muscles[o + 5], w, h);
      if (p) {
        const bx = p[0] + (p[0] > w * 0.55 ? -215 : 28);
        const by = Math.max(70, Math.min(h - 110, p[1] - 32));
        ctx2d.strokeStyle = 'rgba(77,240,255,0.85)';
        ctx2d.lineWidth = 1.2;
        ctx2d.beginPath(); ctx2d.moveTo(p[0], p[1]); ctx2d.lineTo(bx + (bx < p[0] ? 190 : 0), by + 18); ctx2d.stroke();
        ctx2d.fillStyle = '#4df0ff';
        ctx2d.beginPath(); ctx2d.arc(p[0], p[1], 3.5, 0, Math.PI * 2); ctx2d.fill();

        const box = $('inspector-card');
        box.style.display = 'block';
        box.style.left = `${Math.max(12, Math.min(w - 224, bx))}px`;
        box.style.top = `${by}px`;
        $('ic-name').textContent = meta.name;
        $('ic-tag').textContent = `${meta.layer === 0 ? 'SUP' : 'DEEP'} · ${meta.au}`;
        $('ic-oi').textContent = `${meta.origin} -> ${meta.insertion}`;
        $('ic-act').textContent = `${(sim.muscles[o + 11] * 100).toFixed(0)}%  |  ${sim.muscles[o + 12].toFixed(1)} N  |  e#${Math.round(sim.muscles[o + 19])}`;
      }
    } else {
      $('inspector-card').style.display = 'none';
    }
  }

  // ── Main Loop ──────────────────────────────────────────────────────────────
  let lastT = performance.now();
  let uiTick = 0;

  function frame(now) {
    const dt = Math.min(0.04, Math.max(0.001, (now - lastT) * 0.001));
    lastT = now;

    if (!state.paused) sim.step(dt);
    audio.update(sim.telemetry);

    const cp = Math.cos(state.camPitch);
    const eye = [
      state.camTarget[0] + Math.sin(state.camYaw) * cp * state.camDist,
      state.camTarget[1] + Math.sin(state.camPitch) * state.camDist,
      state.camTarget[2] + Math.cos(state.camYaw) * cp * state.camDist,
    ];
    const proj = mat4Perspective(38 * DEG2RAD, state.viewW / Math.max(1, state.viewH), 0.02, 4.0);
    const view = mat4LookAt(eye, state.camTarget, [0, 1, 0]);
    const vp = mat4Mul(proj, view);
    state.lastVp = vp;

    pickHoveredMuscle();
    renderer.render({
      viewProj: vp,
      eyePos: eye,
      layers: state.layers,
      skinVerts: sim.skinVerts,
      bones: sim.bones,
      muscles: sim.muscles,
      joints: sim.joints,
      anchors: sim.anchors,
      hoveredMuscle: state.hoveredMuscle,
      selectedMuscle: state.selectedMuscle,
      time: now * 0.001,
    });
    drawOverlay();

    if (++uiTick % 4 === 0) {
      const tel = sim.telemetry;
      $('hud-stats').textContent = `${Math.round(tel[3])} entities · 93 muscles · ${tel[4].toFixed(0)} N · jaw ${tel[7].toFixed(1)}deg · glide ${tel[8].toFixed(1)}mm`;
      if (tel.length >= 27) {
        $('formant-readout').textContent = `F0 ${Math.round(tel[20])} · F1 ${Math.round(tel[21])} · F2 ${Math.round(tel[22])} · F3 ${Math.round(tel[23])} Hz`;
      }
      if ($('pane-muscles').classList.contains('active')) {
        for (const r of muscleRows) {
          if (r.row.style.display === 'none') continue;
          const o = r.m.idx * MUSCLE_STRIDE;
          r.bar.style.width = `${Math.min(100, Math.round(sim.muscles[o + 11] * 100))}%`;
          r.fEl.textContent = `${sim.muscles[o + 12].toFixed(1)}N`;
        }
      }
      if (state.ecsExplorer && ecsDrawer.classList.contains('open')) {
        state.ecsExplorer.refresh?.();
      }
    }

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

boot();
