// Bloodstream Game — Standalone WebGPU + zero-import Blood WASM Client (ABI v3)
import { createGameWebGpuRenderer } from '/game_webgpu.js';
import { BioAudioEngine } from '/audio.js';

const WORLD_W = 1440;
const WORLD_H = 1120;
const FIXED_DT = 1 / 60;
const GAME_SEED = 0xB100_D643_1520n;

const STRIDE_LOBE = 20;
const STRIDE_VESSEL = 12;
const STRIDE_ORGAN = 12;
const STRIDE_CELL = 8;
const STRIDE_LINK = 6;
const STRIDE_HAZARD = 10;
const STRIDE_GRID_ITEM = 8;
const TEL_LEN = 48;

const TOOL_SCALPEL = 1;
const TOOL_BREATH = 3;
const TOOL_SURGE = 4;
const TOOL_DEFIB = 7;
const TOOL_CAUTERIZE = 8;

const TOOL_RES_OK = 1;
const TOOL_RES_BLOCKED = 2;

const GAME_PLAYING = 0;
const GAME_VICTORY = 1;
const LEVEL_ENDLESS = 0;
const LEVEL_MENU = 99;

const LOBE_COSTS = [45, 45, 60, 60];
const ART_NAMES = ['', '+55 Meat', 'Super Air', 'Fast Charge', 'Ice Pack', 'Free Cube', 'Germ Purge'];

// 4x4 geometry matching games/bloodstream/sim.blood populate_level for mini-map medallions
const STAGE_MAPS = [
  { id: 1, name: 'Level 1', a: [0, 1], b: [2, 1], r: [[1, 1], [1, 0]] },
  { id: 2, name: 'Level 2', a: [0, 2], b: [3, 1], r: [[1, 2], [2, 1], [1, 0]] },
  { id: 3, name: 'Level 3', a: [0, 1], b: [3, 2], r: [[1, 1], [2, 2], [1, 2]] },
  { id: 4, name: 'Level 4', a: [0, 0], b: [3, 3], r: [[1, 1], [2, 1], [2, 2]] },
  { id: 5, name: 'Level 5', a: [0, 3], b: [3, 0], r: [[1, 2], [1, 1], [2, 1], [2, 2]] },
];

const LS_KEY = 'cells_bloodstream_best_v1';

function loadBest() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveBest(map) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

function nextUnbeatenStage(best) {
  for (let id = 1; id <= 5; id++) {
    if (!best[String(id)]) return id;
  }
  return 1;
}

function buildMiniMapSvg(spec) {
  const step = 10;
  const off = 8;
  let cells = '';
  for (let gy = 0; gy < 4; gy++) {
    for (let gx = 0; gx < 4; gx++) {
      cells += `<rect x="${off + gx * step - 3}" y="${off + gy * step - 3}" width="6" height="6" rx="1.8" fill="rgba(255,190,175,0.16)"/>`;
    }
  }
  const ax = off + spec.a[0] * step;
  const ay = off + spec.a[1] * step;
  const bx = off + spec.b[0] * step;
  const by = off + spec.b[1] * step;
  let relics = '';
  for (const [rx, ry] of spec.r) {
    relics += `<circle cx="${off + rx * step}" cy="${off + ry * step}" r="2" fill="rgba(92,225,250,0.85)"/>`;
  }
  return `<svg class="med-map" viewBox="0 0 46 46" aria-hidden="true">
    <line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}" stroke="rgba(254,75,92,0.5)" stroke-width="2" stroke-dasharray="2.5 2"/>
    ${cells}
    ${relics}
    <circle cx="${ax}" cy="${ay}" r="3.6" fill="#f7ca5a"/>
    <circle cx="${bx}" cy="${by}" r="3.8" fill="#0d2a1f" stroke="#47f0a8" stroke-width="1.8"/>
  </svg>`;
}

class BloodGameWasm {
  constructor(instance) {
    this.ex = instance.exports;
    this.mem = this.ex.memory;
    this.handle = 0n;
    this.counts = new Uint32Array(8);
    this.lobes = new Float32Array(16 * STRIDE_LOBE);
    this.vessels = new Float32Array(2048 * STRIDE_VESSEL);
    this.organs = new Float32Array(256 * STRIDE_ORGAN);
    this.cells = new Float32Array(6000 * STRIDE_CELL);
    this.links = new Float32Array(1024 * STRIDE_LINK);
    this.hazards = new Float32Array(32 * STRIDE_HAZARD);
    this.gridItems = new Float32Array(64 * STRIDE_GRID_ITEM);
    this.telemetry = new Float32Array(TEL_LEN);
    this.preview = new Float32Array(10);
    this.cues = new Float32Array(24 * 10);
    this.nLobes = 0;
    this.nVessels = 0;
    this.nOrgans = 0;
    this.nCells = 0;
    this.nLinks = 0;
    this.nHazards = 0;
    this.nGridItems = 0;
    this.frameRev = 0;
    this.scratchPtr = 0;
    this.scratchCap = 0;
  }

  static async load(url = '/bloodstream-game.wasm') {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
    const bytes = await res.arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    const e = instance.exports;
    if (typeof e.__wasm_call_ctors === 'function') {
      e.__wasm_call_ctors();
    }
    const mod = new BloodGameWasm(instance);
    mod.open(GAME_SEED, LEVEL_MENU);
    return mod;
  }

