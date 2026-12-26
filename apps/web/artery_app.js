// Full-viewport interactive Arterial Blood Flow landing demo.
// Zero-import WASM bridge for /artery.wasm + WebGPU renderer + synced heartbeat audio
// + zero-sort 20K cell stream + zoom/pan + click-to-pin + 360° flow direction + debug panel.

import {
  ArteryWebGPURenderer,
  CELL_STRIDE,
  DEFAULT_CELL_COUNT,
  DEFAULT_ZOOM,
  DOMAIN_HALF_X,
  DOMAIN_HALF_Y,
  MAX_CELL_CAPACITY,
  MAX_TOTAL_CELLS,
  MIN_ZOOM,
  clampPan,
  clampZoom,
  computeDomainScale,
  defaultZoomForScale,
  maxZoomForScale,
} from './artery_webgpu.js';
import { ArteryAudioEngine, AUDIO_CUE_STRIDE } from './artery_audio.js';
import { ArteryDebugPanel } from './artery_debug_panel.js';

const TELEMETRY_LEN = 16;
const GAME_STATE_LEN = 32;
const DEFAULT_SEED = 0x4152544552593031n; // "ARTERY01"
const ROLE_LABELS = ['ERYTHROCYTE', 'PLATELET', 'LEUKOCYTE', 'VIRUS', 'BACTERIUM'];

const DEFAULT_PARAMS = {
  bpm: 70,
  pulseStrength: 1.5,
  cellCount: DEFAULT_CELL_COUNT,
  viscosity: 0.24,
  stiffness: 1.75,
  turbulence: 0.85,
  flowSpeed: 1.12,
  flowAngleDeg: 180,
  zoom: DEFAULT_ZOOM,
};

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// ── Zero-import WASM Buffer (blood_alloc / blood_free) ───────────────────────

class WasmBuffer {
  constructor(exports, align = 16) {
    this.e = exports;
    this.align = align;
    this.ptr = 0;
    this.bytes = 0;
  }

  ensureBytes(needed) {
    const req = Math.max(needed, 16) >>> 0;
    if (req <= this.bytes && this.ptr !== 0) return this.ptr;
    const next = Math.max(req, this.bytes ? this.bytes * 2 : 256) >>> 0;
    if (this.ptr !== 0 && typeof this.e.blood_free === 'function') {
      this.e.blood_free(this.ptr, this.bytes);
    }
    const p = this.e.blood_alloc(next, this.align) >>> 0;
    if (!p) throw new Error(`blood_alloc(${next}) returned 0`);
    this.ptr = p;
    this.bytes = next;
    return p;
  }

  u8View(n) {
    const p = this.ensureBytes(n);
    return new Uint8Array(this.e.memory.buffer, p, n);
  }

  f32View(n) {
    const p = this.ensureBytes(n * 4);
    return new Float32Array(this.e.memory.buffer, p, n);
  }

  free() {
    if (this.ptr !== 0 && typeof this.e.blood_free === 'function') {
      this.e.blood_free(this.ptr, this.bytes);
      this.ptr = 0;
      this.bytes = 0;
    }
  }
}

// ── Artery WASM Bridge ───────────────────────────────────────────────────────

class ArteryWasm {
  constructor(exports) {
    this.e = exports;
    this.handle = 0n;
    this.cellsBuf = new WasmBuffer(exports);
    this.telBuf = new WasmBuffer(exports);
    this.audioBuf = new WasmBuffer(exports);
    this.gameBuf = new WasmBuffer(exports);
    this.utf8Buf = new WasmBuffer(exports);
    this._enc = new TextEncoder();
    this._dec = new TextDecoder();

    this.cells = new Float32Array(MAX_CELL_CAPACITY * CELL_STRIDE);
    this.telemetry = new Float32Array(TELEMETRY_LEN);
    this.gameState = new Float32Array(GAME_STATE_LEN);
    this.audioCues = new Float32Array(0);
    this.cellCount = 0;
    this.audioCueCount = 0;
  }

  static async load(url = '/artery.wasm') {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
    let instance;
    if (typeof WebAssembly.instantiateStreaming === 'function') {
      try {
        instance = (await WebAssembly.instantiateStreaming(res.clone(), {})).instance;
      } catch {
        instance = (await WebAssembly.instantiate(await res.arrayBuffer(), {})).instance;
      }
    } else {
      instance = (await WebAssembly.instantiate(await res.arrayBuffer(), {})).instance;
    }
    const e = instance.exports;
    if (typeof e.__wasm_call_ctors === 'function') e.__wasm_call_ctors();
    return new ArteryWasm(e);
  }

  init(seed = DEFAULT_SEED) {
    if (typeof this.e.art_init !== 'function') {
      throw new Error('artery.wasm missing art_init export');
    }
    this.handle = BigInt(this.e.art_init(BigInt(seed)));
    if (this.handle === 0n) throw new Error('art_init returned null handle');
    this.pullFrame();
  }

  reset(seed = DEFAULT_SEED) {
    if (this.handle === 0n || typeof this.e.art_reset !== 'function') return;
    this.e.art_reset(this.handle, BigInt(seed));
    this.pullFrame();
  }

  step(dt) {
    if (this.handle === 0n || typeof this.e.art_step !== 'function') return;
    this.e.art_step(this.handle, dt);
  }

  setParams(params) {
    if (this.handle === 0n || typeof this.e.art_set_params !== 'function') return;
    this.e.art_set_params(
      this.handle,
      params.bpm,
      params.pulseStrength,
      Math.round(params.cellCount) >>> 0,
      params.viscosity,
      params.stiffness,
      params.flowSpeed,
    );
    if (params.turbulence !== undefined && typeof this.e.art_set_turbulence === 'function') {
      this.e.art_set_turbulence(this.handle, Number(params.turbulence) || 0);
    }
  }

  setTurbulence(turb) {
    if (this.handle === 0n || typeof this.e.art_set_turbulence !== 'function') return;
    this.e.art_set_turbulence(this.handle, Number(turb) || 0);
  }

  setFlowAngle(angleDeg) {
    if (this.handle === 0n || typeof this.e.art_set_flow_angle !== 'function') return;
    this.e.art_set_flow_angle(this.handle, Number(angleDeg) || 0);
  }

  setPinned(entityIdx) {
    if (this.handle === 0n || typeof this.e.art_set_pinned !== 'function') return;
    this.e.art_set_pinned(this.handle, entityIdx | 0);
  }

  getPinned() {
    if (this.handle === 0n || typeof this.e.art_get_pinned !== 'function') return -1;
    return this.e.art_get_pinned(this.handle) | 0;
  }

  getDomainScale(fallbackCells = DEFAULT_CELL_COUNT) {
    if (this.handle !== 0n && typeof this.e.art_domain_scale === 'function') {
      const s = Number(this.e.art_domain_scale(this.handle));
      if (Number.isFinite(s) && s >= 1.0) return s;
    }
    return computeDomainScale(fallbackCells);
  }

  setPaused(paused) {
    if (this.handle === 0n || typeof this.e.art_set_paused !== 'function') return;
    this.e.art_set_paused(this.handle, paused ? 1 : 0);
  }

  triggerBeat() {
    if (this.handle === 0n || typeof this.e.art_trigger_beat !== 'function') return;
    this.e.art_trigger_beat(this.handle);
  }

  stir(wx, wy, vx, vy) {
    if (this.handle === 0n || typeof this.e.art_stir !== 'function') return;
    this.e.art_stir(this.handle, wx, wy, vx, vy);
  }

