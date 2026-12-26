// Minimal bottom-docked resizable monospace debug panel for the Arterial Blood Flow landing demo.
// 3 tabs: Stream (sliders + actions + telemetry), ECS World (EcsWorldExplorer), Scripts (PlasmaScript editor).

import { createWasmEcsBridge, EcsWorldExplorer } from './ecs_explorer.js';

const STYLE_ID = 'artery-dp-styles';
const MONO_FONT = '"OpenMono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';
const DEFAULT_HEIGHT = 280;
const MIN_HEIGHT = 180;
const MAX_HEIGHT_RATIO = 0.76;

function fmt(v, d = 2) {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(d) : '0.00';
}

function fmtCells(n) {
  const v = Math.round(Number(n) || 0);
  if (v >= 1000000) return `${(v / 1000000).toFixed(1)}M`;
  if (v >= 10000) return `${Math.round(v / 1000)}K`;
  return v.toLocaleString('en-US');
}

function clampCellCount(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 50000;
  return n < 200 ? 200 : n > 1000000 ? 1000000 : n;
}

const LOG_CELL_SPAN = Math.log(1000000 / 200);

function sliderToCellCount(t) {
  const u = Math.max(0, Math.min(1000, Number(t) || 0)) / 1000;
  return Math.round(200 * Math.pow(1000000 / 200, u));
}

