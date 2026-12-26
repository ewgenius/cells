// Bloodstream Game — Zero-dependency WebGPU Renderer (ABI v3)
// Matches games/bloodstream/sim.blood ABI_VERSION = 3 float strides byte-for-byte.
// Direct GPU storage uploads via device.queue.writeBuffer with zero per-entity JS loops.

const WORLD_W = 1440;
const WORLD_H = 1120;

// Exact float strides (ABI_VERSION = 3)
const STRIDE_LOBE = 20;
const STRIDE_VESSEL = 12;
const STRIDE_ORGAN = 12;
const STRIDE_CELL = 8;
const STRIDE_LINK = 6;
const STRIDE_HAZARD = 10;
const STRIDE_GRID_ITEM = 8;

// FrameUniforms: 24 x f32 = 96 bytes (16-byte aligned)
const UNIFORM_FLOATS = 24;
const UNIFORM_BYTES = UNIFORM_FLOATS * 4;

const MIN_BUFFER_FLOATS = 16;

const ALPHA_BLEND = {
  color: {
    srcFactor: 'src-alpha',
    dstFactor: 'one-minus-src-alpha',
    operation: 'add',
  },
  alpha: {
    srcFactor: 'one',
    dstFactor: 'one-minus-src-alpha',
    operation: 'add',
  },
};

function nextPow2(n) {
  let v = Math.max(n | 0, MIN_BUFFER_FLOATS);
  v -= 1;
  v |= v >> 1;
  v |= v >> 2;
  v |= v >> 4;
  v |= v >> 8;
  v |= v >> 16;
  return v + 1;
}

function makeStorageSlot(device, label, usage) {
  const floats = MIN_BUFFER_FLOATS;
  const buffer = device.createBuffer({
    label,
    size: floats * 4,
    usage,
  });
  return { label, usage, floats, buffer };
}

function ensureStorageSlot(device, slot, neededFloats) {
  if (neededFloats <= slot.floats) return false;
  const nextFloats = nextPow2(neededFloats);
  const old = slot.buffer;
  slot.buffer = device.createBuffer({
    label: slot.label,
    size: nextFloats * 4,
    usage: slot.usage,
  });
  slot.floats = nextFloats;
  if (old && typeof old.destroy === 'function') old.destroy();
  return true;
}

function writeFloatSlice(device, slot, arr, activeFloats) {
  if (!arr || activeFloats <= 0) return;
  const maxAvailable = Math.min(activeFloats, arr.length);
  if (maxAvailable <= 0) return;
  device.queue.writeBuffer(slot.buffer, 0, arr.buffer, arr.byteOffset, maxAvailable * 4);
}