  pickCell(wx, wy) {
    if (this.handle === 0n || typeof this.e.art_pick_cell !== 'function') return -1;
    return this.e.art_pick_cell(this.handle, wx, wy) | 0;
  }

  injectPathogens(role, count) {
    if (this.handle === 0n || typeof this.e.art_inject_pathogens !== 'function') return;
    this.e.art_inject_pathogens(this.handle, role >>> 0, count >>> 0);
    this.pullFrame();
  }

  clearPathogens() {
    if (this.handle === 0n || typeof this.e.art_clear_pathogens !== 'function') return;
    this.e.art_clear_pathogens(this.handle);
    this.pullFrame();
  }

  getPathogenCounts() {
    if (this.handle === 0n || typeof this.e.art_pathogen_counts !== 'function') {
      return { viruses: 0, bacteria: 0 };
    }
    const packed = this.e.art_pathogen_counts(this.handle) >>> 0;
    return {
      viruses: packed & 0xffff,
      bacteria: (packed >>> 16) & 0xffff,
    };
  }

  gameStart() {
    if (this.handle === 0n || typeof this.e.art_game_start !== 'function') return;
    this.e.art_game_start(this.handle);
  }

  gameStop() {
    if (this.handle === 0n || typeof this.e.art_game_stop !== 'function') return;
    this.e.art_game_stop(this.handle);
  }

  gameInput(mask, propelTap) {
    if (this.handle === 0n || typeof this.e.art_game_input !== 'function') return;
    this.e.art_game_input(this.handle, mask >>> 0, propelTap ? 1 : 0);
  }

  gameFire(wx, wy) {
    if (this.handle === 0n || typeof this.e.art_game_fire !== 'function') return 0;
    return this.e.art_game_fire(this.handle, wx, wy) | 0;
  }

  pullFrame() {
    if (this.handle === 0n) return;

    const cnt = typeof this.e.art_cell_count === 'function'
      ? (this.e.art_cell_count(this.handle) >>> 0)
      : 0;
    const cellFloats = cnt * CELL_STRIDE;
    if (this.cells.length < cellFloats) {
      this.cells = new Float32Array(Math.max(cellFloats, this.cells.length * 2, MAX_CELL_CAPACITY * CELL_STRIDE));
    }
    if (cnt > 0 && typeof this.e.art_read_cells === 'function') {
      const view = this.cellsBuf.f32View(cellFloats);
      const written = this.e.art_read_cells(this.handle, this.cellsBuf.ptr, cellFloats) >>> 0;
      const copyLen = Math.min(written || cellFloats, cellFloats);
      this.cells.set(view.subarray(0, copyLen), 0);
      this.cellCount = Math.floor(copyLen / CELL_STRIDE);
    } else {
      this.cellCount = 0;
    }

    if (typeof this.e.art_read_telemetry === 'function') {
      const tView = this.telBuf.f32View(TELEMETRY_LEN);
      this.e.art_read_telemetry(this.handle, this.telBuf.ptr, TELEMETRY_LEN);
      this.telemetry.set(tView, 0);
    }

    if (typeof this.e.art_read_game === 'function') {
      const gView = this.gameBuf.f32View(GAME_STATE_LEN);
      this.e.art_read_game(this.handle, this.gameBuf.ptr, GAME_STATE_LEN);
      this.gameState.set(gView, 0);
    } else {
      this.gameState.fill(0);
    }

    const cues = typeof this.e.art_audio_cue_count === 'function'
      ? (this.e.art_audio_cue_count(this.handle) >>> 0)
      : 0;
    if (cues > 0 && typeof this.e.art_read_audio_cues === 'function') {
      const cueFloats = cues * AUDIO_CUE_STRIDE;
      const aView = this.audioBuf.f32View(cueFloats);
      const got = this.e.art_read_audio_cues(this.handle, this.audioBuf.ptr, cueFloats) >>> 0;
      const len = Math.min(got || cueFloats, cueFloats);
      if (this.audioCues.length < len) {
        this.audioCues = new Float32Array(Math.max(len, 16 * AUDIO_CUE_STRIDE));
      }
      this.audioCues.set(aView.subarray(0, len), 0);
      this.audioCueCount = Math.floor(len / AUDIO_CUE_STRIDE);
    } else {
      this.audioCueCount = 0;
    }
  }

  _readUtf8(fn, extraArgs) {
    if (!fn || this.handle === 0n) return '';
    const need = fn(this.handle, ...extraArgs, 0, 0) >>> 0;
    if (need === 0) return '';
    this.utf8Buf.u8View(need);
    const read = fn(this.handle, ...extraArgs, this.utf8Buf.ptr, need) >>> 0;
    if (read === 0) return '';
    return this._dec.decode(new Uint8Array(this.e.memory.buffer, this.utf8Buf.ptr, Math.min(read, need)));
  }

  scriptSetEnabled(slotId, enabled) {
    if (this.handle === 0n || typeof this.e.art_script_set_enabled !== 'function') return false;
    return (this.e.art_script_set_enabled(this.handle, slotId >>> 0, enabled ? 1 : 0) >>> 0) === 1;
  }

  scriptUpsert(slotId, enabled, src) {
    if (this.handle === 0n || typeof this.e.art_script_set_source !== 'function') return false;
    const bytes = this._enc.encode(String(src ?? ''));
    const view = this.utf8Buf.u8View(Math.max(bytes.length, 1));
    if (bytes.length > 0) view.set(bytes);
    return (this.e.art_script_set_source(this.handle, slotId >>> 0, enabled ? 1 : 0, this.utf8Buf.ptr, bytes.length) >>> 0) === 1;
  }

  scriptReadSource(slotId) {
    if (this.handle === 0n || typeof this.e.art_script_get_source !== 'function') return '';
    try {
      return this._readUtf8(this.e.art_script_get_source, [slotId >>> 0]);
    } catch {
      return '';
    }
  }

