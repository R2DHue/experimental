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
import {
  CAR_CRUISE_SPEED,
  CAR_SIZE,
  MISSILE_LENGTH,
  MISSILE_MIN_INTERVAL,
  MISSILE_PALETTE,
  MISSILE_SPACING,
  MISSILE_SPAWN_OFFSET,
  MISSILE_SPEED,
  MISSILE_TAP_VOLLEY,
  MISSILE_WIDTH,
} from './state.js';
import {
  makeCarShape,
  makeEnemyShape,
  missileHalfExtents,
  shapesTouch,
  sweptRectTouchesBuildings,
  sweptRectTouchesOuterBorder,
  sweptRectTouchesShape,
} from './collide.js';

const TURN_WINDOW = 4.0;         // game units of forgiveness near an intersection
const REVERSE_BRAKE_TIME = 0.28; // seconds to brake from cruise to 0 before flipping 180 deg
const REVERSE_ACCEL_TIME = 0.12; // seconds to accelerate back to cruise speed
const WHEEL_DIST_PER_FRAME = 2.0;

const DUMMY_FLASH_DURATION = 0.25;
const CONTACT_HIGHLIGHT_TTL = 0.45;
const WALL_HIGHLIGHT_TTL = 0.18;

const ALL_DIRS = ['up', 'down', 'left', 'right'];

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

function pushContactHighlight(state, entry) {
  state.contactHighlights.push(entry);
  if (state.contactHighlights.length > 16) {
    state.contactHighlights.shift();
  }
}

function updateDummiesTimers(state, dt) {
  if (!state.dummies || !state.dummies.length) return;
  for (let i = 0; i < state.dummies.length; i++) {
    const d = state.dummies[i];
    if (!d.alive) continue;
    d.prevX = d.x;
    d.prevY = d.y;
    if (d.hitFlashTimer > 0) {
      d.hitFlashTimer = Math.max(0, d.hitFlashTimer - dt);
      if (d.hitFlashTimer === 0) {
        d.alive = false;
      }
    }
    if (d.contactFlashTimer > 0) {
      d.contactFlashTimer = Math.max(0, d.contactFlashTimer - dt);
    }
  }
}

function stepWeapon(state, input, dt) {
  const weapon = state.weapon;
  const car = state.car;
  const fireNow = !!(input && input.fire);
  const freshPress = fireNow && !weapon.prevFire;
  weapon.prevFire = fireNow;

  if (state.fourWayTimer > 0) {
    state.fourWayTimer = Math.max(0, state.fourWayTimer - dt);
  }
  if (weapon.cooldownTicks > 0) {
    weapon.cooldownTicks -= 1;
  }

  if (freshPress) {
    weapon.volleyLeft = Math.max(weapon.volleyLeft, MISSILE_TAP_VOLLEY);
    weapon.cooldownTicks = 0;
  }

  const wantsShot = fireNow || weapon.volleyLeft > 0;

  if (wantsShot && !weapon.firingSoundActive) {
    weapon.firingSoundActive = true;
    state.events.push({ type: 'fireStart' });
  } else if (!wantsShot && weapon.firingSoundActive) {
    weapon.firingSoundActive = false;
    state.events.push({ type: 'fireStop' });
  }

  if (!wantsShot) return;

  const v = DIR_VEC[car.dir];
  const spawnX = car.x + v.x * MISSILE_SPAWN_OFFSET;
  const spawnY = car.y + v.y * MISSILE_SPAWN_OFFSET;

  // Determine whether the next slot in the continuous stream is due.
  // On a straight run, launch as soon as the previous forward missile is >= MISSILE_SPACING ahead.
  // After a turn or when no lead missile is on our line, use the steady cadence fallback.
  let due = false;
  if (freshPress) {
    due = true;
  } else {
    let lead = null;
    if (weapon.leadMissileId > 0) {
      for (let i = 0; i < state.missiles.length; i++) {
        if (state.missiles[i].id === weapon.leadMissileId) {
          lead = state.missiles[i];
          break;
        }
      }
    }
    const sameLine = lead && lead.dir === car.dir && (
      isHorizontal(car.dir)
        ? Math.abs(lead.y - spawnY) <= 3.0
        : Math.abs(lead.x - spawnX) <= 3.0
    );
    if (sameLine) {
      const ahead = (lead.x - spawnX) * v.x + (lead.y - spawnY) * v.y;
      due = ahead >= MISSILE_SPACING;
    } else {
      due = weapon.cooldownTicks <= 0;
    }
  }

  if (!due) return;

  const dirsToFire = state.fourWayTimer > 0 ? ALL_DIRS : [car.dir];
  for (let i = 0; i < dirsToFire.length; i++) {
    const dir = dirsToFire[i];
    const dv = DIR_VEC[dir];
    const mx = car.x + dv.x * MISSILE_SPAWN_OFFSET;
    const my = car.y + dv.y * MISSILE_SPAWN_OFFSET;
    const px = car.x + dv.x * (MISSILE_SPAWN_OFFSET - 1.0);
    const py = car.y + dv.y * (MISSILE_SPAWN_OFFSET - 1.0);
    const id = weapon.nextMissileId++;
    const colorIdx = weapon.colorIndex;
    weapon.colorIndex = (weapon.colorIndex + 1) % MISSILE_PALETTE.length;

    const missile = {
      id,
      x: mx,
      y: my,
      prevX: px,
      prevY: py,
      dir,
      speed: MISSILE_SPEED,
      colorIdx,
      fourWay: state.fourWayTimer > 0,
      justSpawned: true,
    };
    state.missiles.push(missile);
    if (dir === car.dir) {
      weapon.leadMissileId = id;
    }
    state.events.push({ type: 'missileFire', id, dir, fourWay: missile.fourWay });
  }

  if (weapon.volleyLeft > 0) {
    weapon.volleyLeft -= 1;
  }
  weapon.cooldownTicks = MISSILE_MIN_INTERVAL;
}

