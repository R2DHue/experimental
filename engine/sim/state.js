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

import { createMaze } from './maze.js';

export const FIXED_DT = 1 / 60;

// Measured from the running v217 game: ~75.0 game units/sec = 3.125 blocks/sec.
export const CAR_CRUISE_SPEED = 75.0;
export const CAR_SIZE = 9.4;

export const LOOKS = {
  blue:  { road: [0, 0, 1],       building: [1, 1, 0],                   frame: [241/255, 5/255, 1] },
  black: { road: [0, 0, 0],       building: [228/255, 174/255, 20/255],  frame: [241/255, 5/255, 1] },
  night: { road: [0, 0, 0],       building: [52/255, 72/255, 190/255],   frame: [241/255, 5/255, 1] },
};

/**
 * Create a fresh Phase 1 GameState.
 * @param {{ mazeSize?: number, seed?: number, look?: string }} [opts]
 */
export function createState(opts = {}) {
  const maze = createMaze(opts.mazeSize ?? 8);
  const seed = (opts.seed ?? 0x57a8b099) >>> 0;
  const lookName = LOOKS[opts.look] ? opts.look : 'blue';

  // Spawn near bottom-right on the bottommost road, facing left (matches rulebook).
  const spawnX = maze.maxRoad - 8.0;
  const spawnY = maze.maxRoad;

  return {
    version: 1,
    tick: 0,
    time: 0,
    rng: seed,
    paused: false,
    look: lookName,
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
    // Future phases populate these arrays (kept in state shape from day one).
    missiles: [],
    enemies: [],
    aliens: [],
    mines: [],
    // Events emitted during the most recent step() for the audio/FX layer.
    events: [],
  };
}
