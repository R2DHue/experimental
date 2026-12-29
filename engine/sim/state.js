// Plain-data, JSON-serializable GameState for StarBuggy.
// Everything the simulation reads or mutates lives here, with zero DOM,
// canvas, audio, or wall-clock references.
//
// Rust struct equivalent:
//   struct Car {
//     x: f32, y: f32,           // current center in maze-local game units
//     prev_x: f32, prev_y: f32, // previous tick center (for 120 Hz render interpolation)
//     dir: Dir,                 // 'up' | 'down' | 'left' | 'right'
//     want_dir: Option<Dir>,    // buffered perpendicular turn
//     speed: f32,               // current speed in game units/sec (0..75)
//     reversing: bool,          // true while braking into a 180-degree reverse skid
//     braking: bool,            // true while emergency brake is toggled on
//     brake_timer: f32,         // seconds since brake toggled on (for light blink)
//     dist_traveled: f32,       // cumulative distance for 4-frame wheel animation
//     wheel_frame: u8,          // 0..3
//   }

import { createMaze, roadCenter } from './maze.js';

export const FIXED_DT = 1 / 60;

// Measured from the running v217 game: ~75.0 game units/sec = 3.125 blocks/sec.
export const CAR_CRUISE_SPEED = 75.0;
export const CAR_SIZE = 9.4;

// Unified missile constants measured from running v217 in headless Chromium:
//   gSpeed ~ 2.75 units/60Hz frame = 165.0 game units/sec (~2.2x car speed),
//   nose-to-nose spacing = 8.0 game units, quick tap volley = 4 missiles,
//   drawn dimensions = 6.0 long x 3.0 wide game units.
export const MISSILE_SPEED = 165.0;
export const MISSILE_LENGTH = 6.0;
export const MISSILE_WIDTH = 3.0;
export const MISSILE_SPACING = 8.0;
export const MISSILE_TAP_VOLLEY = 4;
export const MISSILE_MIN_INTERVAL = 5; // fallback cadence in 60 Hz ticks when turning/stationary
export const MISSILE_SPAWN_OFFSET = 4.2; // game units ahead of car center (at the nose)

// 13-color shot palette matching MISSILE_ART in the original StarBuggy.
export const MISSILE_PALETTE = [
  [1.00, 1.00, 1.00], // white
  [1.00, 1.00, 0.20], // yellow
  [0.54, 1.00, 0.25], // lime
  [1.00, 0.45, 0.00], // orange
  [1.00, 0.64, 0.80], // pink
  [0.77, 0.15, 1.00], // neon purple
  [1.00, 0.00, 0.00], // red
  [0.63, 1.00, 0.86], // mint
  [1.00, 0.00, 1.00], // magenta
  [1.00, 1.00, 1.00], // white
  [1.00, 0.45, 0.00], // orange (rainbow fallback)
  [0.33, 0.79, 0.00], // green
  [1.00, 0.45, 0.00], // orange (stripes fallback)
];

// TEST SCAFFOLDING (Phase 2 only; replaced by full enemies in Phase 4).
export const DUMMY_SIZE = 8.4;

export const LOOKS = {
  blue:  { road: [0, 0, 1],       building: [1, 1, 0],                   frame: [241/255, 5/255, 1] },
  black: { road: [0, 0, 0],       building: [228/255, 174/255, 20/255],  frame: [241/255, 5/255, 1] },
  night: { road: [0, 0, 0],       building: [52/255, 72/255, 190/255],   frame: [241/255, 5/255, 1] },
};

// TEST SCAFFOLDING (Phase 2 only): stationary target dummies placed on valid
// road centerlines so Touch-Rule missile & car collisions can be verified in play.
// Replaced by state.enemies in Phase 4.
function createDebugDummies(maze) {
  const n = maze.buildingsPerSide;
  const spots = [
    // Directly ahead of spawn on the bottom road so firing or driving immediately tests contact
    { col: Math.max(1, n - 3), row: n, dir: 'right' },
    { col: 1, row: n, dir: 'down' },
    { col: Math.max(1, n - 2), row: Math.max(1, n - 2), dir: 'left' },
    { col: Math.floor(n / 2), row: 0, dir: 'down' },
    { col: 0, row: Math.floor(n / 2), dir: 'right' },
  ];
  return spots.map((s, idx) => {
    const x = roadCenter(Math.min(n, Math.max(0, s.col)));
    const y = roadCenter(Math.min(n, Math.max(0, s.row)));
    return {
      id: idx + 1,
      x,
      y,
      prevX: x,
      prevY: y,
      dir: s.dir,
      size: DUMMY_SIZE,
      alive: true,
      hitFlashTimer: 0,
      contactFlashTimer: 0,
    };
  });
}

/**
 * Create a fresh Phase 2 GameState.
 * @param {{ mazeSize?: number, seed?: number, look?: string, dummies?: boolean, hitboxes?: boolean }} [opts]
 */
export function createState(opts = {}) {
  const maze = createMaze(opts.mazeSize ?? 8);
  const seed = (opts.seed ?? 0x57a8b099) >>> 0;
  const lookName = LOOKS[opts.look] ? opts.look : 'blue';

  // Spawn near bottom-right on the bottommost road, facing left (matches rulebook).
  const spawnX = maze.maxRoad - 8.0;
  const spawnY = maze.maxRoad;

  return {
    version: 2,
    tick: 0,
    time: 0,
    rng: seed,
    paused: false,
    look: lookName,
    hitboxes: !!opts.hitboxes,
    maze,
    car: {
      x: spawnX,
      y: spawnY,
      prevX: spawnX,
      prevY: spawnY,
      dir: 'left',
      wantDir: null,
      speed: CAR_CRUISE_SPEED,
      reversing: false,
      braking: false,
      brakeTimer: 0,
      distTraveled: 0,
      wheelFrame: 0,
    },
    weapon: {
      nextMissileId: 1,
      colorIndex: 0,
      prevFire: false,
      volleyLeft: 0,
      cooldownTicks: 0,
      leadMissileId: 0,
      firingSoundActive: false,
    },
    fourWayTimer: 0,
    // Unified missile pool: all missiles are created equal.
    missiles: [],
    // TEST SCAFFOLDING (Phase 2 only, enabled with ?dummies=1; replaced in Phase 4).
    dummies: opts.dummies ? createDebugDummies(maze) : [],
    // Short-lived contact snapshots for ?hitboxes=1 visual verification.
    contactHighlights: [],
    // Future phases populate these arrays.
    enemies: [],
    aliens: [],
    mines: [],
    // Events emitted during the most recent step() for the audio/FX layer.
    events: [],
  };
}
