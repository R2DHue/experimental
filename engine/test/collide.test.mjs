#!/usr/bin/env node
// Unit tests for engine/sim/collide.js (Touch Rule & swept missiles)
// and unified missiles in engine/sim/step.js.

import assert from 'assert';
import {
  aabbTouchesAabb,
  aabbTouchesTri,
  buildWorldShape,
  makeCarShape,
  makeEnemyShape,
  makeMissileShape,
  missileHalfExtents,
  shapesTouch,
  sweptAabbTouchesAabb,
  sweptAabbTouchesTri,
  sweptRectTouchesBuildings,
  sweptRectTouchesOuterBorder,
  sweptRectTouchesShape,
  triTouchesTri,
} from '../sim/collide.js';
import { CAR_COLLISION_RECTS, ENEMY_PURSUING_RED_TRIS } from '../sim/collision_shapes.js';
import {
  CAR_SIZE,
  createState,
  FIXED_DT,
  MISSILE_LENGTH,
  MISSILE_SPEED,
  MISSILE_WIDTH,
} from '../sim/state.js';
import { step } from '../sim/step.js';

const EMPTY = {
  up: false, down: false, left: false, right: false,
  fire: false, hyper: false, mine: false,
  brakePressed: false, pausePressed: false,
};

const unitSquareRect = [[-0.5, -0.5, 0.5, 0.5]];

// ---- 1. Corner-to-corner diagonal touch (owner's exact Touch Rule example) ----
{
  const sqA = buildWorldShape({ kind: 'rects', data: unitSquareRect, x: 5, y: 5, sx: 10 });     // [0..10] x [0..10]
  const sqB = buildWorldShape({ kind: 'rects', data: unitSquareRect, x: 15, y: 15, sx: 10 });   // [10..20] x [10..20]
  const hit = shapesTouch(sqA, sqB);
  assert.ok(hit && hit.hit, 'Two squares touching only at corner (10, 10) MUST collide');
  assert.strictEqual(hit.contactX, 10);
  assert.strictEqual(hit.contactY, 10);
  console.log('PASS 1: corner-to-corner diagonal touch is a HIT at (10, 10)');
}

// ---- 2. 1-unit gap and tiny sub-unit gap -> MISS ----
{
  const sqA = buildWorldShape({ kind: 'rects', data: unitSquareRect, x: 5, y: 5, sx: 10 });
  const sqGap1X = buildWorldShape({ kind: 'rects', data: unitSquareRect, x: 16, y: 5, sx: 10 });
  const sqGap1Diag = buildWorldShape({ kind: 'rects', data: unitSquareRect, x: 16, y: 16, sx: 10 });
  const sqTinyGap = buildWorldShape({ kind: 'rects', data: unitSquareRect, x: 15.001, y: 5, sx: 10 });

  assert.strictEqual(shapesTouch(sqA, sqGap1X), null, '1-unit horizontal gap MUST miss');
  assert.strictEqual(shapesTouch(sqA, sqGap1Diag), null, '1-unit diagonal gap MUST miss');
  assert.strictEqual(shapesTouch(sqA, sqTinyGap), null, '0.001-unit gap MUST miss');
  console.log('PASS 2: 1-unit and 0.001-unit gaps are MISSES');
}

// ---- 3. Edge touch (zero overlap, shared edge) -> HIT ----
{
  const sqA = buildWorldShape({ kind: 'rects', data: unitSquareRect, x: 5, y: 5, sx: 10 });
  const sqRight = buildWorldShape({ kind: 'rects', data: unitSquareRect, x: 15, y: 5, sx: 10 });
  const sqBelow = buildWorldShape({ kind: 'rects', data: unitSquareRect, x: 5, y: 15, sx: 10 });

  assert.ok(shapesTouch(sqA, sqRight), 'Shared vertical edge MUST hit');
  assert.ok(shapesTouch(sqA, sqBelow), 'Shared horizontal edge MUST hit');
  console.log('PASS 3: exact edge-to-edge touch is a HIT');
}