  ensureScratch(byteLen) {
    const req = Math.max(byteLen, 16) >>> 0;
    if (req <= this.scratchCap && this.scratchPtr !== 0) return this.scratchPtr;
    const alloc = this.ex.blood_alloc;
    const free = this.ex.blood_free;
    if (typeof alloc !== 'function') {
      throw new Error('WASM module missing blood_alloc export');
    }
    const cap = Math.max(req, 512 * 1024) >>> 0;
    if (this.scratchPtr !== 0 && typeof free === 'function') {
      free(this.scratchPtr, this.scratchCap);
    }
    const p = alloc(cap, 8) >>> 0;
    if (!p) throw new Error(`blood_alloc(${cap}) returned 0`);
    this.scratchPtr = p;
    this.scratchCap = cap;
    return p;
  }

  open(seed, levelId) {
    this.handle = this.ex.bgame_open(BigInt(seed), levelId >>> 0);
    if (!this.handle) throw new Error('bgame_open returned null handle');
    this.pullPlanes();
  }

  startLevel(levelId) {
    this.ex.bgame_start_level(this.handle, levelId >>> 0);
    this.pullPlanes();
  }

  step(n = 1) {
    this.ex.bgame_step(this.handle, n >>> 0);
    this.pullPlanes();
  }

  setCursor(wx, wy) {
    this.ex.bgame_set_cursor(this.handle, wx, wy);
  }

  setGraftType(lobeType) {
    this.ex.bgame_set_graft_type(this.handle, lobeType >>> 0);
  }

  applyTool(tool, wx, wy) {
    const r = this.ex.bgame_apply_tool(this.handle, tool >>> 0, wx, wy) >>> 0;
    this.pullPlanes();
    return r;
  }

  applyCutSegment(x0, y0, x1, y1) {
    const r = this.ex.bgame_apply_cut_segment(this.handle, x0, y0, x1, y1) >>> 0;
    this.pullPlanes();
    return r;
  }

  graftLobe(wx, wy, lobeType) {
    const r = this.ex.bgame_graft_lobe(this.handle, wx, wy, lobeType >>> 0) >>> 0;
    this.pullPlanes();
    return r;
  }

  removeCube(wx, wy) {
    const r = this.ex.bgame_remove_cube(this.handle, wx, wy) >>> 0;
    this.pullPlanes();
    return r;
  }

  previewGraft(wx, wy, lobeType) {
    const ptr = this.ensureScratch(40);
    const n = this.ex.bgame_preview_graft(this.handle, wx, wy, lobeType >>> 0, ptr, 10) >>> 0;
    if (n >= 10) {
      this.preview.set(new Float32Array(this.mem.buffer, ptr, 10));
    } else {
      this.preview.fill(0);
    }
    return this.preview;
  }

  drainAudioCues() {
    const ptr = this.ensureScratch(24 * 10 * 4);
    const n = this.ex.bgame_drain_audio_cues(this.handle, ptr, 240) >>> 0;
    if (n === 0) return null;
    this.cues.set(new Float32Array(this.mem.buffer, ptr, Math.min(n, 240)));
    return this.cues.subarray(0, Math.min(n, 240));
  }

  readPlane(fnName, dst, floatLen) {
    if (floatLen <= 0) return dst;
    let out = dst;
    if (out.length < floatLen) {
      out = new Float32Array(Math.ceil(floatLen * 1.5));
    }
    const ptr = this.ensureScratch(floatLen * 4);
    this.ex[fnName](this.handle, ptr, floatLen);
    out.set(new Float32Array(this.mem.buffer, ptr, floatLen));
    return out;
  }

  pullPlanes() {
    const cPtr = this.ensureScratch(32);
    this.ex.bgame_frame_counts(this.handle, cPtr, 8);
    this.counts.set(new Uint32Array(this.mem.buffer, cPtr, 8));

    const [fL, fV, fO, fC, fK, fH, fG, fT] = this.counts;
    this.lobes = this.readPlane('bgame_read_lobes', this.lobes, fL);
    this.vessels = this.readPlane('bgame_read_vessels', this.vessels, fV);
    this.organs = this.readPlane('bgame_read_organs', this.organs, fO);
    this.cells = this.readPlane('bgame_read_cells', this.cells, fC);
    this.links = this.readPlane('bgame_read_links', this.links, fK);
    this.hazards = this.readPlane('bgame_read_hazards', this.hazards, fH);
    this.gridItems = this.readPlane('bgame_read_grid_items', this.gridItems, fG);
    this.telemetry = this.readPlane('bgame_read_telemetry', this.telemetry, fT);

    this.nLobes = Math.floor(fL / STRIDE_LOBE);
    this.nVessels = Math.floor(fV / STRIDE_VESSEL);
    this.nOrgans = Math.floor(fO / STRIDE_ORGAN);
    this.nCells = Math.floor(fC / STRIDE_CELL);
    this.nLinks = Math.floor(fK / STRIDE_LINK);
    this.nHazards = Math.floor(fH / STRIDE_HAZARD);
    this.nGridItems = Math.floor(fG / STRIDE_GRID_ITEM);
    this.frameRev += 1;
  }
}

