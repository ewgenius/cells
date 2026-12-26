// Robot 3D — Minimal monospace bottom-stripe debug panel
// 3 tabs: ECS (telemetry, tables, selected entity), World Tree (EcsWorldExplorer), PlasmaScript (3 slots).

import {
  BODY_STRIDE,
  JOINT_STRIDE,
  SENSOR_STRIDE,
  MODULE_STRIDE,
  BODY_ROLES,
  LIMB_GROUPS,
  ROBOT_MODES,
  SENSOR_KINDS,
  MODULE_KINDS,
  JOINT_DEFS,
} from './robot_constants.js';
import { EcsWorldExplorer } from './ecs_explorer.js';

const STYLE_ID = 'robot-dp-styles';
const MONO_FONT = '"OpenMono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';
const RAD2DEG = 180 / Math.PI;
const SPARKLINE_SAMPLES = 96;

const DEFAULT_SCRIPT_SLOTS = [
  { id: 0, name: 'Balance Reflex', enabled: false },
  { id: 1, name: 'Lidar React', enabled: false },
  { id: 2, name: 'Demo Sequence', enabled: false },
];

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function fmt(v, d = 2) {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(d) : '0.00';
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function safeName(arr, idx, fallback) {
  if (Array.isArray(arr) && idx >= 0 && idx < arr.length && arr[idx] !== undefined) {
    return String(arr[idx]);
  }
  return fallback;
}

function injectStylesOnce() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .rdp-shell {
      position: relative;
      width: 100%;
      height: 100%;
      min-height: 0;
      display: flex;
      flex-direction: column;
      background: #06090e;
      color: #eef4fa;
      font-family: ${MONO_FONT};
      font-size: 10px;
      user-select: text;
      -webkit-user-select: text;
    }
    .rdp-shell.is-hidden { display: none; }
    .rdp-shell *, .rdp-shell *::before, .rdp-shell *::after {
      box-sizing: border-box;
      border-radius: 0;
    }
    .rdp-modebar {
      display: flex;
      align-items: center;
      height: 26px;
      flex: 0 0 26px;
      background: #04060a;
      border-bottom: 1px solid rgba(255, 184, 77, 0.22);
      user-select: none;
      -webkit-user-select: none;
    }
    .rdp-mode-btn {
      appearance: none;
      border: none;
      border-right: 1px solid rgba(148, 178, 214, 0.14);
      border-bottom: 2px solid transparent;
      background: transparent;
      color: rgba(238, 244, 250, 0.56);
      font-family: inherit;
      font-size: 9.5px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      padding: 0 12px;
      height: 100%;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .rdp-mode-btn:hover {
      color: #eef4fa;
      background: rgba(255, 184, 77, 0.06);
    }
    .rdp-mode-btn.active {
      color: #ffd596;
      border-bottom-color: #ffb84d;
      background: rgba(255, 184, 77, 0.10);
    }
    .rdp-err-dot {
      display: none;
      width: 5px;
      height: 5px;
      background: #ff5d73;
    }
    .rdp-err-dot.show { display: inline-block; }
    .rdp-meta {
      margin-left: auto;
      padding-right: 10px;
      font-size: 9px;
      color: rgba(238, 244, 250, 0.55);
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    .rdp-close-btn {
      appearance: none;
      border: none;
      border-left: 1px solid rgba(148, 178, 214, 0.16);
      background: transparent;
      color: rgba(238, 244, 250, 0.65);
      font-family: inherit;
      font-size: 13px;
      line-height: 1;
      width: 28px;
      height: 100%;
      cursor: pointer;
    }
    .rdp-close-btn:hover {
      color: #fff;
      background: rgba(255, 93, 115, 0.24);
    }

    .rdp-ecs-grid {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: 1.05fr 1.25fr 0.92fr;
      overflow: hidden;
    }
    .rdp-ecs-grid.is-hidden,
    .rdp-tree-root.is-hidden,
    .rdp-ps-grid.is-hidden {
      display: none;
    }
    .rdp-tree-root {
      flex: 1 1 auto;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .rdp-col {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      padding: 7px 10px;
      border-right: 1px solid rgba(148, 178, 214, 0.14);
      overflow: hidden;
    }
    .rdp-col:last-child { border-right: none; }
    .rdp-hdr {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-bottom: 5px;
      font-size: 8.5px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: rgba(255, 184, 77, 0.90);
      flex: 0 0 auto;
    }
    .rdp-kv-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 3px 8px;
      padding-bottom: 5px;
      border-bottom: 1px solid rgba(148, 178, 214, 0.12);
      flex: 0 0 auto;
    }
    .rdp-kv {
      display: flex;
      flex-direction: column;
      min-width: 0;
      font-variant-numeric: tabular-nums;
    }
    .rdp-k {
      font-size: 7.2px;
      letter-spacing: 0.06em;
      color: rgba(238, 244, 250, 0.46);
    }
    .rdp-v {
      font-size: 9.8px;
      font-weight: 700;
      color: #eef4fa;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .rdp-v.amber { color: #ffb84d; }
    .rdp-v.cyan { color: #38d6f5; }
    .rdp-v.good { color: #5be09d; }
    .rdp-spark {
      width: 100%;
      height: 30px;
      margin-top: 5px;
      background: rgba(255, 184, 77, 0.03);
      border-bottom: 1px solid rgba(255, 184, 77, 0.18);
      flex: 0 0 auto;
    }
    .rdp-sub-tabs {
      display: inline-flex;
      gap: 3px;
    }
    .rdp-mini-btn {
      appearance: none;
      border: 1px solid rgba(148, 178, 214, 0.22);
      background: transparent;
      color: rgba(238, 244, 250, 0.62);
      font-family: inherit;
      font-size: 8px;
      font-weight: 700;
      padding: 1px 5px;
      cursor: pointer;
    }
    .rdp-mini-btn:hover { color: #fff; border-color: rgba(255, 184, 77, 0.55); }
    .rdp-mini-btn.active {
      color: #ffd596;
      border-color: #ffb84d;
      background: rgba(255, 184, 77, 0.14);
    }
    .rdp-table-wrap {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      margin-top: 4px;
    }
    .rdp-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 8.6px;
      font-variant-numeric: tabular-nums;
    }
    .rdp-table th {
      position: sticky;
      top: 0;
      background: #06090e;
      text-align: left;
      font-size: 7.4px;
      font-weight: 700;
      color: rgba(238, 244, 250, 0.48);
      padding: 2px 4px;
      border-bottom: 1px solid rgba(148, 178, 214, 0.16);
      letter-spacing: 0.05em;
    }
    .rdp-table td {
      padding: 2px 4px;
      border-bottom: 1px solid rgba(148, 178, 214, 0.06);
      color: rgba(238, 244, 250, 0.86);
      white-space: nowrap;
    }
    .rdp-table tr.is-clickable { cursor: pointer; }
    .rdp-table tr.is-clickable:hover td { background: rgba(56, 214, 245, 0.06); }
    .rdp-table tr.is-selected td {
      background: rgba(56, 214, 245, 0.14);
      color: #d8f8ff;
    }
    .rdp-cues-wrap {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      margin-top: 5px;
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 8.3px;
      font-variant-numeric: tabular-nums;
    }
    .rdp-cue-row {
      display: grid;
      grid-template-columns: 48px 34px 44px 1fr;
      gap: 5px;
      padding: 1px 0;
      border-bottom: 1px solid rgba(148, 178, 214, 0.06);
    }
    .rdp-cue-kind { font-weight: 700; color: #38d6f5; }
    .rdp-insp-list {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 8.8px;
      font-variant-numeric: tabular-nums;
    }
    .rdp-insp-row {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      padding: 2px 0;
      border-bottom: 1px solid rgba(148, 178, 214, 0.08);
    }
    .rdp-insp-k { color: rgba(238, 244, 250, 0.50); }
    .rdp-insp-v { color: #eef4fa; text-align: right; }
    .rdp-empty {
      color: rgba(238, 244, 250, 0.44);
      font-style: italic;
      padding: 6px 0;
      font-size: 8.5px;
    }

    /* PlasmaScript tab */
    .rdp-ps-grid {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(175px, 0.65fr) minmax(280px, 1.55fr) minmax(185px, 0.8fr);
      overflow: hidden;
    }
    .rdp-ps-slot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 6px;
      border-bottom: 1px solid rgba(148, 178, 214, 0.10);
      cursor: pointer;
    }
    .rdp-ps-slot:hover { background: rgba(255, 184, 77, 0.05); }
    .rdp-ps-slot.is-selected {
      background: rgba(255, 184, 77, 0.12);
      border-left: 2px solid #ffb84d;
      padding-left: 4px;
    }
    .rdp-ps-slot-main { min-width: 0; flex: 1 1 auto; }
    .rdp-ps-slot-name {
      display: flex;
      align-items: center;
      gap: 5px;
      font-size: 9.2px;
      font-weight: 700;
      color: #eef4fa;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .rdp-ps-slot.has-error .rdp-err-dot { display: inline-block; }
    .rdp-ps-slot-meta {
      font-size: 7.8px;
      color: rgba(238, 244, 250, 0.50);
      margin-top: 2px;
      font-variant-numeric: tabular-nums;
    }
    .rdp-ps-toggle {
      appearance: none;
      border: 1px solid rgba(148, 178, 214, 0.24);
      background: transparent;
      color: rgba(238, 244, 250, 0.62);
      font-family: inherit;
      font-size: 8px;
      font-weight: 700;
      padding: 2px 6px;
      cursor: pointer;
    }
    .rdp-ps-toggle.is-on {
      border-color: rgba(91, 224, 157, 0.58);
      background: rgba(91, 224, 157, 0.15);
      color: #c8ffe4;
    }
    .rdp-ps-ed-hdr {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 5px;
      flex: 0 0 auto;
    }
    .rdp-ps-ed-title {
      font-size: 9.5px;
      font-weight: 700;
      color: #eef4fa;
    }
    .rdp-ps-dirty {
      display: none;
      font-size: 8.2px;
      color: #ffb84d;
      font-weight: 700;
    }
    .rdp-ps-dirty.show { display: inline; }
    .rdp-ps-actions {
      margin-left: auto;
      display: inline-flex;
      gap: 5px;
    }
    .rdp-btn {
      appearance: none;
      border: 1px solid rgba(148, 178, 214, 0.28);
      background: transparent;
      color: rgba(238, 244, 250, 0.86);
      font-family: inherit;
      font-size: 8.5px;
      font-weight: 700;
      padding: 2px 7px;
      cursor: pointer;
    }
    .rdp-btn:hover:not(:disabled) {
      border-color: #ffb84d;
      background: rgba(255, 184, 77, 0.14);
      color: #fff;
    }
    .rdp-btn.apply {
      border-color: rgba(255, 184, 77, 0.62);
      color: #ffe2b3;
      background: rgba(255, 184, 77, 0.14);
    }
    .rdp-btn:disabled { opacity: 0.4; cursor: default; }
    .rdp-ps-err {
      display: none;
      padding: 4px 6px;
      margin-bottom: 5px;
      border-left: 2px solid #ff5d73;
      background: rgba(255, 93, 115, 0.12);
      color: #ffd0d8;
      font-size: 8.3px;
      white-space: pre-wrap;
      word-break: break-word;
      flex: 0 0 auto;
    }
    .rdp-ps-err.show { display: block; }
    .rdp-ps-editor {
      flex: 1 1 auto;
      min-height: 60px;
      width: 100%;
      resize: none;
      padding: 6px 8px;
      border: 1px solid rgba(148, 178, 214, 0.20);
      background: #030508;
      color: #eef4fa;
      font-family: ${MONO_FONT};
      font-size: 9.8px;
      line-height: 1.42;
      tab-size: 2;
      outline: none;
    }
    .rdp-ps-editor:focus { border-color: #ffb84d; }
    .rdp-ps-chips {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      padding-bottom: 5px;
      margin-bottom: 5px;
      border-bottom: 1px solid rgba(148, 178, 214, 0.14);
      flex: 0 0 auto;
    }
    .rdp-ps-logs {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 8.3px;
      color: rgba(238, 244, 250, 0.78);
    }
    .rdp-ps-log-line {
      border-bottom: 1px solid rgba(148, 178, 214, 0.06);
      padding-bottom: 1px;
      white-space: pre-wrap;
      word-break: break-word;
    }

    @media (max-width: 900px) {
      .rdp-ecs-grid,
      .rdp-ps-grid {
        grid-template-columns: 1fr 1fr;
        overflow-y: auto;
      }
      .rdp-col:nth-child(3) {
        grid-column: 1 / -1;
        border-right: none;
        border-top: 1px solid rgba(148, 178, 214, 0.14);
        min-height: 110px;
      }
    }
    @media (max-width: 640px) {
      .rdp-ecs-grid,
      .rdp-ps-grid {
        display: flex;
        flex-direction: column;
        overflow-y: auto;
      }
      .rdp-col {
        border-right: none;
        border-bottom: 1px solid rgba(148, 178, 214, 0.14);
        flex: 0 0 auto;
      }
      .rdp-ps-editor { min-height: 120px; }
    }
  `;
  document.head.appendChild(style);
}

export class RobotDebugPanel {
  constructor({
    containerEl,
    ecsBridge = null,
    onScriptToggle = null,
    onScriptUpsert = null,
    onScriptReadSource = null,
    onRequestStatus = null,
    onSelectBody = null,
    onClose = null,
    onResize = null,
  } = {}) {
    this.containerEl = containerEl;
    this.ecsBridge = ecsBridge || null;
    this.onScriptToggle = typeof onScriptToggle === 'function' ? onScriptToggle : null;
    this.onScriptUpsert = typeof onScriptUpsert === 'function' ? onScriptUpsert : null;
    this.onScriptReadSource = typeof onScriptReadSource === 'function' ? onScriptReadSource : null;
    this.onRequestStatus = typeof onRequestStatus === 'function' ? onRequestStatus : null;
    this.onSelectBody = typeof onSelectBody === 'function' ? onSelectBody : null;
    this.onClose = typeof onClose === 'function' ? onClose : null;
    this.onResize = typeof onResize === 'function' ? onResize : null;

    this._open = false;
    this._viewMode = 'ecs'; // 'ecs' | 'tree' | 'script'
    this._tableMode = 'bodies'; // 'bodies' | 'joints' | 'sensors' | 'modules'
    this._selectedBodyIdx = -1;
    this._explorer = null;

    this._ecsHist = new Float32Array(SPARKLINE_SAMPLES);
    this._histHead = 0;
    this._histCount = 0;
    this._lastCueSig = '';

    this._scriptStatus = null;
    this._selectedSlotId = 0;
    this._dirtySlots = new Set();
    this._draftSources = new Map();
    this._psSlotRefs = new Map();
    this._psLogSig = '';

    this._kvRefs = {};
    this._tableBtns = {};

    injectStylesOnce();
    this._mount();
  }

  _mount() {
    if (!this.containerEl || typeof document === 'undefined') return;
    const shell = el('div', 'rdp-shell is-hidden');
    this._shell = shell;

    // Mode bar
    const modebar = el('div', 'rdp-modebar');
    this._modeEcsBtn = el('button', 'rdp-mode-btn active', 'ECS');
    this._modeEcsBtn.type = 'button';
    this._modeEcsBtn.addEventListener('click', () => this.setViewMode('ecs'));

    this._modeTreeBtn = el('button', 'rdp-mode-btn', 'World Tree');
    this._modeTreeBtn.type = 'button';
    this._modeTreeBtn.addEventListener('click', () => this.setViewMode('tree'));

    this._modePsBtn = el('button', 'rdp-mode-btn');
    this._modePsBtn.type = 'button';
    this._modePsBtn.appendChild(el('span', '', 'PlasmaScript'));
    this._modePsCount = el('span', '', '0');
    this._modePsErrDot = el('span', 'rdp-err-dot');
    this._modePsBtn.appendChild(this._modePsCount);
    this._modePsBtn.appendChild(this._modePsErrDot);
    this._modePsBtn.addEventListener('click', () => this.setViewMode('script'));

    this._metaEl = el('span', 'rdp-meta', '');

    const closeBtn = el('button', 'rdp-close-btn', '×');
    closeBtn.type = 'button';
    closeBtn.title = 'Close Debug Panel';
    closeBtn.addEventListener('click', () => {
      this.setOpen(false);
      if (this.onClose) this.onClose();
    });

    modebar.appendChild(this._modeEcsBtn);
    modebar.appendChild(this._modeTreeBtn);
    modebar.appendChild(this._modePsBtn);
    modebar.appendChild(this._metaEl);
    modebar.appendChild(closeBtn);
    shell.appendChild(modebar);

    // ── Tab 1: ECS ───────────────────────────────────────────────────────────
    const ecsGrid = el('div', 'rdp-ecs-grid');
    this._ecsGrid = ecsGrid;

    // Col 1: Telemetry + sparkline + audio cues
    const c1 = el('div', 'rdp-col');
    const c1Hdr = el('div', 'rdp-hdr');
    c1Hdr.appendChild(el('span', '', 'Telemetry'));
    this._telModeLbl = el('span', '', 'BALANCE');
    c1Hdr.appendChild(this._telModeLbl);
    c1.appendChild(c1Hdr);

    const kvGrid = el('div', 'rdp-kv-grid');
    const kvSpecs = [
      ['tick', 'TICK', ''],
      ['entities', 'ENTITIES', ''],
      ['archetypes', 'ARCHS', ''],
      ['edges', 'EDGES', ''],
      ['power', 'POWER', 'amber'],
      ['battery', 'BATTERY', 'good'],
      ['contacts', 'CONTACTS', 'cyan'],
      ['ecsMs', 'ECS MS', 'good'],
      ['upright', 'UPRIGHT', 'good'],
      ['pitch', 'PITCH', ''],
      ['roll', 'ROLL', ''],
      ['peakTq', 'PEAK TQ', 'amber'],
    ];
    for (const [k, label, cls] of kvSpecs) {
      const box = el('div', 'rdp-kv');
      box.appendChild(el('span', 'rdp-k', label));
      const v = el('span', cls ? `rdp-v ${cls}` : 'rdp-v', '—');
      box.appendChild(v);
      kvGrid.appendChild(box);
      this._kvRefs[k] = v;
    }
    c1.appendChild(kvGrid);

    this._spark = document.createElement('canvas');
    this._spark.className = 'rdp-spark';
    this._spark.width = 260;
    this._spark.height = 30;
    this._sparkCtx = typeof this._spark.getContext === 'function' ? this._spark.getContext('2d') : null;
    c1.appendChild(this._spark);

    this._cuesWrap = el('div', 'rdp-cues-wrap');
    this._cuesWrap.appendChild(el('div', 'rdp-empty', 'No audio cues yet.'));
    c1.appendChild(this._cuesWrap);

    // Col 2: Summary tables (Bodies / Joints / Sensors / Modules)
    const c2 = el('div', 'rdp-col');
    const c2Hdr = el('div', 'rdp-hdr');
    c2Hdr.appendChild(el('span', '', 'State Tables'));
    const subTabs = el('div', 'rdp-sub-tabs');
    for (const [mode, label] of [
      ['bodies', 'Bodies'],
      ['joints', 'Joints'],
      ['sensors', 'Sensors'],
      ['modules', 'Modules'],
    ]) {
      const b = el('button', mode === 'bodies' ? 'rdp-mini-btn active' : 'rdp-mini-btn', label);
      b.type = 'button';
      b.addEventListener('click', () => {
        this._tableMode = mode;
        for (const [k, btn] of Object.entries(this._tableBtns)) {
          btn.classList.toggle('active', k === mode);
        }
      });
      this._tableBtns[mode] = b;
      subTabs.appendChild(b);
    }
    c2Hdr.appendChild(subTabs);
    c2.appendChild(c2Hdr);

    this._tableWrap = el('div', 'rdp-table-wrap');
    this._tableEl = el('table', 'rdp-table');
    this._tableHead = el('thead');
    this._tableBody = el('tbody');
    this._tableEl.appendChild(this._tableHead);
    this._tableEl.appendChild(this._tableBody);
    this._tableWrap.appendChild(this._tableEl);
    c2.appendChild(this._tableWrap);

    // Col 3: Selected Entity Readout
    const c3 = el('div', 'rdp-col');
    const c3Hdr = el('div', 'rdp-hdr');
    c3Hdr.appendChild(el('span', '', 'Selected Entity'));
    const clrBtn = el('button', 'rdp-mini-btn', 'Clear');
    clrBtn.type = 'button';
    clrBtn.addEventListener('click', () => {
      this._selectedBodyIdx = -1;
      if (this.onSelectBody) this.onSelectBody(-1);
    });
    c3Hdr.appendChild(clrBtn);
    c3.appendChild(c3Hdr);

    this._inspList = el('div', 'rdp-insp-list');
    this._inspList.appendChild(el('div', 'rdp-empty', 'Click a robot body or prop in 3D (or a row in Bodies) to inspect. Shift+click to poke.'));
    c3.appendChild(this._inspList);

    ecsGrid.appendChild(c1);
    ecsGrid.appendChild(c2);
    ecsGrid.appendChild(c3);
    shell.appendChild(ecsGrid);

    // ── Tab 2: World Tree ────────────────────────────────────────────────────
    this._treeRoot = el('div', 'rdp-tree-root is-hidden');
    if (this.ecsBridge) {
      this._explorer = new EcsWorldExplorer({
        containerEl: this._treeRoot,
        bridge: this.ecsBridge,
        accent: '#ffb84d',
      });
    }
    shell.appendChild(this._treeRoot);

    // ── Tab 3: PlasmaScript ──────────────────────────────────────────────────
    const psGrid = el('div', 'rdp-ps-grid is-hidden');
    this._psGrid = psGrid;

    const psLeft = el('div', 'rdp-col');
    const psLeftHdr = el('div', 'rdp-hdr');
    psLeftHdr.appendChild(el('span', '', 'Script Slots'));
    this._psSummary = el('span', '', '0/3');
    psLeftHdr.appendChild(this._psSummary);
    psLeft.appendChild(psLeftHdr);
    this._psList = el('div', 'rdp-table-wrap');
    psLeft.appendChild(this._psList);

    const psCenter = el('div', 'rdp-col');
    const psEdHdr = el('div', 'rdp-ps-ed-hdr');
    this._psEdTitle = el('span', 'rdp-ps-ed-title', 'Balance Reflex');
    this._psDirtyFlag = el('span', 'rdp-ps-dirty', '● edited');
    const psActions = el('div', 'rdp-ps-actions');

    this._psRevertBtn = el('button', 'rdp-btn', 'Revert');
    this._psRevertBtn.type = 'button';
    this._psRevertBtn.addEventListener('click', () => this._selectScriptSlot(this._selectedSlotId, true));

    this._psApplyBtn = el('button', 'rdp-btn apply', 'Apply');
    this._psApplyBtn.type = 'button';
    this._psApplyBtn.title = 'Apply & Run (Ctrl/Cmd+Enter)';
    this._psApplyBtn.addEventListener('click', () => this._applySelectedScript());

    psActions.appendChild(this._psRevertBtn);
    psActions.appendChild(this._psApplyBtn);
    psEdHdr.appendChild(this._psEdTitle);
    psEdHdr.appendChild(this._psDirtyFlag);
    psEdHdr.appendChild(psActions);
    psCenter.appendChild(psEdHdr);

    this._psErrBanner = el('div', 'rdp-ps-err', '');
    psCenter.appendChild(this._psErrBanner);

    this._psEditor = document.createElement('textarea');
    this._psEditor.className = 'rdp-ps-editor';
    this._psEditor.spellcheck = false;
    this._psEditor.autocomplete = 'off';
    this._psEditor.setAttribute('autocorrect', 'off');
    this._psEditor.setAttribute('autocapitalize', 'off');
    this._psEditor.placeholder = '// PlasmaScript source for this slot';
    this._psEditor.addEventListener('input', () => {
      this._dirtySlots.add(this._selectedSlotId);
      this._draftSources.set(this._selectedSlotId, this._psEditor.value);
      this._syncEditorHeader();
    });
    this._psEditor.addEventListener('keydown', (ev) => {
      if (ev.key === 'Tab') {
        ev.preventDefault();
        const ta = this._psEditor;
        const start = ta.selectionStart ?? 0;
        const end = ta.selectionEnd ?? start;
        ta.value = `${ta.value.slice(0, start)}  ${ta.value.slice(end)}`;
        ta.selectionStart = ta.selectionEnd = start + 2;
        this._dirtySlots.add(this._selectedSlotId);
        this._draftSources.set(this._selectedSlotId, ta.value);
        this._syncEditorHeader();
      } else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        this._applySelectedScript();
      }
    });
    psCenter.appendChild(this._psEditor);

    const psRight = el('div', 'rdp-col');
    const psRightHdr = el('div', 'rdp-hdr');
    psRightHdr.appendChild(el('span', '', 'Runtime'));
    psRight.appendChild(psRightHdr);

    const chips = el('div', 'rdp-ps-chips');
    const mkChip = (lbl) => {
      const box = el('div', 'rdp-kv');
      box.appendChild(el('span', 'rdp-k', lbl));
      const v = el('span', 'rdp-v', '0');
      box.appendChild(v);
      chips.appendChild(box);
      return v;
    };
    this._psStepsVal = mkChip('STEPS');
    this._psFibersVal = mkChip('FIBERS');
    this._psLogsVal = mkChip('LOGS');
    psRight.appendChild(chips);

    this._psLogs = el('div', 'rdp-ps-logs');
    this._psLogs.appendChild(el('div', 'rdp-empty', 'No script logs yet.'));
    psRight.appendChild(this._psLogs);

    psGrid.appendChild(psLeft);
    psGrid.appendChild(psCenter);
    psGrid.appendChild(psRight);
    shell.appendChild(psGrid);

    this.containerEl.innerHTML = '';
    this.containerEl.appendChild(shell);

    // Seed initial 3 script slot rows immediately
    this._renderScriptSlots(DEFAULT_SCRIPT_SLOTS);
    this._selectScriptSlot(0, false);
  }

  setOpen(open) {
    this._open = Boolean(open);
    if (this._shell) this._shell.classList.toggle('is-hidden', !this._open);
    if (this._explorer) this._explorer.setActive(this._open && this._viewMode === 'tree');
    if (this._open && this._viewMode === 'script') {
      if (this.onRequestStatus) {
        const st = this.onRequestStatus();
        if (st) this.updateScriptStatus(st);
      }
      this._selectScriptSlot(this._selectedSlotId, false);
    }
    if (this.onResize) this.onResize();
  }

  isOpen() {
    return this._open;
  }

  setViewMode(mode) {
    const next = mode === 'tree' ? 'tree' : mode === 'script' ? 'script' : 'ecs';
    this._viewMode = next;
    this._modeEcsBtn.classList.toggle('active', next === 'ecs');
    this._modeTreeBtn.classList.toggle('active', next === 'tree');
    this._modePsBtn.classList.toggle('active', next === 'script');
    this._ecsGrid.classList.toggle('is-hidden', next !== 'ecs');
    this._treeRoot.classList.toggle('is-hidden', next !== 'tree');
    this._psGrid.classList.toggle('is-hidden', next !== 'script');
    if (this._explorer) this._explorer.setActive(this._open && next === 'tree');
    if (next === 'script') {
      if (this.onRequestStatus) {
        const st = this.onRequestStatus();
        if (st) this.updateScriptStatus(st);
      }
      this._selectScriptSlot(this._selectedSlotId, false);
    }
  }

  setSelectedBody(idx) {
    this._selectedBodyIdx = Number.isFinite(idx) ? (idx | 0) : -1;
  }

  update({
    telemetry = null,
    bodies = null,
    bodyCount = 0,
    joints = null,
    jointCount = 0,
    sensors = null,
    sensorCount = 0,
    modules = null,
    moduleCount = 0,
    ecsMs = 0,
    recentCues = [],
  } = {}) {
    const ms = Number.isFinite(ecsMs) ? Math.max(0, ecsMs) : 0;
    this._ecsHist[this._histHead] = ms;
    this._histHead = (this._histHead + 1) % SPARKLINE_SAMPLES;
    if (this._histCount < SPARKLINE_SAMPLES) this._histCount += 1;

    if (!this._open || this._viewMode !== 'ecs') return;

    const tel = telemetry && telemetry.length >= 24 ? telemetry : null;
    if (tel) {
      const modeIdx = clamp(Math.round(tel[2] || 0), 0, ROBOT_MODES.length - 1);
      this._telModeLbl.textContent = safeName(ROBOT_MODES, modeIdx, 'BALANCE').toUpperCase();
      this._kvRefs.tick.textContent = String(Math.round(tel[0] || 0));
      this._kvRefs.entities.textContent = String(Math.round(tel[21] || bodyCount));
      this._kvRefs.archetypes.textContent = String(Math.round(tel[22] || 0));
      this._kvRefs.edges.textContent = String(Math.round(tel[23] || 0));
      this._kvRefs.power.textContent = `${fmt(tel[6], 1)}W`;
      this._kvRefs.battery.textContent = `${Math.round(tel[7] || 0)}%`;
      this._kvRefs.contacts.textContent = String(Math.round(tel[8] || 0));
      this._kvRefs.ecsMs.textContent = `${fmt(ms, 2)}`;
      this._kvRefs.upright.textContent = `${Math.round(clamp(tel[5] || 0, 0, 1) * 100)}%`;
      this._kvRefs.pitch.textContent = `${fmt(tel[12], 1)}°`;
      this._kvRefs.roll.textContent = `${fmt(tel[13], 1)}°`;
      this._kvRefs.peakTq.textContent = `${Math.round(clamp(tel[19] || 0, 0, 1) * 100)}%`;
    }

    this._drawSparkline();
    this._renderCues(recentCues);
    this._renderTable(bodies, bodyCount, joints, jointCount, sensors, sensorCount, modules, moduleCount);
    this._renderInspector(bodies, bodyCount, joints, jointCount);
  }

  _drawSparkline() {
    const ctx = this._sparkCtx;
    if (!ctx) return;
    const w = this._spark.width;
    const h = this._spark.height;
    ctx.clearRect(0, 0, w, h);
    if (this._histCount < 2) return;

    let maxV = 1.0;
    for (let i = 0; i < this._histCount; i++) {
      const idx = (this._histHead - this._histCount + i + SPARKLINE_SAMPLES) % SPARKLINE_SAMPLES;
      if (this._ecsHist[idx] > maxV) maxV = this._ecsHist[idx];
    }

    ctx.strokeStyle = '#ffb84d';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    for (let i = 0; i < this._histCount; i++) {
      const idx = (this._histHead - this._histCount + i + SPARKLINE_SAMPLES) % SPARKLINE_SAMPLES;
      const x = (i / (SPARKLINE_SAMPLES - 1)) * w;
      const y = h - 2 - (this._ecsHist[idx] / maxV) * (h - 4);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  _renderCues(cues) {
    const list = Array.isArray(cues) ? cues : [];
    const sig = list.length > 0 ? `${list.length}:${list[0].at}:${list[0].name}` : 'empty';
    if (sig === this._lastCueSig) return;
    this._lastCueSig = sig;
    this._cuesWrap.innerHTML = '';
    if (list.length === 0) {
      this._cuesWrap.appendChild(el('div', 'rdp-empty', 'No audio cues yet.'));
      return;
    }
    const maxRows = Math.min(list.length, 8);
    for (let i = 0; i < maxRows; i++) {
      const c = list[i];
      const row = el('div', 'rdp-cue-row');
      row.appendChild(el('span', 'rdp-cue-kind', c.name || 'CUE'));
      row.appendChild(el('span', '', `#${c.entityId ?? -1}`));
      row.appendChild(el('span', '', fmt(c.intensity, 2)));
      row.appendChild(el('span', '', `${fmt(c.pitch, 2)}x`));
      this._cuesWrap.appendChild(row);
    }
  }

  _renderTable(bodies, bodyCount, joints, jointCount, sensors, sensorCount, modules, moduleCount) {
    const thead = this._tableHead;
    const tbody = this._tableBody;
    thead.innerHTML = '';
    tbody.innerHTML = '';

    const headRow = el('tr');
    const addHeads = (cols) => {
      for (const c of cols) headRow.appendChild(el('th', '', c));
      thead.appendChild(headRow);
    };

    if (this._tableMode === 'bodies') {
      addHeads(['#', 'ROLE', 'POS (x,y,z)', 'LIMB', 'CT']);
      const n = bodies ? Math.min(bodyCount, Math.floor(bodies.length / BODY_STRIDE)) : 0;
      for (let i = 0; i < n; i++) {
        const o = i * BODY_STRIDE;
        const role = safeName(BODY_ROLES, Math.round(bodies[o + 11] || 0), 'BODY');
        const limb = Math.round(bodies[o + 12] || 0);
        const contact = (bodies[o + 13] || 0) > 0.5;
        const tr = el('tr', i === this._selectedBodyIdx ? 'is-clickable is-selected' : 'is-clickable');
        tr.appendChild(el('td', '', String(Math.round(bodies[o + 15] || i))));
        tr.appendChild(el('td', '', role));
        tr.appendChild(el('td', '', `${fmt(bodies[o], 2)}, ${fmt(bodies[o + 1], 2)}, ${fmt(bodies[o + 2], 2)}`));
        tr.appendChild(el('td', '', safeName(LIMB_GROUPS, limb, String(limb))));
        tr.appendChild(el('td', '', contact ? '●' : '·'));
        tr.addEventListener('click', () => {
          this._selectedBodyIdx = i;
          if (this.onSelectBody) this.onSelectBody(i);
        });
        tbody.appendChild(tr);
      }
      return;
    }

    if (this._tableMode === 'joints') {
      addHeads(['#', 'JOINT', 'ANG', 'TGT', 'TQ', 'EN']);
      const n = joints ? Math.min(jointCount, Math.floor(joints.length / JOINT_STRIDE)) : 0;
      for (let i = 0; i < n; i++) {
        const o = i * JOINT_STRIDE;
        const def = JOINT_DEFS[i];
        const tr = el('tr');
        tr.appendChild(el('td', '', String(i)));
        tr.appendChild(el('td', '', def ? def.label : `J${i}`));
        tr.appendChild(el('td', '', `${fmt((joints[o + 6] || 0) * RAD2DEG, 1)}°`));
        tr.appendChild(el('td', '', `${fmt((joints[o + 7] || 0) * RAD2DEG, 1)}°`));
        tr.appendChild(el('td', '', `${Math.round(clamp(joints[o + 8] || 0, 0, 1) * 100)}%`));
        tr.appendChild(el('td', '', (joints[o + 9] || 0) > 0.5 ? 'ON' : 'OFF'));
        tbody.appendChild(tr);
      }
      return;
    }

    if (this._tableMode === 'sensors') {
      addHeads(['#', 'KIND', 'V0', 'V1', 'V2', 'V3']);
      const n = sensors ? Math.min(sensorCount, Math.floor(sensors.length / SENSOR_STRIDE)) : 0;
      for (let i = 0; i < n; i++) {
        const o = i * SENSOR_STRIDE;
        const tr = el('tr');
        tr.appendChild(el('td', '', String(Math.round(sensors[o + 11] || i))));
        tr.appendChild(el('td', '', safeName(SENSOR_KINDS, Math.round(sensors[o] || 0), 'SENS')));
        tr.appendChild(el('td', '', fmt(sensors[o + 7], 2)));
        tr.appendChild(el('td', '', fmt(sensors[o + 8], 2)));
        tr.appendChild(el('td', '', fmt(sensors[o + 9], 2)));
        tr.appendChild(el('td', '', fmt(sensors[o + 10], 2)));
        tbody.appendChild(tr);
      }
      return;
    }

    addHeads(['#', 'MODULE', 'EN', 'PWR', 'TEMP', 'LOAD']);
    const n = modules ? Math.min(moduleCount, Math.floor(modules.length / MODULE_STRIDE)) : 0;
    for (let i = 0; i < n; i++) {
      const o = i * MODULE_STRIDE;
      const tr = el('tr');
      tr.appendChild(el('td', '', String(Math.round(modules[o + 7] || i))));
      tr.appendChild(el('td', '', safeName(MODULE_KINDS, Math.round(modules[o] || 0), 'MOD')));
      tr.appendChild(el('td', '', (modules[o + 1] || 0) > 0.5 ? 'ON' : 'OFF'));
      tr.appendChild(el('td', '', `${fmt(modules[o + 2], 1)}W`));
      tr.appendChild(el('td', '', `${fmt(modules[o + 3], 1)}°C`));
      tr.appendChild(el('td', '', `${Math.round(clamp(modules[o + 5] || 0, 0, 1) * 100)}%`));
      tbody.appendChild(tr);
    }
  }

  _renderInspector(bodies, bodyCount, joints, jointCount) {
    this._inspList.innerHTML = '';
    const idx = this._selectedBodyIdx;
    const avail = bodies ? Math.min(bodyCount, Math.floor(bodies.length / BODY_STRIDE)) : 0;
    if (idx < 0 || idx >= avail) {
      this._inspList.appendChild(el('div', 'rdp-empty', 'Click a robot body or prop in 3D (or a row in Bodies) to inspect. Shift+click to poke.'));
      return;
    }

    const o = idx * BODY_STRIDE;
    const role = safeName(BODY_ROLES, Math.round(bodies[o + 11] || 0), 'BODY');
    const shapeNames = ['BOX', 'SPHERE', 'CAPSULE'];
    const shape = safeName(shapeNames, Math.round(bodies[o + 10] || 0), 'SHAPE');
    const limbIdx = Math.round(bodies[o + 12] || 0);
    const limb = safeName(LIMB_GROUPS, limbIdx, `GROUP ${limbIdx}`);
    const eid = Math.round(bodies[o + 15] || idx);

    const addRow = (k, v) => {
      const r = el('div', 'rdp-insp-row');
      r.appendChild(el('span', 'rdp-insp-k', k));
      r.appendChild(el('span', 'rdp-insp-v', v));
      this._inspList.appendChild(r);
    };

    addRow('ENTITY ID', `#${eid} (idx ${idx})`);
    addRow('ROLE / SHAPE', `${role} · ${shape}`);
    addRow('LIMB GROUP', limb);
    addRow('POS (m)', `${fmt(bodies[o], 3)}, ${fmt(bodies[o + 1], 3)}, ${fmt(bodies[o + 2], 3)}`);
    addRow('QUAT', `${fmt(bodies[o + 3], 2)}, ${fmt(bodies[o + 4], 2)}, ${fmt(bodies[o + 5], 2)}, ${fmt(bodies[o + 6], 2)}`);
    addRow('HALF-EXT', `${fmt(bodies[o + 7], 3)} × ${fmt(bodies[o + 8], 3)} × ${fmt(bodies[o + 9], 3)}`);
    addRow('CONTACT', (bodies[o + 13] || 0) > 0.5 ? 'GROUNDED' : 'AIRBORNE');

    // List joints in same limb group if robot body
    if (joints && limbIdx >= 0 && limbIdx <= 4 && Math.round(bodies[o + 11] || 0) <= 7) {
      const jn = Math.min(jointCount, Math.floor(joints.length / JOINT_STRIDE));
      for (let ji = 0; ji < jn; ji++) {
        const jo = ji * JOINT_STRIDE;
        if (Math.round(joints[jo + 10] || -1) === limbIdx && JOINT_DEFS[ji]) {
          addRow(
            JOINT_DEFS[ji].label.toUpperCase(),
            `${fmt((joints[jo + 6] || 0) * RAD2DEG, 1)}° (tq ${Math.round(clamp(joints[jo + 8] || 0, 0, 1) * 100)}%)`,
          );
        }
      }
    }
  }

  // ── PlasmaScript Slots ───────────────────────────────────────────────────

  _effectiveSlots() {
    const statusSlots = this._scriptStatus && Array.isArray(this._scriptStatus.slots)
      ? this._scriptStatus.slots
      : null;
    if (statusSlots && statusSlots.length > 0) return statusSlots;
    return DEFAULT_SCRIPT_SLOTS;
  }

  _findSlot(slotId) {
    const slots = this._effectiveSlots();
    for (let i = 0; i < slots.length; i++) {
      if (Number(slots[i].id) === Number(slotId)) return slots[i];
    }
    return null;
  }

  _renderScriptSlots(slots) {
    this._psList.innerHTML = '';
    this._psSlotRefs.clear();
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      const id = Number(s.id);
      const row = el('div', 'rdp-ps-slot');
      const main = el('div', 'rdp-ps-slot-main');
      const nameWrap = el('div', 'rdp-ps-slot-name');
      const errDot = el('span', 'rdp-err-dot');
      const nameEl = el('span', '', s.name ? String(s.name) : DEFAULT_SCRIPT_SLOTS[id]?.name || `Slot #${id}`);
      nameWrap.appendChild(errDot);
      nameWrap.appendChild(nameEl);
      const metaEl = el('div', 'rdp-ps-slot-meta', `inv ${Math.round(s.invocations || 0)}`);
      main.appendChild(nameWrap);
      main.appendChild(metaEl);

      const toggleBtn = el('button', s.enabled ? 'rdp-ps-toggle is-on' : 'rdp-ps-toggle', s.enabled ? 'ON' : 'OFF');
      toggleBtn.type = 'button';
      toggleBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const cur = this._findSlot(id);
        const nextEn = !(cur && cur.enabled);
        if (this.onScriptToggle) {
          const res = this.onScriptToggle(id, nextEn);
          if (res && typeof res === 'object' && res.status) {
            this.updateScriptStatus(res.status);
          } else if (this.onRequestStatus) {
            const st = this.onRequestStatus();
            if (st) this.updateScriptStatus(st);
          }
        }
      });

      row.addEventListener('click', () => this._selectScriptSlot(id, false));
      row.appendChild(main);
      row.appendChild(toggleBtn);
      this._psList.appendChild(row);
      this._psSlotRefs.set(id, { row, nameEl, metaEl, toggleBtn });
    }
  }

  _selectScriptSlot(slotId, forceRead = false) {
    this._selectedSlotId = Number(slotId);
    if (!forceRead && this._dirtySlots.has(this._selectedSlotId) && this._draftSources.has(this._selectedSlotId)) {
      this._psEditor.value = this._draftSources.get(this._selectedSlotId) || '';
    } else {
      const src = this.onScriptReadSource ? this.onScriptReadSource(this._selectedSlotId) : '';
      this._draftSources.delete(this._selectedSlotId);
      this._dirtySlots.delete(this._selectedSlotId);
      this._psEditor.value = typeof src === 'string' ? src : '';
    }
    for (const [id, ref] of this._psSlotRefs.entries()) {
      ref.row.classList.toggle('is-selected', id === this._selectedSlotId);
    }
    this._syncEditorHeader();
  }

  _applySelectedScript() {
    if (!this.onScriptUpsert) return;
    const slotId = this._selectedSlotId;
    const slot = this._findSlot(slotId);
    const enabled = slot ? Boolean(slot.enabled) : true;
    const src = this._psEditor.value;
    const res = this.onScriptUpsert(slotId, enabled, src);
    const ok = Boolean(res === true || (res && res.ok));
    if (res && typeof res === 'object' && res.status) {
      this.updateScriptStatus(res.status);
    } else if (this.onRequestStatus) {
      const st = this.onRequestStatus();
      if (st) this.updateScriptStatus(st);
    }
    const updated = this._findSlot(slotId);
    const hasErr = Boolean(updated && updated.error);
    if (ok && !hasErr) {
      this._dirtySlots.delete(slotId);
      this._draftSources.delete(slotId);
    } else {
      this._dirtySlots.add(slotId);
      this._draftSources.set(slotId, src);
    }
    this._syncEditorHeader();
  }

  _syncEditorHeader() {
    const slot = this._findSlot(this._selectedSlotId);
    const fallback = DEFAULT_SCRIPT_SLOTS[this._selectedSlotId]?.name || `Slot #${this._selectedSlotId}`;
    this._psEdTitle.textContent = slot && slot.name ? String(slot.name) : fallback;
    this._psDirtyFlag.classList.toggle('show', this._dirtySlots.has(this._selectedSlotId));
    const errText = slot && slot.error ? String(slot.error).trim() : '';
    this._psErrBanner.textContent = errText;
    this._psErrBanner.classList.toggle('show', Boolean(errText));
  }

  updateScriptStatus(status) {
    this._scriptStatus = status || null;
    const slots = this._effectiveSlots();
    if (this._psSlotRefs.size !== slots.length) {
      this._renderScriptSlots(slots);
    }

    let enabledCount = 0;
    let errorCount = 0;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      const id = Number(s.id);
      const enabled = Boolean(s.enabled);
      const errText = s.error ? String(s.error).trim() : '';
      if (enabled) enabledCount += 1;
      if (errText) errorCount += 1;

      const ref = this._psSlotRefs.get(id);
      if (ref) {
        ref.row.classList.toggle('is-selected', id === this._selectedSlotId);
        ref.row.classList.toggle('has-error', Boolean(errText));
        ref.nameEl.textContent = s.name ? String(s.name) : DEFAULT_SCRIPT_SLOTS[id]?.name || `Slot #${id}`;
        ref.metaEl.textContent = `inv ${Math.round(s.invocations || 0)}${s.activeFibers ? ` · F:${Math.round(s.activeFibers)}` : ''}`;
        ref.toggleBtn.textContent = enabled ? 'ON' : 'OFF';
        ref.toggleBtn.classList.toggle('is-on', enabled);
      }
    }

    this._psSummary.textContent = `${enabledCount}/${slots.length}`;
    this._modePsCount.textContent = String(enabledCount);
    this._modePsErrDot.classList.toggle('show', errorCount > 0);
    this._metaEl.textContent = errorCount > 0
      ? `${errorCount} script error${errorCount === 1 ? '' : 's'}`
      : status
        ? `${Math.round(status.activeFibers || 0)} fibers`
        : '';

    this._psStepsVal.textContent = String(Math.round(status?.steps || 0));
    this._psFibersVal.textContent = String(Math.round(status?.activeFibers || 0));
    const logs = status && Array.isArray(status.logs) ? status.logs : [];
    this._psLogsVal.textContent = String(logs.length);

    const logSig = `${logs.length}:${logs.length > 0 ? logs[logs.length - 1] : ''}`;
    if (logSig !== this._psLogSig) {
      this._psLogSig = logSig;
      this._psLogs.innerHTML = '';
      if (logs.length === 0) {
        this._psLogs.appendChild(el('div', 'rdp-empty', 'No script logs yet.'));
      } else {
        for (let i = 0; i < logs.length; i++) {
          this._psLogs.appendChild(el('div', 'rdp-ps-log-line', String(logs[i])));
        }
        this._psLogs.scrollTop = this._psLogs.scrollHeight;
      }
    }

    this._syncEditorHeader();
  }

  dispose() {
    if (this._explorer) {
      try { this._explorer.dispose(); } catch {}
      this._explorer = null;
    }
    this._psSlotRefs.clear();
    this._draftSources.clear();
    this._dirtySlots.clear();
    if (this._shell && this._shell.parentNode) {
      this._shell.parentNode.removeChild(this._shell);
    }
    this._shell = null;
  }
}