// ---- 4. Pointy triangle shape: empty AABB corner misses, exact tip touch hits ----
{
  // Right triangle with vertices (0, 0), (10, 0), (5, 10) -> pointing down to tip (5, 10)
  // Bottom-left corner [0..2] x [8..10] is inside the AABB [0..10]x[0..10] but outside the triangle!
  const tri = [0, 0, 10, 0, 5, 10];
  const emptyCornerBox = { minX: 0, minY: 8, maxX: 2, maxY: 10 };
  assert.strictEqual(aabbTouchesTri(emptyCornerBox, tri), false, 'Box in empty AABB corner MUST miss');

  // Box touching ONLY the exact bottom tip (5, 10)
  const tipTouchBox = { minX: 5, minY: 10, maxX: 8, maxY: 13 };
  assert.strictEqual(aabbTouchesTri(tipTouchBox, tri), true, 'Box touching exact triangle vertex MUST hit');

  // Box 0.01 below the tip
  const tipMissBox = { minX: 5, minY: 10.01, maxX: 8, maxY: 13 };
  assert.strictEqual(aabbTouchesTri(tipMissBox, tri), false, 'Box 0.01 below tip MUST miss');

  // Baked enemy_pursuing_red.svg pointing DOWN at (50, 50) size 10 -> outer bounds ~[45..55] x [45..55]
  // Lower-left empty corner [45..46.5] x [53.5..55] is empty air beside the dart nose
  const enemy = makeEnemyShape({ x: 50, y: 50, dir: 'down' }, 10);
  const emptyEnemyCorner = { kind: 'rects', bounds: { minX: 45, minY: 53.5, maxX: 46.5, maxY: 55 }, rects: [{ minX: 45, minY: 53.5, maxX: 46.5, maxY: 55 }], tris: null };
  assert.strictEqual(shapesTouch(emptyEnemyCorner, enemy), null, 'Empty corner of pointy enemy SVG MUST miss');
  console.log('PASS 4: pointy triangle & baked enemy SVG empty corners MISS, exact vertex touches HIT');
}

// ---- 5. Fast swept missile crossing a thin target (no tunneling!) ----
{
  // Thin vertical target 0.4 units wide at x = 50..50.4, y = 18..22
  const thinTarget = buildWorldShape({
    kind: 'rects',
    data: [[-0.5, -0.5, 0.5, 0.5]],
    x: 50.2, y: 20, sx: 0.4, sy: 4.0,
  });
  // Fast missile jumping from x = 10 to x = 90 (80 units in one tick!), half-extents 3.0 x 1.5
  const hit = sweptRectTouchesShape(10, 20, 90, 20, 3.0, 1.5, thinTarget);
  assert.ok(hit && hit.hit, 'Fast missile MUST NOT tunnel through a 0.4-unit thin target');
  // Exact contact: missile right edge (x + 3.0) touches target left edge (50.0) -> x = 47.0, t = (47 - 10)/80 = 0.4625
  assert.ok(Math.abs(hit.x - 47.0) < 1e-9, `Expected exact contact x=47.0, got ${hit.x}`);
  assert.ok(Math.abs(hit.t - 0.4625) < 1e-9, `Expected exact t=0.4625, got ${hit.t}`);

  // Also test swept missile crossing a thin triangle
  const thinTri = [50, 18, 50.3, 20, 50, 22];
  const tTri = sweptAabbTouchesTri(10, 20, 90, 20, 3.0, 1.5, thinTri);
  assert.ok(tTri !== null && Math.abs((10 + 80 * tTri) - 47.0) < 1e-9, 'Swept AABB vs thin triangle MUST hit at exact x=47.0');

  // Swept missile passing 0.01 above the thin target MUST miss
  const missAbove = sweptRectTouchesShape(10, 16.49, 90, 16.49, 3.0, 1.5, thinTarget); // bottom edge at 17.99 < 18.0
  assert.strictEqual(missAbove, null, 'Swept missile with 0.01 vertical gap MUST miss');

  // Swept missile grazing the exact top edge (y = 16.5 -> bottom edge at 18.0) MUST hit
  const grazeTop = sweptRectTouchesShape(10, 16.5, 90, 16.5, 3.0, 1.5, thinTarget);
  assert.ok(grazeTop && grazeTop.hit, 'Swept missile grazing exact top edge MUST hit');
  console.log('PASS 5: fast swept missile hits thin rect & triangle with exact TOI (zero tunneling)');
}

