// Matrix Time Playground — Minimal monospace bottom-stripe debug panel
// 3 tabs: ECS (time/branch/player/body/ghost telemetry, sparkline, tables, cue log),
//         World Tree (EcsWorldExplorer), PlasmaScript (3 slots).

import {
  BODY_STRIDE,
  GHOST_PLAYER_STRIDE,
  TRAIL_STRIDE,
  BODY_ROLES,
  SHAPE_NAMES,
  BRANCH_COLORS,
  DEFAULT_SCRIPT_SLOTS,
} from './matrix_constants.js';
import { EcsWorldExplorer } from './ecs_explorer.js';

const STYLE_ID = 'matrix-dp-styles';
const MONO_FONT = '"OpenMono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';
const SPARKLINE_SAMPLES = 96;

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
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .mdp-shell {
      position: relative;
      width: 100%;
      height: 100%;
      min-height: 0;
      display: flex;
      flex-direction: column;
      background: #040806;
      color: #e8f5ee;
      font-family: ${MONO_FONT};
      font-size: 10px;
      user-select: text;
      -webkit-user-select: text;
    }
    .mdp-shell.is-hidden { display: none; }
    .mdp-shell *, .mdp-shell *::before, .mdp-shell *::after {
      box-sizing: border-box;
      border-radius: 0;
    }
    .mdp-modebar {
      display: flex;
      align-items: center;
      height: 26px;
      flex: 0 0 26px;
      background: #020504;
      border-bottom: 1px solid rgba(57, 255, 136, 0.24);
      user-select: none;
      -webkit-user-select: none;
    }
    .mdp-mode-btn {
      appearance: none;
      border: none;
      border-right: 1px solid rgba(57, 255, 136, 0.14);
      border-bottom: 2px solid transparent;
      background: transparent;
      color: rgba(232, 245, 238, 0.56);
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
    .mdp-mode-btn:hover {
      color: #e8f5ee;
      background: rgba(57, 255, 136, 0.06);
    }
    .mdp-mode-btn.active {
      color: #9effc3;
      border-bottom-color: #39ff88;
      background: rgba(57, 255, 136, 0.10);
    }
    .mdp-err-dot {
      display: none;
      width: 5px;
      height: 5px;
      background: #ff5d73;
    }
    .mdp-err-dot.show { display: inline-block; }
    .mdp-meta {
      margin-left: auto;
      padding-right: 10px;
      font-size: 9px;
      color: rgba(232, 245, 238, 0.55);
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    .mdp-close-btn {
      appearance: none;
      border: none;
      border-left: 1px solid rgba(57, 255, 136, 0.16);
      background: transparent;
      color: rgba(232, 245, 238, 0.65);
      font-family: inherit;
      font-size: 13px;
      line-height: 1;
      width: 28px;
      height: 100%;
      cursor: pointer;
    }
    .mdp-close-btn:hover {
      color: #fff;
      background: rgba(255, 93, 115, 0.24);
    }

    .mdp-ecs-grid {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: 1.05fr 1.25fr 0.9fr;
      overflow: hidden;
    }
    .mdp-ecs-grid.is-hidden,
    .mdp-tree-root.is-hidden,
    .mdp-ps-grid.is-hidden {
      display: none;
    }
    .mdp-tree-root {
      flex: 1 1 auto;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .mdp-col {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      padding: 7px 10px;
      border-right: 1px solid rgba(57, 255, 136, 0.12);
      overflow: hidden;
    }
    .mdp-col:last-child { border-right: none; }
    .mdp-hdr {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-bottom: 5px;
      font-size: 8.5px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: rgba(57, 255, 136, 0.92);
      flex: 0 0 auto;
    }
    .mdp-kv-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 3px 8px;
      padding-bottom: 5px;
      border-bottom: 1px solid rgba(57, 255, 136, 0.12);
      flex: 0 0 auto;
    }
    .mdp-kv {
      display: flex;
      flex-direction: column;
      min-width: 0;
      font-variant-numeric: tabular-nums;
    }
    .mdp-k {
      font-size: 7.2px;
      letter-spacing: 0.06em;
      color: rgba(232, 245, 238, 0.45);
    }
    .mdp-v {
      font-size: 9.6px;
      font-weight: 700;
      color: #e8f5ee;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .mdp-v.emerald { color: #39ff88; }
    .mdp-v.cyan { color: #38e8ff; }
    .mdp-v.gold { color: #ffd15c; }
    .mdp-spark {
      width: 100%;
      height: 30px;
      margin-top: 5px;
      background: rgba(57, 255, 136, 0.03);
      border-bottom: 1px solid rgba(57, 255, 136, 0.22);
      flex: 0 0 auto;
    }
    .mdp-sub-tabs {
      display: inline-flex;
      gap: 3px;
    }
    .mdp-mini-btn {
      appearance: none;
      border: 1px solid rgba(57, 255, 136, 0.20);
      background: transparent;
      color: rgba(232, 245, 238, 0.60);
      font-family: inherit;
      font-size: 8px;
      font-weight: 700;
      padding: 1px 5px;
      cursor: pointer;
    }
    .mdp-mini-btn:hover { color: #fff; border-color: rgba(57, 255, 136, 0.55); }
    .mdp-mini-btn.active {
      color: #9effc3;
      border-color: #39ff88;
      background: rgba(57, 255, 136, 0.14);
    }
    .mdp-table-wrap {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      margin-top: 4px;
    }
    .mdp-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 8.6px;
      font-variant-numeric: tabular-nums;
    }
    .mdp-table th {
      position: sticky;
      top: 0;
      background: #040806;
      text-align: left;
      font-size: 7.4px;
      font-weight: 700;
      color: rgba(232, 245, 238, 0.48);
      padding: 2px 4px;
      border-bottom: 1px solid rgba(57, 255, 136, 0.16);
      letter-spacing: 0.05em;
    }
    .mdp-table td {
      padding: 2px 4px;
      border-bottom: 1px solid rgba(57, 255, 136, 0.06);
      color: rgba(232, 245, 238, 0.86);
      white-space: nowrap;
    }
    .mdp-table tr.is-clickable { cursor: pointer; }
    .mdp-table tr.is-clickable:hover td { background: rgba(57, 255, 136, 0.06); }
    .mdp-table tr.is-selected td {
      background: rgba(57, 255, 136, 0.15);
      color: #d8ffe7;
    }
    .mdp-cues-wrap {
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
    .mdp-cue-row {
      display: grid;
      grid-template-columns: 56px 34px 44px 1fr;
      gap: 5px;
      padding: 1px 0;
      border-bottom: 1px solid rgba(57, 255, 136, 0.06);
    }
    .mdp-cue-kind { font-weight: 700; color: #39ff88; }
    .mdp-insp-list {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 8.8px;
      font-variant-numeric: tabular-nums;
    }
    .mdp-insp-row {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      padding: 2px 0;
      border-bottom: 1px solid rgba(57, 255, 136, 0.08);
    }
    .mdp-insp-k { color: rgba(232, 245, 238, 0.48); }
    .mdp-insp-v { color: #e8f5ee; text-align: right; }
    .mdp-empty {
      color: rgba(232, 245, 238, 0.44);
      font-style: italic;
      padding: 6px 0;
      font-size: 8.5px;
    }

    /* PlasmaScript tab */
    .mdp-ps-grid {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(175px, 0.65fr) minmax(280px, 1.55fr) minmax(185px, 0.8fr);
      overflow: hidden;
    }
    .mdp-ps-slot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 6px;
      border-bottom: 1px solid rgba(57, 255, 136, 0.10);
      cursor: pointer;
    }
    .mdp-ps-slot:hover { background: rgba(57, 255, 136, 0.05); }
    .mdp-ps-slot.is-selected {
      background: rgba(57, 255, 136, 0.12);
      border-left: 2px solid #39ff88;
      padding-left: 4px;
    }
    .mdp-ps-slot-main { min-width: 0; flex: 1 1 auto; }
    .mdp-ps-slot-name {
      display: flex;
      align-items: center;
      gap: 5px;
      font-size: 9.2px;
      font-weight: 700;
      color: #e8f5ee;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .mdp-ps-slot.has-error .mdp-err-dot { display: inline-block; }
    .mdp-ps-slot-meta {
      font-size: 7.8px;
      color: rgba(232, 245, 238, 0.50);
      margin-top: 2px;
      font-variant-numeric: tabular-nums;
    }
    .mdp-ps-toggle {
      appearance: none;
      border: 1px solid rgba(57, 255, 136, 0.24);
      background: transparent;
      color: rgba(232, 245, 238, 0.62);
      font-family: inherit;
      font-size: 8px;
      font-weight: 700;
      padding: 2px 6px;
      cursor: pointer;
    }
    .mdp-ps-toggle.is-on {
      border-color: rgba(57, 255, 136, 0.68);
      background: rgba(57, 255, 136, 0.18);
      color: #c8ffe1;
    }
    .mdp-ps-ed-hdr {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 5px;
      flex: 0 0 auto;
    }
    .mdp-ps-ed-title { font-size: 9.5px; font-weight: 700; color: #e8f5ee; }
    .mdp-ps-dirty { display: none; font-size: 8.2px; color: #ffd15c; font-weight: 700; }
    .mdp-ps-dirty.show { display: inline; }
    .mdp-ps-actions { margin-left: auto; display: inline-flex; gap: 5px; }
    .mdp-btn {
      appearance: none;
      border: 1px solid rgba(57, 255, 136, 0.26);
      background: transparent;
      color: rgba(232, 245, 238, 0.86);
      font-family: inherit;
      font-size: 8.5px;
      font-weight: 700;
      padding: 2px 7px;
      cursor: pointer;
    }
    .mdp-btn:hover:not(:disabled) {
      border-color: #39ff88;
      background: rgba(57, 255, 136, 0.14);
      color: #fff;
    }
    .mdp-btn.apply {
      border-color: rgba(57, 255, 136, 0.66);
      color: #baffd6;
      background: rgba(57, 255, 136, 0.14);
    }
    .mdp-ps-err {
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
    .mdp-ps-err.show { display: block; }
    .mdp-ps-editor {
      flex: 1 1 auto;
      min-height: 60px;
      width: 100%;
      resize: none;
      padding: 6px 8px;
      border: 1px solid rgba(57, 255, 136, 0.20);
      background: #020403;
      color: #e8f5ee;
      font-family: ${MONO_FONT};
      font-size: 9.8px;
      line-height: 1.42;
      tab-size: 2;
      outline: none;
    }
    .mdp-ps-editor:focus { border-color: #39ff88; }
    .mdp-ps-chips {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      padding-bottom: 5px;
      margin-bottom: 5px;
      border-bottom: 1px solid rgba(57, 255, 136, 0.14);
      flex: 0 0 auto;
    }
    .mdp-ps-logs {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 8.3px;
      color: rgba(232, 245, 238, 0.78);
    }
    .mdp-ps-log-line {
      border-bottom: 1px solid rgba(57, 255, 136, 0.06);
      padding-bottom: 1px;
      white-space: pre-wrap;
      word-break: break-word;
    }

    @media (max-width: 900px) {
      .mdp-ecs-grid,
      .mdp-ps-grid {
        grid-template-columns: 1fr 1fr;
        overflow-y: auto;
      }
      .mdp-col:nth-child(3) {
        grid-column: 1 / -1;
        border-right: none;
        border-top: 1px solid rgba(57, 255, 136, 0.14);
        min-height: 110px;
      }
    }
    @media (max-width: 640px) {
      .mdp-ecs-grid,
      .mdp-ps-grid {
        display: flex;
        flex-direction: column;
        overflow-y: auto;
      }
      .mdp-col {
        border-right: none;
        border-bottom: 1px solid rgba(57, 255, 136, 0.14);
        flex: 0 0 auto;
      }
      .mdp-ps-editor { min-height: 120px; }
    }
  `;
  document.head.appendChild(style);
}

export class MatrixDebugPanel {
  constructor({
    containerEl,
    ecsBridge = null,
    onScriptToggle = null,
    onScriptUpsert = null,
    onScriptReadSource = null,
    onRequestStatus = null,
    onSelectBody = null,
    onClose = null,
  } = {}) {
    this.containerEl = containerEl;
    this.ecsBridge = ecsBridge || null;
    this.onScriptToggle = typeof onScriptToggle === 'function' ? onScriptToggle : null;
    this.onScriptUpsert = typeof onScriptUpsert === 'function' ? onScriptUpsert : null;
    this.onScriptReadSource = typeof onScriptReadSource === 'function' ? onScriptReadSource : null;
    this.onRequestStatus = typeof onRequestStatus === 'function' ? onRequestStatus : null;
    this.onSelectBody = typeof onSelectBody === 'function' ? onSelectBody : null;
    this.onClose = typeof onClose === 'function' ? onClose : null;

    this._open = false;
    this._viewMode = 'ecs'; // 'ecs' | 'tree' | 'script'
    this._tableMode = 'bodies'; // 'bodies' | 'ghosts' | 'trails'
    this._selectedBodyIdx = -1;
    this._explorer = null;

    this._ecsHist = new Float32Array(SPARKLINE_SAMPLES);
    this._histHead = 0;
    this._histCount = 0;
    this._lastCueSig = '';
    this._lastTableSig = '';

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
    const shell = el('div', 'mdp-shell is-hidden');
    this._shell = shell;

    const modebar = el('div', 'mdp-modebar');
    this._modeEcsBtn = el('button', 'mdp-mode-btn active', 'ECS');
    this._modeEcsBtn.type = 'button';
    this._modeEcsBtn.addEventListener('click', () => this.setViewMode('ecs'));

    this._modeTreeBtn = el('button', 'mdp-mode-btn', 'World Tree');
    this._modeTreeBtn.type = 'button';
    this._modeTreeBtn.addEventListener('click', () => this.setViewMode('tree'));

    this._modePsBtn = el('button', 'mdp-mode-btn');
    this._modePsBtn.type = 'button';
    this._modePsBtn.appendChild(el('span', '', 'PlasmaScript'));
    this._modePsCount = el('span', '', '0');
    this._modePsErrDot = el('span', 'mdp-err-dot');
    this._modePsBtn.appendChild(this._modePsCount);
    this._modePsBtn.appendChild(this._modePsErrDot);
    this._modePsBtn.addEventListener('click', () => this.setViewMode('script'));

    this._metaEl = el('span', 'mdp-meta', '');

    const closeBtn = el('button', 'mdp-close-btn', '×');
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

    // ── Tab 1: ECS ──
    const ecsGrid = el('div', 'mdp-ecs-grid');
    this._ecsGrid = ecsGrid;

    const c1 = el('div', 'mdp-col');
    const c1Hdr = el('div', 'mdp-hdr');
    c1Hdr.appendChild(el('span', '', 'Time & World Telemetry'));
    this._telModeLbl = el('span', '', 'LIVE');
    c1Hdr.appendChild(this._telModeLbl);
    c1.appendChild(c1Hdr);

    const kvGrid = el('div', 'mdp-kv-grid');
    const kvSpecs = [
      ['tick', 'TICK', ''],
      ['simTime', 'SIM T', 'emerald'],
      ['scale', 'SCALE', 'emerald'],
      ['branch', 'BRANCH', 'gold'],
      ['history', 'HIST', 'cyan'],
      ['bodies', 'BODIES', ''],
      ['ghosts', 'GHOSTS', 'cyan'],
      ['trails', 'TRAILS', ''],
      ['contacts', 'CONT', ''],
      ['entities', 'ENT', ''],
      ['archs', 'ARCHS', ''],
      ['ecsMs', 'ECS MS', 'emerald'],
    ];
    for (const [k, label, cls] of kvSpecs) {
      const box = el('div', 'mdp-kv');
      box.appendChild(el('span', 'mdp-k', label));
      const v = el('span', cls ? `mdp-v ${cls}` : 'mdp-v', '—');
      box.appendChild(v);
      kvGrid.appendChild(box);
      this._kvRefs[k] = v;
    }
    c1.appendChild(kvGrid);

    this._spark = document.createElement('canvas');
    this._spark.className = 'mdp-spark';
    this._spark.width = 260;
    this._spark.height = 30;
    this._sparkCtx = typeof this._spark.getContext === 'function' ? this._spark.getContext('2d') : null;
    c1.appendChild(this._spark);

    this._cuesWrap = el('div', 'mdp-cues-wrap');
    this._cuesWrap.appendChild(el('div', 'mdp-empty', 'No audio cues yet.'));
    c1.appendChild(this._cuesWrap);

    const c2 = el('div', 'mdp-col');
    const c2Hdr = el('div', 'mdp-hdr');
    c2Hdr.appendChild(el('span', '', 'State Tables'));
    const subTabs = el('div', 'mdp-sub-tabs');
    for (const [mode, label] of [
      ['bodies', 'Bodies'],
      ['ghosts', 'Ghosts'],
      ['trails', 'Trails'],
    ]) {
      const b = el('button', mode === 'bodies' ? 'mdp-mini-btn active' : 'mdp-mini-btn', label);
      b.type = 'button';
      b.addEventListener('click', () => {
        this._tableMode = mode;
        this._lastTableSig = '';
        for (const [k, btn] of Object.entries(this._tableBtns)) {
          btn.classList.toggle('active', k === mode);
        }
      });
      this._tableBtns[mode] = b;
      subTabs.appendChild(b);
    }
    c2Hdr.appendChild(subTabs);
    c2.appendChild(c2Hdr);

    this._tableWrap = el('div', 'mdp-table-wrap');
    this._tableEl = el('table', 'mdp-table');
    this._tableHead = el('thead');
    this._tableBody = el('tbody');
    this._tableEl.appendChild(this._tableHead);
    this._tableEl.appendChild(this._tableBody);
    this._tableWrap.appendChild(this._tableEl);
    c2.appendChild(this._tableWrap);

    const c3 = el('div', 'mdp-col');
    const c3Hdr = el('div', 'mdp-hdr');
    c3Hdr.appendChild(el('span', '', 'Neo / Selected'));
    const clrBtn = el('button', 'mdp-mini-btn', 'Clear');
    clrBtn.type = 'button';
    clrBtn.addEventListener('click', () => {
      this._selectedBodyIdx = -1;
      if (this.onSelectBody) this.onSelectBody(-1);
    });
    c3Hdr.appendChild(clrBtn);
    c3.appendChild(c3Hdr);

    this._inspList = el('div', 'mdp-insp-list');
    this._inspList.appendChild(el('div', 'mdp-empty', 'Aim at a prop or click a Bodies row to inspect.'));
    c3.appendChild(this._inspList);

    ecsGrid.appendChild(c1);
    ecsGrid.appendChild(c2);
    ecsGrid.appendChild(c3);
    shell.appendChild(ecsGrid);

    // ── Tab 2: World Tree ──
    this._treeRoot = el('div', 'mdp-tree-root is-hidden');
    if (this.ecsBridge) {
      this._explorer = new EcsWorldExplorer({
        containerEl: this._treeRoot,
        bridge: this.ecsBridge,
        accent: '#39ff88',
      });
    }
    shell.appendChild(this._treeRoot);

    // ── Tab 3: PlasmaScript ──
    const psGrid = el('div', 'mdp-ps-grid is-hidden');
    this._psGrid = psGrid;

    const psLeft = el('div', 'mdp-col');
    const psLeftHdr = el('div', 'mdp-hdr');
    psLeftHdr.appendChild(el('span', '', 'Script Slots'));
    this._psSummary = el('span', '', '0/3');
    psLeftHdr.appendChild(this._psSummary);
    psLeft.appendChild(psLeftHdr);
    this._psList = el('div', 'mdp-table-wrap');
    psLeft.appendChild(this._psList);

    const psCenter = el('div', 'mdp-col');
    const psEdHdr = el('div', 'mdp-ps-ed-hdr');
    this._psEdTitle = el('span', 'mdp-ps-ed-title', 'Auto Bullet-Time');
    this._psDirtyFlag = el('span', 'mdp-ps-dirty', '● edited');
    const psActions = el('div', 'mdp-ps-actions');

    this._psRevertBtn = el('button', 'mdp-btn', 'Revert');
    this._psRevertBtn.type = 'button';
    this._psRevertBtn.addEventListener('click', () => this._selectScriptSlot(this._selectedSlotId, true));

    this._psApplyBtn = el('button', 'mdp-btn apply', 'Apply');
    this._psApplyBtn.type = 'button';
    this._psApplyBtn.title = 'Apply & Run (Ctrl/Cmd+Enter)';
    this._psApplyBtn.addEventListener('click', () => this._applySelectedScript());

    psActions.appendChild(this._psRevertBtn);
    psActions.appendChild(this._psApplyBtn);
    psEdHdr.appendChild(this._psEdTitle);
    psEdHdr.appendChild(this._psDirtyFlag);
    psEdHdr.appendChild(psActions);
    psCenter.appendChild(psEdHdr);

    this._psErrBanner = el('div', 'mdp-ps-err', '');
    psCenter.appendChild(this._psErrBanner);

    this._psEditor = document.createElement('textarea');
    this._psEditor.className = 'mdp-ps-editor';
    this._psEditor.spellcheck = false;
    this._psEditor.autocomplete = 'off';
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

    const psRight = el('div', 'mdp-col');
    const psRightHdr = el('div', 'mdp-hdr');
    psRightHdr.appendChild(el('span', '', 'Runtime'));
    psRight.appendChild(psRightHdr);

    const chips = el('div', 'mdp-ps-chips');
    const mkChip = (lbl) => {
      const box = el('div', 'mdp-kv');
      box.appendChild(el('span', 'mdp-k', lbl));
      const v = el('span', 'mdp-v', '0');
      box.appendChild(v);
      chips.appendChild(box);
      return v;
    };
    this._psStepsVal = mkChip('STEPS');
    this._psFibersVal = mkChip('FIBERS');
    this._psLogsVal = mkChip('LOGS');
    psRight.appendChild(chips);

    this._psLogs = el('div', 'mdp-ps-logs');
    this._psLogs.appendChild(el('div', 'mdp-empty', 'No script logs yet.'));
    psRight.appendChild(this._psLogs);

    psGrid.appendChild(psLeft);
    psGrid.appendChild(psCenter);
    psGrid.appendChild(psRight);
    shell.appendChild(psGrid);

    this.containerEl.appendChild(shell);
    this._renderScriptSlots(DEFAULT_SCRIPT_SLOTS);
    this._selectScriptSlot(0, true);
  }

  setOpen(open) {
    this._open = Boolean(open);
    if (this._shell) this._shell.classList.toggle('is-hidden', !this._open);
    if (this._explorer) {
      if (this._open && this._viewMode === 'tree') {
        this._explorer.setActive?.(true);
        this._explorer.refresh?.();
      } else {
        this._explorer.setActive?.(false);
      }
    }
    if (this._open && this._viewMode === 'script') {
      this._selectScriptSlot(this._selectedSlotId, false);
    }
  }

  setViewMode(mode) {
    this._viewMode = mode === 'tree' || mode === 'script' ? mode : 'ecs';
    this._modeEcsBtn.classList.toggle('active', this._viewMode === 'ecs');
    this._modeTreeBtn.classList.toggle('active', this._viewMode === 'tree');
    this._modePsBtn.classList.toggle('active', this._viewMode === 'script');
    this._ecsGrid.classList.toggle('is-hidden', this._viewMode !== 'ecs');
    this._treeRoot.classList.toggle('is-hidden', this._viewMode !== 'tree');
    this._psGrid.classList.toggle('is-hidden', this._viewMode !== 'script');
    if (this._explorer) {
      this._explorer.setActive?.(this._open && this._viewMode === 'tree');
      if (this._open && this._viewMode === 'tree') this._explorer.refresh?.();
    }
    if (this._viewMode === 'script') {
      this._selectScriptSlot(this._selectedSlotId, false);
    }
  }

  setSelectedBody(idx) {
    this._selectedBodyIdx = Number.isFinite(idx) ? (idx | 0) : -1;
    this._lastTableSig = '';
  }

  update({
    telemetry,
    bodies,
    bodyCount,
    player,
    ghostPlayers,
    ghostPlayerCount,
    trails,
    trailCount,
    ecsMs = 0,
    recentCues = [],
  }) {
    if (!this._open || this._viewMode !== 'ecs') return;

    const tel = telemetry || [];
    const activeBr = Math.round(tel[5] || 0);
    const brInfo = BRANCH_COLORS[activeBr % BRANCH_COLORS.length] || BRANCH_COLORS[0];
    const rewOn = (tel[3] || 0) > 0.5;
    const btOn = (tel[17] || 0) > 0.5;
    const paused = (tel[4] || 0) > 0.5;

    this._telModeLbl.textContent = rewOn ? 'REWIND' : paused ? 'PAUSED' : btOn ? 'BULLET-TIME' : 'LIVE';
    this._telModeLbl.style.color = rewOn ? '#38e8ff' : paused ? '#ffd15c' : '#39ff88';

    this._kvRefs.tick.textContent = String(Math.round(tel[0] || 0));
    this._kvRefs.simTime.textContent = `${fmt(tel[1] || 0, 2)}s`;
    this._kvRefs.scale.textContent = `${fmt(tel[2] ?? 1, 2)}x`;
    this._kvRefs.branch.textContent = `${brInfo.label} (${Math.round(tel[6] || 1)})`;
    this._kvRefs.branch.style.color = brInfo.hex;
    this._kvRefs.history.textContent = `${Math.round(tel[8] || 0)}/${Math.round(tel[7] || 0)}`;
    this._kvRefs.bodies.textContent = String(Math.round(tel[10] || bodyCount || 0));
    this._kvRefs.ghosts.textContent = `${Math.round(tel[11] || 0)}P/${Math.round(tel[12] || 0)}B`;
    this._kvRefs.trails.textContent = String(Math.round(tel[13] || trailCount || 0));
    this._kvRefs.contacts.textContent = String(Math.round(tel[19] || 0));
    this._kvRefs.entities.textContent = String(Math.round(tel[20] || 0));
    this._kvRefs.archs.textContent = String(Math.round(tel[21] || 0));
    this._kvRefs.ecsMs.textContent = `${fmt(ecsMs, 2)}`;

    // Sparkline
    this._ecsHist[this._histHead] = Number.isFinite(ecsMs) ? ecsMs : 0;
    this._histHead = (this._histHead + 1) % SPARKLINE_SAMPLES;
    if (this._histCount < SPARKLINE_SAMPLES) this._histCount += 1;
    this._drawSparkline();

    // Recent audio cue log
    const cueSig = recentCues.length > 0 ? `${recentCues.length}:${recentCues[0].at}` : '0';
    if (cueSig !== this._lastCueSig) {
      this._lastCueSig = cueSig;
      this._cuesWrap.innerHTML = '';
      if (recentCues.length === 0) {
        this._cuesWrap.appendChild(el('div', 'mdp-empty', 'No audio cues yet.'));
      } else {
        const show = Math.min(recentCues.length, 10);
        for (let i = 0; i < show; i++) {
          const c = recentCues[i];
          const row = el('div', 'mdp-cue-row');
          row.appendChild(el('span', 'mdp-cue-kind', c.name));
          row.appendChild(el('span', '', `#${c.entityId}`));
          row.appendChild(el('span', '', `${fmt(c.intensity, 2)}`));
          row.appendChild(el('span', '', `x${fmt(c.timeScale, 2)}`));
          this._cuesWrap.appendChild(row);
        }
      }
    }

    // Tables
    this._renderTable(bodies, bodyCount, ghostPlayers, ghostPlayerCount, trails, trailCount);

    // Inspector readout
    this._renderInspector(player, bodies, bodyCount);
  }

  _drawSparkline() {
    const ctx = this._sparkCtx;
    if (!ctx) return;
    const w = this._spark.width;
    const h = this._spark.height;
    ctx.clearRect(0, 0, w, h);
    if (this._histCount < 2) return;
    let peak = 2.0;
    for (let i = 0; i < this._histCount; i++) {
      if (this._ecsHist[i] > peak) peak = this._ecsHist[i];
    }
    ctx.strokeStyle = '#39ff88';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    for (let i = 0; i < this._histCount; i++) {
      const idx = (this._histHead - this._histCount + i + SPARKLINE_SAMPLES) % SPARKLINE_SAMPLES;
      const x = (i / (SPARKLINE_SAMPLES - 1)) * w;
      const y = h - 2 - (this._ecsHist[idx] / peak) * (h - 5);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  _renderTable(bodies, bodyCount, ghostPlayers, ghostPlayerCount, trails, trailCount) {
    if (this._tableMode === 'bodies') {
      const n = Math.min(bodyCount || 0, bodies ? Math.floor(bodies.length / BODY_STRIDE) : 0);
      const sig = `b:${n}:${this._selectedBodyIdx}`;
      if (sig !== this._lastTableSig) {
        this._lastTableSig = sig;
        this._tableHead.innerHTML = '<tr><th>ID</th><th>ROLE</th><th>POS</th><th>SPD</th><th>HL</th></tr>';
      }
      this._tableBody.innerHTML = '';
      const limit = Math.min(n, 42);
      for (let i = 0; i < limit; i++) {
        const o = i * BODY_STRIDE;
        const tr = document.createElement('tr');
        tr.className = i === this._selectedBodyIdx ? 'is-clickable is-selected' : 'is-clickable';
        tr.addEventListener('click', () => {
          this._selectedBodyIdx = i;
          if (this.onSelectBody) this.onSelectBody(i);
        });
        const eid = Math.round(bodies[o + 15] ?? i);
        const role = safeName(BODY_ROLES, Math.round(bodies[o + 11] || 0), 'BODY');
        const hl = Math.round(bodies[o + 14] || 0);
        const hlStr = hl === 2 ? 'HELD' : hl === 1 ? 'AIM' : '';
        tr.appendChild(el('td', '', `#${eid}`));
        tr.appendChild(el('td', '', role));
        tr.appendChild(el('td', '', `${fmt(bodies[o], 1)},${fmt(bodies[o + 1], 1)},${fmt(bodies[o + 2], 1)}`));
        tr.appendChild(el('td', '', fmt(bodies[o + 12] || 0, 1)));
        tr.appendChild(el('td', '', hlStr));
        this._tableBody.appendChild(tr);
      }
    } else if (this._tableMode === 'ghosts') {
      const n = Math.min(ghostPlayerCount || 0, ghostPlayers ? Math.floor(ghostPlayers.length / GHOST_PLAYER_STRIDE) : 0);
      this._tableHead.innerHTML = '<tr><th>BR</th><th>POS</th><th>SPD</th><th>HOLD</th><th>α</th></tr>';
      this._tableBody.innerHTML = '';
      for (let i = 0; i < n; i++) {
        const o = i * GHOST_PLAYER_STRIDE;
        const bi = Math.round(ghostPlayers[o + 12] || 0);
        const info = BRANCH_COLORS[bi % BRANCH_COLORS.length] || BRANCH_COLORS[0];
        const tr = document.createElement('tr');
        const brTd = el('td', '', info.label);
        brTd.style.color = info.hex;
        tr.appendChild(brTd);
        tr.appendChild(el('td', '', `${fmt(ghostPlayers[o], 1)},${fmt(ghostPlayers[o + 1], 1)},${fmt(ghostPlayers[o + 2], 1)}`));
        tr.appendChild(el('td', '', fmt(ghostPlayers[o + 9] || 0, 2)));
        tr.appendChild(el('td', '', (ghostPlayers[o + 10] || 0) > 0.5 ? 'YES' : '—'));
        tr.appendChild(el('td', '', fmt(ghostPlayers[o + 13] || 0, 2)));
        this._tableBody.appendChild(tr);
      }
      if (n === 0) {
        const tr = document.createElement('tr');
        const td = el('td', 'mdp-empty', 'Fork timeline (T) to see Ghost Neo replays.');
        td.colSpan = 5;
        tr.appendChild(td);
        this._tableBody.appendChild(tr);
      }
    } else {
      const n = Math.min(trailCount || 0, trails ? Math.floor(trails.length / TRAIL_STRIDE) : 0);
      this._tableHead.innerHTML = '<tr><th>#</th><th>KIND</th><th>A</th><th>B</th><th>INT</th></tr>';
      this._tableBody.innerHTML = '';
      const limit = Math.min(n, 32);
      for (let i = 0; i < limit; i++) {
        const o = i * TRAIL_STRIDE;
        const tr = document.createElement('tr');
        tr.appendChild(el('td', '', String(i)));
        tr.appendChild(el('td', '', (trails[o + 6] || 0) < 0.5 ? 'BULLET' : 'PROP'));
        tr.appendChild(el('td', '', `${fmt(trails[o], 1)},${fmt(trails[o + 1], 1)},${fmt(trails[o + 2], 1)}`));
        tr.appendChild(el('td', '', `${fmt(trails[o + 3], 1)},${fmt(trails[o + 4], 1)},${fmt(trails[o + 5], 1)}`));
        tr.appendChild(el('td', '', fmt(trails[o + 7] || 0, 2)));
        this._tableBody.appendChild(tr);
      }
    }
  }

  _renderInspector(player, bodies, bodyCount) {
    this._inspList.innerHTML = '';
    const addRow = (k, v) => {
      const r = el('div', 'mdp-insp-row');
      r.appendChild(el('span', 'mdp-insp-k', k));
      r.appendChild(el('span', 'mdp-insp-v', v));
      this._inspList.appendChild(r);
    };

    if (this._selectedBodyIdx >= 0 && bodies && this._selectedBodyIdx < bodyCount) {
      const o = this._selectedBodyIdx * BODY_STRIDE;
      const role = safeName(BODY_ROLES, Math.round(bodies[o + 11] || 0), 'BODY');
      const shape = safeName(SHAPE_NAMES, Math.round(bodies[o + 10] || 0), 'SHAPE');
      addRow('ENTITY ID', `#${Math.round(bodies[o + 15] ?? this._selectedBodyIdx)}`);
      addRow('ROLE / SHAPE', `${role} · ${shape}`);
      addRow('POS (m)', `${fmt(bodies[o], 2)}, ${fmt(bodies[o + 1], 2)}, ${fmt(bodies[o + 2], 2)}`);
      addRow('EXTENTS', `${fmt(bodies[o + 7], 2)} × ${fmt(bodies[o + 8], 2)} × ${fmt(bodies[o + 9], 2)}`);
      addRow('SPEED', `${fmt(bodies[o + 12] || 0, 2)} m/s`);
      addRow('CONTACT', (bodies[o + 13] || 0) > 0.5 ? 'YES' : 'NO');
    } else if (player && player.length >= 20) {
      addRow('NEO POS', `${fmt(player[0], 2)}, ${fmt(player[1], 2)}, ${fmt(player[2], 2)}`);
      addRow('NEO VEL', `${fmt(player[3], 2)}, ${fmt(player[4], 2)}, ${fmt(player[5], 2)}`);
      addRow('YAW / PITCH', `${fmt(player[6] * 57.3, 1)}° / ${fmt(player[7] * 57.3, 1)}°`);
      addRow('GROUNDED', player[9] > 0.5 ? 'YES' : 'AIR');
      addRow('HOLD / CHG', `${player[12] > 0.5 ? 'HELD' : '—'} · ${Math.round((player[13] || 0) * 100)}%`);
      addRow('LEAN / SWAY', `${fmt(player[14] || 0, 2)} / ${fmt(player[17] || 0, 2)}`);
    } else {
      this._inspList.appendChild(el('div', 'mdp-empty', 'Aim at a prop or click a Bodies row to inspect.'));
    }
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
      const row = el('div', 'mdp-ps-slot');
      const main = el('div', 'mdp-ps-slot-main');
      const nameWrap = el('div', 'mdp-ps-slot-name');
      nameWrap.appendChild(el('span', 'mdp-err-dot'));
      const nameEl = el('span', '', s.name ? String(s.name) : DEFAULT_SCRIPT_SLOTS[id]?.name || `Slot #${id}`);
      nameWrap.appendChild(nameEl);
      const metaEl = el('div', 'mdp-ps-slot-meta', `inv ${Math.round(s.invocations || 0)}`);
      main.appendChild(nameWrap);
      main.appendChild(metaEl);

      const toggleBtn = el('button', s.enabled ? 'mdp-ps-toggle is-on' : 'mdp-ps-toggle', s.enabled ? 'ON' : 'OFF');
      toggleBtn.type = 'button';
      toggleBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const cur = this._findSlot(id);
        const nextEn = !(cur && cur.enabled);
        if (this.onScriptToggle) {
          const res = this.onScriptToggle(id, nextEn);
          if (res && typeof res === 'object' && res.status) this.updateScriptStatus(res.status);
          else if (this.onRequestStatus) {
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
    if (res && typeof res === 'object' && res.status) this.updateScriptStatus(res.status);
    else if (this.onRequestStatus) {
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
    if (this._psSlotRefs.size !== slots.length) this._renderScriptSlots(slots);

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
      ? `${errorCount} error${errorCount === 1 ? '' : 's'}`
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
        this._psLogs.appendChild(el('div', 'mdp-empty', 'No script logs yet.'));
      } else {
        for (let i = 0; i < logs.length; i++) {
          this._psLogs.appendChild(el('div', 'mdp-ps-log-line', String(logs[i])));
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
    if (this._shell && this._shell.parentNode) this._shell.parentNode.removeChild(this._shell);
    this._shell = null;
  }
}
