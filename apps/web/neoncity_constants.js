// Neon City — Shared zero-dependency ABI strides & dark cyberpunk noir constants
// Leaf module: no imports, safe to import from renderer, app, audio, and tests.

export const CHUNK_GRID = 8;
export const BLOCKS_PER_CHUNK = 4;
export const BLOCK_SIZE = 48.0;
export const CHUNK_SIZE = 192.0;
export const CITY_SIZE = 1536.0;
export const HALF_CITY = 768.0;
export const ROAD_WIDTH = 16.0;
export const SIDEWALK_WIDTH = 3.8;
export const SKY_LEVELS = [36.0, 82.0, 150.0];
export const LAYOUT_LEN = 20;

// Fallback procedural layout matching 1536m scale until WASM provides neon_read_layout
export const DEFAULT_CITY_LAYOUT = new Float32Array([
  680.0, 640.0, 0.4, -0.7, 1.1, 0.13, 0.11, 0.07,
  540.0, 435.0, 305.0, 285.0, -585.0, -465.0, 255.0, 235.0,
  -45.0, -60.0, 165.0, 90.0,
]);

// Exact f32 buffer strides
export const BUILDING_STRIDE = 12;
export const SIGNAL_STRIDE = 8;
export const CAR_STRIDE = 12;
export const FLYER_STRIDE = 12;
export const PED_STRIDE = 8;
export const TELEMETRY_LEN = 24;
export const AUDIO_CUE_STRIDE = 12;

// Streaming / visibility layer bitflags
export const LAYER_BUILDINGS = 1;
export const LAYER_SIGNALS = 2;
export const LAYER_CARS = 4;
export const LAYER_SKY_L1 = 8;
export const LAYER_SKY_L23 = 16;
export const LAYER_PEDS = 32;

// Audio cue event IDs
export const AUDIO_CUE_SIREN = 1;
export const AUDIO_CUE_FLYBY = 2;
export const AUDIO_CUE_HORN = 3;
export const AUDIO_CUE_NEON_HUM = 4;
export const AUDIO_CUE_CHIME = 5;
export const AUDIO_CUE_SURGE = 6;

// Categorical enums
export const SIGNAL_STATES = ['RED', 'AMBER', 'GREEN'];
export const CAR_KINDS = ['MUSCLE', 'SEDAN', 'CAB', 'TRUCK', 'NCPD'];
export const FLYER_KINDS = ['SPINNER', 'AV4', 'DRONE', 'SKY NCPD'];
export const PED_STATES = ['WALKING', 'CHATTING', 'BROWSING', 'HAILING', 'FLEEING', 'WATCHING'];
export const BUILDING_STYLES = ['CORPO MEGA', 'DOWNTOWN NEON', 'SPRAWL', 'WATERFRONT'];
export const LOD_NAMES = ['STREET', 'DISTRICT', 'SKYLINE', 'METROPOLIS'];

// 6-stop Cyberpunk 2077 / Blade Runner noir neon signage palette (matching WGSL neon_palette):
// electric cyan, crimson, sodium amber, harbor teal, neon coral-orange, deep rose-crimson
const NEON_PALETTE = [
  [0.00, 0.91, 1.00], // cyan #00e8ff
  [1.00, 0.13, 0.33], // crimson #ff2255
  [1.00, 0.61, 0.16], // sodium amber #ff9c28
  [0.04, 0.80, 0.74], // harbor teal
  [1.00, 0.28, 0.16], // neon coral-orange
  [0.95, 0.10, 0.48], // deep blade-runner rose-crimson
];

/**
 * Exact coastal peninsula + bay harbor mask matching Blood `CityLayout.contains` byte-for-byte.
 *
 * @param {number} x
 * @param {number} z
 * @param {Float32Array | number[]} [cityLayout]
 * @returns {boolean}
 */
export function inCityPoint(x, z, cityLayout = DEFAULT_CITY_LAYOUT) {
  const l = cityLayout && cityLayout.length >= 16 ? cityLayout : DEFAULT_CITY_LAYOUT;
  const rx = Math.max(l[0], 100.0);
  const rz = Math.max(l[1], 100.0);
  const nx = x / rx;
  const nz = z / rz;
  const theta = Math.atan2(nz, nx);
  const coast = 1.0
    + l[5] * Math.sin(theta * 2.0 + l[2])
    - l[6] * Math.cos(theta * 3.0 + l[3])
    + l[7] * Math.sin(theta * 5.0 + l[4]);
  const bayDx = (x - l[8]) / Math.max(l[10], 40.0);
  const bayDz = (z - l[9]) / Math.max(l[11], 40.0);
  const inDx = (x - l[12]) / Math.max(l[14], 40.0);
  const inDz = (z - l[13]) / Math.max(l[15], 40.0);
  return Math.hypot(nx, nz) / Math.max(coast, 0.1) <= 1.0
    && bayDx * bayDx + bayDz * bayDz >= 1.0
    && inDx * inDx + inDz * inDz >= 1.0;
}

/**
 * Map a normalized hue scalar (wraps modulo 1) to an [r, g, b] cyberpunk noir neon color.
 * Mirrors the WGSL `neon_palette(h)` stops in neoncity_webgpu.js.
 *
 * @param {number} hue
 * @returns {[number, number, number]}
 */
export function neonHueColor(hue) {
  const safe = typeof hue === 'number' && Number.isFinite(hue) ? hue : 0;
  const wrapped = ((safe % 1) + 1) % 1;
  const scaled = wrapped * NEON_PALETTE.length;
  const i0 = Math.floor(scaled) % NEON_PALETTE.length;
  const i1 = (i0 + 1) % NEON_PALETTE.length;
  const t = scaled - Math.floor(scaled);
  const c0 = NEON_PALETTE[i0];
  const c1 = NEON_PALETTE[i1];
  return [
    c0[0] + (c1[0] - c0[0]) * t,
    c0[1] + (c1[1] - c0[1]) * t,
    c0[2] + (c1[2] - c0[2]) * t,
  ];
}