// ---- 6. Rotated & flipped shapes (cardinal, 45-degree, flipX/flipY) ----
{
  // Asymmetric bar rect [-0.5..0.5] x [-0.5..0] (top half only)
  const topBar = [[-0.5, -0.5, 0.5, 0.0]];
  const normal = buildWorldShape({ kind: 'rects', data: topBar, x: 20, y: 20, sx: 10 });      // [15..25] x [15..20]
  const flippedY = buildWorldShape({ kind: 'rects', data: topBar, x: 20, y: 20, sx: 10, flipY: true }); // [15..25] x [20..25]
  const rot90 = buildWorldShape({ kind: 'rects', data: topBar, x: 20, y: 20, sx: 10, angle: Math.PI / 2 }); // [20..25] x [15..25]

  assert.strictEqual(normal.bounds.minY, 15);
  assert.strictEqual(normal.bounds.maxY, 20);
  assert.strictEqual(flippedY.bounds.minY, 20);
  assert.strictEqual(flippedY.bounds.maxY, 25);
  assert.strictEqual(rot90.bounds.minX, 20);
  assert.strictEqual(rot90.bounds.maxX, 25);
  assert.ok(shapesTouch(normal, flippedY), 'Normal and Y-flipped halves touch along y=20');

  // 45-degree rotated square (diamond) of side sqrt(2)*10 centered at (0, 0) has vertices at (+/-10, 0) and (0, +/-10)
  const side = Math.SQRT2 * 10;
  const diamond = buildWorldShape({ kind: 'rects', data: unitSquareRect, x: 0, y: 0, sx: side, angle: Math.PI / 4 });
  const nearCornerMiss = buildWorldShape({ kind: 'rects', data: unitSquareRect, x: 8, y: 8, sx: 2 }); // [7..9]x[7..9], x+y >= 14 > 10
  const nearTipHit = buildWorldShape({ kind: 'rects', data: unitSquareRect, x: 10.5, y: 0, sx: 1 }); // touches x=10 tip
  assert.strictEqual(shapesTouch(diamond, nearCornerMiss), null, 'Box outside 45-deg rotated square MUST miss');
  assert.ok(shapesTouch(diamond, nearTipHit), 'Box touching 45-deg rotated diamond tip MUST hit');

  // Baked StarBuggy car rotated across all 4 cardinal directions
  for (const dir of ['left', 'right', 'up', 'down']) {
    const carShape = makeCarShape({ x: 50, y: 50, dir, wheelFrame: 0 }, CAR_SIZE);
    assert.strictEqual(carShape.kind, 'rects', `Car facing ${dir} should stay exact rect-set`);
    assert.strictEqual(carShape.rects.length, CAR_COLLISION_RECTS[0].length);
  }
  console.log('PASS 6: cardinal, 45-deg rotated, and flipped shapes verified');
}