function stepMissiles(state, dt) {
  if (!state.missiles.length) return;
  const maze = state.maze;
  const dummies = state.dummies || [];

  // Pre-build world shapes for living, non-dying dummies once per tick.
  const activeDummies = [];
  for (let i = 0; i < dummies.length; i++) {
    const d = dummies[i];
    if (d.alive && d.hitFlashTimer <= 0) {
      activeDummies.push({ dummy: d, shape: makeEnemyShape(d, d.size) });
    }
  }

  const survivors = [];
  for (let i = 0; i < state.missiles.length; i++) {
    const m = state.missiles[i];
    const v = DIR_VEC[m.dir];
    let x0, y0, x1, y1;
    if (m.justSpawned) {
      // Sweep from just inside the car nose to the spawn point to catch point-blank hits.
      x0 = m.prevX;
      y0 = m.prevY;
      x1 = m.x;
      y1 = m.y;
      m.justSpawned = false;
    } else {
      x0 = m.x;
      y0 = m.y;
      x1 = m.x + v.x * m.speed * dt;
      y1 = m.y + v.y * m.speed * dt;
      m.prevX = x0;
      m.prevY = y0;
    }

    const { hx, hy } = missileHalfExtents(m.dir, MISSILE_LENGTH, MISSILE_WIDTH);

    // Find the earliest contact (minimum t in [0, 1]) across dummies, buildings, and outer border.
    let bestHit = null;

    for (let j = 0; j < activeDummies.length; j++) {
      const entry = activeDummies[j];
      if (!entry.dummy.alive || entry.dummy.hitFlashTimer > 0) continue;
      const res = sweptRectTouchesShape(x0, y0, x1, y1, hx, hy, entry.shape);
      if (res && (!bestHit || res.t < bestHit.t)) {
        bestHit = { kind: 'dummy', t: res.t, x: res.x, y: res.y, dummy: entry.dummy };
      }
    }

    const bHit = sweptRectTouchesBuildings(x0, y0, x1, y1, hx, hy, maze);
    if (bHit && (!bestHit || bHit.t < bestHit.t)) {
      bestHit = { kind: 'building', t: bHit.t, x: bHit.x, y: bHit.y, rect: bHit.rect, col: bHit.col, row: bHit.row };
    }

    const wHit = sweptRectTouchesOuterBorder(x0, y0, x1, y1, hx, hy, maze);
    if (wHit && (!bestHit || wHit.t < bestHit.t)) {
      bestHit = { kind: 'border', t: wHit.t, x: wHit.x, y: wHit.y, side: wHit.side };
    }

    if (bestHit) {
      // Snap missile to exact contact point for zero-lag agreement.
      m.x = bestHit.x;
      m.y = bestHit.y;
      if (bestHit.kind === 'dummy') {
        const d = bestHit.dummy;
        d.hitFlashTimer = DUMMY_FLASH_DURATION;
        d.prevX = d.x;
        d.prevY = d.y;
        state.events.push({ type: 'dummyHit', dummyId: d.id, missileId: m.id, x: bestHit.x, y: bestHit.y });
        pushContactHighlight(state, {
          kind: 'missile-dummy',
          ttl: CONTACT_HIGHLIGHT_TTL,
          contactX: bestHit.x,
          contactY: bestHit.y,
          a: { type: 'missile', x: bestHit.x, y: bestHit.y, dir: m.dir, length: MISSILE_LENGTH, width: MISSILE_WIDTH },
          b: { type: 'dummy', x: d.x, y: d.y, dir: d.dir, size: d.size },
        });
      } else if (bestHit.kind === 'building') {
        state.events.push({ type: 'missileWallHit', missileId: m.id, kind: 'building', x: bestHit.x, y: bestHit.y });
        pushContactHighlight(state, {
          kind: 'missile-building',
          ttl: WALL_HIGHLIGHT_TTL,
          contactX: bestHit.x,
          contactY: bestHit.y,
          a: { type: 'missile', x: bestHit.x, y: bestHit.y, dir: m.dir, length: MISSILE_LENGTH, width: MISSILE_WIDTH },
          b: { type: 'rect', rect: bestHit.rect },
        });
      } else {
        state.events.push({ type: 'missileWallHit', missileId: m.id, kind: 'border', side: bestHit.side, x: bestHit.x, y: bestHit.y });
      }
      // Missile is spent and removed from state.missiles.
      continue;
    }

    m.x = x1;
    m.y = y1;
    survivors.push(m);
  }
  state.missiles = survivors;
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
    for (let i = 0; i < state.missiles.length; i++) {
      state.missiles[i].prevX = state.missiles[i].x;
      state.missiles[i].prevY = state.missiles[i].y;
    }
    return state;
  }

  state.tick += 1;
  state.time = state.tick * dt;

  // Decay debug contact highlights
  if (state.contactHighlights && state.contactHighlights.length) {
    const keep = [];
    for (let i = 0; i < state.contactHighlights.length; i++) {
      const h = state.contactHighlights[i];
      h.ttl -= dt;
      if (h.ttl > 0) keep.push(h);
    }
    state.contactHighlights = keep;
  }

  updateDummiesTimers(state, dt);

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
  let carCanDrive = true;
  if (car.braking) {
    if (held && canMoveDir(held, car.x, car.y, maze)) {
      car.braking = false;
      car.brakeTimer = 0;
    } else {
      car.brakeTimer += dt;
      carCanDrive = false;
    }
  }

  if (carCanDrive) {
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
          // Already stopped (e.g., against a border or dummy): flip immediately.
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
      }
    } else {
      // If stopped at a border/dummy with a valid buffered turn, take it immediately.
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
    const preMoveX = car.x;
    const preMoveY = car.y;
    let remaining = car.speed * dt;
    if (remaining > 0) {
      const horiz = isHorizontal(car.dir);
      const v = DIR_VEC[car.dir];

      // Check if we can execute a buffered perpendicular turn this step.
      if (car.wantDir && !car.reversing) {
        const curCoord = horiz ? car.x : car.y;
        const nextCoord = curCoord + (horiz ? v.x : v.y) * remaining;

        const nearCenter = nearestRoadCenter(curCoord, maze);
        const distToNear = Math.abs(curCoord - nearCenter);
        const crossedNear = (curCoord - nearCenter) * (nextCoord - nearCenter) <= 0;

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
            car.speed = 0;
          }
        }
      }
    }

    // 5. Car vs. Debug Dummies (Touch Rule, Phase 2 test scaffolding).
    if (state.dummies && state.dummies.length) {
      const carShape = makeCarShape(car, CAR_SIZE);
      const dv = DIR_VEC[car.dir];
      for (let i = 0; i < state.dummies.length; i++) {
        const d = state.dummies[i];
        if (!d.alive || d.hitFlashTimer > 0) continue;
        const dummyShape = makeEnemyShape(d, d.size);
        const hit = shapesTouch(carShape, dummyShape);
        if (hit) {
          const movingToward = (d.x - preMoveX) * dv.x + (d.y - preMoveY) * dv.y >= -0.01;
          if (movingToward) {
            // Halt cleanly at exact contact position and zero interpolation delta
            // so drawn shape === collision shape at the moment of contact.
            car.speed = 0;
            car.prevX = car.x;
            car.prevY = car.y;
            d.contactFlashTimer = DUMMY_FLASH_DURATION;
            state.events.push({ type: 'carDummyContact', dummyId: d.id, x: hit.contactX, y: hit.contactY });
            pushContactHighlight(state, {
              kind: 'car-dummy',
              ttl: CONTACT_HIGHLIGHT_TTL,
              contactX: hit.contactX,
              contactY: hit.contactY,
              a: { type: 'car', x: car.x, y: car.y, dir: car.dir, size: CAR_SIZE, wheelFrame: car.wheelFrame },
              b: { type: 'dummy', x: d.x, y: d.y, dir: d.dir, size: d.size },
            });
          }
          break;
        }
      }
    }

    // 6. Update 4-frame wheel animation phase from distance traveled.
    car.wheelFrame = Math.floor(car.distTraveled / WHEEL_DIST_PER_FRAME) & 3;
  }

  // 7. Unified weapon firing and swept missile simulation (works even while braked).
  stepWeapon(state, input, dt);
  stepMissiles(state, dt);

  return state;
}