  scriptReadStatus() {
    if (this.handle === 0n || typeof this.e.art_script_read_status !== 'function') return null;
    try {
      const raw = this._readUtf8(this.e.art_script_read_status, []);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  destroy() {
    if (this.handle !== 0n && typeof this.e.art_destroy === 'function') {
      this.e.art_destroy(this.handle);
      this.handle = 0n;
    }
    this.cellsBuf.free();
    this.telBuf.free();
    this.audioBuf.free();
    this.gameBuf.free();
    this.utf8Buf.free();
  }
}

// ── Main Controller ──────────────────────────────────────────────────────────

function isEditableTarget(el) {
  if (!el || !(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function showFallback(message) {
  const el = document.getElementById('artery-fallback');
  if (!el) return;
  el.textContent = message;
  el.classList.add('is-visible');
}

function createPopupDom(popupEl) {
  popupEl.innerHTML = '';
  const hdr = document.createElement('div');
  hdr.className = 'cp-head';
  const eid = document.createElement('span');
  eid.className = 'cp-eid';
  const tag = document.createElement('span');
  tag.className = 'cp-tag';
  hdr.appendChild(eid);
  hdr.appendChild(tag);

  const body = document.createElement('div');
  body.className = 'cp-body';

  const makeRow = (label) => {
    const row = document.createElement('div');
    row.className = 'cp-row';
    const k = document.createElement('span');
    k.className = 'cp-k';
    k.textContent = label;
    const v = document.createElement('span');
    v.className = 'cp-v';
    row.appendChild(k);
    row.appendChild(v);
    body.appendChild(row);
    return { k, v };
  };

  const { v: posV } = makeRow('pos');
  const { v: velV } = makeRow('vel');
  const { v: densV } = makeRow('density');
  const { k: oxyK, v: oxyV } = makeRow('oxygen');

  const pinBar = document.createElement('div');
  pinBar.className = 'cp-pin-bar';
  pinBar.textContent = 'PINNED · TRACKING LIVE · CLICK ANYWHERE TO RELEASE';

  popupEl.appendChild(hdr);
  popupEl.appendChild(body);
  popupEl.appendChild(pinBar);

  return { eid, tag, oxyK, posV, velV, densV, oxyV };
}

async function boot() {
  let canvas = /** @type {HTMLCanvasElement|null} */ (document.getElementById('artery-canvas'));
  const leaderSvg = document.getElementById('cell-leader');
  const leaderLine = document.getElementById('leader-line');
  const leaderDotCell = document.getElementById('leader-dot-cell');
  const leaderDotPopup = document.getElementById('leader-dot-popup');
  const cursorEl = document.getElementById('cell-cursor');
  const popupEl = document.getElementById('cell-popup');
  const audioBtn = document.getElementById('btn-audio');
  const debugBtn = document.getElementById('btn-debug');
  const heroDebugBtn = document.getElementById('hero-debug-btn');
  const hdCellsEl = document.getElementById('hd-cells');
  const hdBpmEl = document.getElementById('hd-bpm');
  const hdMmhgEl = document.getElementById('hd-mmhg');
  const hdBackendEl = document.getElementById('hd-backend');
  const zoomBadge = document.getElementById('zoom-badge');
  const debugShell = document.getElementById('debug-shell');
  const heroTextEls = Array.from(document.querySelectorAll('.hero-lockup, .hero-lead, .hero-desc'));
  const gameIntroEl = document.getElementById('game-intro');
  const giFillEl = document.getElementById('gi-fill');
  const gameHudEl = document.getElementById('game-hud');
  const ghScoreEl = document.getElementById('gh-score');
  const ghKillsEl = document.getElementById('gh-kills');
  const ghComboWrapEl = document.getElementById('gh-combo-wrap');
  const ghComboEl = document.getElementById('gh-combo');
  const ghSlowEl = document.getElementById('gh-slow');
  const ghProgFillEl = document.getElementById('gh-prog-fill');
  const gameResultEl = document.getElementById('game-result');
  const grTitleEl = document.getElementById('gr-title');
  const grScoreEl = document.getElementById('gr-score');
  const grKillsEl = document.getElementById('gr-kills');
  const grValvesEl = document.getElementById('gr-valves');
  const grTimeEl = document.getElementById('gr-time');
  const gameExitBtn = document.getElementById('btn-game-exit');
  const gameRetryBtn = document.getElementById('btn-game-retry');
  const gameResultExitBtn = document.getElementById('btn-game-result-exit');

  if (!canvas || !cursorEl || !popupEl || !debugShell) return;

  const popupFields = createPopupDom(popupEl);
  const audio = new ArteryAudioEngine();
  const params = { ...DEFAULT_PARAMS };

  let renderer = null;
  let sim = null;
  let paused = false;
  let gamePhase = 0;
  let prevGameCamX = 0;
  let gameInputMask = 0;
  let pendingPropelTap = 0;
  let hoveredEntityIdx = -1;
  let pinnedEid = -1;
  let pinnedPopupX = 0;
  let pinnedPopupY = 0;
  let hasPinnedPopupPos = false;
  let lastPinnedScreenX = -9999;
  let lastPinnedScreenY = -9999;
  let lastPinnedWorldX = -9999;
  let lastPinnedWorldY = -9999;
  let popupDispX = 0;
  let popupDispY = 0;
  let popupPosInitialized = false;
  let popupHiddenAtMs = 0;
  let hoverSide = 1;
  let domainScale = computeDomainScale(DEFAULT_CELL_COUNT);
  let zoom = defaultZoomForScale(domainScale);
  let panX = 0;
  let panY = 0;

  let pointerX = -9999;
  let pointerY = -9999;
  let pointerInside = false;
  let dragMode = 'none'; // 'none' | 'stir' | 'pan'
  let dragPointerId = -1;
  let dragStartShift = false;
  let lastDragX = 0;
  let lastDragY = 0;
  let dragMovedPx = 0;

  const activeTouches = new Map();
  let lastPinchDist = 0;
  let lastPinchMidX = 0;
  let lastPinchMidY = 0;

  let rafId = 0;
  let lastFrameMs = performance.now();
  let fpsSmoothed = 60;
  let ecsMsSmoothed = 0;
  let lastTelemetryDomMs = 0;

  const syncAudioButton = () => {
    if (!audioBtn) return;
    const muted = audio.isMuted();
    audioBtn.classList.toggle('is-muted', muted);
    audioBtn.setAttribute('aria-pressed', String(!muted));
    audioBtn.title = muted ? 'Unmute heartbeat audio (M)' : 'Mute heartbeat audio (M)';
  };

  const syncZoomBadge = () => {
    if (!zoomBadge) return;
    const defaultZ = defaultZoomForScale(domainScale);
    const changed = Math.abs(zoom - defaultZ) > 0.02 || Math.hypot(panX, panY) > 0.01;
    zoomBadge.textContent = `${zoom.toFixed(zoom >= 10 ? 0 : zoom >= 2 ? 1 : 2)}x`;
    zoomBadge.classList.toggle('is-visible', changed);
  };

  const applyView = (nextZoom, nextPanX, nextPanY, syncPanel = true) => {
    zoom = clampZoom(nextZoom, domainScale);
    const w = renderer ? renderer.cssW : window.innerWidth || 1;
    const h = renderer ? renderer.cssH : window.innerHeight || 1;
    const clamped = clampPan(nextPanX, nextPanY, w, h, zoom, domainScale);
    panX = clamped.x;
    panY = clamped.y;
    params.zoom = zoom;
    if (renderer) renderer.setView(zoom, panX, panY, domainScale);
    syncZoomBadge();
    if (syncPanel && debugPanel) {
      debugPanel.setParams({ zoom });
    }
  };

  const setZoomAnchored = (nextZoom, anchorSx, anchorSy, syncPanel = true) => {
    const zTarget = clampZoom(nextZoom, domainScale);
    if (!renderer) {
      applyView(zTarget, panX, panY, syncPanel);
      return;
    }
    const vtBefore = renderer.getViewTransform();
    const anchorW = vtBefore.screenToWorld(anchorSx, anchorSy);
    const w = vtBefore.width;
    const h = vtBefore.height;
    const nextHalfX = vtBefore.baseHalfX / zTarget;
    const nextHalfY = vtBefore.baseHalfY / zTarget;
    const nx = (anchorSx / w) * 2.0 - 1.0;
    const ny = 1.0 - (anchorSy / h) * 2.0;
    const desiredPanX = anchorW.x - nx * nextHalfX;
    const desiredPanY = anchorW.y - ny * nextHalfY;
    applyView(zTarget, desiredPanX, desiredPanY, syncPanel);
  };

  const resetView = () => {
    applyView(defaultZoomForScale(domainScale), 0, 0, true);
  };

  const hideLeader = () => {
    if (leaderSvg) leaderSvg.classList.remove('is-visible', 'is-pinned');
  };

  const hideCellOverlay = () => {
    if (popupEl.classList.contains('is-visible')) {
      popupHiddenAtMs = performance.now();
    }
    cursorEl.classList.remove('is-visible', 'is-pinned');
    popupEl.classList.remove('is-visible', 'is-pinned');
    hideLeader();
  };

  const setPinnedCell = (eid) => {
    const next = eid >= 0 ? (eid | 0) : -1;
    pinnedEid = next;
    if (sim) sim.setPinned(next);
    if (next >= 0) {
      hasPinnedPopupPos = false;
      lastPinnedScreenX = -9999;
      lastPinnedScreenY = -9999;
      lastPinnedWorldX = -9999;
      lastPinnedWorldY = -9999;
    } else {
      hasPinnedPopupPos = false;
      lastPinnedScreenX = -9999;
      lastPinnedScreenY = -9999;
      lastPinnedWorldX = -9999;
      lastPinnedWorldY = -9999;
      hideLeader();
      if (!pointerInside || hoveredEntityIdx < 0) {
        hideCellOverlay();
      } else {
        cursorEl.classList.remove('is-pinned');
        popupEl.classList.remove('is-pinned');
      }
    }
  };

  const debugPanel = new ArteryDebugPanel({
    mountEl: debugShell,
    sim: null,
    params,
    onParamsChange: (next) => {
      Object.assign(params, next);
      params.cellCount = clamp(Math.round(Number(params.cellCount) || DEFAULT_CELL_COUNT), 200, MAX_TOTAL_CELLS);
      if (sim) sim.setParams(params);
      const nextScale = computeDomainScale(params.cellCount);
      if (Math.abs(nextScale - domainScale) > 0.001) {
        const ratio = nextScale / domainScale;
        if (ratio > 1.0) {
          zoom = clampZoom(zoom / ratio, nextScale);
        } else {
          const cap = Math.max(zoom * ratio, defaultZoomForScale(nextScale));
          zoom = clampZoom(Math.min(zoom / ratio, cap), nextScale);
        }
        domainScale = nextScale;
        debugPanel.setZoomBounds(MIN_ZOOM, maxZoomForScale(domainScale), zoom);
        applyView(zoom, panX, panY, false);
      }
    },
    onFlowAngleChange: (deg) => {
      const wrapped = ((Number(deg) % 360) + 360) % 360;
      params.flowAngleDeg = wrapped;
      if (sim) sim.setFlowAngle(wrapped);
    },
    onZoomChange: (nextZoom) => {
      const cx = (renderer ? renderer.cssW : window.innerWidth) * 0.5;
      const cy = (renderer ? renderer.cssH : window.innerHeight) * 0.5;
      setZoomAnchored(nextZoom, cx, cy, false);
    },
    onResetView: () => {
      resetView();
    },
    onPumpBeat: () => {
      audio.unlock();
      if (sim) sim.triggerBeat();
    },
    onTogglePause: () => {
      paused = !paused;
      if (sim) sim.setPaused(paused);
    },
    onReset: () => {
      paused = false;
      setPinnedCell(-1);
      hoveredEntityIdx = -1;
      if (sim) {
        sim.reset(DEFAULT_SEED);
        sim.setParams(params);
        sim.setFlowAngle(params.flowAngleDeg);
        sim.setPaused(false);
      }
    },
    onInjectPathogens: (role, count) => {
      if (sim) sim.injectPathogens(role, count);
    },
    onClearPathogens: () => {
      if (sim) sim.clearPathogens();
    },
    onOpenChange: (open) => {
      if (debugBtn) debugBtn.classList.toggle('is-active', open);
    },
    onMutated: () => {
      if (sim) sim.pullFrame();
    },
  });
  debugPanel.setZoomBounds(MIN_ZOOM, maxZoomForScale(domainScale), zoom);

  if (audioBtn) {
    audioBtn.addEventListener('click', async () => {
      if (!audio.isUnlocked()) {
        await audio.unlock();
        audio.setMuted(false);
      } else {
        audio.setMuted(!audio.isMuted());
      }
      syncAudioButton();
    });
  }

  if (debugBtn) {
    debugBtn.addEventListener('click', () => {
      debugPanel.toggle();
    });
  }

  heroDebugBtn?.addEventListener('click', () => debugPanel.toggle());

  if (zoomBadge) {
    zoomBadge.addEventListener('click', () => resetView());
  }

  const updateGameHud = () => {
    const gs = sim ? sim.gameState : null;
    const phase = gs ? Math.round(gs[0] || 0) : 0;

    if (gameIntroEl) gameIntroEl.classList.toggle('is-visible', phase === 1);
    if (gameHudEl) gameHudEl.classList.toggle('is-visible', phase === 2);
    if (gameResultEl) gameResultEl.classList.toggle('is-visible', phase >= 3);

    if (!gs || phase === 0) return;

    if (phase === 1 && giFillEl) {
      giFillEl.style.width = `${(clamp(gs[2] || 0, 0, 1) * 100).toFixed(1)}%`;
    } else if (phase === 2) {
      if (ghScoreEl) ghScoreEl.textContent = String(Math.round(gs[13] || 0));
      if (ghKillsEl) ghKillsEl.textContent = String(Math.round(gs[14] || 0));
      const combo = Math.round(gs[15] || 0);
      if (ghComboWrapEl) ghComboWrapEl.classList.toggle('is-visible', combo > 1);
      if (ghComboEl) ghComboEl.textContent = `x${combo}`;
      if (ghSlowEl) ghSlowEl.classList.toggle('is-visible', (gs[9] || 0) > 0.05);
      if (ghProgFillEl) ghProgFillEl.style.width = `${(clamp(gs[30] || 0, 0, 1) * 100).toFixed(1)}%`;
    } else if (phase >= 3) {
      const isWin = phase === 3;
      if (gameResultEl) gameResultEl.classList.toggle('is-victory', isWin);
      if (grTitleEl) {
        grTitleEl.textContent = isWin
          ? 'HEART REACHED'
          : phase === 4
            ? 'SWEPT AWAY'
            : 'OVERWHELMED';
      }
      if (grScoreEl) grScoreEl.textContent = String(Math.round(gs[13] || 0));
      if (grKillsEl) grKillsEl.textContent = String(Math.round(gs[14] || 0));
      if (grValvesEl) grValvesEl.textContent = `${Math.round(gs[17] || 0)}/4`;
      if (grTimeEl) grTimeEl.textContent = `${(gs[16] || 0).toFixed(1)}s`;
    }
  };

  const enterGameMode = () => {
    if (!sim) return;
    unlockAudioOnce();
    paused = false;
    sim.setPaused(false);
    sim.gameStart();
    params.flowAngleDeg = 180;
    sim.setFlowAngle(180);
    debugPanel.setParams({ flowAngleDeg: 180 });
    applyView(1.45 * domainScale, 0, 0, true);
    setPinnedCell(-1);
    hoveredEntityIdx = -1;
    hideCellOverlay();
    gameInputMask = 0;
    pendingPropelTap = 0;
    gamePhase = 1;
    document.body.classList.add('game-active');
    updateGameHud();
  };

  const exitGameMode = () => {
    if (sim) {
      sim.gameStop();
      sim.gameInput(0, 0);
    }
    gamePhase = 0;
    gameInputMask = 0;
    pendingPropelTap = 0;
    document.body.classList.remove('game-active');
    applyView(defaultZoomForScale(domainScale), 0, 0, true);
    updateGameHud();
  };

  if (gameExitBtn) gameExitBtn.addEventListener('click', () => exitGameMode());
  if (gameRetryBtn) gameRetryBtn.addEventListener('click', () => enterGameMode());
  if (gameResultExitBtn) gameResultExitBtn.addEventListener('click', () => exitGameMode());

  const unlockAudioOnce = () => {
    if (!audio.isUnlocked()) {
      audio.unlock().then(() => syncAudioButton()).catch(() => {});
    }
  };
  window.addEventListener('pointerdown', unlockAudioOnce, { passive: true });

  const gameKeyBit = (e) => {
    if (e.code === 'KeyW' || e.code === 'ArrowUp') return 1;
    if (e.code === 'KeyA' || e.code === 'ArrowLeft') return 2;
    if (e.code === 'KeyS' || e.code === 'ArrowDown') return 4;
    if (e.code === 'KeyD' || e.code === 'ArrowRight') return 8;
    if (e.code === 'Space') return 16;
    return 0;
  };

  window.addEventListener('keydown', (e) => {
    if (isEditableTarget(e.target)) return;
    unlockAudioOnce();

    if (e.key === 'm' || e.key === 'M') {
      audio.setMuted(!audio.isMuted());
      syncAudioButton();
      return;
    }

    // Hidden game activation key
    if ((e.key === 'g' || e.key === 'G') && gamePhase === 0) {
      e.preventDefault();
      enterGameMode();
      return;
    }

    if (gamePhase > 0) {
      if (e.key === 'Escape') {
        e.preventDefault();
        exitGameMode();
        return;
      }
      if (gamePhase >= 3 && (e.key === 'r' || e.key === 'R' || e.code === 'Space')) {
        e.preventDefault();
        enterGameMode();
        return;
      }
      const bit = gameKeyBit(e);
      if (bit !== 0) {
        e.preventDefault();
        gameInputMask |= bit;
        if (bit === 16 && !e.repeat) {
          pendingPropelTap = 1;
        }
      }
      return;
    }

    if (e.code === 'Space') {
      e.preventDefault();
      paused = !paused;
      if (sim) sim.setPaused(paused);
    } else if (e.key === 'd' || e.key === 'D') {
      debugPanel.toggle();
    } else if (e.key === 'Escape') {
      if (pinnedEid >= 0) {
        e.preventDefault();
        setPinnedCell(-1);
      }
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      const cx = (renderer ? renderer.cssW : window.innerWidth) * 0.5;
      const cy = (renderer ? renderer.cssH : window.innerHeight) * 0.5;
      setZoomAnchored(zoom * 1.18, cx, cy, true);
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      const cx = (renderer ? renderer.cssW : window.innerWidth) * 0.5;
      const cy = (renderer ? renderer.cssH : window.innerHeight) * 0.5;
      setZoomAnchored(zoom / 1.18, cx, cy, true);
    } else if (e.key === '0') {
      e.preventDefault();
      resetView();
    }
  });

  window.addEventListener('keyup', (e) => {
    const bit = gameKeyBit(e);
    if (bit !== 0) {
      gameInputMask &= ~bit;
      if (gamePhase > 0 && sim) {
        sim.gameInput(gameInputMask, 0);
      }
    }
  });

  window.addEventListener('blur', () => {
    if (gameInputMask !== 0) {
      gameInputMask = 0;
      if (gamePhase > 0 && sim) sim.gameInput(0, 0);
    }
  });

  /**
   * Find cell slot matching entity_idx in packed sim.cells (linear scan, zero allocations).
   */
  const findSlotByEntityIdx = (eid) => {
    if (!sim || eid < 0) return -1;
    const cells = sim.cells;
    const n = sim.cellCount;
    for (let i = 0; i < n; i++) {
      if (Math.round(cells[i * CELL_STRIDE + 11]) === eid) {
        return i;
      }
    }
    return -1;
  };

  /**
   * Fast zero-allocation projected hit-test at screen coordinate (sx, sy) for up to 20K cells.
   */
  const pickAtScreen = (sx, sy) => {
    if (!sim || !renderer) return -1;
    const vt = renderer.getViewTransform();
    const wx = vt.panX + ((sx / vt.width) * 2.0 - 1.0) * vt.halfX;
    const wy = vt.panY + (1.0 - (sy / vt.height) * 2.0) * vt.halfY;
    if (Math.abs(wx) > DOMAIN_HALF_X * domainScale * 1.08 || Math.abs(wy) > DOMAIN_HALF_Y * domainScale * 1.08) {
      return -1;
    }

    const cells = sim.cells;
    const n = sim.cellCount;
    const invHalfX = (0.5 * vt.width) / vt.halfX;
    const invHalfY = (0.5 * vt.height) / vt.halfY;
    const cx0 = vt.panX;
    const cy0 = vt.panY;
    const hw = vt.width * 0.5;
    const hh = vt.height * 0.5;
    const pxPerWorld = vt.scale;

    let bestEid = -1;
    let bestZ = -1e9;
    let bestDistSq = 1e18;

    for (let i = 0; i < n; i++) {
      const b = i * CELL_STRIDE;
      const scx = hw + (cells[b] - cx0) * invHalfX;
      const scy = hh - (cells[b + 1] - cy0) * invHalfY;
      const dx = sx - scx;
      const dy = sy - scy;
      const rPx = Math.max(8, cells[b + 4] * pxPerWorld * 1.18);
      const d2 = dx * dx + dy * dy;
      if (d2 <= rPx * rPx) {
        const z = cells[b + 6];
        if (z > bestZ + 0.04 || (z >= bestZ - 0.04 && d2 < bestDistSq)) {
          bestZ = z;
          bestDistSq = d2;
          bestEid = Math.round(cells[b + 11]);
        }
      }
    }
    if (bestEid >= 0) return bestEid;

    const wasmEid = sim.pickCell(wx, wy);
    return wasmEid >= 0 ? wasmEid : -1;
  };

  const updateLeader = (sc, size, rx, ry, rw, rh, isPinned) => {
    if (!leaderSvg || !leaderLine || !leaderDotCell || !leaderDotPopup) return;

    const pcx = rx + rw * 0.5;
    const pcy = ry + rh * 0.5;
    const halfS = size * 0.5;

    const overlaps =
      sc.x + halfS + 4 >= rx &&
      sc.x - halfS - 4 <= rx + rw &&
      sc.y + halfS + 4 >= ry &&
      sc.y - halfS - 4 <= ry + rh;

    if (overlaps) {
      hideLeader();
      return;
    }

    const nx = (sc.x - pcx) / (rw * 0.5 + 12);
    const ny = (sc.y - pcy) / (rh * 0.5 + 12);
    let sx;
    let sy;
    let kx;
    let ky;
    let ex;
    let ey;

    if (Math.abs(nx) >= Math.abs(ny)) {
      sx = sc.x < pcx ? sc.x + halfS : sc.x - halfS;
      sy = sc.y;
      ex = sc.x < pcx ? rx : rx + rw;
      ey = clamp(sc.y, ry + 14, ry + rh - 14);
      const dxAbs = Math.abs(ex - sx);
      const dyAbs = Math.abs(ey - sy);
      const dirX = ex >= sx ? 1 : -1;
      kx = sx + dirX * Math.min(dxAbs * 0.55, dyAbs);
      ky = ey;
    } else {
      sx = sc.x;
      sy = sc.y < pcy ? sc.y + halfS : sc.y - halfS;
      ex = clamp(sc.x, rx + 18, rx + rw - 18);
      ey = sc.y < pcy ? ry : ry + rh;
      const dxAbs = Math.abs(ex - sx);
      const dyAbs = Math.abs(ey - sy);
      const dirY = ey >= sy ? 1 : -1;
      kx = ex;
      ky = sy + dirY * Math.min(dyAbs * 0.55, dxAbs);
    }

    leaderLine.setAttribute('points', `${sx.toFixed(1)},${sy.toFixed(1)} ${kx.toFixed(1)},${ky.toFixed(1)} ${ex.toFixed(1)},${ey.toFixed(1)}`);
    leaderDotCell.setAttribute('cx', sx.toFixed(1));
    leaderDotCell.setAttribute('cy', sy.toFixed(1));
    leaderDotPopup.setAttribute('cx', ex.toFixed(1));
    leaderDotPopup.setAttribute('cy', ey.toFixed(1));
    leaderSvg.classList.add('is-visible');
    leaderSvg.classList.toggle('is-pinned', isPinned);
  };

  const updateCellOverlay = (dt = 0) => {
    const isPinned = pinnedEid >= 0;
    const activeEid = isPinned ? pinnedEid : (pointerInside ? hoveredEntityIdx : -1);
    if (!sim || !renderer || activeEid < 0) {
      hideCellOverlay();
      return;
    }

    const slot = findSlotByEntityIdx(activeEid);
    if (slot < 0) {
      if (isPinned) {
        setPinnedCell(-1);
      } else {
        hideCellOverlay();
      }
      return;
    }

    const cells = sim.cells;
    const b = slot * CELL_STRIDE;
    const cx = cells[b];
    const cy = cells[b + 1];
    const vx = cells[b + 2];
    const vy = cells[b + 3];
    const r = cells[b + 4];
    const z = cells[b + 6];
    const roleIdx = clamp(Math.round(cells[b + 7]), 0, 4);
    const dens = cells[b + 8];
    const pres = cells[b + 9];
    const oxy = clamp(cells[b + 10], 0, 1) * 100;
    const eid = Math.round(cells[b + 11]);

    const vt = renderer.getViewTransform();
    const sc = vt.worldToScreen(cx, cy);
    const rPx = vt.radiusToPx(r);
    const size = Math.max(22, Math.round(rPx * 2.4 + (isPinned ? 14 : 10)));

    const spd = Math.hypot(vx, vy);
    popupFields.eid.textContent = `ENTITY e#${eid}`;
    let tagLabel = ROLE_LABELS[roleIdx] || 'CELL';
    let isSpent = false;
    let oxyLabel = roleIdx >= 3 ? 'integrity' : 'oxygen';
    let oxyValue = `${oxy.toFixed(0)}%  |  r ${r.toFixed(3)}  |  z ${z.toFixed(2)}`;
    if (roleIdx === 2) {
      oxyLabel = 'state';
      if (oxy <= 12) {
        tagLabel = 'LEUKOCYTE · INACTIVE';
        isSpent = true;
        oxyValue = 'INACTIVE · spent';
      } else if (oxy <= 58) {
        tagLabel = 'LEUKOCYTE';
        oxyValue = 'ACTIVE · 1/2 full';
      } else {
        tagLabel = 'LEUKOCYTE';
        oxyValue = 'ACTIVE · hunting';
      }
    }
    popupFields.tag.textContent = tagLabel;
    popupFields.tag.classList.toggle('is-virus', roleIdx === 3);
    popupFields.tag.classList.toggle('is-bacteria', roleIdx === 4);
    popupFields.tag.classList.toggle('is-spent', isSpent);
    popupFields.oxyK.textContent = oxyLabel;
    popupFields.posV.textContent = `(${cx.toFixed(2)}, ${cy.toFixed(2)})`;
    popupFields.velV.textContent = `(${vx.toFixed(2)}, ${vy.toFixed(2)}) · |v| ${spd.toFixed(2)}`;
    popupFields.densV.textContent = `${dens.toFixed(2)}  |  p ${pres.toFixed(2)}`;
    popupFields.oxyV.textContent = oxyValue;

    const pad = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const popW = popupEl.offsetWidth || 256;
    const popH = popupEl.offsetHeight || 124;
    const maxBottom = vh - debugPanel.getHeight() - pad;
    const shouldSnap = !popupPosInitialized || (!popupEl.classList.contains('is-visible') && performance.now() - popupHiddenAtMs > 180);

    const offScreen = sc.x < -rPx || sc.x > vt.width + rPx || sc.y < -rPx || sc.y > vt.height + rPx;

    if (!isPinned) {
      if (offScreen) {
        hideCellOverlay();
        return;
      }

      cursorEl.style.left = `${sc.x}px`;
      cursorEl.style.top = `${sc.y}px`;
      cursorEl.style.width = `${size}px`;
      cursorEl.style.height = `${size}px`;
      cursorEl.classList.add('is-visible');
      cursorEl.classList.remove('is-pinned');

      const anchorX = pointerInside ? pointerX : sc.x;
      const anchorY = pointerInside ? pointerY : sc.y;
      const offset = Math.max(size * 0.5 + 20, 36);
      const flipMargin = 48;
      if (hoverSide > 0 && anchorX + offset + popW > vw - pad) {
        hoverSide = -1;
      } else if (hoverSide < 0 && anchorX - offset - popW < pad) {
        hoverSide = 1;
      } else if (hoverSide < 0 && anchorX + offset + popW + flipMargin < vw - pad) {
        hoverSide = 1;
      }

      const rawTargetX = hoverSide > 0 ? anchorX + offset : anchorX - offset - popW;
      const targetX = clamp(rawTargetX, pad, Math.max(pad, vw - popW - pad));
      const targetY = clamp(anchorY - popH * 0.5, 56, Math.max(56, maxBottom - popH));

      if (shouldSnap) {
        popupDispX = targetX;
        popupDispY = targetY;
        popupPosInitialized = true;
      } else if (dt > 0) {
        const alpha = 1 - Math.exp(-10.5 * dt);
        popupDispX += (targetX - popupDispX) * alpha;
        popupDispY += (targetY - popupDispY) * alpha;
      }

      popupEl.style.transform = `translate3d(${popupDispX.toFixed(2)}px, ${popupDispY.toFixed(2)}px, 0)`;
      popupEl.classList.add('is-visible');
      popupEl.classList.remove('is-pinned');
      updateLeader(sc, size, popupDispX, popupDispY, popW, popH, false);
      return;
    }

    // Pinned mode: close immediately if cell leaves viewport or wraps/cycles across the domain.
    const wrappedWorld =
      lastPinnedWorldX > -9000 &&
      (Math.abs(cx - lastPinnedWorldX) > DOMAIN_HALF_X * domainScale || Math.abs(cy - lastPinnedWorldY) > DOMAIN_HALF_Y * domainScale);
    const wrappedScreen =
      lastPinnedScreenX > -9000 &&
      Math.hypot(sc.x - lastPinnedScreenX, sc.y - lastPinnedScreenY) > 220;

    if (offScreen || wrappedWorld || wrappedScreen) {
      setPinnedCell(-1);
      hoveredEntityIdx = -1;
      hideCellOverlay();
      return;
    }

    lastPinnedWorldX = cx;
    lastPinnedWorldY = cy;
    lastPinnedScreenX = sc.x;
    lastPinnedScreenY = sc.y;

    if (!hasPinnedPopupPos) {
      if (popupPosInitialized) {
        pinnedPopupX = popupDispX;
        pinnedPopupY = popupDispY;
      } else {
        let initX = sc.x + size * 0.5 + 14;
        if (initX + popW > vw - pad) {
          initX = sc.x - size * 0.5 - 14 - popW;
        }
        pinnedPopupX = clamp(initX, pad, Math.max(pad, vw - popW - pad));
        pinnedPopupY = clamp(sc.y - popH * 0.5, 56, Math.max(56, maxBottom - popH));
      }
      hasPinnedPopupPos = true;
    }

    const clampedPopX = clamp(pinnedPopupX, pad, Math.max(pad, vw - popW - pad));
    const clampedPopY = clamp(pinnedPopupY, 56, Math.max(56, maxBottom - popH));
    if (shouldSnap) {
      popupDispX = clampedPopX;
      popupDispY = clampedPopY;
      popupPosInitialized = true;
    } else if (dt > 0) {
      const alpha = 1 - Math.exp(-14 * dt);
      popupDispX += (clampedPopX - popupDispX) * alpha;
      popupDispY += (clampedPopY - popupDispY) * alpha;
    }

    popupEl.style.transform = `translate3d(${popupDispX.toFixed(2)}px, ${popupDispY.toFixed(2)}px, 0)`;
    popupEl.classList.add('is-visible', 'is-pinned');

    cursorEl.style.left = `${sc.x}px`;
    cursorEl.style.top = `${sc.y}px`;
    cursorEl.style.width = `${size}px`;
    cursorEl.style.height = `${size}px`;
    cursorEl.classList.add('is-visible', 'is-pinned');

    updateLeader(sc, size, popupDispX, popupDispY, popW, popH, true);
  };

  const isOverUiChrome = (target) => {
    if (!target || !(target instanceof Element)) return false;
    return Boolean(target.closest('#site-nav, #debug-shell, #site-footer, a, button, input, textarea, select'));
  };

  const isPointOverHeroText = (x, y) => {
    if (!heroTextEls.length) return false;
    const pad = 16;
    for (const el of heroTextEls) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (
        x >= rect.left - pad &&
        x <= rect.right + pad &&
        y >= rect.top - pad &&
        y <= rect.bottom + pad
      ) {
        return true;
      }
    }
    return false;
  };

  // Mouse wheel zooms smoothly anchored on cursor
  window.addEventListener('wheel', (e) => {
    if (gamePhase > 0 || isOverUiChrome(e.target)) return;
    e.preventDefault();
    const scaleUnit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? window.innerHeight : 1;
    const dy = e.deltaY * scaleUnit;
    const factor = Math.exp(-clamp(dy, -260, 260) * 0.0018);
    setZoomAnchored(zoom * factor, e.clientX, e.clientY, true);
  }, { passive: false });

  window.addEventListener('pointermove', (e) => {
    if (gamePhase > 0) {
      pointerInside = false;
      hoveredEntityIdx = -1;
      hideCellOverlay();
      canvas.style.cursor = 'crosshair';
      return;
    }

    if (e.pointerType === 'touch' && activeTouches.has(e.pointerId)) {
      activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activeTouches.size === 2 && renderer) {
        const pts = Array.from(activeTouches.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const midX = (pts[0].x + pts[1].x) * 0.5;
        const midY = (pts[0].y + pts[1].y) * 0.5;
        if (lastPinchDist > 4) {
          const factor = dist / lastPinchDist;
          const vt = renderer.getViewTransform();
          const panDx = (lastPinchMidX - midX) / Math.max(vt.scale, 1);
          const panDy = (midY - lastPinchMidY) / Math.max(vt.scale, 1);
          applyView(zoom, panX + panDx, panY + panDy, false);
          setZoomAnchored(zoom * factor, midX, midY, true);
        }
        lastPinchDist = dist;
        lastPinchMidX = midX;
        lastPinchMidY = midY;
        return;
      }
    }

    if ((isOverUiChrome(e.target) || isPointOverHeroText(e.clientX, e.clientY)) && dragMode === 'none') {
      pointerInside = false;
      hoveredEntityIdx = -1;
      if (pinnedEid < 0) hideCellOverlay();
      canvas.style.cursor = 'default';
      return;
    }

    if (dragMode === 'none') {
      canvas.style.cursor = 'crosshair';
    }

    pointerInside = true;
    pointerX = e.clientX;
    pointerY = e.clientY;

    if (dragMode !== 'none' && e.pointerId === dragPointerId && renderer) {
      const dx = e.clientX - lastDragX;
      const dy = e.clientY - lastDragY;
      dragMovedPx += Math.hypot(dx, dy);
      lastDragX = e.clientX;
      lastDragY = e.clientY;

      const vt = renderer.getViewTransform();
      if (dragMode === 'pan') {
        const invScale = 1.0 / Math.max(vt.scale, 1);
        applyView(zoom, panX - dx * invScale, panY + dy * invScale, false);
      } else if (sim) {
        const wp = vt.screenToWorld(e.clientX, e.clientY);
        const invScale = 1.0 / Math.max(vt.scale, 1);
        const svx = dx * invScale * 26.0;
        const svy = -dy * invScale * 26.0;
        sim.stir(wp.x, wp.y, svx, svy);
        renderer.queueStir(wp.x, wp.y, svx, svy);
      }
    }

    if (pinnedEid < 0) {
      hoveredEntityIdx = pickAtScreen(pointerX, pointerY);
    }
    updateCellOverlay(0);
  });

  window.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' && !isOverUiChrome(e.target)) {
      activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activeTouches.size === 2) {
        const pts = Array.from(activeTouches.values());
        lastPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        lastPinchMidX = (pts[0].x + pts[1].x) * 0.5;
        lastPinchMidY = (pts[0].y + pts[1].y) * 0.5;
        dragMode = 'none';
        return;
      }
    }

    if (isOverUiChrome(e.target)) return;

    if (gamePhase === 2 && e.button === 0 && sim && renderer) {
      const wp = renderer.getViewTransform().screenToWorld(e.clientX, e.clientY);
      sim.gameFire(wp.x, wp.y);
      return;
    }
    if (gamePhase > 0) return;

    if (e.button === 1 || (e.button === 0 && e.shiftKey)) {
      e.preventDefault();
      dragMode = 'pan';
      dragPointerId = e.pointerId;
      dragStartShift = e.shiftKey;
      lastDragX = e.clientX;
      lastDragY = e.clientY;
      dragMovedPx = 0;
      canvas.style.cursor = 'grabbing';
      return;
    }

    if (e.button === 0) {
      dragMode = 'stir';
      dragPointerId = e.pointerId;
      dragStartShift = false;
      lastDragX = e.clientX;
      lastDragY = e.clientY;
      dragMovedPx = 0;
    }
  });