function finiteOr(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/**
 * Create a WebGPU renderer for the standalone Bloodstream game (ABI v3).
 * Returns null cleanly if WebGPU is unavailable, initialization fails, or WGSL fails to compile.
 *
 * @param {HTMLCanvasElement} canvas
 * @param {{ shaderUrl?: string, shaderSource?: string }} [options]
 */
export async function createGameWebGpuRenderer(canvas, options = {}) {
  const gpu = typeof navigator !== 'undefined' ? navigator.gpu : undefined;
  if (!gpu || !canvas) return null;

  let adapter = null;
  try {
    adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) adapter = await gpu.requestAdapter();
  } catch (err) {
    console.warn('[bloodstream-game/webgpu] adapter request failed:', err?.message || err);
    return null;
  }
  if (!adapter) return null;

  let device = null;
  try {
    device = await adapter.requestDevice();
  } catch (err) {
    console.warn('[bloodstream-game/webgpu] device request failed:', err?.message || err);
    return null;
  }
  if (!device) return null;

  let ctx = null;
  try {
    ctx = canvas.getContext('webgpu');
  } catch (err) {
    console.warn('[bloodstream-game/webgpu] webgpu context unavailable:', err?.message || err);
    if (typeof device.destroy === 'function') device.destroy();
    return null;
  }
  if (!ctx) {
    if (typeof device.destroy === 'function') device.destroy();
    return null;
  }

  let wgslSource = options.shaderSource;
  if (typeof wgslSource !== 'string' || wgslSource.length === 0) {
    const shaderUrl = options.shaderUrl || '/game_shaders.wgsl';
    try {
      const res = await fetch(shaderUrl, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${shaderUrl}`);
      wgslSource = await res.text();
    } catch (err) {
      console.warn('[bloodstream-game/webgpu] shader load failed:', err?.message || err);
      if (typeof device.destroy === 'function') device.destroy();
      return null;
    }
  }

  const format = typeof gpu.getPreferredCanvasFormat === 'function'
    ? gpu.getPreferredCanvasFormat()
    : 'bgra8unorm';

  let destroyed = false;
  let canvasW = Math.max(canvas.width || 1440, 1);
  let canvasH = Math.max(canvas.height || 1120, 1);

  if (device.lost && typeof device.lost.then === 'function') {
    device.lost.then((info) => {
      destroyed = true;
      if (info && info.reason !== 'destroyed') {
        console.warn('[bloodstream-game/webgpu] device lost:', info.message || info.reason);
      }
    });
  }

  try {
    ctx.configure({
      device,
      format,
      alphaMode: 'opaque',
    });
  } catch (err) {
    console.warn('[bloodstream-game/webgpu] canvas configure failed:', err?.message || err);
    if (typeof device.destroy === 'function') device.destroy();
    return null;
  }

  const hasErrorScopes = typeof device.pushErrorScope === 'function' && typeof device.popErrorScope === 'function';
  if (hasErrorScopes) device.pushErrorScope('validation');

  let shaderModule;
  let bindGroupLayout;
  let pipelines;
  let uniformBuffer;
  let slots;

  try {
    shaderModule = device.createShaderModule({
      label: 'bloodstream-game-shaders',
      code: wgslSource,
    });

    if (typeof shaderModule.getCompilationInfo === 'function') {
      const info = await shaderModule.getCompilationInfo();
      const errs = info && Array.isArray(info.messages)
        ? info.messages.filter((m) => m.type === 'error')
        : [];
      if (errs.length > 0) {
        const first = errs[0];
        console.warn(`[bloodstream-game/webgpu] WGSL error (L${first.lineNum}:${first.linePos}): ${first.message}`);
        if (hasErrorScopes) await device.popErrorScope();
        if (typeof device.destroy === 'function') device.destroy();
        return null;
      }
    }

    const storageUsage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    const uniformUsage = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;

    uniformBuffer = device.createBuffer({
      label: 'bgame-frame-uniforms',
      size: UNIFORM_BYTES,
      usage: uniformUsage,
    });

    slots = {
      lobes: makeStorageSlot(device, 'bgame-lobes', storageUsage),
      vessels: makeStorageSlot(device, 'bgame-vessels', storageUsage),
      organs: makeStorageSlot(device, 'bgame-organs', storageUsage),
      cells: makeStorageSlot(device, 'bgame-cells', storageUsage),
      links: makeStorageSlot(device, 'bgame-links', storageUsage),
      hazards: makeStorageSlot(device, 'bgame-hazards', storageUsage),
      gridItems: makeStorageSlot(device, 'bgame-grid-items', storageUsage),
    };

    const allStages = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    bindGroupLayout = device.createBindGroupLayout({
      label: 'bgame-bgl',
      entries: [
        { binding: 0, visibility: allStages, buffer: { type: 'uniform' } },
        { binding: 1, visibility: allStages, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: allStages, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: allStages, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: allStages, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: allStages, buffer: { type: 'read-only-storage' } },
        { binding: 6, visibility: allStages, buffer: { type: 'read-only-storage' } },
        { binding: 7, visibility: allStages, buffer: { type: 'read-only-storage' } },
      ],
    });

    const pipelineLayout = device.createPipelineLayout({
      label: 'bgame-pl',
      bindGroupLayouts: [bindGroupLayout],
    });

    const makePipeline = (label, vsEntry, fsEntry, blend) => device.createRenderPipeline({
      label,
      layout: pipelineLayout,
      vertex: { module: shaderModule, entryPoint: vsEntry },
      fragment: {
        module: shaderModule,
        entryPoint: fsEntry,
        targets: [blend ? { format, blend } : { format }],
      },
      primitive: { topology: 'triangle-list' },
    });

    pipelines = {
      backdrop: makePipeline('backdrop-back', 'vs_quad', 'fs_backdrop_back', null),
      gridItems: makePipeline('grid-items', 'vs_grid_item', 'fs_grid_item', ALPHA_BLEND),
      vesselWall: makePipeline('vessel-wall', 'vs_vessel', 'fs_vessel_wall', ALPHA_BLEND),
      vesselLumen: makePipeline('vessel-lumen', 'vs_vessel', 'fs_vessel_lumen', ALPHA_BLEND),
      organInternal: makePipeline('organ-internal', 'vs_organ_internal', 'fs_organ_internal', ALPHA_BLEND),
      links: makePipeline('links', 'vs_link', 'fs_link', ALPHA_BLEND),
      cells: makePipeline('cells', 'vs_cell', 'fs_cell', ALPHA_BLEND),
      skinOverlay: makePipeline('skin-overlay', 'vs_body_bounds', 'fs_skin_overlay', ALPHA_BLEND),
      organLung: makePipeline('organ-lung', 'vs_organ_lung', 'fs_organ_lung', ALPHA_BLEND),
      organWound: makePipeline('organ-wound', 'vs_organ_wound', 'fs_organ_wound', ALPHA_BLEND),
      organMouth: makePipeline('organ-mouth', 'vs_organ_mouth', 'fs_organ_mouth', ALPHA_BLEND),
      organEye: makePipeline('organ-eye', 'vs_organ_eye', 'fs_organ_eye', ALPHA_BLEND),
      glasses: makePipeline('glasses', 'vs_glasses', 'fs_glasses', ALPHA_BLEND),
      hazards: makePipeline('hazards', 'vs_hazard', 'fs_hazard', ALPHA_BLEND),
    };

    if (hasErrorScopes) {
      const validationErr = await device.popErrorScope();
      if (validationErr) {
        console.warn('[bloodstream-game/webgpu] pipeline validation error:', validationErr.message);
        if (typeof device.destroy === 'function') device.destroy();
        return null;
      }
    }
  } catch (err) {
    console.warn('[bloodstream-game/webgpu] initialization failed:', err?.message || err);
    if (hasErrorScopes) {
      try { await device.popErrorScope(); } catch { /* ignore */ }
    }
    if (typeof device.destroy === 'function') device.destroy();
    return null;
  }

  let bindGroup = null;
  const rebuildBindGroup = () => {
    bindGroup = device.createBindGroup({
      label: 'bgame-bg',
      layout: bindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: { buffer: slots.lobes.buffer } },
        { binding: 2, resource: { buffer: slots.vessels.buffer } },
        { binding: 3, resource: { buffer: slots.organs.buffer } },
        { binding: 4, resource: { buffer: slots.cells.buffer } },
        { binding: 5, resource: { buffer: slots.links.buffer } },
        { binding: 6, resource: { buffer: slots.hazards.buffer } },
        { binding: 7, resource: { buffer: slots.gridItems.buffer } },
      ],
    });
  };
  rebuildBindGroup();

  // Pre-allocated uniform staging buffer + render pass descriptor (zero steady-state allocs)
  const uniformData = new Float32Array(UNIFORM_FLOATS);
  const colorAttachment = {
    view: null,
    clearValue: { r: 0.02, g: 0.004, b: 0.004, a: 1.0 },
    loadOp: 'clear',
    storeOp: 'store',
  };
  const renderPassDesc = {
    label: 'bloodstream-game-main',
    colorAttachments: [colorAttachment],
  };

  let adapterInfo = null;
  if (adapter.info) {
    adapterInfo = adapter.info;
  } else if (typeof adapter.requestAdapterInfo === 'function') {
    try {
      adapterInfo = await adapter.requestAdapterInfo();
    } catch {
      adapterInfo = null;
    }
  }

  function resize(cssW, cssH, dpr = 1) {
    if (destroyed) return;
    const scale = Math.max(Number.isFinite(dpr) ? dpr : 1, 1);
    const pw = Math.max(1, Math.round(Math.max(cssW || 0, 1) * scale));
    const ph = Math.max(1, Math.round(Math.max(cssH || 0, 1) * scale));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    canvasW = pw;
    canvasH = ph;
  }

  let lastUploadedRev = -1;

  function render(frame) {
    if (destroyed || !frame) return false;

    const lobesArr = frame.lobes;
    const vesselsArr = frame.vessels;
    const organsArr = frame.organs;
    const cellsArr = frame.cells;
    const linksArr = frame.links;
    const hazardsArr = frame.hazards;
    const gridItemsArr = frame.gridItems;

    const nLobes = lobesArr ? Math.max(0, Math.min(frame.nLobes | 0, (lobesArr.length / STRIDE_LOBE) | 0)) : 0;
    const nVessels = vesselsArr ? Math.max(0, Math.min(frame.nVessels | 0, (vesselsArr.length / STRIDE_VESSEL) | 0)) : 0;
    const nOrgans = organsArr ? Math.max(0, Math.min(frame.nOrgans | 0, (organsArr.length / STRIDE_ORGAN) | 0)) : 0;
    const nCells = cellsArr ? Math.max(0, Math.min(frame.nCells | 0, (cellsArr.length / STRIDE_CELL) | 0)) : 0;
    const nLinks = linksArr ? Math.max(0, Math.min(frame.nLinks | 0, (linksArr.length / STRIDE_LINK) | 0)) : 0;
    const nHazards = hazardsArr ? Math.max(0, Math.min(frame.nHazards | 0, (hazardsArr.length / STRIDE_HAZARD) | 0)) : 0;
    const nGridItems = gridItemsArr ? Math.max(0, Math.min(frame.nGridItems | 0, (gridItemsArr.length / STRIDE_GRID_ITEM) | 0)) : 0;

    const fLobes = nLobes * STRIDE_LOBE;
    const fVessels = nVessels * STRIDE_VESSEL;
    const fOrgans = nOrgans * STRIDE_ORGAN;
    const fCells = nCells * STRIDE_CELL;
    const fLinks = nLinks * STRIDE_LINK;
    const fHazards = nHazards * STRIDE_HAZARD;
    const fGridItems = nGridItems * STRIDE_GRID_ITEM;

    let grew = false;
    if (ensureStorageSlot(device, slots.lobes, fLobes)) grew = true;
    if (ensureStorageSlot(device, slots.vessels, fVessels)) grew = true;
    if (ensureStorageSlot(device, slots.organs, fOrgans)) grew = true;
    if (ensureStorageSlot(device, slots.cells, fCells)) grew = true;
    if (ensureStorageSlot(device, slots.links, fLinks)) grew = true;
    if (ensureStorageSlot(device, slots.hazards, fHazards)) grew = true;
    if (ensureStorageSlot(device, slots.gridItems, fGridItems)) grew = true;
    if (grew) rebuildBindGroup();

    const rev = Number.isFinite(frame.simRev) ? frame.simRev : -1;
    if (rev < 0 || rev !== lastUploadedRev || grew) {
      writeFloatSlice(device, slots.lobes, lobesArr, fLobes);
      writeFloatSlice(device, slots.vessels, vesselsArr, fVessels);
      writeFloatSlice(device, slots.organs, organsArr, fOrgans);
      writeFloatSlice(device, slots.cells, cellsArr, fCells);
      writeFloatSlice(device, slots.links, linksArr, fLinks);
      writeFloatSlice(device, slots.hazards, hazardsArr, fHazards);
      writeFloatSlice(device, slots.gridItems, gridItemsArr, fGridItems);
      lastUploadedRev = rev;
    }

    const tel = frame.telemetry;
    uniformData[0] = finiteOr(frame.worldW, WORLD_W);
    uniformData[1] = finiteOr(frame.worldH, WORLD_H);
    uniformData[2] = finiteOr(frame.time ?? frame.timeSec, 0);
    uniformData[3] = finiteOr(frame.skinOpacity, 0.48);
    uniformData[4] = nLobes;
    uniformData[5] = nVessels;
    uniformData[6] = nOrgans;
    uniformData[7] = nCells;
    uniformData[8] = nLinks;
    uniformData[9] = finiteOr(frame.avgO2, tel ? finiteOr(tel[2], 0.85) : 0.85);
    uniformData[10] = finiteOr(frame.avgBloodVol, tel ? finiteOr(tel[3], 1.0) : 1.0);
    uniformData[11] = finiteOr(frame.avgInflam, tel ? finiteOr(tel[4], 0.0) : 0.0);
    uniformData[12] = finiteOr(frame.avgTemp, tel && tel[25] > 1 ? tel[25] : 37.0);
    uniformData[13] = finiteOr(frame.organismDead, tel && tel[29] > 0 ? 1.0 : 0.0);
    uniformData[14] = Math.max(canvas.width || canvasW, 1);
    uniformData[15] = Math.max(canvas.height || canvasH, 1);
    uniformData[16] = finiteOr(frame.camX, WORLD_W * 0.5);
    uniformData[17] = finiteOr(frame.camY, WORLD_H * 0.5);
    uniformData[18] = finiteOr(frame.camZoom, 1.0);
    uniformData[19] = nHazards;
    uniformData[20] = nGridItems;
    uniformData[21] = 0;
    uniformData[22] = 0;
    uniformData[23] = 0;

    device.queue.writeBuffer(uniformBuffer, 0, uniformData.buffer, uniformData.byteOffset, UNIFORM_BYTES);

    const tex = ctx.getCurrentTexture();
    colorAttachment.view = tex.createView();

    const encoder = device.createCommandEncoder({ label: 'bgame-enc' });
    const pass = encoder.beginRenderPass(renderPassDesc);
    pass.setBindGroup(0, bindGroup);

    // 1. Abyssal backdrop, branching capillary roots & flesh cavity
    pass.setPipeline(pipelines.backdrop);
    pass.draw(6, 1, 0, 0);

    // 2. Arena 4x4 grid slots, Anchor A, Beacon B & Field Artifacts (under vessels/skin)
    if (nGridItems > 0) {
      pass.setPipeline(pipelines.gridItems);
      pass.draw(6, nGridItems, 0, 0);
    }

    // 3. Curved vascular network
    if (nVessels > 0) {
      pass.setPipeline(pipelines.vesselWall);
      pass.draw(6, nVessels, 0, 0);
      pass.setPipeline(pipelines.vesselLumen);
      pass.draw(6, nVessels, 0, 0);
    }

    // 4. Internal organs (Heart) under skin overlay
    if (nOrgans > 0) {
      pass.setPipeline(pipelines.organInternal);
      pass.draw(6, nOrgans, 0, 0);
    }

    // 5. Fibrin strands & leukocyte pseudopods
    if (nLinks > 0) {
      pass.setPipeline(pipelines.links);
      pass.draw(6, nLinks, 0, 0);
    }

    // 6. All blood cells, bacteria, droplets & gas puffs
    if (nCells > 0) {
      pass.setPipeline(pipelines.cells);
      pass.draw(6, nCells, 0, 0);
    }

    // 7. Translucent wet glossy skin overlay + lobe specialization & detached/anchor/beacon rims
    if (nLobes > 0) {
      pass.setPipeline(pipelines.skinOverlay);
      pass.draw(6, 1, 0, 0);
    }

    // 8. Surface organs (exact layering)
    if (nOrgans > 0) {
      pass.setPipeline(pipelines.organLung);
      pass.draw(6, nOrgans, 0, 0);
      pass.setPipeline(pipelines.organWound);
      pass.draw(6, nOrgans, 0, 0);
      pass.setPipeline(pipelines.organMouth);
      pass.draw(6, nOrgans, 0, 0);
      pass.setPipeline(pipelines.organEye);
      pass.draw(6, nOrgans, 0, 0);
      pass.setPipeline(pipelines.glasses);
      pass.draw(6, nOrgans, 0, 0);
    }

    // 9. Hazards drawn last so telegraphs, spores, lacerators & cysts are always legible
    if (nHazards > 0) {
      pass.setPipeline(pipelines.hazards);
      pass.draw(6, nHazards, 0, 0);
    }

    pass.end();
    device.queue.submit([encoder.finish()]);
    return true;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    try {
      if (uniformBuffer && typeof uniformBuffer.destroy === 'function') uniformBuffer.destroy();
      for (const slot of Object.values(slots)) {
        if (slot && slot.buffer && typeof slot.buffer.destroy === 'function') slot.buffer.destroy();
      }
      if (typeof ctx.unconfigure === 'function') ctx.unconfigure();
      if (typeof device.destroy === 'function') device.destroy();
    } catch {
      // Ignore teardown errors during context loss / page unload
    }
  }

  return {
    render,
    resize,
    destroy,
    adapterInfo,
  };
}
