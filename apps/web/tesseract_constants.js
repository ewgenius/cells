// Tesseract 4D — Locked ABI constants matching examples/tesseract bit-for-bit

export const BODY4_STRIDE = 24;
export const SPRING4_STRIDE = 12;
export const SLICE_VERT_STRIDE = 8;
export const TELEMETRY_LEN = 24;
export const AUDIO_CUE_STRIDE = 12;

export const SHAPE_TESSERACT = 0;
export const SHAPE_HYPERSPHERE = 1;
export const SHAPE_ORTHOPLEX = 2;
export const SHAPE_SIMPLEX = 3;
export const SHAPE_CELL24 = 4;

export const SHAPE_KINDS = [
  'Tesseract (8-Cell)',
  'Hypersphere (S³)',
  '16-Cell (Orthoplex)',
  '5-Cell (Simplex)',
  '24-Cell',
];

export const SHAPE_SHORT = [
  '8-Cell',
  'S³',
  '16-Cell',
  '5-Cell',
  '24-Cell',
];

export const ROLE_HERO = 0;
export const ROLE_PROP = 1;
export const ROLE_MONOLITH = 2;

export const BODY4_ROLES = ['HERO', 'PROP', 'MONOLITH'];
export const BODY_ROLES = BODY4_ROLES;

export const PRESETS = [
  'Hyper-Cathedral',
  'Phase-Through Walls',
  'Clifford Cosmos',
  '4D Hyper-Chain',
  'Miegakure Slicer',
];
export const PRESET_NAMES = PRESETS;

export const ROTATION_PLANES = ['XY', 'XZ', 'YZ', 'XW', 'YW', 'ZW'];

export const VIEW_MODES = ['Both', '4D Proj', '3D Slice'];
export const VIEW_MODE_BOTH = 0;
export const VIEW_MODE_PROJ = 1;
export const VIEW_MODE_SLICE = 2;

export const AUDIO_CUE_FLOOR_IMPACT = 1;
export const AUDIO_CUE_W_WALL_BOUNCE = 2;
export const AUDIO_CUE_COLLIDE = 3;
export const AUDIO_CUE_SPAWN = 4;
export const AUDIO_CUE_SLICE_CHIME = 5;

export const AUDIO_CUE_NAMES = Object.freeze({
  [AUDIO_CUE_FLOOR_IMPACT]: 'FLOOR',
  [AUDIO_CUE_W_WALL_BOUNCE]: 'W-WALL',
  [AUDIO_CUE_COLLIDE]: 'COLLIDE',
  [AUDIO_CUE_SPAWN]: 'SPAWN',
  [AUDIO_CUE_SLICE_CHIME]: 'SLICE',
});

export const GRAVITY_PRESETS = [
  { id: 'earth', label: 'Earth (-Y)', g: [0.0, -9.81, 0.0, 0.0] },
  { id: 'low', label: 'Low (-Y)', g: [0.0, -2.5, 0.0, 0.0] },
  { id: 'zero', label: 'Zero-G', g: [0.0, 0.0, 0.0, 0.0] },
  { id: 'hyperw', label: 'Hyper-W (-W)', g: [0.0, 0.0, 0.0, -6.5] },
  { id: 'diag', label: 'Diagonal (-Y -W)', g: [0.0, -6.5, 0.0, -4.5] },
];