  const finishPointer = (e, allowClick) => {
    if (e.pointerType === 'touch') {
      activeTouches.delete(e.pointerId);
      if (activeTouches.size < 2) lastPinchDist = 0;
    }

    if (dragMode === 'none' || e.pointerId !== dragPointerId) return;
    const prevMode = dragMode;
    const moved = dragMovedPx;
    const wasShift = dragStartShift;
    dragMode = 'none';
    dragPointerId = -1;
    canvas.style.cursor = 'crosshair';

    if (allowClick && prevMode === 'stir' && !wasShift && moved < 6 && !isOverUiChrome(e.target)) {
      if (pinnedEid >= 0) {
        // Clicking anywhere releases the currently pinned cell
        setPinnedCell(-1);
        hoveredEntityIdx = isPointOverHeroText(e.clientX, e.clientY) ? -1 : pickAtScreen(e.clientX, e.clientY);
      } else if (!isPointOverHeroText(e.clientX, e.clientY)) {
        const picked = pickAtScreen(e.clientX, e.clientY);
        hoveredEntityIdx = picked;
        if (picked >= 0) {
          setPinnedCell(picked);
          if (debugPanel.isOpen()) {
            debugPanel.selectEntity(picked);
          }
        }
      }
      updateCellOverlay(0);
    }
  };

