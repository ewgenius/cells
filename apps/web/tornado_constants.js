// Tornado 3D — Shared ABI strides, EF presets, camera presets & mesh kinds

export const BODY_PACK_STRIDE = 16;   // px,py,pz, qx,qy,qz,qw, mesh_kind, sx,sy,sz, r,g,b, intact, flags
export const BODY_DEBUG_STRIDE = 12;  // entity_idx, vx,vy,vz, wind_x,wind_y,wind_z, mass, aero_class, fail_speed, group_id, stress
export const AUDIO_EVENT_MAX = 16;
export const AUDIO_EVENT_STRIDE = 8;  // x,y,z, intensity, mat_kind, evt_type, body_idx, speed
export const PARTICLE_STRIDE = 10;    // px,py,pz, vx,vy,vz, size, kind, spin, age
export const VORTEX_OUT_LEN = 32;
export const SCOUR_MAX = 64;
export const TELEMETRY_LEN = 24;

export const PARAM_V_MAX = 0;
export const PARAM_MOVE_SPEED = 1;
export const PARAM_HEADING_DEG = 2;
export const PARAM_CORE_RADIUS = 3;
export const PARAM_SWIRL_RATIO = 4;
export const PARAM_UPDRAFT_SCALE = 5;
export const PARAM_SUB_VORTICES = 6;
export const PARAM_TIME_SCALE = 7;
export const PARAM_FUNNEL_HEIGHT = 8;
export const PARAM_SWAY_AMP = 9;

export const PLAY_PAUSE = 0;
export const PLAY_FORWARD = 1;
export const PLAY_REWIND = 2;

export const MK_BOX = 0;
export const MK_ROOF_PANEL = 1;
export const MK_TREE_TRUNK = 2;
export const MK_TREE_FULL = 3;
export const MK_SILO = 4;
export const MK_BARREL = 5;
export const MK_HAY_BALE = 6;
export const MK_VEHICLE = 7;
export const MK_TOOL_FORK = 8;
export const MK_TOOL_SHOVEL = 9;
export const MK_RAGDOLL_TORSO = 10;
export const MK_RAGDOLL_HEAD = 11;
export const MK_RAGDOLL_LIMB = 12;
export const MK_FENCE = 13;
export const MK_PLANK = 14;
export const MK_LADDER = 15;
export const MK_WHEELBARROW = 16;
export const MK_WALL_WINDOW = 17;

export const EF_PRESETS = [
  { id: 0, label: 'EF0', name: 'Rope', vMax: 34, rc: 9, vt: 9, swirl: 0.22, subs: 0, updraft: 0.85, desc: 'Slender laminar rope funnel (65–85 mph)' },
  { id: 1, label: 'EF1', name: 'Cone', vMax: 45, rc: 12, vt: 11, swirl: 0.38, subs: 0, updraft: 0.95, desc: 'Classic slender cone, roof uplift (86–110 mph)' },
  { id: 2, label: 'EF2', name: 'Classic', vMax: 56, rc: 15, vt: 12, swirl: 0.55, subs: 1, updraft: 1.00, desc: 'Strong cone / stovepipe (111–135 mph)' },
  { id: 3, label: 'EF3', name: 'Stovepipe', vMax: 68, rc: 17, vt: 13, swirl: 0.72, subs: 2, updraft: 1.05, desc: 'Wide cone, severe village damage (136–165 mph)' },
  { id: 4, label: 'EF4', name: 'Wedge', vMax: 82, rc: 20, vt: 12, swirl: 0.92, subs: 3, updraft: 1.10, desc: 'Violent multi-vortex wedge (166–200 mph)' },
  { id: 5, label: 'EF5', name: 'Monster', vMax: 104, rc: 25, vt: 15, swirl: 1.22, subs: 4, updraft: 1.22, desc: 'Extreme multi-vortex super-wedge (>200 mph)' },
];

export const AERO_CLASS_NAMES = [
  'Compact',
  'Sheet',
  'Rod',
  'Tree',
  'Ragdoll',
  'Foundation',
];

export const MESH_KIND_NAMES = [
  'Box / Wall',
  'Roof Panel',
  'Tree Trunk',
  'Pine Tree',
  'Grain Silo',
  'Steel Barrel',
  'Hay Bale',
  'Pickup Truck',
  'Pitchfork',
  'Shovel',
  'Torso',
  'Head',
  'Limb',
  'Fence Panel',
  'Plank',
  'Ladder',
  'Wheelbarrow',
  'Window Wall',
];

export function describeBody(idx, meshKind, groupId) {
  const mk = Math.round(meshKind);
  const g = Math.round(groupId);
  const part = MESH_KIND_NAMES[mk] || `Part #${idx}`;
  if (g >= 1 && g <= 4) return `House #${g} · ${part}`;
  if (g === 5) return `Red Barn · ${part}`;
  if (g === 6) return `Grain Silo · ${part}`;
  if (g >= 200 && g <= 203) return `Person #${g - 199} · ${part}`;
  return `${part} #${idx}`;
}

export const CAMERA_PRESETS = {
  aerial: {
    label: 'Aerial',
    yaw: 0.62,
    pitch: 0.36,
    dist: 185,
    target: [-6, 30, -6],
    followCore: false,
  },
  chaser: {
    label: 'Chaser',
    yaw: 0.72,
    pitch: 0.14,
    dist: 142,
    target: [-6, 32, -6],
    followCore: false,
  },
  village: {
    label: 'Village',
    yaw: 2.35,
    pitch: 0.08,
    dist: 48,
    target: [-8, 12, -10],
    followCore: false,
  },
  orbit: {
    label: 'Track Core',
    yaw: 0.55,
    pitch: 0.18,
    dist: 122,
    target: [0, 30, 0],
    followCore: true,
  },
};