function el(id) {
  return document.getElementById(id);
}

async function boot() {
  const gpuCanvas = el('stage-webgpu');
  const overlayCanvas = el('hud-overlay');
  const overlayCtx = overlayCanvas.getContext('2d');
  const audio = new BioAudioEngine();

  let wasm;
  let gpu;
  try {
    [wasm, gpu] = await Promise.all([
      BloodGameWasm.load('/bloodstream-game.wasm'),
      createGameWebGpuRenderer(gpuCanvas, { shaderUrl: '/game_shaders.wgsl' }),
    ]);
    if (!gpu) throw new Error('WebGPU renderer unavailable on this browser or device.');
  } catch (err) {
    el('boot-error').classList.add('show');
    el('boot-error-msg').textContent = String(err?.message || err);
    return;
  }

  const state = {
    mode: 'menu', // 'menu' | 'playing' | 'ended'
    levelId: 1,
    activeTool: 'pinch',
    graftType: 0,
    pulseMode: 'surge',
    skinOpacity: 0.48,
    camX: WORLD_W * 0.5,
    camY: WORLD_H * 0.5,
    camZoom: 1.65,
    viewW: window.innerWidth,
    viewH: window.innerHeight,
    dpr: Math.min(window.devicePixelRatio || 1, 2),
    hoverX: WORLD_W * 0.5,
    hoverY: WORLD_H * 0.5,
    hoverInside: false,
    lastGameState: GAME_PLAYING,
    best: loadBest(),
    toastTimer: 0,
    prevReady: { sear: true, graft: true, pulse: true },
  };

  function showToast(msg, ms = 1600) {
    const t = el('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => t.classList.remove('show'), ms);
  }

  function resize() {
    const w = Math.max(window.innerWidth, 1);
    const h = Math.max(window.innerHeight, 1);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    state.viewW = w;
    state.viewH = h;
    state.dpr = dpr;
    gpu.resize(w, h, dpr);
    overlayCanvas.width = Math.max(1, Math.round(w * dpr));
    overlayCanvas.height = Math.max(1, Math.round(h * dpr));
    if (state.mode === 'menu') fitMenuCamera();
  }

  function worldToScreen(wx, wy) {
    const pw = Math.max(gpuCanvas.width, 1);
    const ph = Math.max(gpuCanvas.height, 1);
    const eff = Math.min(pw / WORLD_W, ph / WORLD_H) * state.camZoom;
    return [
      (pw * 0.5 + (wx - state.camX) * eff) / state.dpr,
      (ph * 0.5 + (wy - state.camY) * eff) / state.dpr,
    ];
  }

  function screenToWorld(sx, sy) {
    const pw = Math.max(gpuCanvas.width, 1);
    const ph = Math.max(gpuCanvas.height, 1);
    const eff = Math.min(pw / WORLD_W, ph / WORLD_H) * state.camZoom;
    const px = sx * state.dpr;
    const py = sy * state.dpr;
    return [
      state.camX + (px - pw * 0.5) / eff,
      state.camY + (py - ph * 0.5) / eff,
    ];
  }

  function fitMenuCamera() {
    state.camX = WORLD_W * 0.5;
    state.camY = WORLD_H * 0.5 + 18;
    state.camZoom = state.viewW < 760 ? 1.28 : 1.68;
  }

  function fitGameCamera() {
    state.camX = WORLD_W * 0.5;
    state.camY = WORLD_H * 0.5;
    state.camZoom = state.viewW < 760 ? 1.05 : 1.0;
  }

  function renderMenuState() {
    const nextId = nextUnbeatenStage(state.best);
    el('play-stage-dot').textContent = String(nextId);

    const endlessBest = state.best[String(LEVEL_ENDLESS)];
    el('endless-best').textContent = endlessBest ? `${endlessBest}` : '';

    const track = el('stage-track');
    track.innerHTML = '';
    for (const spec of STAGE_MAPS) {
      const cleared = state.best[String(spec.id)];
      const isCurrent = !cleared && spec.id === nextId;
      const btn = document.createElement('button');
      btn.className = `medallion${cleared ? ' cleared' : isCurrent ? ' current' : ''}`;
      btn.setAttribute('aria-label', spec.name);
      btn.innerHTML = `
        <span class="med-num">${spec.id}</span>
        ${buildMiniMapSvg(spec)}
        <span class="med-time">${cleared ? `${Number(cleared).toFixed(1)}s` : ''}</span>
      `;
      btn.addEventListener('click', () => {
        audio.unlock();
        startRun(spec.id);
      });
      track.appendChild(btn);
    }
  }

  function showMenuPanel(which) {
    el('menu-main').classList.toggle('hidden', which !== 'main');
    el('menu-stages').classList.toggle('hidden', which !== 'stages');
  }

  function startRun(levelId) {
    state.levelId = levelId;
    state.mode = 'playing';
    state.lastGameState = GAME_PLAYING;
    state.skinOpacity = Number(el('skin-slider').value) / 100;
    document.body.classList.remove('in-menu');
    wasm.startLevel(levelId);
    wasm.setGraftType(state.graftType);
    fitGameCamera();
    el('menu-overlay').classList.add('hidden');
    el('result-overlay').classList.add('hidden');
    showToast(levelId === LEVEL_ENDLESS ? 'Endless' : `Level ${levelId}`);
  }

  function openMenu() {
    state.mode = 'menu';
    state.skinOpacity = 0.56;
    document.body.classList.add('in-menu');
    wasm.startLevel(LEVEL_MENU);
    fitMenuCamera();
    renderMenuState();
    showMenuPanel('main');
    el('result-overlay').classList.add('hidden');
    el('menu-overlay').classList.remove('hidden');
    closePopovers();
  }

  function closePopovers() {
    el('pop-graft').classList.remove('open');
    el('pop-pulse').classList.remove('open');
  }

  function setTool(name) {
    state.activeTool = name;
    document.querySelectorAll('.tool-btn').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-tool') === name);
    });
    el('pop-graft').classList.toggle('open', name === 'graft');
    el('pop-pulse').classList.toggle('open', name === 'pulse');
  }

  function setGraftType(t) {
    state.graftType = t;
    wasm.setGraftType(t);
    document.querySelectorAll('#pop-graft .sub-btn').forEach((b) => {
      b.classList.toggle('active', Number(b.getAttribute('data-lobe')) === t);
    });
  }

  function setPulseMode(m) {
    state.pulseMode = m;
    document.querySelectorAll('#pop-pulse .sub-btn').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-pulse') === m);
    });
    const isDefib = m === 'defib';
    el('icon-pulse-surge').style.display = isDefib ? 'none' : 'block';
    el('icon-pulse-defib').style.display = isDefib ? 'block' : 'none';
    el('pulse-lbl').textContent = isDefib ? 'Shock' : 'Boost';
    el('pulse-pips').innerHTML = isDefib
      ? '<i class="pip-dot"></i><i class="pip-dot"></i>'
      : '<i class="pip-dot"></i>';
  }

  // Menu buttons
  el('btn-play').addEventListener('click', () => {
    audio.unlock();
    startRun(nextUnbeatenStage(state.best));
  });
  el('btn-stages').addEventListener('click', () => {
    audio.unlock();
    showMenuPanel('stages');
  });
  el('btn-stages-back').addEventListener('click', () => {
    showMenuPanel('main');
  });
  el('btn-endless').addEventListener('click', () => {
    audio.unlock();
    startRun(LEVEL_ENDLESS);
  });

  // Gameplay tool wiring
  document.querySelectorAll('.tool-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      audio.unlock();
      setTool(btn.getAttribute('data-tool') || 'pinch');
    });
  });

  document.querySelectorAll('#pop-graft .sub-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      audio.unlock();
      setGraftType(Number(btn.getAttribute('data-lobe')));
    });
  });

  document.querySelectorAll('#pop-pulse .sub-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      audio.unlock();
      setPulseMode(btn.getAttribute('data-pulse') || 'surge');
    });
  });

  el('skin-slider').addEventListener('input', (ev) => {
    const val = Number(ev.target.value);
    state.skinOpacity = Math.max(0.08, Math.min(0.96, val / 100));
    el('skin-pct').textContent = `${Math.round(val)}%`;
  });

  el('btn-audio').addEventListener('click', () => {
    audio.unlock();
    const nextMuted = !audio.isMuted();
    audio.setMuted(nextMuted);
    const enabled = !nextMuted;
    el('btn-audio').classList.toggle('muted', !enabled);
    el('icon-audio-on').style.display = enabled ? 'block' : 'none';
    el('icon-audio-off').style.display = enabled ? 'none' : 'block';
  });

  el('btn-menu').addEventListener('click', () => openMenu());
  el('btn-retry').addEventListener('click', () => startRun(state.levelId));
  el('btn-result-menu').addEventListener('click', () => openMenu());
  el('btn-next').addEventListener('click', () => {
    const nextId = state.levelId >= 1 && state.levelId < 5 ? state.levelId + 1 : LEVEL_ENDLESS;
    startRun(nextId);
  });

  // Always track cursor so the menu creature's eyes follow the pointer
  window.addEventListener('pointermove', (ev) => {
    const [wx, wy] = screenToWorld(ev.clientX, ev.clientY);
    state.hoverX = wx;
    state.hoverY = wy;
    wasm.setCursor(wx, wy);
  });

  // Pointer, Drag, Cut, Pinch-to-zoom & Wheel
  const pointers = new Map();
  let lastPinchDist = 0;
  let lastWorld = null;
  let isPanning = false;
  let isCutting = false;
  let downClientX = 0;
  let downClientY = 0;
  let dragMoved = false;

  function applyPrimaryAction(wx, wy) {
    if (state.mode !== 'playing') return;
    audio.unlock();
    const t = state.activeTool;

    if (t === 'pinch') {
      const r = wasm.applyTool(TOOL_BREATH, wx, wy);
      if (r === TOOL_RES_OK) audio.playBreath(false, wx);
      else if (r === TOOL_RES_BLOCKED) showToast('Breath held');
    } else if (t === 'scalpel') {
      const r = wasm.applyTool(TOOL_SCALPEL, wx, wy);
      if (r === TOOL_RES_OK) audio.playCut(0.9, wx);
    } else if (t === 'amputate') {
      const r = wasm.removeCube(wx, wy);
      if (r === TOOL_RES_OK) {
        audio.playSeverCube(wx);
        showToast('Chopped!');
      } else if (r === TOOL_RES_BLOCKED) {
        showToast("Can't chop Start!");
      }
    } else if (t === 'sear') {
      const r = wasm.applyTool(TOOL_CAUTERIZE, wx, wy);
      if (r === TOOL_RES_OK) audio.playCauterize(wx);
      else if (r === TOOL_RES_BLOCKED) showToast('Recharging!');
    } else if (t === 'graft') {
      const r = wasm.graftLobe(wx, wy, state.graftType);
      if (r === TOOL_RES_OK) {
        audio.playGraft(wx);
      } else if (r === TOOL_RES_BLOCKED) {
        const free = wasm.telemetry[44] > 0.5;
        const cost = free ? 0 : LOBE_COSTS[state.graftType];
        showToast(wasm.telemetry[32] < cost ? `Need ${cost} Meat` : 'Place next to body');
      }
    } else if (t === 'pulse') {
      const toolId = state.pulseMode === 'defib' ? TOOL_DEFIB : TOOL_SURGE;
      const r = wasm.applyTool(toolId, wx, wy);
      if (r === TOOL_RES_OK) {
        if (toolId === TOOL_DEFIB) audio.playDefib(wx);
        else audio.playSurge(wx);
      } else if (r === TOOL_RES_BLOCKED) {
        showToast('Recharging!');
      }
    }
  }

  overlayCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
  gpuCanvas.addEventListener('contextmenu', (e) => e.preventDefault());

  const arena = el('arena');
  arena.addEventListener('pointerdown', (ev) => {
    if (state.mode !== 'playing') return;
    arena.setPointerCapture(ev.pointerId);
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    const [wx, wy] = screenToWorld(ev.clientX, ev.clientY);
    state.hoverX = wx;
    state.hoverY = wy;
    state.hoverInside = true;
    wasm.setCursor(wx, wy);

    if (pointers.size === 2) {
      const pts = Array.from(pointers.values());
      lastPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      isCutting = false;
      isPanning = false;
      return;
    }

    if (ev.button === 1 || ev.button === 2) {
      isPanning = true;
      lastWorld = [ev.clientX, ev.clientY];
      return;
    }

    if (state.activeTool === 'pinch') {
      // Defer lung toggle to pointerup when total drag < 8px so panning never toggles lungs
      isPanning = true;
      lastWorld = [ev.clientX, ev.clientY];
      downClientX = ev.clientX;
      downClientY = ev.clientY;
      dragMoved = false;
    } else if (state.activeTool === 'scalpel') {
      const hazBefore = wasm.nHazards;
      applyPrimaryAction(wx, wy);
      // If clicking popped a cyst, cancel drag-cutting for this stroke so jitter doesn't stab flesh
      isCutting = wasm.nHazards >= hazBefore;
      lastWorld = isCutting ? [wx, wy] : null;
    } else {
      applyPrimaryAction(wx, wy);
    }
  });

  arena.addEventListener('pointermove', (ev) => {
    const [wx, wy] = screenToWorld(ev.clientX, ev.clientY);
    state.hoverX = wx;
    state.hoverY = wy;
    state.hoverInside = true;
    wasm.setCursor(wx, wy);

    if (!pointers.has(ev.pointerId)) return;
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });

    if (pointers.size === 2) {
      const pts = Array.from(pointers.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      if (lastPinchDist > 8) {
        const factor = dist / lastPinchDist;
        state.camZoom = Math.max(0.65, Math.min(2.8, state.camZoom * factor));
      }
      lastPinchDist = dist;
      return;
    }

    if (isPanning && lastWorld) {
      if (Math.hypot(ev.clientX - downClientX, ev.clientY - downClientY) >= 8) {
        dragMoved = true;
      }
      const dx = ev.clientX - lastWorld[0];
      const dy = ev.clientY - lastWorld[1];
      const eff = Math.min(gpuCanvas.width / WORLD_W, gpuCanvas.height / WORLD_H) * state.camZoom;
      state.camX -= (dx * state.dpr) / eff;
      state.camY -= (dy * state.dpr) / eff;
      lastWorld = [ev.clientX, ev.clientY];
    } else if (isCutting && lastWorld) {
      const moved = Math.hypot(wx - lastWorld[0], wy - lastWorld[1]);
      if (moved >= 12) {
        const hazBefore = wasm.nHazards;
        const ok = wasm.applyCutSegment(lastWorld[0], lastWorld[1], wx, wy);
        if (ok) audio.playCut(0.65, wx);
        if (wasm.nHazards < hazBefore) {
          isCutting = false;
          lastWorld = null;
        } else {
          lastWorld = [wx, wy];
        }
      }
    }
  });

  function endPtr(id, ev) {
    const wasPinchTap = isPanning && state.activeTool === 'pinch' && !dragMoved && pointers.size === 1 && ev;
    pointers.delete(id);
    if (pointers.size < 2) lastPinchDist = 0;
    if (pointers.size === 0) {
      isPanning = false;
      isCutting = false;
      lastWorld = null;
    }
    if (wasPinchTap) {
      const [wx, wy] = screenToWorld(ev.clientX, ev.clientY);
      applyPrimaryAction(wx, wy);
    }
  }
  arena.addEventListener('pointerup', (ev) => endPtr(ev.pointerId, ev));
  arena.addEventListener('pointercancel', (ev) => endPtr(ev.pointerId, null));
  arena.addEventListener('pointerleave', () => { state.hoverInside = false; });

  arena.addEventListener('wheel', (ev) => {
    if (state.mode !== 'playing') return;
    ev.preventDefault();
    const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
    state.camZoom = Math.max(0.65, Math.min(2.8, state.camZoom * factor));
  }, { passive: false });

  window.addEventListener('keydown', (ev) => {
    if (state.mode === 'menu') {
      if (ev.key === 'Enter' || ev.key === ' ') {
        audio.unlock();
        startRun(nextUnbeatenStage(state.best));
      } else if (ev.key === 'Escape') {
        showMenuPanel('main');
      }
      return;
    }
    if (ev.key === '1') setTool('pinch');
    else if (ev.key === '2') setTool('scalpel');
    else if (ev.key === '3') setTool('amputate');
    else if (ev.key === '4') setTool('sear');
    else if (ev.key === '5') setTool('graft');
    else if (ev.key === '6') setTool('pulse');
    else if (ev.key === 'Escape') openMenu();
    else if (ev.key === 'r' || ev.key === 'R') {
      if (state.mode === 'playing') startRun(state.levelId);
    }
  });

  window.addEventListener('resize', resize);
  resize();
  state.skinOpacity = 0.56;
  fitMenuCamera();
  renderMenuState();

  function drawOverlay() {
    const ctx = overlayCtx;
    const dpr = state.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, state.viewW, state.viewH);
    if (state.mode !== 'playing') return;

    const gArr = wasm.gridItems;
    const ng = wasm.nGridItems;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < ng; i++) {
      const o = i * STRIDE_GRID_ITEM;
      const wx = gArr[o];
      const wy = gArr[o + 1];
      const kind = Math.round(gArr[o + 4]);
      const sub = Math.round(gArr[o + 5]);
      if (kind === 1) {
        const [sx, sy] = worldToScreen(wx, wy - 104);
        ctx.font = '700 10px ui-monospace, monospace';
        ctx.fillStyle = 'rgba(247, 202, 90, 0.92)';
        ctx.fillText('START', sx, sy);
      } else if (kind === 2) {
        const [sx, sy] = worldToScreen(wx, wy - 108);
        ctx.font = '700 10px ui-monospace, monospace';
        ctx.fillStyle = 'rgba(71, 240, 168, 0.95)';
        ctx.fillText('GOAL', sx, sy);
      } else if (kind === 3 && sub > 0 && sub < ART_NAMES.length) {
        const [sx, sy] = worldToScreen(wx, wy + 40);
        ctx.font = '700 10px ui-monospace, monospace';
        ctx.fillStyle = 'rgba(247, 228, 221, 0.88)';
        ctx.fillText(ART_NAMES[sub], sx, sy);
      }
    }

    if (state.activeTool === 'graft' && state.hoverInside) {
      const p = wasm.previewGraft(state.hoverX, state.hoverY, state.graftType);
      const valid = p[0] > 0.5;
      const tx = p[3];
      const ty = p[4];
      const shares = p[5] > 0.5;
      const hx = p[6];
      const hy = p[7];
      const cost = p[8];
      const art = Math.round(p[9]);
      if (tx > 0 && ty > 0) {
        const [sx, sy] = worldToScreen(tx, ty);
        const eff = Math.min(gpuCanvas.width / WORLD_W, gpuCanvas.height / WORLD_H) * state.camZoom / dpr;
        const r = 84 * eff;
        ctx.save();
        if (shares) {
          const [hsx, hsy] = worldToScreen(hx, hy);
          ctx.beginPath();
          ctx.setLineDash([6, 5]);
          ctx.moveTo(hsx, hsy);
          ctx.lineTo(sx, sy);
          ctx.strokeStyle = 'rgba(255, 196, 112, 0.85)';
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.arc(hsx, hsy, 5, 0, Math.PI * 2);
          ctx.fillStyle = '#ffca52';
          ctx.fill();
        }
        ctx.beginPath();
        ctx.roundRect(sx - r, sy - r, r * 2, r * 2, 18 * eff);
        ctx.fillStyle = valid ? 'rgba(71, 240, 168, 0.14)' : 'rgba(254, 47, 70, 0.14)';
        ctx.strokeStyle = valid ? 'rgba(71, 240, 168, 0.85)' : 'rgba(254, 47, 70, 0.85)';
        ctx.lineWidth = 2;
        ctx.fill();
        ctx.stroke();

        ctx.font = '700 11px ui-monospace, monospace';
        ctx.fillStyle = '#f7e4dd';
        ctx.fillText(cost <= 0 ? 'FREE' : `${Math.round(cost)} Meat`, sx, sy - 6);
        ctx.font = '600 10px sans-serif';
        ctx.fillStyle = shares ? '#ffca52' : '#5ce1fa';
        ctx.fillText(shares ? 'Shares Heart' : 'Own Heart', sx, sy + 10);
        if (art > 0 && art < ART_NAMES.length) {
          ctx.fillStyle = '#47f0a8';
          ctx.fillText(`+ ${ART_NAMES[art]}`, sx, sy + 24);
        }
        ctx.restore();
      }
    }

    // World-space tool radius reticle for Sear, Pulse/Defib, and Scalpel
    if (state.hoverInside && (state.activeTool === 'sear' || (state.activeTool === 'pulse' && state.pulseMode === 'defib') || state.activeTool === 'scalpel')) {
      const [sx, sy] = worldToScreen(state.hoverX, state.hoverY);
      const eff = Math.min(gpuCanvas.width / WORLD_W, gpuCanvas.height / WORLD_H) * state.camZoom / dpr;
      const radW = state.activeTool === 'sear' ? 64 : state.activeTool === 'pulse' ? 85 : 56;
      const sr = radW * eff;
      ctx.save();
      ctx.beginPath();
      ctx.setLineDash([5, 5]);
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.strokeStyle = state.activeTool === 'sear'
        ? 'rgba(255, 132, 62, 0.58)'
        : state.activeTool === 'pulse'
          ? 'rgba(71, 240, 168, 0.58)'
          : 'rgba(247, 228, 221, 0.25)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();
    }

    let hoveringDead = false;
    for (let i = 0; i < wasm.nLobes; i++) {
      const o = i * STRIDE_LOBE;
      const lx = wasm.lobes[o];
      const ly = wasm.lobes[o + 1];
      const dead = wasm.lobes[o + 15] > 0.5;
      if (dead && Math.hypot(state.hoverX - lx, state.hoverY - ly) < 110) {
        hoveringDead = true;
        break;
      }
    }
    const defibBtn = document.querySelector('#pop-pulse .sub-btn[data-pulse="defib"]');
    if (defibBtn) defibBtn.classList.toggle('ctx-alert', hoveringDead);
  }

  function updateHud() {
    if (state.mode !== 'playing') return;
    const tel = wasm.telemetry;
    const levelId = Math.round(tel[30]);
    const gameState = Math.round(tel[31]);
    const biomass = tel[32];
    const cap = tel[33];
    const holdT = tel[35];
    const holdMax = tel[36];
    const waveNum = Math.round(tel[37]);
    const score = Math.round(tel[38]);
    const elapsed = tel[39];
    const freeGraft = tel[44] > 0.5;

    if (levelId === LEVEL_ENDLESS) {
      el('obj-title').textContent = `Endless · W${waveNum}`;
      el('obj-val').textContent = `${score}`;
      el('obj-fill').style.width = `${Math.min(100, (elapsed % 60) / 60 * 100)}%`;
    } else {
      el('obj-title').textContent = `Level ${levelId}`;
      el('obj-val').textContent = `${holdT.toFixed(1)} / ${holdMax.toFixed(1)}s`;
      el('obj-fill').style.width = `${holdMax > 0 ? Math.min(100, holdT / holdMax * 100) : 0}%`;
    }

    el('val-biomass').textContent = String(Math.floor(biomass));
    el('free-graft-badge').classList.toggle('show', freeGraft);
    document.querySelectorAll('#pop-graft .sub-cost').forEach((node) => {
      node.textContent = freeGraft ? '0' : node.getAttribute('data-cost');
    });

    let prevReady = state.prevReady || { sear: true, graft: true, pulse: true };
    const capRate = tel[46] > 0.05 ? tel[46] : 0.333;
    const deadLobes = Math.round(tel[28]);

    for (let i = 0; i < 3; i++) {
      const f = Math.max(0, Math.min(1, cap - i));
      el(`cap-${i}`).style.width = `${(f * 100).toFixed(1)}%`;
      const box = el(`cap-box-${i}`);
      if (box) box.classList.toggle('full', f >= 0.999);
    }

    function updateToolCd(toolKey, readyFrac, waitSec, isReady) {
      const btn = document.querySelector(`.tool-btn[data-tool="${toolKey}"]`);
      const fill = el(`cd-fill-${toolKey}`);
      const time = el(`cd-time-${toolKey}`);
      if (!btn || !fill || !time) return;
      btn.classList.toggle('cooling', !isReady);
      fill.style.height = isReady ? '0%' : `${Math.max(0, Math.min(100, readyFrac * 100)).toFixed(1)}%`;
      time.textContent = isReady ? '' : `${waitSec.toFixed(1)}s`;
      if (isReady && !prevReady[toolKey]) {
        btn.classList.remove('ready-flash');
        void btn.offsetWidth;
        btn.classList.add('ready-flash');
      }
      prevReady[toolKey] = isReady;
    }

    const searReady = cap >= 0.999;
    updateToolCd('sear', cap / 1.0, Math.max(0, (1.0 - cap) / capRate), searReady);

    const pulseCost = state.pulseMode === 'defib' ? 2.0 : 1.0;
    const pulseReady = cap >= pulseCost - 0.001;
    updateToolCd('pulse', cap / pulseCost, Math.max(0, (pulseCost - cap) / capRate), pulseReady);
    const pulseBtn = document.querySelector('.tool-btn[data-tool="pulse"]');
    if (pulseBtn) pulseBtn.classList.toggle('has-dead', deadLobes > 0);
    el('cd-surge').textContent = cap >= 0.999 ? '●' : `${((1.0 - cap) / capRate).toFixed(1)}s`;
    el('cd-defib').textContent = cap >= 1.999 ? '●●' : `${((2.0 - cap) / capRate).toFixed(1)}s`;

    const curGraftCost = freeGraft ? 0 : LOBE_COSTS[state.graftType];
    const graftReady = biomass + 0.001 >= curGraftCost;
    el('graft-cost-lbl').textContent = curGraftCost <= 0 ? 'FREE' : String(curGraftCost);
    updateToolCd('graft', curGraftCost > 0 ? biomass / curGraftCost : 1, Math.max(0, (curGraftCost - biomass) / 2.2), graftReady);
    state.prevReady = prevReady;

    const bpm = Math.round(tel[5]);
    const vol = Math.round(tel[3] * 100);
    const o2 = Math.round(tel[2] * 100);
    const tmp = tel[25] > 1 ? tel[25] : 37.0;
    const alive = Math.round(tel[27]);

    el('v-bpm').textContent = String(bpm);
    const volEl = el('v-vol');
    volEl.textContent = `${vol}%`;
    volEl.className = `v-val${vol < 35 ? ' crit' : vol < 60 ? ' warn' : ''}`;
    const o2El = el('v-o2');
    o2El.textContent = `${o2}%`;
    o2El.className = `v-val${o2 < 35 ? ' crit' : o2 < 65 ? ' warn' : ''}`;
    const tmpEl = el('v-tmp');
    tmpEl.textContent = tmp.toFixed(1);
    tmpEl.className = `v-val${tmp > 40.5 || tmp < 33.5 ? ' crit' : tmp > 38.8 ? ' warn' : ''}`;
    el('v-lobes').textContent = String(alive);

    if (gameState !== GAME_PLAYING && state.lastGameState === GAME_PLAYING) {
      state.mode = 'ended';
      const won = gameState === GAME_VICTORY;
      const key = String(levelId);
      if (levelId === LEVEL_ENDLESS) {
        if (!state.best[key] || score > state.best[key]) {
          state.best[key] = score;
          saveBest(state.best);
        }
      } else if (won) {
        if (!state.best[key] || elapsed < state.best[key]) {
          state.best[key] = elapsed;
          saveBest(state.best);
        }
      }
      const bestOut = state.best[key]
        ? (levelId === LEVEL_ENDLESS ? `${state.best[key]}` : `${Number(state.best[key]).toFixed(1)}s`)
        : '—';
      el('res-title').textContent = won ? 'You Won!' : 'Flatlined!';
      el('res-title').className = `result-title ${won ? 'win' : 'loss'}`;
      el('res-time').textContent = `${elapsed.toFixed(1)}s`;
      el('res-score').textContent = String(score);
      el('res-best').textContent = bestOut;
      el('btn-next').style.display = won && levelId >= 1 && levelId <= 5 ? 'inline-flex' : 'none';
      el('btn-next').textContent = levelId === 5 ? 'ENDLESS' : 'NEXT';
      el('result-overlay').classList.remove('hidden');
    }
    state.lastGameState = gameState;
  }

  const audioLobes = new Float32Array(16 * 18);
  let acc = 0;
  let lastTs = performance.now();
  let timeSec = 0;

  function frame(now) {
    const dt = Math.min(0.05, Math.max(0, (now - lastTs) / 1000));
    lastTs = now;
    timeSec += dt;

    if (!document.hidden) {
      acc += dt;
      let steps = 0;
      while (acc >= FIXED_DT && steps < 4) {
        wasm.step(1);
        acc -= FIXED_DT;
        steps += 1;
      }

      if (state.mode === 'playing') {
        const cues = wasm.drainAudioCues();
        if (cues) audio.playEcsCues(cues, false);
        const nl = Math.min(wasm.nLobes, 16);
        for (let i = 0; i < nl; i++) {
          audioLobes.set(wasm.lobes.subarray(i * STRIDE_LOBE, i * STRIDE_LOBE + 18), i * 18);
        }
        audio.updateFromEcs(audioLobes, nl, wasm.organs, wasm.nOrgans, wasm.telemetry, dt, false);
      }

      gpu.render({
        worldW: WORLD_W,
        worldH: WORLD_H,
        time: timeSec,
        skinOpacity: state.skinOpacity,
        simRev: wasm.frameRev,
        lobes: wasm.lobes,
        nLobes: wasm.nLobes,
        vessels: wasm.vessels,
        nVessels: wasm.nVessels,
        organs: wasm.organs,
        nOrgans: wasm.nOrgans,
        cells: wasm.cells,
        nCells: wasm.nCells,
        links: wasm.links,
        nLinks: wasm.nLinks,
        hazards: wasm.hazards,
        nHazards: wasm.nHazards,
        gridItems: wasm.gridItems,
        nGridItems: wasm.nGridItems,
        telemetry: wasm.telemetry,
        camX: state.camX,
        camY: state.camY,
        camZoom: state.camZoom,
      });

      drawOverlay();
      updateHud();
    }

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

boot();