  window.addEventListener('pointerup', (e) => finishPointer(e, true));
  window.addEventListener('pointercancel', (e) => finishPointer(e, false));

  document.addEventListener('pointerleave', () => {
    pointerInside = false;
    hoveredEntityIdx = -1;
    if (pinnedEid < 0) hideCellOverlay();
  });

  window.addEventListener('resize', () => {
    if (renderer) {
      renderer.resize();
      applyView(zoom, panX, panY, false);
    }
  });

  syncAudioButton();
  syncZoomBadge();

  const urlParams = new URLSearchParams(window.location.search);
  const forceWebGL = urlParams.get('renderer') === 'webgl' || urlParams.get('renderer') === 'webgl2';

  const initWebGLFallback = async () => {
    const { ArteryWebGLRenderer } = await import('./artery_webgl.js');
    try {
      const glRenderer = new ArteryWebGLRenderer(canvas);
      await glRenderer.init();
      return glRenderer;
    } catch {
      const replacement = /** @type {HTMLCanvasElement} */ (canvas.cloneNode(false));
      canvas.replaceWith(replacement);
      canvas = replacement;
      const glRenderer = new ArteryWebGLRenderer(canvas);
      await glRenderer.init();
      return glRenderer;
    }
  };

  let webgpuErr = null;
  if (!forceWebGL) {
    try {
      renderer = new ArteryWebGPURenderer(canvas);
      await renderer.init();
    } catch (err) {
      webgpuErr = err;
      if (renderer) {
        try { renderer.dispose(); } catch {}
      }
      renderer = null;
    }
  }

