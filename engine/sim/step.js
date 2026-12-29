// Pure, deterministic fixed-timestep simulation step for StarBuggy.
//
// Input record consumed each tick (produced by engine/input/input.js or a replay log):
//   {
//     up: boolean,
//     down: boolean,
//     left: boolean,
//     right: boolean,
//     fire: boolean,
//     hyper: boolean,
//     mine: boolean,
//     brakePressed: boolean, // rising-edge toggle for emergency brake
//     pausePressed: boolean, // rising-edge toggle for pause
//   }

import { BLOCK_PITCH, BORDER_PAD, nearestRoadCenter, roadCenter } from './maze.js';
import { CAR_CRUISE_SPEED } from './state.js';

const TURN_WINDOW = 4.0;         // game units of forgiveness near an intersection
const REVERSE_BRAKE_TIME = 0.28; // seconds to brake from cruise to 0 before flipping 180 deg
const REVERSE_ACCEL_TIME = 0.12; // seconds to accelerate back to cruise speed
const WHEEL_DIST_PER_FRAME = 2.0;

const DIR_VEC = {
  up:    { x:  0, y: -1 },
  down:  { x:  0, y:  1 },
  left:  { x: -1, y:  0 },
  right: { x:  1, y:  0 },
};

const OPPOSITE = {
  up: 'down',
  down: 'up',
  left: 'right',
  right: 'left',
};

function isHorizontal(dir) {
  return dir === 'left' || dir === 'right';
}

function getHeldDir(input) {
  if (!input) return null;
  if (input.up) return 'up';
  if (input.down) return 'down';
  if (input.left) return 'left';
  if (input.right) return 'right';
  return null;
}

// Can the car travel in dir from (x, y) without immediately hitting an outer border?
function canMoveDir(dir, x, y, maze) {
  const eps = 0.01;
  if (dir === 'left')  return x > maze.minRoad + eps;
  if (dir === 'right') return x < maze.maxRoad - eps;
  if (dir === 'up')    return y > maze.minRoad + eps;
  if (dir === 'down')  return y < maze.maxRoad - eps;
  return false;
}

/**
 * Advance GameState by one fixed simulation step (dt = 1/60 s).
 * Mutates state in place and returns it (also clears and refills state.events).
 * @param {ReturnType<import('./state.js').createState>} state
 * @param {object} input
 * @param {number} dt
 */
