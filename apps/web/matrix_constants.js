// Matrix Time Playground — Shared WASM ABI constants & palette definitions
// Matches examples/matrix exports bit-for-bit.

export const BODY_STRIDE = 16;
// [px, py, pz, qx, qy, qz, qw, hx, hy, hz, shape_kind, role, speed, contact_flag, highlight, entity_id]

export const PLAYER_STRIDE = 20;
// [px, py, pz, vx, vy, vz, yaw, pitch, anim_phase, grounded, speed_norm, jump_t, hold_flag, throw_charge, lean_back, time_scale, rewinding, jump_charge, active_branch, entity_id]

export const GHOST_PLAYER_STRIDE = 16;
// [px, py, pz, vx, vy, vz, yaw, anim_phase, grounded, speed_norm, hold_flag, lean_back, branch_id, alpha, active_flag, acro_packed]

export const PLAYER_ACTION_LEN = 12;
// [jumpCharge, acroKind, acroProg, wallContact, wallNx, wallNz, comboStep, hitFlash, ragdollT, ragPitch, ragRoll, onLadder]

export const AGENT_STRIDE = 16;
// [px, py, pz, vx, vy, vz, yaw, anim_phase, grounded, speed_norm, acro_kind, acro_prog, rag_pitch, rag_roll, alert_state, entity_index]

export const MAX_AGENTS = 6;

export const ACRO_NONE = 0;
export const ACRO_FRONT_FLIP = 1;
export const ACRO_WALL_RUN = 2;
export const ACRO_WALL_FLIP = 3;
export const ACRO_DIVE_ROLL = 4;
export const ACRO_PUNCH_L = 5;
export const ACRO_PUNCH_R = 6;
export const ACRO_UPPERCUT = 7;
export const ACRO_KICK_SPIN = 8;
export const ACRO_KICK_FLY = 9;
export const ACRO_RAGDOLL = 10;
export const ACRO_GETUP = 11;
export const ACRO_CLIMB = 12;

export const GHOST_BODY_STRIDE = 16;
// [px, py, pz, qx, qy, qz, qw, hx, hy, hz, shape_kind, role, branch_id, alpha, 0, 0]

export const TRAIL_STRIDE = 8;
// [ax, ay, az, bx, by, bz, kind, intensity]  (kind: 0=bullet, 1=thrown_prop)

export const TELEMETRY_LEN = 24;
// [0]tick [1]sim_time [2]time_scale [3]rewinding [4]paused [5]active_branch [6]branch_count
// [7]history_len [8]history_cursor [9]max_history [10]body_count [11]ghost_player_count
// [12]ghost_body_count [13]trail_count [14]held_entity_id [15]player_grounded [16]player_speed
// [17]bullet_time_on [18]neo_boost [19]active_contacts [20]total_entities [21]archetypes
// [22]rel_edges [23]fork_cursor_time

export const AUDIO_CUE_STRIDE = 12;
// [kind, x, y, z, intensity, pitch, duration, entity_id, time_scale, 0, 0, 0]

export const SHAPE_BOX = 0;
export const SHAPE_SPHERE = 1;
export const SHAPE_CAPSULE = 2;
export const SHAPE_LADDER = 3;
export const SHAPE_KATANA = 4;

export const ROLE_PLATFORM = 0;
export const ROLE_PILLAR = 1;
export const ROLE_CRATE = 2;
export const ROLE_METAL_ORB = 3;
export const ROLE_TOWER_BLOCK = 4;
export const ROLE_BULLET_ORB = 5;
export const ROLE_LADDER = 6;
export const ROLE_WALL = 7;
export const ROLE_KATANA = 8;
export const ROLE_SEVERED_LIMB = 9;

export const LIMB_HEAD = 1;
export const LIMB_LARM = 2;
export const LIMB_RARM = 4;
export const LIMB_LLEG = 8;
export const LIMB_RLEG = 16;
export const LIMB_ALL = 31;

export const ALERT_DEAD = 4;

export const BODY_ROLES = Object.freeze([
  'PLATFORM',
  'PILLAR',
  'CRATE',
  'METAL_ORB',
  'TOWER_BLOCK',
  'BULLET_ORB',
  'Ladder',
  'Parkour Wall',
  'Katana',
  'Severed Limb',
]);

export const SHAPE_NAMES = Object.freeze(['BOX', 'SPHERE', 'CAPSULE', 'LADDER', 'KATANA']);

export const HIGHLIGHT_NONE = 0;
export const HIGHLIGHT_AIMED = 1;
export const HIGHLIGHT_HELD = 2;

export const AUDIO_CUE_FOOTSTEP = 1;
export const AUDIO_CUE_JUMP = 2;
export const AUDIO_CUE_LAND = 3;
export const AUDIO_CUE_GRAB = 4;
export const AUDIO_CUE_THROW = 5;
export const AUDIO_CUE_IMPACT = 6;
export const AUDIO_CUE_BULLET_FIRE = 7;
export const AUDIO_CUE_TIME_SLOW = 8;
export const AUDIO_CUE_REWIND_PULSE = 9;
export const AUDIO_CUE_FORK_SPLIT = 10;

export const AUDIO_CUE_NAMES = Object.freeze({
  [AUDIO_CUE_FOOTSTEP]: 'FOOTSTEP',
  [AUDIO_CUE_JUMP]: 'JUMP',
  [AUDIO_CUE_LAND]: 'LAND',
  [AUDIO_CUE_GRAB]: 'GRAB',
  [AUDIO_CUE_THROW]: 'THROW',
  [AUDIO_CUE_IMPACT]: 'IMPACT',
  [AUDIO_CUE_BULLET_FIRE]: 'BULLET',
  [AUDIO_CUE_TIME_SLOW]: 'SLOWMO',
  [AUDIO_CUE_REWIND_PULSE]: 'REWIND',
  [AUDIO_CUE_FORK_SPLIT]: 'FORK',
});

export const BRANCH_LABELS = Object.freeze(['A', 'B', 'C', 'D']);

export const BRANCH_COLORS = Object.freeze([
  { id: 0, label: 'A', hex: '#39ff88', rgb: [0.224, 1.0, 0.533], name: 'Emerald' },
  { id: 1, label: 'B', hex: '#38e8ff', rgb: [0.220, 0.910, 1.0], name: 'Cyan' },
  { id: 2, label: 'C', hex: '#ffd15c', rgb: [1.0, 0.820, 0.361], name: 'Gold' },
  { id: 3, label: 'D', hex: '#ff5ec4', rgb: [1.0, 0.369, 0.769], name: 'Magenta' },
]);

export const TIME_PRESETS = Object.freeze([
  { label: 'Freeze 0x', scale: 0.0 },
  { label: 'Matrix 0.12x', scale: 0.12 },
  { label: 'Slow 0.35x', scale: 0.35 },
  { label: 'Normal 1x', scale: 1.0 },
]);

export const DEFAULT_SCRIPT_SLOTS = Object.freeze([
  { id: 0, name: 'Auto Bullet-Time', enabled: false },
  { id: 1, name: 'Turret Volley', enabled: false },
  { id: 2, name: 'Low-Gravity Dojo', enabled: false },
]);
