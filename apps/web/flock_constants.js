// Flock 3D — Shared zero-dependency ABI strides & scene constants

export const BIRD_STRIDE = 12;
export const TREE_SEG_STRIDE = 8;
export const TELEMETRY_LEN = 16;
export const FISH_STRIDE = 8;
export const FISHER_LEN = 12;
export const HAWK_LEN = 24;

export const ISLAND_RX = 48.0;
export const ISLAND_RZ = 22.0;

// Calm midground lake coordinates for the wooden rowboat + old man fishing
export const BOAT_POS = [22.0, 0.0, 31.0];
export const BOAT_YAW = -1.78;
const _BC = Math.cos(BOAT_YAW);
const _BS = Math.sin(BOAT_YAW);
export const BOBBER_WORLD = [BOAT_POS[0] + 4.35 * _BS, BOAT_POS[2] + 4.35 * _BC];
export const LANTERN_WORLD = [BOAT_POS[0] + 2.02 * _BS, BOAT_POS[2] + 2.02 * _BC];