export function step(state, input, dt) {
  state.events = [];

  if (input && input.pausePressed) {
    state.paused = !state.paused;
  }
  if (state.paused) {
    state.car.prevX = state.car.x;
    state.car.prevY = state.car.y;
    return state;
  }

  state.tick += 1;
  state.time = state.tick * dt;

  const car = state.car;
  const maze = state.maze;

  // Snapshot previous position for smooth 120 Hz render interpolation.
  car.prevX = car.x;
  car.prevY = car.y;

  const held = getHeldDir(input);

  // 1. Emergency brake toggle (B key / Xbox B / double-tap joystick ball).
  if (input && input.brakePressed) {
    if (!car.braking) {
      const wasMoving = car.speed > CAR_CRUISE_SPEED * 0.25;
      car.braking = true;
      car.brakeTimer = 0;
      car.speed = 0;
      car.wantDir = null;
      if (car.reversing) {
        car.reversing = false;
        state.events.push({ type: 'skidStop' });
      }
      if (wasMoving) {
        state.events.push({ type: 'brakeStop' });
      }
    } else {
      car.braking = false;
      car.brakeTimer = 0;
    }
  }

  // Pressing any valid direction releases the emergency brake.
  if (car.braking) {
    if (held && canMoveDir(held, car.x, car.y, maze)) {
      car.braking = false;
      car.brakeTimer = 0;
    } else {
      car.brakeTimer += dt;
      return state;
    }
  }

  // 2. Steering intent: buffer perpendicular turns, or start/cancel 180-degree reverse skid.
  if (held) {
    if (held === car.dir) {
      car.wantDir = null;
      if (car.reversing) {
        car.reversing = false;
        state.events.push({ type: 'skidStop' });
      }
    } else if (held === OPPOSITE[car.dir]) {
      car.wantDir = null;
      if (car.speed <= 0.01) {
        // Already stopped (e.g., against a border): flip immediately.
        car.dir = held;
        car.reversing = false;
      } else if (!car.reversing) {
        car.reversing = true;
        state.events.push({ type: 'skidStart' });
      }
    } else {
      // Perpendicular turn: buffer it so the player can press early before an intersection.
      car.wantDir = held;
      if (car.reversing) {
        car.reversing = false;
        state.events.push({ type: 'skidStop' });
      }
    }
  } else if (car.reversing) {
    // Player released the stick before finishing the reverse skid: cancel skid.
    car.reversing = false;
    state.events.push({ type: 'skidStop' });
  }

  // 3. Speed update (brake to zero during reverse skid, otherwise accelerate to cruise).
  if (car.reversing) {
    const decel = CAR_CRUISE_SPEED / REVERSE_BRAKE_TIME;
    car.speed = Math.max(0, car.speed - decel * dt);
    if (car.speed <= 0.001) {
      car.dir = OPPOSITE[car.dir];
      car.reversing = false;
      car.speed = 0;
      // Note: let the reverse skid sound play its engine rev tail unless canceled early.
    }
  } else {
    // If stopped at a border with a valid buffered turn, take it immediately.
    if (car.speed <= 0.01 && car.wantDir && canMoveDir(car.wantDir, car.x, car.y, maze)) {
      if (isHorizontal(car.dir)) {
        const snapX = nearestRoadCenter(car.x, maze);
        if (Math.abs(car.x - snapX) <= TURN_WINDOW) {
          car.x = snapX;
          car.dir = car.wantDir;
          car.wantDir = null;
        }
      } else {
        const snapY = nearestRoadCenter(car.y, maze);
        if (Math.abs(car.y - snapY) <= TURN_WINDOW) {
          car.y = snapY;
          car.dir = car.wantDir;
          car.wantDir = null;
        }
      }
    }
    if (canMoveDir(car.dir, car.x, car.y, maze)) {
      const accel = CAR_CRUISE_SPEED / REVERSE_ACCEL_TIME;
      car.speed = Math.min(CAR_CRUISE_SPEED, car.speed + accel * dt);
    } else {
      car.speed = 0;
    }
  }

  // 4. Advance position along the active road axis, executing buffered turns at intersections.
  let remaining = car.speed * dt;
  if (remaining > 0) {
    const horiz = isHorizontal(car.dir);
    const v = DIR_VEC[car.dir];

    // Check if we can execute a buffered perpendicular turn this step.
    if (car.wantDir && !car.reversing) {
      const curCoord = horiz ? car.x : car.y;
      const nextCoord = curCoord + (horiz ? v.x : v.y) * remaining;

      // Find an intersection centerline either within TURN_WINDOW behind/ahead or crossed during this step.
      const nearCenter = nearestRoadCenter(curCoord, maze);
      const distToNear = Math.abs(curCoord - nearCenter);
      const crossedNear = (curCoord - nearCenter) * (nextCoord - nearCenter) <= 0;

      // Also check the next road ahead in the direction of travel.
      const stepSign = horiz ? v.x : v.y;
      const aheadIdx = stepSign > 0
        ? Math.ceil((curCoord - BORDER_PAD - 1e-6) / BLOCK_PITCH)
        : Math.floor((curCoord - BORDER_PAD + 1e-6) / BLOCK_PITCH);
      const clampedAhead = Math.max(0, Math.min(maze.buildingsPerSide, aheadIdx));
      const aheadCenter = roadCenter(clampedAhead);
      const crossedAhead = (curCoord - aheadCenter) * (nextCoord - aheadCenter) <= 0;

      let turnCenter = null;
      if (distToNear <= TURN_WINDOW || crossedNear) {
        turnCenter = nearCenter;
      } else if (crossedAhead) {
        turnCenter = aheadCenter;
      }

      if (turnCenter !== null) {
        const tx = horiz ? turnCenter : car.x;
        const ty = horiz ? car.y : turnCenter;
        if (canMoveDir(car.wantDir, tx, ty, maze)) {
          const used = Math.min(remaining, Math.abs(turnCenter - curCoord));
          car.x = tx;
          car.y = ty;
          car.dir = car.wantDir;
          car.wantDir = null;
          car.distTraveled += used;
          remaining = Math.max(0, remaining - used);
        }
      }
    }

    // Move remaining distance in the active direction.
    if (remaining > 0) {
      const v2 = DIR_VEC[car.dir];
      const oldX = car.x;
      const oldY = car.y;
      car.x += v2.x * remaining;
      car.y += v2.y * remaining;

      // Keep tightly aligned to the active road centerline.
      if (isHorizontal(car.dir)) {
        car.y = nearestRoadCenter(car.y, maze);
      } else {
        car.x = nearestRoadCenter(car.x, maze);
      }

      // Clamp to outer borders (no wrap).
      let hitBorder = false;
      if (car.x < maze.minRoad) { car.x = maze.minRoad; hitBorder = true; }
      if (car.x > maze.maxRoad) { car.x = maze.maxRoad; hitBorder = true; }
      if (car.y < maze.minRoad) { car.y = maze.minRoad; hitBorder = true; }
      if (car.y > maze.maxRoad) { car.y = maze.maxRoad; hitBorder = true; }

      const moved = Math.hypot(car.x - oldX, car.y - oldY);
      car.distTraveled += moved;

      if (hitBorder) {
        // Check for outer corner auto-turn (if at a corner, turn along the single open perpendicular road).
        const atLeft = car.x <= maze.minRoad + 0.01;
        const atRight = car.x >= maze.maxRoad - 0.01;
        const atTop = car.y <= maze.minRoad + 0.01;
        const atBottom = car.y >= maze.maxRoad - 0.01;
        const atCorner = (atLeft || atRight) && (atTop || atBottom);

        if (atCorner) {
          if (isHorizontal(car.dir)) {
            car.dir = atTop ? 'down' : 'up';
          } else {
            car.dir = atLeft ? 'right' : 'left';
          }
          car.wantDir = null;
        } else if (car.wantDir && canMoveDir(car.wantDir, car.x, car.y, maze)) {
          car.dir = car.wantDir;
          car.wantDir = null;
        } else {
          // Straight T-junction border with no turn held: stop cleanly at the border.
          car.speed = 0;
        }
      }
    }
  }

  // 5. Update 4-frame wheel animation phase from distance traveled.
  car.wheelFrame = Math.floor(car.distTraveled / WHEEL_DIST_PER_FRAME) & 3;

  return state;
}