function cellCountToSlider(v) {
  return Math.round(1000 * Math.log(clampCellCount(v) / 200) / LOG_CELL_SPAN);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function injectStylesOnce() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .adp-root {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      height: var(--debug-h, ${DEFAULT_HEIGHT}px);
      display: none;
      flex-direction: column;
      background: #080102;
      border-top: 1px solid rgba(255, 53, 71, 0.45);
      box-shadow: 0 -10px 30px rgba(0, 0, 0, 0.72);
      color: #f6e4e6;
      font-family: ${MONO_FONT};
      font-size: 10px;
      line-height: 1.35;
      z-index: 45;
      overflow: hidden;
      user-select: text;
      -webkit-user-select: text;
      padding-bottom: env(safe-area-inset-bottom);
    }
    .adp-root.is-open {
      display: flex;
    }
    .adp-root *, .adp-root *::before, .adp-root *::after {
      box-sizing: border-box;
      border-radius: 0;
      font-family: ${MONO_FONT};
    }
    .adp-resizer {
      flex: 0 0 6px;
      width: 100%;
      cursor: ns-resize;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #0b0204;
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
    }
    .adp-resizer::after {
      content: "";
      width: 40px;
      height: 2px;
      background: rgba(255, 53, 71, 0.38);
      transition: background 120ms ease, width 120ms ease;
    }
    .adp-resizer:hover::after,
    .adp-resizer.is-dragging::after {
      width: 62px;
      background: #ff3547;
    }
    .adp-bar {
      display: flex;
      align-items: center;
      flex: 0 0 26px;
      height: 26px;
      background: #100205;
      border-bottom: 1px solid rgba(255, 53, 71, 0.24);
      user-select: none;
      -webkit-user-select: none;
    }
    .adp-tab {
      appearance: none;
      border: none;
      border-right: 1px solid rgba(255, 53, 71, 0.16);
      border-bottom: 2px solid transparent;
      background: transparent;
      color: rgba(246, 228, 230, 0.56);
      font-size: 9.5px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      padding: 0 12px;
      height: 100%;
      cursor: pointer;
    }
    .adp-tab:hover {
      color: #fff2f3;
      background: rgba(255, 53, 71, 0.08);
    }
    .adp-tab.is-active {
      color: #ff6b78;
      border-bottom-color: #ff3547;
      background: rgba(255, 53, 71, 0.12);
    }
    .adp-bar-meta {
      margin-left: auto;
      padding: 0 10px;
      font-size: 9px;
      color: rgba(246, 228, 230, 0.55);
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    .adp-close {
      appearance: none;
      border: none;
      border-left: 1px solid rgba(255, 53, 71, 0.22);
      background: transparent;
      color: rgba(246, 228, 230, 0.7);
      font-size: 10px;
      font-weight: 700;
      padding: 0 10px;
      height: 100%;
      cursor: pointer;
    }
    .adp-close:hover {
      background: rgba(255, 53, 71, 0.22);
      color: #fff;
    }
    .adp-body {
      flex: 1 1 auto;
      min-height: 0;
      display: flex;
      overflow: hidden;
    }
    .adp-pane {
      display: none;
      flex: 1 1 auto;
      min-width: 0;
      min-height: 0;
      overflow: auto;
    }
    .adp-pane.is-active {
      display: flex;
    }
    /* Stream Tab */
    .adp-stream {
      flex-direction: column;
      gap: 10px;
      padding: 10px 12px;
      background: #080102;
    }
    .adp-stream-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(170px, 1fr));
      gap: 8px 16px;
    }
    @media (max-width: 780px) {
      .adp-stream-grid {
        grid-template-columns: repeat(2, minmax(140px, 1fr));
      }
    }
    @media (max-width: 520px) {
      .adp-stream-grid {
        grid-template-columns: 1fr;
      }
    }
    .adp-slider-row {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .adp-slider-head {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      font-size: 9.5px;
      letter-spacing: 0.04em;
      color: rgba(246, 228, 230, 0.72);
    }
    .adp-slider-val {
      color: #ff6b78;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .adp-range {
      -webkit-appearance: none;
      appearance: none;
      width: 100%;
      height: 14px;
      background: transparent;
      cursor: pointer;
    }
    .adp-range::-webkit-slider-runnable-track {
      height: 2px;
      background: rgba(255, 53, 71, 0.28);
    }
    .adp-range::-webkit-slider-thumb {
      -webkit-appearance: none;
      width: 10px;
      height: 10px;
      margin-top: -4px;
      background: #ff3547;
      border: 1px solid #ffd0d4;
    }
    .adp-range::-moz-range-track {
      height: 2px;
      background: rgba(255, 53, 71, 0.28);
    }
    .adp-range::-moz-range-thumb {
      width: 10px;
      height: 10px;
      background: #ff3547;
      border: 1px solid #ffd0d4;
    }
    .adp-flow-row {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 10px;
      align-items: end;
      border-top: 1px solid rgba(255, 53, 71, 0.14);
      padding-top: 6px;
    }
    @media (max-width: 640px) {
      .adp-flow-row {
        grid-template-columns: 1fr;
      }
    }
    .adp-flow-presets {
      display: flex;
      gap: 4px;
      flex-wrap: wrap;
    }
    .adp-preset-btn {
      appearance: none;
      border: 1px solid rgba(255, 53, 71, 0.30);
      background: rgba(255, 53, 71, 0.06);
      color: rgba(246, 228, 230, 0.80);
      font-size: 9px;
      font-weight: 700;
      padding: 3px 7px;
      cursor: pointer;
    }
    .adp-preset-btn:hover {
      border-color: #ff3547;
      color: #fff;
      background: rgba(255, 53, 71, 0.18);
    }
    .adp-preset-btn.is-on {
      border-color: #ff6b78;
      background: rgba(255, 53, 71, 0.30);
      color: #fff;
    }
    .adp-actions {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      padding-top: 2px;
      border-top: 1px solid rgba(255, 53, 71, 0.14);
    }
    .adp-btn {
      appearance: none;
      border: 1px solid rgba(255, 53, 71, 0.36);
      background: rgba(255, 53, 71, 0.08);
      color: #f6e4e6;
      font-size: 9.5px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      padding: 4px 10px;
      cursor: pointer;
    }
    .adp-btn:hover {
      background: rgba(255, 53, 71, 0.20);
      border-color: #ff3547;
      color: #fff;
    }
    .adp-btn.is-primary {
      background: rgba(255, 53, 71, 0.22);
      border-color: #ff3547;
      color: #ff9da5;
    }
    .adp-btn.is-on {
      background: rgba(255, 53, 71, 0.30);
      border-color: #ff6b78;
      color: #fff;
    }
    .adp-tel-strip {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(84px, 1fr));
      gap: 4px;
      border-top: 1px solid rgba(255, 53, 71, 0.16);
      padding-top: 8px;
    }
    .adp-kv {
      display: flex;
      flex-direction: column;
      padding: 3px 6px;
      background: #100305;
      border: 1px solid rgba(255, 53, 71, 0.16);
    }
    .adp-k {
      font-size: 8.5px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: rgba(246, 228, 230, 0.48);
    }
    .adp-v {
      font-size: 11px;
      font-weight: 700;
      color: #ff8e98;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    /* ECS World Tab */
    .adp-ecs {
      padding: 0;
      overflow: hidden;
    }
    /* Scripts Tab */
    .adp-scripts {
      flex-direction: column;
      background: #080102;
      overflow: hidden;
    }
    .adp-script-bar {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 5px 8px;
      background: #100205;
      border-bottom: 1px solid rgba(255, 53, 71, 0.18);
      flex: 0 0 auto;
      flex-wrap: wrap;
    }
    .adp-select {
      appearance: none;
      background: #080102;
      border: 1px solid rgba(255, 53, 71, 0.34);
      color: #f6e4e6;
      font-size: 9.5px;
      padding: 3px 8px;
      outline: none;
    }
    .adp-toggle {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 9.5px;
      color: rgba(246, 228, 230, 0.78);
      cursor: pointer;
    }
    .adp-toggle input {
      accent-color: #ff3547;
    }
    .adp-script-split {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: 1.5fr 1fr;
    }
    @media (max-width: 720px) {
      .adp-script-split {
        grid-template-columns: 1fr;
        grid-template-rows: 1fr 90px;
      }
    }
    .adp-editor {
      width: 100%;
      height: 100%;
      resize: none;
      border: none;
      border-right: 1px solid rgba(255, 53, 71, 0.18);
      background: #060102;
      color: #f8dfe2;
      font-size: 10.5px;
      line-height: 1.42;
      padding: 8px 10px;
      outline: none;
      tab-size: 2;
    }
    .adp-editor:focus {
      background: #090103;
    }
    .adp-script-log {
      overflow: auto;
      padding: 6px 8px;
      background: #0a0103;
      font-size: 9.5px;
      color: rgba(246, 228, 230, 0.76);
      white-space: pre-wrap;
      word-break: break-word;
    }
    .adp-script-status {
      margin-left: auto;
      font-size: 9px;
      color: rgba(246, 228, 230, 0.56);
    }
    .adp-script-status.is-err {
      color: #ff6b78;
    }
    .adp-script-status.is-ok {
      color: #ff9ea6;
    }
  `;
  document.head.appendChild(style);
}

const SLIDER_DEFS = [
  { key: 'bpm', label: 'Heart Rate', min: 30, max: 180, step: 1, unit: ' BPM', digits: 0 },
  { key: 'pulseStrength', label: 'Pulse Strength', min: 0.2, max: 3.0, step: 0.05, unit: 'x', digits: 2 },
  { key: 'cellCount', label: 'Cell Count', min: 0, max: 1000, step: 1, unit: '', digits: 0, logCells: true },
  { key: 'viscosity', label: 'Viscosity', min: 0.0, max: 1.5, step: 0.02, unit: '', digits: 2 },
  { key: 'stiffness', label: 'Stiffness', min: 0.2, max: 2.5, step: 0.05, unit: '', digits: 2 },
  { key: 'turbulence', label: 'Turbulence', min: 0.0, max: 2.0, step: 0.05, unit: 'x', digits: 2 },
  { key: 'flowSpeed', label: 'Flow Speed', min: 0.2, max: 2.5, step: 0.05, unit: 'x', digits: 2 },
  { key: 'zoom', label: 'Zoom', min: 1.0, max: 16.0, step: 0.05, unit: 'x', digits: 2 },
];

const CELL_PRESETS = [
  { label: '5K', count: 5000 },
  { label: '50K', count: 50000 },
  { label: '250K', count: 250000 },
  { label: '500K', count: 500000 },
  { label: '1M', count: 1000000 },
];

const ANGLE_PRESETS = [0, 90, 180, 270];

function angleArrow(deg) {
  const d = ((Number(deg) % 360) + 360) % 360;
  const arrows = ['→', '↗', '↑', '↖', '←', '↙', '↓', '↘'];
  return arrows[Math.round(d / 45) % 8];
}

export class ArteryDebugPanel {
  /**
   * @param {{
   *   mountEl: HTMLElement,
   *   sim: any,
   *   params: Record<string, number>,
   *   onParamsChange?: (p: Record<string, number>) => void,
   *   onFlowAngleChange?: (deg: number) => void,
   *   onZoomChange?: (zoom: number) => void,
   *   onResetView?: () => void,
   *   onPumpBeat?: () => void,
   *   onTogglePause?: () => void,
   *   onReset?: () => void,
   *   onInjectPathogens?: (role: number, count: number) => void,
   *   onClearPathogens?: () => void,
   *   onOpenChange?: (open: boolean) => void,
   *   onMutated?: () => void,
   * }} opts
   */
  constructor(opts) {
    injectStylesOnce();
    this.mountEl = opts.mountEl;
    this.sim = opts.sim || null;
    this.params = { ...opts.params };
    this.onParamsChange = typeof opts.onParamsChange === 'function' ? opts.onParamsChange : null;
    this.onFlowAngleChange = typeof opts.onFlowAngleChange === 'function' ? opts.onFlowAngleChange : null;
    this.onZoomChange = typeof opts.onZoomChange === 'function' ? opts.onZoomChange : null;
    this.onResetView = typeof opts.onResetView === 'function' ? opts.onResetView : null;
    this.onPumpBeat = typeof opts.onPumpBeat === 'function' ? opts.onPumpBeat : null;
    this.onTogglePause = typeof opts.onTogglePause === 'function' ? opts.onTogglePause : null;
    this.onReset = typeof opts.onReset === 'function' ? opts.onReset : null;
    this.onInjectPathogens = typeof opts.onInjectPathogens === 'function' ? opts.onInjectPathogens : null;
    this.onClearPathogens = typeof opts.onClearPathogens === 'function' ? opts.onClearPathogens : null;
    this.onOpenChange = typeof opts.onOpenChange === 'function' ? opts.onOpenChange : null;
    this.onMutated = typeof opts.onMutated === 'function' ? opts.onMutated : null;

    this.open = false;
    this.activeTab = 'stream';
    this._height = DEFAULT_HEIGHT;
    this._slotId = 0;
    this._scriptDirty = false;
    this._lastScriptStatusPoll = 0;
    this._logs = [];
    this._sliderEls = {};
    this._cellPresetBtns = [];
    this._anglePresetBtns = [];
    this._telEls = {};

    this.ecsBridge = createWasmEcsBridge({
      getExports: () => (this.sim && this.sim.e ? this.sim.e : null),
      getHandle: () => (this.sim ? this.sim.handle : 0n),
      prefix: 'art_',
      onMutated: () => {
        if (this.onMutated) this.onMutated();
      },
    });
    this.ecsExplorer = null;

    this._buildDom();
    this._bindResizer();
    this._syncSlidersFromParams();
  }

  setSim(sim) {
    this.sim = sim || null;
    if (this.ecsExplorer) {
      this.ecsExplorer.refresh();
    }
    if (this.open && this.activeTab === 'scripts') {
      this._loadScriptSlot(this._slotId);
      this._refreshScriptStatus();
    }
  }

  _buildDom() {
    const root = el('section', 'adp-root');
    root.setAttribute('aria-label', 'Artery ECS debug panel');
    root.style.setProperty('--debug-h', `${this._height}px`);
    this.root = root;

    const resizer = el('div', 'adp-resizer');
    resizer.setAttribute('role', 'separator');
    resizer.setAttribute('aria-orientation', 'horizontal');
    resizer.title = 'Drag to resize (double-click to reset)';
    this.resizer = resizer;
    root.appendChild(resizer);

    // Tab bar
    const bar = el('div', 'adp-bar');
    this._tabBtns = {};
    for (const [id, label] of [
      ['stream', 'Stream'],
      ['ecs', 'ECS World'],
      ['scripts', 'Scripts'],
    ]) {
      const btn = el('button', `adp-tab${id === this.activeTab ? ' is-active' : ''}`, label);
      btn.type = 'button';
      btn.addEventListener('click', () => this.setTab(id));
      bar.appendChild(btn);
      this._tabBtns[id] = btn;
    }

    this._barMeta = el('span', 'adp-bar-meta', 'READY');
    bar.appendChild(this._barMeta);

    const closeBtn = el('button', 'adp-close', '[x]');
    closeBtn.type = 'button';
    closeBtn.title = 'Close debug panel (D)';
    closeBtn.addEventListener('click', () => this.setOpen(false));
    bar.appendChild(closeBtn);
    root.appendChild(bar);

    const body = el('div', 'adp-body');
    root.appendChild(body);

    // Pane 1: Stream
    const streamPane = el('div', 'adp-pane adp-stream is-active');
    const grid = el('div', 'adp-stream-grid');
    for (const def of SLIDER_DEFS) {
      const row = el('label', 'adp-slider-row');
      const head = el('div', 'adp-slider-head');
      const name = el('span', '', def.label);
      const val = el('span', 'adp-slider-val', '');
      head.appendChild(name);
      head.appendChild(val);

      const input = /** @type {HTMLInputElement} */ (document.createElement('input'));
      input.type = 'range';
      input.className = 'adp-range';
      input.min = String(def.min);
      input.max = String(def.max);
      input.step = String(def.step);
      input.value = def.logCells
        ? String(cellCountToSlider(this.params[def.key] ?? 50000))
        : String(this.params[def.key] ?? def.min);
      input.addEventListener('input', () => {
        const rawSlider = Number(input.value);
        const nextVal = def.logCells ? sliderToCellCount(rawSlider) : rawSlider;
        this.params[def.key] = nextVal;
        if (def.logCells) {
          val.textContent = fmtCells(nextVal);
          for (const item of this._cellPresetBtns) {
            item.btn.classList.toggle('is-on', Math.abs(item.count - nextVal) < 1);
          }
        } else {
          val.textContent = `${def.digits === 0 ? Math.round(nextVal) : nextVal.toFixed(def.key === 'zoom' && nextVal >= 10 ? 1 : def.digits)}${def.unit}`;
        }
        if (def.key === 'zoom') {
          if (this.onZoomChange) this.onZoomChange(nextVal);
        } else if (this.onParamsChange) {
          this.onParamsChange({ ...this.params });
        }
      });

      row.appendChild(head);
      row.appendChild(input);
      grid.appendChild(row);
      this._sliderEls[def.key] = { input, val, def };
    }
    streamPane.appendChild(grid);

    const cellPresetRow = el('div', 'adp-flow-presets');
    for (const preset of CELL_PRESETS) {
      const cBtn = el('button', 'adp-preset-btn', preset.label);
      cBtn.type = 'button';
      cBtn.addEventListener('click', () => {
        this.params.cellCount = preset.count;
        this._syncSlidersFromParams();
        if (this.onParamsChange) this.onParamsChange({ ...this.params });
      });
      cellPresetRow.appendChild(cBtn);
      this._cellPresetBtns.push({ count: preset.count, btn: cBtn });
    }
    streamPane.appendChild(cellPresetRow);

    const flowRow = el('div', 'adp-flow-row');
    const flowWrap = el('label', 'adp-slider-row');
    const flowHead = el('div', 'adp-slider-head');
    flowHead.appendChild(el('span', '', 'Flow Direction'));
    const flowVal = el('span', 'adp-slider-val', '180° ←');
    flowHead.appendChild(flowVal);
    const flowInput = /** @type {HTMLInputElement} */ (document.createElement('input'));
    flowInput.type = 'range';
    flowInput.className = 'adp-range';
    flowInput.min = '0';
    flowInput.max = '360';
    flowInput.step = '1';
    flowInput.value = String(this.params.flowAngleDeg ?? 180);
    const applyFlowAngle = (deg) => {
      const wrapped = ((Math.round(Number(deg) || 0) % 360) + 360) % 360;
      this.params.flowAngleDeg = wrapped;
      flowInput.value = String(wrapped);
      flowVal.textContent = `${wrapped}° ${angleArrow(wrapped)}`;
      for (const item of this._anglePresetBtns) {
        item.btn.classList.toggle('is-on', item.deg === wrapped);
      }
      if (this.onFlowAngleChange) this.onFlowAngleChange(wrapped);
    };
    flowInput.addEventListener('input', () => applyFlowAngle(Number(flowInput.value)));
    flowWrap.appendChild(flowHead);
    flowWrap.appendChild(flowInput);
    this._flowInput = flowInput;
    this._flowVal = flowVal;

    const presets = el('div', 'adp-flow-presets');
    for (const deg of ANGLE_PRESETS) {
      const pBtn = el('button', 'adp-preset-btn', `${deg}°`);
      pBtn.type = 'button';
      pBtn.addEventListener('click', () => applyFlowAngle(deg));
      presets.appendChild(pBtn);
      this._anglePresetBtns.push({ deg, btn: pBtn });
    }
    flowRow.appendChild(flowWrap);
    flowRow.appendChild(presets);
    streamPane.appendChild(flowRow);

    const actions = el('div', 'adp-actions');
    const pumpBtn = el('button', 'adp-btn is-primary', 'Pump Beat');
    pumpBtn.type = 'button';
    pumpBtn.addEventListener('click', () => {
      if (this.onPumpBeat) this.onPumpBeat();
    });

    this._pauseBtn = el('button', 'adp-btn', 'Pause');
    this._pauseBtn.type = 'button';
    this._pauseBtn.addEventListener('click', () => {
      if (this.onTogglePause) this.onTogglePause();
    });

    const resetViewBtn = el('button', 'adp-btn', 'Reset View');
    resetViewBtn.type = 'button';
    resetViewBtn.addEventListener('click', () => {
      if (this.onResetView) this.onResetView();
    });

    const resetBtn = el('button', 'adp-btn', 'Reset');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', () => {
      if (this.onReset) this.onReset();
    });

    const addVirBtn = el('button', 'adp-btn', '+ Viruses');
    addVirBtn.type = 'button';
    addVirBtn.addEventListener('click', () => {
      if (this.onInjectPathogens) this.onInjectPathogens(3, 8);
    });

    const addBacBtn = el('button', 'adp-btn', '+ Bacteria');
    addBacBtn.type = 'button';
    addBacBtn.addEventListener('click', () => {
      if (this.onInjectPathogens) this.onInjectPathogens(4, 8);
    });

    const addWbcBtn = el('button', 'adp-btn', '+ WBC');
    addWbcBtn.type = 'button';
    addWbcBtn.addEventListener('click', () => {
      if (this.onInjectPathogens) this.onInjectPathogens(2, 12);
    });

    const clearPathBtn = el('button', 'adp-btn', 'Clear Pathogens');
    clearPathBtn.type = 'button';
    clearPathBtn.addEventListener('click', () => {
      if (this.onClearPathogens) this.onClearPathogens();
    });

    actions.appendChild(pumpBtn);
    actions.appendChild(this._pauseBtn);
    actions.appendChild(resetViewBtn);
    actions.appendChild(resetBtn);
    actions.appendChild(addVirBtn);
    actions.appendChild(addBacBtn);
    actions.appendChild(addWbcBtn);
    actions.appendChild(clearPathBtn);
    streamPane.appendChild(actions);

    const telStrip = el('div', 'adp-tel-strip');
    for (const [k, label] of [
      ['bpm', 'BPM'],
      ['mmhg', 'mmHg'],
      ['rbc', 'RBC'],
      ['plt', 'PLT'],
      ['wbc', 'WBC'],
      ['vir', 'VIR'],
      ['bac', 'BAC'],
      ['density', 'Avg Dens'],
      ['speed', 'Avg Spd'],
      ['fps', 'FPS'],
      ['ecsms', 'ECS ms'],
    ]) {
      const cell = el('div', 'adp-kv');
      cell.appendChild(el('span', 'adp-k', label));
      const v = el('span', 'adp-v', '--');
      cell.appendChild(v);
      telStrip.appendChild(cell);
      this._telEls[k] = v;
    }
    streamPane.appendChild(telStrip);
    body.appendChild(streamPane);

    // Pane 2: ECS World
    const ecsPane = el('div', 'adp-pane adp-ecs');
    this.ecsExplorer = new EcsWorldExplorer({
      containerEl: ecsPane,
      bridge: this.ecsBridge,
      accent: '#ff3547',
      onStatus: (msg) => {
        if (this._barMeta && msg) this._barMeta.textContent = String(msg).slice(0, 64);
      },
    });
    body.appendChild(ecsPane);

    // Pane 3: Scripts
    const scriptsPane = el('div', 'adp-pane adp-scripts');
    const sBar = el('div', 'adp-script-bar');

    const slotSel = /** @type {HTMLSelectElement} */ (document.createElement('select'));
    slotSel.className = 'adp-select';
    for (let i = 0; i < 3; i++) {
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = `Slot ${i}`;
      slotSel.appendChild(opt);
    }
    slotSel.addEventListener('change', () => {
      this._slotId = Number(slotSel.value) || 0;
      this._scriptDirty = false;
      this._loadScriptSlot(this._slotId);
    });
    this._slotSel = slotSel;

    const enableWrap = el('label', 'adp-toggle');
    const enableCb = /** @type {HTMLInputElement} */ (document.createElement('input'));
    enableCb.type = 'checkbox';
    enableCb.checked = true;
    enableCb.addEventListener('change', () => {
      if (this.sim && typeof this.sim.scriptSetEnabled === 'function') {
        const ok = this.sim.scriptSetEnabled(this._slotId, enableCb.checked);
        this._appendLog(`slot ${this._slotId} ${enableCb.checked ? 'enabled' : 'disabled'}: ${ok ? 'ok' : 'unavailable'}`);
        this._refreshScriptStatus();
      }
    });
    this._scriptEnableCb = enableCb;
    enableWrap.appendChild(enableCb);
    enableWrap.appendChild(document.createTextNode('Enabled'));

    const applyBtn = el('button', 'adp-btn is-primary', 'Apply');
    applyBtn.type = 'button';
    applyBtn.addEventListener('click', () => this._applyScript());

    const reloadBtn = el('button', 'adp-btn', 'Refresh');
    reloadBtn.type = 'button';
    reloadBtn.addEventListener('click', () => {
      this._scriptDirty = false;
      this._loadScriptSlot(this._slotId);
      this._refreshScriptStatus();
    });

    this._scriptStatusEl = el('span', 'adp-script-status', 'idle');

    sBar.appendChild(slotSel);
    sBar.appendChild(enableWrap);
    sBar.appendChild(applyBtn);
    sBar.appendChild(reloadBtn);
    sBar.appendChild(this._scriptStatusEl);
    scriptsPane.appendChild(sBar);

    const split = el('div', 'adp-script-split');
    const editor = /** @type {HTMLTextAreaElement} */ (document.createElement('textarea'));
    editor.className = 'adp-editor';
    editor.spellcheck = false;
    editor.placeholder = '// PlasmaScript source (select a slot or edit and click Apply)';
    editor.addEventListener('input', () => {
      this._scriptDirty = true;
    });
    editor.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        this._applyScript();
      }
    });
    this._scriptEditor = editor;

    this._scriptLog = el('div', 'adp-script-log', 'PlasmaScript log ready.');
    split.appendChild(editor);
    split.appendChild(this._scriptLog);
    scriptsPane.appendChild(split);
    body.appendChild(scriptsPane);

    this._panes = {
      stream: streamPane,
      ecs: ecsPane,
      scripts: scriptsPane,
    };

    this.mountEl.appendChild(root);
  }

  _bindResizer() {
    let dragging = false;
    let startY = 0;
    let startH = DEFAULT_HEIGHT;

    const applyHeight = (h) => {
      const maxH = Math.max(MIN_HEIGHT, Math.round(window.innerHeight * MAX_HEIGHT_RATIO));
      const clamped = Math.max(MIN_HEIGHT, Math.min(maxH, Math.round(h)));
      this._height = clamped;
      this.root.style.setProperty('--debug-h', `${clamped}px`);
      document.documentElement.style.setProperty('--debug-h', `${clamped}px`);
    };

    this.resizer.addEventListener('pointerdown', (e) => {
      dragging = true;
      startY = e.clientY;
      startH = this.root.getBoundingClientRect().height || this._height;
      this.resizer.classList.add('is-dragging');
      this.resizer.setPointerCapture(e.pointerId);
      e.preventDefault();
    });

    this.resizer.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      applyHeight(startH + (startY - e.clientY));
    });

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      this.resizer.classList.remove('is-dragging');
    };
    this.resizer.addEventListener('pointerup', endDrag);
    this.resizer.addEventListener('pointercancel', endDrag);
    this.resizer.addEventListener('dblclick', () => applyHeight(DEFAULT_HEIGHT));
  }

  _syncSlidersFromParams() {
    for (const def of SLIDER_DEFS) {
      const entry = this._sliderEls[def.key];
      if (!entry) continue;
      const v = this.params[def.key];
      if (v === undefined) continue;
      if (def.logCells) {
        entry.input.value = String(cellCountToSlider(v));
        entry.val.textContent = fmtCells(v);
      } else {
        entry.input.value = String(v);
        entry.val.textContent = `${def.digits === 0 ? Math.round(v) : Number(v).toFixed(def.key === 'zoom' && Number(v) >= 10 ? 1 : def.digits)}${def.unit}`;
      }
    }
    const cellCnt = Math.round(Number(this.params.cellCount) || 0);
    for (const item of this._cellPresetBtns) {
      item.btn.classList.toggle('is-on', Math.abs(item.count - cellCnt) < 1);
    }
    if (this._flowInput && this._flowVal) {
      const deg = ((Math.round(Number(this.params.flowAngleDeg) || 0) % 360) + 360) % 360;
      this._flowInput.value = String(deg);
      this._flowVal.textContent = `${deg}° ${angleArrow(deg)}`;
      for (const item of this._anglePresetBtns) {
        item.btn.classList.toggle('is-on', item.deg === deg);
      }
    }
  }

  setZoomBounds(minZ, maxZ, currentZ) {
    const entry = this._sliderEls.zoom;
    if (!entry) return;
    const lo = Number.isFinite(minZ) ? minZ : 1.0;
    const hi = Number.isFinite(maxZ) ? Math.max(lo + 0.1, maxZ) : 5.0;
    const step = hi >= 30 ? 0.25 : hi >= 12 ? 0.1 : 0.05;
    entry.input.min = String(lo);
    entry.input.max = String(hi);
    entry.input.step = String(step);
    entry.def.min = lo;
    entry.def.max = hi;
    entry.def.step = step;
    if (currentZ !== undefined) {
      const clamped = Math.max(lo, Math.min(hi, Number(currentZ) || lo));
      this.params.zoom = clamped;
      entry.input.value = String(clamped);
      entry.val.textContent = `${clamped.toFixed(clamped >= 10 ? 1 : 2)}x`;
    }
  }

  setParams(nextParams) {
    this.params = { ...this.params, ...nextParams };
    this._syncSlidersFromParams();
  }

  setOpen(open) {
    const next = Boolean(open);
    if (next === this.open) return;
    this.open = next;
    this.root.classList.toggle('is-open', next);
    document.body.classList.toggle('debug-open', next);
    document.documentElement.style.setProperty('--debug-h', `${this._height}px`);
    if (this.ecsExplorer) {
      this.ecsExplorer.setActive(next && this.activeTab === 'ecs');
    }
    if (next && this.activeTab === 'scripts') {
      this._loadScriptSlot(this._slotId);
      this._refreshScriptStatus();
    }
    if (this.onOpenChange) this.onOpenChange(next);
  }

  toggle() {
    this.setOpen(!this.open);
  }

  isOpen() {
    return this.open;
  }

  getHeight() {
    return this.open ? (this.root.getBoundingClientRect().height || this._height) : 0;
  }

  setTab(tabId) {
    if (!this._panes[tabId]) return;
    this.activeTab = tabId;
    for (const [id, btn] of Object.entries(this._tabBtns)) {
      btn.classList.toggle('is-active', id === tabId);
    }
    for (const [id, pane] of Object.entries(this._panes)) {
      pane.classList.toggle('is-active', id === tabId);
    }
    if (this.ecsExplorer) {
      this.ecsExplorer.setActive(this.open && tabId === 'ecs');
    }
    if (this.open && tabId === 'scripts') {
      this._loadScriptSlot(this._slotId);
      this._refreshScriptStatus();
    }
  }

  /**
   * Open ECS World tab and select a hovered cell by entity index or raw id.
   * @param {number|string|bigint} entityIdx
   */
  selectEntity(entityIdx) {
    if (entityIdx === null || entityIdx === undefined || Number(entityIdx) < 0) return;
    if (!this.open) this.setOpen(true);
    this.setTab('ecs');
    if (!this.ecsExplorer || !this.ecsBridge.isSupported()) return;

    const targetIdx = Number(entityIdx);
    const direct = this.ecsBridge.readEntity(targetIdx);
    if (direct && direct.alive) {
      this.ecsExplorer.selectEntity(direct.raw);
      return;
    }

    // Fallback: match entity index across archetypes when generation bits are non-zero.
    const summary = this.ecsBridge.readSummary();
    if (summary && Array.isArray(summary.archetypes)) {
      for (const arch of summary.archetypes) {
        const count = Number(arch.count) || 0;
        const pageSize = 100;
        for (let off = 0; off < count; off += pageSize) {
          const page = this.ecsBridge.readArchetype(arch.id, off, pageSize);
          if (!page || !Array.isArray(page.entities)) break;
          for (const ent of page.entities) {
            const idx = ent.index !== undefined ? Number(ent.index) : Number(BigInt(ent.raw) & 0xffffffffn);
            if (idx === targetIdx) {
              this.ecsExplorer.selectEntity(ent.raw);
              return;
            }
          }
        }
      }
    }
    this.ecsExplorer.selectEntity(targetIdx);
  }

  _appendLog(line) {
    const ts = new Date().toLocaleTimeString([], { hour12: false });
    this._logs.push(`[${ts}] ${line}`);
    if (this._logs.length > 60) this._logs.shift();
    if (this._scriptLog) {
      this._scriptLog.textContent = this._logs.join('\n');
      this._scriptLog.scrollTop = this._scriptLog.scrollHeight;
    }
  }

  _loadScriptSlot(slotId) {
    if (!this.sim || typeof this.sim.scriptReadSource !== 'function') {
      this._scriptEditor.value = '';
      this._scriptStatusEl.textContent = 'no script ABI';
      return;
    }
    const src = this.sim.scriptReadSource(slotId);
    if (!this._scriptDirty) {
      this._scriptEditor.value = src || '';
    }
  }

  _applyScript() {
    if (!this.sim || typeof this.sim.scriptUpsert !== 'function') {
      this._scriptStatusEl.textContent = 'no script ABI';
      this._scriptStatusEl.className = 'adp-script-status is-err';
      return;
    }
    const src = this._scriptEditor.value;
    const enabled = this._scriptEnableCb.checked;
    const ok = this.sim.scriptUpsert(this._slotId, enabled, src);
    this._scriptDirty = false;
    this._appendLog(`apply slot ${this._slotId} (${src.length} B): ${ok ? 'ok' : 'error'}`);
    this._scriptStatusEl.textContent = ok ? 'applied' : 'rejected';
    this._scriptStatusEl.className = `adp-script-status ${ok ? 'is-ok' : 'is-err'}`;
    this._refreshScriptStatus();
    if (this.onMutated) this.onMutated();
  }

  _refreshScriptStatus() {
    if (!this.sim || typeof this.sim.scriptReadStatus !== 'function') return;
    const status = this.sim.scriptReadStatus();
    if (!status) return;
    if (Array.isArray(status.slots)) {
      const slot = status.slots.find((s) => Number(s.id ?? s.slot) === this._slotId);
      if (slot) {
        this._scriptEnableCb.checked = Boolean(slot.enabled);
        const err = slot.error || slot.last_error || '';
        if (err) {
          this._scriptStatusEl.textContent = String(err).slice(0, 48);
          this._scriptStatusEl.className = 'adp-script-status is-err';
        } else {
          const ticks = slot.runs ?? slot.ticks ?? 0;
          this._scriptStatusEl.textContent = `ok · runs=${ticks}`;
          this._scriptStatusEl.className = 'adp-script-status is-ok';
        }
      }
    } else if (status.last_error) {
      this._scriptStatusEl.textContent = String(status.last_error).slice(0, 48);
      this._scriptStatusEl.className = 'adp-script-status is-err';
    }
  }

  /**
   * Update live telemetry strip (called from rAF loop, lightweight DOM writes).
   * @param {Float32Array} tel
   * @param {{ fps: number, ecsMs: number, paused: boolean, pathogens?: { viruses: number, bacteria: number } }} stats
   */
  updateTelemetry(tel, stats) {
    if (!this.open || !tel) return;
    const paused = Boolean(stats && stats.paused);
    if (this._pauseBtn) {
      this._pauseBtn.textContent = paused ? 'Resume' : 'Pause';
      this._pauseBtn.classList.toggle('is-on', paused);
    }

    const bpm = Math.round(tel[2] || 0);
    const mmhg = Math.round(tel[5] || 0);
    const count = Math.round(tel[6] || 0);
    if (this._barMeta) {
      this._barMeta.textContent = `${bpm} BPM · ${mmhg} mmHg · ${count} cells · ${Math.round(stats.fps || 0)} fps`;
    }

    if (this.activeTab === 'stream') {
      this._telEls.bpm.textContent = String(bpm);
      this._telEls.mmhg.textContent = String(mmhg);
      this._telEls.rbc.textContent = String(Math.round(tel[7] || 0));
      this._telEls.wbc.textContent = String(Math.round(tel[8] || 0));
      this._telEls.plt.textContent = String(Math.round(tel[9] || 0));
      if (this._telEls.vir) this._telEls.vir.textContent = String(stats.pathogens?.viruses ?? 0);
      if (this._telEls.bac) this._telEls.bac.textContent = String(stats.pathogens?.bacteria ?? 0);
      this._telEls.density.textContent = fmt(tel[11], 2);
      this._telEls.speed.textContent = fmt(tel[10], 2);
      this._telEls.fps.textContent = String(Math.round(stats.fps || 0));
      this._telEls.ecsms.textContent = `${fmt(stats.ecsMs, 2)}`;
    } else if (this.activeTab === 'scripts') {
      const now = performance.now();
      if (now - this._lastScriptStatusPoll > 600) {
        this._lastScriptStatusPoll = now;
        this._refreshScriptStatus();
      }
    }
  }

  dispose() {
    if (this.ecsExplorer && typeof this.ecsExplorer.dispose === 'function') {
      this.ecsExplorer.dispose();
    }
    this.ecsBridge.dispose();
    if (this.root && this.root.parentNode) {
      this.root.parentNode.removeChild(this.root);
    }
  }
}