// ---- 7. Unified missiles in step(): tap volley, stream spacing, 4-way, wall/border stop, dummy hits ----
{
  const state = createState({ mazeSize: 8, seed: 99, dummies: true });
  // Tap FIRE for 1 tick -> should launch 1 immediate + 3 follow-up = 4 missiles total
  let fired = 0;
  let dummyHits = 0;
  for (let t = 0; t < 40; t++) {
    const inp = { ...EMPTY, fire: t === 0 };
    step(state, inp, FIXED_DT);
    for (const ev of state.events) {
      if (ev.type === 'missileFire') fired++;
      if (ev.type === 'dummyHit') dummyHits++;
    }
  }
  assert.strictEqual(fired, 4, `Quick tap should fire 4 missiles total, fired ${fired}`);
  assert.ok(dummyHits >= 1, 'Missiles fired down the bottom road should hit the dummy ahead');

  // Verify ALL missiles are created equal: spawn a dummy behind the first one, fire a volley,
  // first missile kills dummy 1, subsequent missiles in the SAME volley pass through and kill dummy 2!
  const s2 = createState({ mazeSize: 8, seed: 100, dummies: false });
  s2.car.braking = true; // hold car still while firing left along bottom road
  s2.dummies = [
    { id: 1, x: s2.car.x - 24, y: s2.car.y, prevX: s2.car.x - 24, prevY: s2.car.y, dir: 'right', size: 8.4, alive: true, hitFlashTimer: 0, contactFlashTimer: 0 },
    { id: 2, x: s2.car.x - 48, y: s2.car.y, prevX: s2.car.x - 48, prevY: s2.car.y, dir: 'right', size: 8.4, alive: true, hitFlashTimer: 0, contactFlashTimer: 0 },
  ];
  const killedIds = new Set();
  for (let t = 0; t < 60; t++) {
    step(s2, { ...EMPTY, fire: t < 20 }, FIXED_DT);
    for (const ev of s2.events) {
      if (ev.type === 'dummyHit') killedIds.add(ev.dummyId);
    }
  }
  assert.ok(killedIds.has(1) && killedIds.has(2), 'Every missile in the stream must be able to hit targets equally');

  // Verify Four-Way Pill launches all 4 directions into state.missiles[]
  const s3 = createState({ mazeSize: 8, seed: 101 });
  s3.fourWayTimer = 5.0;
  step(s3, { ...EMPTY, fire: true }, FIXED_DT);
  const dirs = new Set(s3.events.filter(e => e.type === 'missileFire').map(e => e.dir));
  assert.strictEqual(dirs.size, 4, `Four-Way mode should fire in all 4 directions, got ${[...dirs]}`);

  // Verify missile stops at outer border and buildings
  const s4 = createState({ mazeSize: 8, seed: 102 });
  s4.car.braking = true;
  step(s4, { ...EMPTY, fire: true }, FIXED_DT);
  let wallHits = 0;
  for (let t = 0; t < 120; t++) {
    step(s4, EMPTY, FIXED_DT);
    for (const ev of s4.events) {
      if (ev.type === 'missileWallHit' && ev.kind === 'border') wallHits++;
    }
  }
  assert.strictEqual(wallHits, 4, `All 4 volley missiles should terminate cleanly at outer border, got ${wallHits}`);
  assert.strictEqual(s4.missiles.length, 0, 'No missiles should remain after hitting border');

  // Verify drawn-vs-sim agreement at car-dummy contact
  const s5 = createState({ mazeSize: 8, seed: 103, dummies: true });
  let contactTick = -1;
  for (let t = 0; t < 120; t++) {
    step(s5, EMPTY, FIXED_DT);
    if (s5.events.some(e => e.type === 'carDummyContact')) {
      contactTick = t;
      assert.strictEqual(s5.car.prevX, s5.car.x, 'At contact, car.prevX must equal car.x (zero render lag)');
      assert.strictEqual(s5.car.prevY, s5.car.y, 'At contact, car.prevY must equal car.y (zero render lag)');
      assert.strictEqual(s5.car.speed, 0, 'Car must stop cleanly on dummy contact');
      break;
    }
  }
  assert.ok(contactTick >= 0, 'Car driving straight left should hit bottom-road debug dummy');
  console.log(`PASS 7: unified missiles, 4-way fire, border stops, and zero-lag car-dummy contact (tick ${contactTick})`);
}

console.log('ALL COLLISION & MISSILE UNIT TESTS PASSED.');
