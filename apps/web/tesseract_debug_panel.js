// Tesseract 4D — Minimal monospace bottom-stripe debug panel
// 3 tabs: ECS (4D telemetry, body/spring/slice tables, selected entity),
// World Tree (EcsWorldExplorer), and PlasmaScript (3 slots).

import {
  BODY4_STRIDE,
  SPRING4_STRIDE,
  SHAPE_SHORT,
  BODY_ROLES,
  PRESET_NAMES,
} from './tesseract_constants.js';
import { EcsWorldExplorer } from './ecs_explorer.js';

const STYLE_ID = 'tess-dp-styles';
const MONO_FONT = '"OpenMono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';
const SPARKLINE_SAMPLES = 96;

const DEFAULT_SCRIPT_SLOTS = [
  { id: 0, name: 'Clifford Harmonic', enabled: false },
  { id: 1, name: 'W-Slice Sweep', enabled: false },
  { id: 2, name: '4D Gravity Pulse', enabled: false },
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
    .tdp-shell {
      position: relative;
      width: 100%;
      height: 100%;
      min-height: 0;
      display: flex;
      flex-direction: column;
      background: #060711;
      color: #eef1fa;
      font-family: ${MONO_FONT};
      font-size: 10px;
      user-select: text;
      -webkit-user-select: text;
    }
    .tdp-shell.is-hidden { display: none; }
    .tdp-shell *, .tdp-shell *::before, .tdp-shell *::after {
      box-sizing: border-box;
      border-radius: 0;
    }
    .tdp-modebar {
      display: flex;
      align-items: center;
      height: 26px;
      flex: 0 0 26px;
      background: #04050c;
      border-bottom: 1px solid rgba(180, 124, 255, 0.24);
      user-select: none;
    }
    .tdp-mode-btn {
      appearance: none;
      border: none;
      border-right: 1px solid rgba(154, 168, 218, 0.14);
      border-bottom: 2px solid transparent;
      background: transparent;
      color: rgba(238, 241, 250, 0.56);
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
    .tdp-mode-btn:hover { color: #eef1fa; background: rgba(180, 124, 255, 0.08); }
    .tdp-mode-btn.active {
      color: #dec8ff;
      border-bottom-color: #b47cff;
      background: rgba(180, 124, 255, 0.12);
    }
    .tdp-err-dot {
      display: none;
      width: 5px;
      height: 5px;
      background: #ff5d85;
    }
    .tdp-err-dot.show { display: inline-block; }
    .tdp-meta {
      margin-left: auto;
      padding-right: 10px;
      font-size: 9px;
      color: rgba(238, 241, 250, 0.55);
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    .tdp-close-btn {
      appearance: none;
      border: none;
      border-left: 1px solid rgba(154, 168, 218, 0.16);
      background: transparent;
      color: rgba(238, 241, 250, 0.65);
      font-family: inherit;
      font-size: 13px;
      line-height: 1;
      width: 28px;
      height: 100%;
      cursor: pointer;
    }
    .tdp-close-btn:hover { color: #fff; background: rgba(255, 93, 133, 0.24); }

    .tdp-ecs-grid {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: 1.05fr 1.25fr 0.92fr;
      overflow: hidden;
    }
    .tdp-ecs-grid.is-hidden,
    .tdp-tree-root.is-hidden,
    .tdp-ps-grid.is-hidden { display: none; }
    .tdp-tree-root {
      flex: 1 1 auto;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .tdp-col {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      padding: 7px 10px;
      border-right: 1px solid rgba(154, 168, 218, 0.14);
      overflow: hidden;
    }
    .tdp-col:last-child { border-right: none; }
    .tdp-hdr {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-bottom: 5px;
      font-size: 8.5px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: rgba(196, 152, 255, 0.92);
      flex: 0 0 auto;
    }
    .tdp-kv-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 3px 8px;
      padding-bottom: 5px;
      border-bottom: 1px solid rgba(154, 168, 218, 0.12);
      flex: 0 0 auto;
    }
    .tdp-kv {
      display: flex;
      flex-direction: column;
      min-width: 0;
      font-variant-numeric: tabular-nums;
    }
    .tdp-k {
      font-size: 7.2px;
      letter-spacing: 0.06em;
      color: rgba(238, 241, 250, 0.46);
    }
    .tdp-v {
      font-size: 9.8px;
      font-weight: 700;
      color: #eef1fa;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .tdp-v.violet { color: #b47cff; }
    .tdp-v.cyan { color: #38e2ff; }
    .tdp-v.rose { color: #ff6ea0; }
    .tdp-v.good { color: #67e6b2; }
    .tdp-spark {
      width: 100%;
      height: 30px;
      margin-top: 5px;
      background: rgba(180, 124, 255, 0.04);
      border-bottom: 1px solid rgba(180, 124, 255, 0.22);
      flex: 0 0 auto;
    }
    .tdp-sub-tabs { display: inline-flex; gap: 3px; }
    .tdp-mini-btn {
      appearance: none;
      border: 1px solid rgba(154, 168, 218, 0.22);
      background: transparent;
      color: rgba(238, 241, 250, 0.62);
      font-family: inherit;
      font-size: 8px;
      font-weight: 700;
      padding: 1px 5px;
      cursor: pointer;
    }
    .tdp-mini-btn:hover { color: #fff; border-color: rgba(180, 124, 255, 0.55); }
    .tdp-mini-btn.active {
      color: #e6d6ff;
      border-color: #b47cff;
      background: rgba(180, 124, 255, 0.16);
    }
    .tdp-table-wrap {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      margin-top: 4px;
    }
    .tdp-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 8.6px;
      font-variant-numeric: tabular-nums;
    }
    .tdp-table th {
      position: sticky;
      top: 0;
      background: #060711;
      text-align: left;
      font-size: 7.4px;
      font-weight: 700;
      color: rgba(238, 241, 250, 0.48);
      padding: 2px 4px;
      border-bottom: 1px solid rgba(154, 168, 218, 0.16);
      letter-spacing: 0.05em;
    }
    .tdp-table td {
      padding: 2px 4px;
      border-bottom: 1px solid rgba(154, 168, 218, 0.06);
      color: rgba(238, 241, 250, 0.86);
      white-space: nowrap;
    }
    .tdp-table tr.is-clickable { cursor: pointer; }
    .tdp-table tr.is-clickable:hover td { background: rgba(56, 226, 255, 0.06); }
    .tdp-table tr.is-selected td {
      background: rgba(180, 124, 255, 0.16);
      color: #f0e6ff;
    }
    .tdp-cues-wrap {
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
    .tdp-cue-row {
      display: grid;
      grid-template-columns: 54px 36px 46px 1fr;
      gap: 5px;
      padding: 1px 0;
      border-bottom: 1px solid rgba(154, 168, 218, 0.06);
    }
    .tdp-cue-kind { font-weight: 700; color: #38e2ff; }
    .tdp-insp-list {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 8.8px;
      font-variant-numeric: tabular-nums;
    }
    .tdp-insp-row {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      padding: 2px 0;
      border-bottom: 1px solid rgba(154, 168, 218, 0.08);
    }
    .tdp-insp-k { color: rgba(238, 241, 250, 0.50); }
    .tdp-insp-v { color: #eef1fa; text-align: right; }
    .tdp-empty {
      color: rgba(238, 241, 250, 0.44);
      font-style: italic;
      padding: 6px 0;
      font-size: 8.5px;
    }

    /* PlasmaScript tab */
    .tdp-ps-grid {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(175px, 0.65fr) minmax(280px, 1.55fr) minmax(185px, 0.8fr);
      overflow: hidden;
    }
    .tdp-ps-slot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 6px;
      border-bottom: 1px solid rgba(154, 168, 218, 0.10);
      cursor: pointer;
    }
    .tdp-ps-slot:hover { background: rgba(180, 124, 255, 0.06); }
    .tdp-ps-slot.is-selected {
      background: rgba(180, 124, 255, 0.14);
      border-left: 2px solid #b47cff;
      padding-left: 4px;
    }
    .tdp-ps-slot-main { min-width: 0; flex: 1 1 auto; }
    .tdp-ps-slot-name {
      display: flex;
      align-items: center;
      gap: 5px;
      font-size: 9.2px;
      font-weight: 700;
      color: #eef1fa;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .tdp-ps-slot.has-error .tdp-err-dot { display: inline-block; }
    .tdp-ps-slot-meta {
      font-size: 7.8px;
      color: rgba(238, 241, 250, 0.50);
      margin-top: 2px;
      font-variant-numeric: tabular-nums;
    }
    .tdp-ps-toggle {
      appearance: none;
      border: 1px solid rgba(154, 168, 218, 0.24);
      background: transparent;
      color: rgba(238, 241, 250, 0.62);
      font-family: inherit;
      font-size: 8px;
      font-weight: 700;
      padding: 2px 6px;
      cursor: pointer;
    }
    .tdp-ps-toggle.is-on {
      border-color: rgba(103, 230, 178, 0.58);
      background: rgba(103, 230, 178, 0.15);
      color: #c8ffe4;
    }
    .tdp-ps-ed-hdr {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 5px;
      flex: 0 0 auto;
    }
    .tdp-ps-ed-title { font-size: 9.5px; font-weight: 700; color: #eef1fa; }
    .tdp-ps-dirty {
      display: none;
      font-size: 8.2px;
      color: #b47cff;
      font-weight: 700;
    }
    .tdp-ps-dirty.show { display: inline; }
    .tdp-ps-actions { margin-left: auto; display: inline-flex; gap: 5px; }
    .tdp-btn {
      appearance: none;
      border: 1px solid rgba(154, 168, 218, 0.28);
      background: transparent;
      color: rgba(238, 241, 250, 0.86);
      font-family: inherit;
      font-size: 8.5px;
      font-weight: 700;
      padding: 2px 7px;
      cursor: pointer;
    }
    .tdp-btn:hover:not(:disabled) {
      border-color: #b47cff;
      background: rgba(180, 124, 255, 0.16);
      color: #fff;
    }
    .tdp-btn.apply {
      border-color: rgba(180, 124, 255, 0.65);
      color: #eadcff;
      background: rgba(180, 124, 255, 0.16);
    }
    .tdp-ps-err {
      display: none;
      padding: 4px 6px;
      margin-bottom: 5px;
      border-left: 2px solid #ff5d85;
      background: rgba(255, 93, 133, 0.12);
      color: #ffd0dc;
      font-size: 8.3px;
      white-space: pre-wrap;
      word-break: break-word;
      flex: 0 0 auto;
    }
    .tdp-ps-err.show { display: block; }
    .tdp-ps-editor {
      flex: 1 1 auto;
      min-height: 60px;
      width: 100%;
      resize: none;
      padding: 6px 8px;
      border: 1px solid rgba(154, 168, 218, 0.20);
      background: #03040a;
      color: #eef1fa;
      font-family: ${MONO_FONT};
      font-size: 9.8px;
      line-height: 1.42;
      tab-size: 2;
      outline: none;
    }
    .tdp-ps-editor:focus { border-color: #b47cff; }
    .tdp-ps-chips {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      padding-bottom: 5px;
      margin-bottom: 5px;
      border-bottom: 1px solid rgba(154, 168, 218, 0.14);
      flex: 0 0 auto;
    }
    .tdp-ps-logs {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 8.3px;
      color: rgba(238, 241, 250, 0.78);
    }
    .tdp-ps-log-line {
      border-bottom: 1px solid rgba(154, 168, 218, 0.06);
      padding-bottom: 1px;
      white-space: pre-wrap;
      word-break: break-word;
    }

    @media (max-width: 900px) {
      .tdp-ecs-grid, .tdp-ps-grid {
        grid-template-columns: 1fr 1fr;
        overflow-y: auto;
      }
      .tdp-col:nth-child(3) {
        grid-column: 1 / -1;
        border-right: none;
        border-top: 1px solid rgba(154, 168, 218, 0.14);
        min-height: 110px;
      }
    }
    @media (max-width: 640px) {
      .tdp-ecs-grid, .tdp-ps-grid {
        display: flex;
        flex-direction: column;
        overflow-y: auto;
      }
      .tdp-col {
        border-right: none;
        border-bottom: 1px solid rgba(154, 168, 218, 0.14);
        flex: 0 0 auto;
      }
      .tdp-ps-editor { min-height: 120px; }
    }
  `;
  document.head.appendChild(style);
}

export class TesseractDebugPanel {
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
    this._tableMode = 'bodies'; // 'bodies' | 'springs' | 'slice'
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
    const shell = el('div', 'tdp-shell is-hidden');
    this._shell = shell;

    const modebar = el('div', 'tdp-modebar');
    this._modeEcsBtn = el('button', 'tdp-mode-btn active', 'ECS');
    this._modeEcsBtn.type = 'button';
    this._modeEcsBtn.addEventListener('click', () => this.setViewMode('ecs'));

    this._modeTreeBtn = el('button', 'tdp-mode-btn', 'World Tree');
    this._modeTreeBtn.type = 'button';
    this._modeTreeBtn.addEventListener('click', () => this.setViewMode('tree'));

    this._modePsBtn = el('button', 'tdp-mode-btn');
    this._modePsBtn.type = 'button';
    this._modePsBtn.appendChild(el('span', '', 'PlasmaScript'));
    this._modePsCount = el('span', '', '0');
    this._modePsErrDot = el('span', 'tdp-err-dot');
    this._modePsBtn.appendChild(this._modePsCount);
    this._modePsBtn.appendChild(this._modePsErrDot);
    this._modePsBtn.addEventListener('click', () => this.setViewMode('script'));

    this._metaEl = el('span', 'tdp-meta', '');

    const closeBtn = el('button', 'tdp-close-btn', '×');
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

    // Tab 1: ECS
    const ecsGrid = el('div', 'tdp-ecs-grid');
    this._ecsGrid = ecsGrid;

    const c1 = el('div', 'tdp-col');
    const c1Hdr = el('div', 'tdp-hdr');
    c1Hdr.appendChild(el('span', '', '4D Telemetry'));
    this._telPresetLbl = el('span', '', 'TESSERACT LAB');
    c1Hdr.appendChild(this._telPresetLbl);
    c1.appendChild(c1Hdr);

    const kvGrid = el('div', 'tdp-kv-grid');
    const kvSpecs = [
      ['tick', 'TICK', ''],
      ['entities', 'ENTITIES', ''],
      ['archetypes', 'ARCHS', ''],
      ['edges', 'EDGES', ''],
      ['wSlice', 'W-SLICE', 'violet'],
      ['camW', 'CAM W', 'cyan'],
      ['contacts', 'CONTACTS', 'cyan'],
      ['wContacts', 'W-HITS', 'rose'],
      ['bodies', 'BODIES', ''],
      ['springs', 'SPRINGS', ''],
      ['sliceTris', 'SLICE Δ', 'violet'],
      ['ecsMs', 'ECS MS', 'good'],
    ];
    for (const [k, label, cls] of kvSpecs) {
      const box = el('div', 'tdp-kv');
      box.appendChild(el('span', 'tdp-k', label));
      const v = el('span', cls ? `tdp-v ${cls}` : 'tdp-v', '—');
      box.appendChild(v);
      kvGrid.appendChild(box);
      this._kvRefs[k] = v;
    }
    c1.appendChild(kvGrid);

    this._spark = document.createElement('canvas');
    this._spark.className = 'tdp-spark';
    this._spark.width = 260;
    this._spark.height = 30;
    this._sparkCtx = typeof this._spark.getContext === 'function' ? this._spark.getContext('2d') : null;
    c1.appendChild(this._spark);

    this._cuesWrap = el('div', 'tdp-cues-wrap');
    this._cuesWrap.appendChild(el('div', 'tdp-empty', 'No audio cues yet.'));
    c1.appendChild(this._cuesWrap);

    const c2 = el('div', 'tdp-col');
    const c2Hdr = el('div', 'tdp-hdr');
    c2Hdr.appendChild(el('span', '', 'State Tables'));
    const subTabs = el('div', 'tdp-sub-tabs');
    for (const [mode, label] of [
      ['bodies', 'Bodies'],
      ['springs', 'Springs'],
      ['slice', 'Slice'],
    ]) {
      const b = el('button', mode === 'bodies' ? 'tdp-mini-btn active' : 'tdp-mini-btn', label);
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

    this._tableWrap = el('div', 'tdp-table-wrap');
    this._tableEl = el('table', 'tdp-table');
    this._tableHead = el('thead');
    this._tableBody = el('tbody');
    this._tableEl.appendChild(this._tableHead);
    this._tableEl.appendChild(this._tableBody);
    this._tableWrap.appendChild(this._tableEl);
    c2.appendChild(this._tableWrap);

    const c3 = el('div', 'tdp-col');
    const c3Hdr = el('div', 'tdp-hdr');
    c3Hdr.appendChild(el('span', '', 'Selected Polytope'));
    const clrBtn = el('button', 'tdp-mini-btn', 'Clear');
    clrBtn.type = 'button';
    clrBtn.addEventListener('click', () => {
      this._selectedBodyIdx = -1;
      if (this.onSelectBody) this.onSelectBody(-1);
    });
    c3Hdr.appendChild(clrBtn);
    c3.appendChild(c3Hdr);

    this._inspList = el('div', 'tdp-insp-list');
    this._inspList.appendChild(el('div', 'tdp-empty', 'Click a 4D polytope (or row in Bodies) to inspect. Scroll while dragging to move along W.'));
    c3.appendChild(this._inspList);

    ecsGrid.appendChild(c1);
    ecsGrid.appendChild(c2);
    ecsGrid.appendChild(c3);
    shell.appendChild(ecsGrid);

    // Tab 2: World Tree
    this._treeRoot = el('div', 'tdp-tree-root is-hidden');
    if (this.ecsBridge) {
      this._explorer = new EcsWorldExplorer({
        containerEl: this._treeRoot,
        bridge: this.ecsBridge,
        accent: '#b47cff',
      });
    }
    shell.appendChild(this._treeRoot);

    // Tab 3: PlasmaScript
    const psGrid = el('div', 'tdp-ps-grid is-hidden');
    this._psGrid = psGrid;

    const psLeft = el('div', 'tdp-col');
    const psLeftHdr = el('div', 'tdp-hdr');
    psLeftHdr.appendChild(el('span', '', 'Script Slots'));
    this._psSummary = el('span', '', '0/3');
    psLeftHdr.appendChild(this._psSummary);
    psLeft.appendChild(psLeftHdr);
    this._psList = el('div', 'tdp-table-wrap');
    psLeft.appendChild(this._psList);

    const psCenter = el('div', 'tdp-col');
    const psEdHdr = el('div', 'tdp-ps-ed-hdr');
    this._psEdTitle = el('span', 'tdp-ps-ed-title', 'Clifford Harmonic');
    this._psDirtyFlag = el('span', 'tdp-ps-dirty', '● edited');
    const psActions = el('div', 'tdp-ps-actions');

    this._psRevertBtn = el('button', 'tdp-btn', 'Revert');
    this._psRevertBtn.type = 'button';
    this._psRevertBtn.addEventListener('click', () => this._selectScriptSlot(this._selectedSlotId, true));

    this._psApplyBtn = el('button', 'tdp-btn apply', 'Apply');
    this._psApplyBtn.type = 'button';
    this._psApplyBtn.title = 'Apply & Run (Ctrl/Cmd+Enter)';
    this._psApplyBtn.addEventListener('click', () => this._applySelectedScript());

    psActions.appendChild(this._psRevertBtn);
    psActions.appendChild(this._psApplyBtn);
    psEdHdr.appendChild(this._psEdTitle);
    psEdHdr.appendChild(this._psDirtyFlag);
    psEdHdr.appendChild(psActions);
    psCenter.appendChild(psEdHdr);

    this._psErrBanner = el('div', 'tdp-ps-err', '');
    psCenter.appendChild(this._psErrBanner);

    this._psEditor = document.createElement('textarea');
    this._psEditor.className = 'tdp-ps-editor';
    this._psEditor.spellcheck = false;
    this._psEditor.autocomplete = 'off';
    this._psEditor.placeholder = '// PlasmaScript source for this 4D slot';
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

    const psRight = el('div', 'tdp-col');
    const psRightHdr = el('div', 'tdp-hdr');
    psRightHdr.appendChild(el('span', '', 'Runtime'));
    psRight.appendChild(psRightHdr);

    const chips = el('div', 'tdp-ps-chips');
    const mkChip = (lbl) => {
      const box = el('div', 'tdp-kv');
      box.appendChild(el('span', 'tdp-k', lbl));
      const v = el('span', 'tdp-v', '0');
      box.appendChild(v);
      chips.appendChild(box);
      return v;
    };
    this._psStepsVal = mkChip('STEPS');
    this._psFibersVal = mkChip('FIBERS');
    this._psLogsVal = mkChip('LOGS');
    psRight.appendChild(chips);

    this._psLogs = el('div', 'tdp-ps-logs');
    this._psLogs.appendChild(el('div', 'tdp-empty', 'No script logs yet.'));
    psRight.appendChild(this._psLogs);

    psGrid.appendChild(psLeft);
    psGrid.appendChild(psCenter);
    psGrid.appendChild(psRight);
    shell.appendChild(psGrid);

    this.containerEl.innerHTML = '';
    this.containerEl.appendChild(shell);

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
    springs = null,
    springCount = 0,
    sliceVertCount = 0,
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
      const pIdx = clamp(Math.round(tel[2] || 0), 0, PRESET_NAMES.length - 1);
      this._telPresetLbl.textContent = safeName(PRESET_NAMES, pIdx, 'LAB').toUpperCase();
      this._kvRefs.tick.textContent = String(Math.round(tel[0] || 0));
      this._kvRefs.entities.textContent = String(Math.round(tel[16] || bodyCount));
      this._kvRefs.archetypes.textContent = String(Math.round(tel[17] || 0));
      this._kvRefs.edges.textContent = String(Math.round(tel[18] || 0));
      this._kvRefs.wSlice.textContent = fmt(tel[7], 2);
      this._kvRefs.camW.textContent = fmt(tel[8], 2);
      this._kvRefs.contacts.textContent = String(Math.round(tel[10] || 0));
      this._kvRefs.wContacts.textContent = String(Math.round(tel[11] || 0));
      this._kvRefs.bodies.textContent = String(Math.round(tel[12] || bodyCount));
      this._kvRefs.springs.textContent = String(Math.round(tel[13] || springCount));
      this._kvRefs.sliceTris.textContent = String(Math.round(tel[14] || Math.floor(sliceVertCount / 3)));
      this._kvRefs.ecsMs.textContent = fmt(ms, 2);
    }

    this._drawSparkline();
    this._renderCues(recentCues);
    this._renderTable(bodies, bodyCount, springs, springCount, sliceVertCount, tel);
    this._renderInspector(bodies, bodyCount);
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

    ctx.strokeStyle = '#b47cff';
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
      this._cuesWrap.appendChild(el('div', 'tdp-empty', 'No audio cues yet.'));
      return;
    }
    const maxRows = Math.min(list.length, 8);
    for (let i = 0; i < maxRows; i++) {
      const c = list[i];
      const row = el('div', 'tdp-cue-row');
      row.appendChild(el('span', 'tdp-cue-kind', c.name || 'CUE'));
      row.appendChild(el('span', '', `#${c.entityId ?? -1}`));
      row.appendChild(el('span', '', `w=${fmt(c.w, 1)}`));
      row.appendChild(el('span', '', `int ${fmt(c.intensity, 2)}`));
      this._cuesWrap.appendChild(row);
    }
  }

  _renderTable(bodies, bodyCount, springs, springCount, sliceVertCount, tel) {
    this._tableHead.innerHTML = '';
    this._tableBody.innerHTML = '';
    const hr = el('tr');
    const addHeads = (cols) => {
      for (const c of cols) hr.appendChild(el('th', '', c));
      this._tableHead.appendChild(hr);
    };

    if (this._tableMode === 'bodies') {
      addHeads(['#', 'SHAPE', 'POS (x,y,z,w)', 'CT', 'W']);
      const n = bodies ? Math.min(bodyCount, Math.floor(bodies.length / BODY4_STRIDE)) : 0;
      for (let i = 0; i < n; i++) {
        const o = i * BODY4_STRIDE;
        const sh = safeName(SHAPE_SHORT, Math.round(bodies[o + 16] || 0), 'POLY');
        const tr = el('tr', i === this._selectedBodyIdx ? 'is-clickable is-selected' : 'is-clickable');
        tr.appendChild(el('td', '', String(Math.round(bodies[o + 23] ?? i))));
        tr.appendChild(el('td', '', sh));
        tr.appendChild(el('td', '', `${fmt(bodies[o], 1)}, ${fmt(bodies[o + 1], 1)}, ${fmt(bodies[o + 2], 1)}, ${fmt(bodies[o + 3], 2)}`));
        tr.appendChild(el('td', '', (bodies[o + 18] || 0) > 0.5 ? '●' : '·'));
        tr.appendChild(el('td', '', (bodies[o + 19] || 0) > 0.5 ? '◆' : '·'));
        tr.addEventListener('click', () => {
          this._selectedBodyIdx = i;
          if (this.onSelectBody) this.onSelectBody(i);
        });
        this._tableBody.appendChild(tr);
      }
      return;
    }

    if (this._tableMode === 'springs') {
      addHeads(['#', 'EN', 'A (x,y,z,w)', 'B (x,y,z,w)', 'STR']);
      const n = springs ? Math.min(springCount, Math.floor(springs.length / SPRING4_STRIDE)) : 0;
      if (n === 0) {
        const tr = el('tr');
        const td = el('td', '', 'No active 4D springs.');
        td.colSpan = 5;
        tr.appendChild(td);
        this._tableBody.appendChild(tr);
        return;
      }
      for (let i = 0; i < n; i++) {
        const o = i * SPRING4_STRIDE;
        const tr = el('tr');
        tr.appendChild(el('td', '', String(Math.round(springs[o + 10] ?? i))));
        tr.appendChild(el('td', '', (springs[o + 9] || 0) > 0.5 ? 'ON' : 'OFF'));
        tr.appendChild(el('td', '', `${fmt(springs[o], 1)},${fmt(springs[o + 1], 1)},${fmt(springs[o + 2], 1)},${fmt(springs[o + 3], 1)}`));
        tr.appendChild(el('td', '', `${fmt(springs[o + 4], 1)},${fmt(springs[o + 5], 1)},${fmt(springs[o + 6], 1)},${fmt(springs[o + 7], 1)}`));
        tr.appendChild(el('td', '', fmt(springs[o + 8], 2)));
        this._tableBody.appendChild(tr);
      }
      return;
    }

    addHeads(['METRIC', 'VALUE']);
    const rows = [
      ['Slice Vertices', String(sliceVertCount)],
      ['Slice Triangles', String(Math.floor(sliceVertCount / 3))],
      ['W-Slice Plane', fmt(tel ? tel[7] : 0, 3)],
      ['W-Bound Wall', `±${fmt(tel ? tel[9] : 0, 2)}`],
      ['Camera W', fmt(tel ? tel[8] : 0, 2)],
      ['Hero W', fmt(tel ? tel[20] : 0, 3)],
      ['Hero |ω|', fmt(tel ? tel[21] : 0, 3)],
      ['Max Impulse', fmt(tel ? tel[19] : 0, 2)],
    ];
    for (const [k, v] of rows) {
      const tr = el('tr');
      tr.appendChild(el('td', '', k));
      tr.appendChild(el('td', '', v));
      this._tableBody.appendChild(tr);
    }
  }

  _renderInspector(bodies, bodyCount) {
    this._inspList.innerHTML = '';
    const idx = this._selectedBodyIdx;
    const avail = bodies ? Math.min(bodyCount, Math.floor(bodies.length / BODY4_STRIDE)) : 0;
    if (idx < 0 || idx >= avail) {
      this._inspList.appendChild(el('div', 'tdp-empty', 'Click a 4D polytope (or row in Bodies) to inspect. Scroll while dragging to move along W.'));
      return;
    }
    const o = idx * BODY4_STRIDE;
    const shape = safeName(SHAPE_SHORT, Math.round(bodies[o + 16] || 0), 'POLY');
    const role = safeName(BODY_ROLES, Math.round(bodies[o + 17] || 0), 'PROP');
    const eid = Math.round(bodies[o + 23] ?? idx);

    const addRow = (k, v) => {
      const r = el('div', 'tdp-insp-row');
      r.appendChild(el('span', 'tdp-insp-k', k));
      r.appendChild(el('span', 'tdp-insp-v', v));
      this._inspList.appendChild(r);
    };

    addRow('ENTITY ID', `#${eid} (idx ${idx})`);
    addRow('SHAPE / ROLE', `${shape} · ${role}`);
    addRow('POS 4D', `${fmt(bodies[o], 2)}, ${fmt(bodies[o + 1], 2)}, ${fmt(bodies[o + 2], 2)}, ${fmt(bodies[o + 3], 2)}`);
    addRow('QUAT L', `${fmt(bodies[o + 4], 2)}, ${fmt(bodies[o + 5], 2)}, ${fmt(bodies[o + 6], 2)}, ${fmt(bodies[o + 7], 2)}`);
    addRow('QUAT R', `${fmt(bodies[o + 8], 2)}, ${fmt(bodies[o + 9], 2)}, ${fmt(bodies[o + 10], 2)}, ${fmt(bodies[o + 11], 2)}`);
    addRow('HALF-EXT 4D', `${fmt(bodies[o + 12], 2)} × ${fmt(bodies[o + 13], 2)} × ${fmt(bodies[o + 14], 2)} × ${fmt(bodies[o + 15], 2)}`);
    addRow('SCALE / HUE', `${fmt(bodies[o + 22], 2)} · ${fmt(bodies[o + 21], 2)}`);
    addRow('FLOOR / W-WALL', `${(bodies[o + 18] || 0) > 0.5 ? 'GROUNDED' : 'FREE'} · ${(bodies[o + 19] || 0) > 0.5 ? 'W-HIT' : 'INSIDE'}`);
  }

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
      const row = el('div', 'tdp-ps-slot');
      const main = el('div', 'tdp-ps-slot-main');
      const nameWrap = el('div', 'tdp-ps-slot-name');
      const errDot = el('span', 'tdp-err-dot');
      const nameEl = el('span', '', s.name ? String(s.name) : DEFAULT_SCRIPT_SLOTS[id]?.name || `Slot #${id}`);
      nameWrap.appendChild(errDot);
      nameWrap.appendChild(nameEl);
      const metaEl = el('div', 'tdp-ps-slot-meta', `inv ${Math.round(s.invocations || 0)}`);
      main.appendChild(nameWrap);
      main.appendChild(metaEl);

      const toggleBtn = el('button', s.enabled ? 'tdp-ps-toggle is-on' : 'tdp-ps-toggle', s.enabled ? 'ON' : 'OFF');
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
        this._psLogs.appendChild(el('div', 'tdp-empty', 'No script logs yet.'));
      } else {
        for (let i = 0; i < logs.length; i++) {
          this._psLogs.appendChild(el('div', 'tdp-ps-log-line', String(logs[i])));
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