  if (!renderer) {
    try {
      renderer = await initWebGLFallback();
    } catch (glErr) {
      const wgMsg = webgpuErr && webgpuErr.message ? webgpuErr.message : webgpuErr;
      const glMsg = glErr && glErr.message ? glErr.message : glErr;
      showFallback(`Graphics unavailable (WebGPU: ${wgMsg || 'skipped'}; WebGL2: ${glMsg})`);
      return;
    }
  }

  renderer.setView(zoom, panX, panY, domainScale);
  if (hdBackendEl) {
    hdBackendEl.textContent = renderer.backend === 'webgl2' ? 'WebGL2' : 'WebGPU';
  }

  try {
    sim = await ArteryWasm.load('/artery.wasm');
    sim.init(DEFAULT_SEED);
    sim.setParams(params);
    sim.setFlowAngle(params.flowAngleDeg);
    domainScale = sim.getDomainScale(params.cellCount);
    zoom = defaultZoomForScale(domainScale);
    debugPanel.setZoomBounds(MIN_ZOOM, maxZoomForScale(domainScale), zoom);
    applyView(zoom, 0, 0, false);
    debugPanel.setSim(sim);
  } catch (err) {
    showFallback(`Simulation module unavailable (/artery.wasm): ${err && err.message ? err.message : err}`);
    return;
  }

