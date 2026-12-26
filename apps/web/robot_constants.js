// Robot Lab 3D — Shared zero-dependency ABI strides, labels & joint specs

export const BODY_STRIDE = 16;
// [px, py, pz, qx, qy, qz, qw, hx, hy, hz, shape_kind, role, limb_group, contact_flag, highlight, entity_id]
// shape_kind: 0=box, 1=sphere, 2=capsule
// role: 0=pelvis, 1=torso, 2=head, 3=upper_arm, 4=forearm, 5=thigh, 6=shin, 7=foot,
//       8=static_platform, 9=dynamic_crate, 10=dynamic_ball, 11=hand, 12=actuator, 13=fingers

export const JOINT_STRIDE = 12;
// [wx, wy, wz, ax, ay, az, angle, target_angle, torque_norm, enabled, limb_group, entity_id]

export const SENSOR_STRIDE = 12;
// [kind, px, py, pz, dx, dy, dz, v0, v1, v2, v3, entity_id]
// kind: 0=imu, 1=lidar, 2=foot_l, 3=foot_r, 4=power_monitor
// For lidar: (px,py,pz)=origin, (dx,dy,dz)=forward unit dir,
//   v0=front hit dist, v1=left (-28 deg) hit dist, v2=right (+28 deg) hit dist, v3=max range

export const MODULE_STRIDE = 8;
// [kind, enabled, power_w, temp_c, health, load_norm, limb_group, entity_id]

export const TELEMETRY_LEN = 24;
// [0] tick, [1] sim_time, [2] mode, [3] gravity_y, [4] gyro_on, [5] upright_score,
// [6] total_power_w, [7] battery_pct, [8] active_contacts, [9] body_count, [10] joint_count,
// [11] prop_count, [12] imu_pitch_deg, [13] imu_roll_deg, [14] foot_l_impulse, [15] foot_r_impulse,
// [16] lidar_front, [17] lidar_left, [18] lidar_right, [19] max_torque_norm, [20] speed_mul,
// [21] total_entities, [22] archetypes, [23] rel_edges

export const AUDIO_CUE_STRIDE = 12;
// [kind, x, y, z, intensity, pitch, duration, entity_id, reserved0, reserved1, reserved2, reserved3]

export const AUDIO_CUE_IMPACT = 1;
export const AUDIO_CUE_STEP = 2;
export const AUDIO_CUE_SERVO = 3;
export const AUDIO_CUE_PING = 4;
export const AUDIO_CUE_DROP = 5;

export const BODY_ROLES = [
  'PELVIS',
  'TORSO',
  'HEAD',
  'UPPER ARM',
  'FOREARM',
  'THIGH',
  'SHIN',
  'FOOT',
  'PLATFORM',
  'CRATE',
  'BALL',
  'HAND',
  'ACTUATOR',
  'FINGERS',
];

export const LIMB_GROUPS = [
  'Torso & Head',
  'Left Arm & Hand',
  'Right Arm & Hand',
  'Left Leg',
  'Right Leg',
];

export const ROBOT_MODES = [
  'Balance',
  'Walk',
  'Squat',
  'Wave',
  'Manual',
  'Ragdoll',
];

export const SENSOR_KINDS = [
  'IMU',
  'LIDAR',
  'FOOT L',
  'FOOT R',
  'POWER',
];

export const MODULE_KINDS = [
  'POWER CORE',
  'GYRO',
  'LEFT ARM',
  'RIGHT ARM',
  'LEG DRIVE',
  'OPTICS',
];

export const JOINT_DEFS = [
  { id: 0, key: 'waist_yaw', label: 'Waist Yaw', limbGroup: 0, minDeg: -45, maxDeg: 45, defaultDeg: 0 },
  { id: 1, key: 'waist_pitch', label: 'Waist Pitch', limbGroup: 0, minDeg: -35, maxDeg: 45, defaultDeg: 0 },
  { id: 2, key: 'neck_yaw', label: 'Neck Yaw', limbGroup: 0, minDeg: -65, maxDeg: 65, defaultDeg: 0 },
  { id: 3, key: 'neck_pitch', label: 'Neck Pitch', limbGroup: 0, minDeg: -30, maxDeg: 35, defaultDeg: 0 },
  { id: 4, key: 'l_shoulder_pitch', label: 'L Shld Pitch', limbGroup: 1, minDeg: -135, maxDeg: 110, defaultDeg: 8 },
  { id: 5, key: 'l_shoulder_roll', label: 'L Shld Roll', limbGroup: 1, minDeg: -15, maxDeg: 135, defaultDeg: 8 },
  { id: 6, key: 'l_elbow', label: 'L Elbow', limbGroup: 1, minDeg: -130, maxDeg: 0, defaultDeg: -18 },
  { id: 7, key: 'l_wrist_pitch', label: 'L Wrist Pitch', limbGroup: 1, minDeg: -65, maxDeg: 65, defaultDeg: 0 },
  { id: 8, key: 'l_hand_grip', label: 'L Hand Grip', limbGroup: 1, minDeg: -10, maxDeg: 85, defaultDeg: 28 },
  { id: 9, key: 'r_shoulder_pitch', label: 'R Shld Pitch', limbGroup: 2, minDeg: -135, maxDeg: 110, defaultDeg: 8 },
  { id: 10, key: 'r_shoulder_roll', label: 'R Shld Roll', limbGroup: 2, minDeg: -135, maxDeg: 15, defaultDeg: -8 },
  { id: 11, key: 'r_elbow', label: 'R Elbow', limbGroup: 2, minDeg: -130, maxDeg: 0, defaultDeg: -18 },
  { id: 12, key: 'r_wrist_pitch', label: 'R Wrist Pitch', limbGroup: 2, minDeg: -65, maxDeg: 65, defaultDeg: 0 },
  { id: 13, key: 'r_hand_grip', label: 'R Hand Grip', limbGroup: 2, minDeg: -10, maxDeg: 85, defaultDeg: 28 },
  { id: 14, key: 'l_hip_roll', label: 'L Hip Roll', limbGroup: 3, minDeg: -30, maxDeg: 40, defaultDeg: 0 },
  { id: 15, key: 'l_hip_pitch', label: 'L Hip Pitch', limbGroup: 3, minDeg: -75, maxDeg: 55, defaultDeg: -8 },
  { id: 16, key: 'l_knee', label: 'L Knee', limbGroup: 3, minDeg: 0, maxDeg: 125, defaultDeg: 16 },
  { id: 17, key: 'l_ankle', label: 'L Ankle', limbGroup: 3, minDeg: -45, maxDeg: 45, defaultDeg: -8 },
  { id: 18, key: 'r_hip_roll', label: 'R Hip Roll', limbGroup: 4, minDeg: -40, maxDeg: 30, defaultDeg: 0 },
  { id: 19, key: 'r_hip_pitch', label: 'R Hip Pitch', limbGroup: 4, minDeg: -75, maxDeg: 55, defaultDeg: -8 },
  { id: 20, key: 'r_knee', label: 'R Knee', limbGroup: 4, minDeg: 0, maxDeg: 125, defaultDeg: 16 },
  { id: 21, key: 'r_ankle', label: 'R Ankle', limbGroup: 4, minDeg: -45, maxDeg: 45, defaultDeg: -8 },
];