  const loop = (nowMs) => {
    rafId = requestAnimationFrame(loop);
    const dt = clamp((nowMs - lastFrameMs) * 0.001, 0.001, 0.05);
    lastFrameMs = nowMs;
    fpsSmoothed = fpsSmoothed * 0.92 + (1 / dt) * 0.08;

    const t0 = performance.now();
    if (gamePhase > 0) {
      sim.gameInput(gameInputMask, pendingPropelTap);
      pendingPropelTap = 0;
    }
    sim.step(dt);
    sim.pullFrame();
    const ecsMs = performance.now() - t0;
    ecsMsSmoothed = ecsMsSmoothed * 0.9 + ecsMs * 0.1;

    const nextPhase = Math.round(sim.gameState[0] || 0);
    if (nextPhase !== gamePhase) {
      gamePhase = nextPhase;
      document.body.classList.toggle('game-active', gamePhase > 0);
      if (gamePhase > 0) {
        setPinnedCell(-1);
        hoveredEntityIdx = -1;
        hideCellOverlay();
      }
      updateGameHud();
    } else if (gamePhase > 0) {
      updateGameHud();
    }

    // Synced heartbeat audio & systolic flow whoosh
    if (sim.audioCueCount > 0) {
      audio.playCues(sim.audioCues.subarray(0, sim.audioCueCount * AUDIO_CUE_STRIDE), paused);
    }
    audio.updateContinuous(sim.telemetry, paused);

    const count = sim.cellCount;

    // Keep hovered cursor synchronized when not pinned
    if (gamePhase === 0 && pinnedEid < 0 && pointerInside && dragMode === 'none') {
      hoveredEntityIdx = isPointOverHeroText(pointerX, pointerY) ? -1 : pickAtScreen(pointerX, pointerY);
    }

    const curCamX = sim.gameState[11] || 0;
    const scrollDx = gamePhase === 2 ? Math.max(0, curCamX - prevGameCamX) : 0;
    prevGameCamX = curCamX;

    const tel = sim.telemetry;
    renderer.render({
      cells: sim.cells,
      cellCount: count,
      totalCellCount: params.cellCount,
      domainScale,
      simTime: tel[1] || 0,
      systoleWave: tel[4] || 0,
      heartPhase: tel[3] || 0,
      pressureMmhg: tel[5] || 110,
      avgSpeed: tel[10] || 0,
      pulseStrength: tel[14] || params.pulseStrength,
      flowAngleRad: (params.flowAngleDeg || 0) * (Math.PI / 180),
      flowSpeed: params.flowSpeed,
      viscosity: params.viscosity,
      stiffness: params.stiffness,
      turbulence: params.turbulence,
      scrollDx,
      zoom,
      panX,
      panY,
      paused: Boolean(tel[13]) || paused,
      hoveredEntityIdx: gamePhase === 0 && pinnedEid < 0 ? hoveredEntityIdx : -1,
      pinnedEntityIdx: gamePhase === 0 ? pinnedEid : -1,
      gameState: sim.gameState,
    });

    if (gamePhase === 0) {
      updateCellOverlay(dt);
    }

    if (nowMs - lastTelemetryDomMs > 90) {
      lastTelemetryDomMs = nowMs;
      if (hdCellsEl) hdCellsEl.textContent = Math.round(tel[6] || params.cellCount).toLocaleString('en-US');
      if (hdBpmEl) hdBpmEl.textContent = String(Math.round(tel[2] || params.bpm));
      if (hdMmhgEl) hdMmhgEl.textContent = String(Math.round(tel[5] || 110));
      debugPanel.updateTelemetry(tel, {
        fps: fpsSmoothed,
        ecsMs: ecsMsSmoothed,
        paused: Boolean(tel[13]) || paused,
        pathogens: sim.getPathogenCounts(),
      });
    }
  };

  rafId = requestAnimationFrame(loop);

  window.addEventListener('beforeunload', () => {
    if (rafId) cancelAnimationFrame(rafId);
    debugPanel.dispose();
    audio.dispose();
    if (sim) sim.destroy();
    if (renderer) renderer.dispose();
  });
}

boot();
