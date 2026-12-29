// Generic, exact closed-interval Touch-Rule collision module for StarBuggy.
//
// THE TOUCH RULE:
//   Two shapes collide if and only if their ACTUAL DRAWN geometry touches,
//   including corner-to-corner diagonal contact (e.g., two squares meeting at
//   a single vertex). Any positive gap at all is a miss.
//
// IMPLEMENTATION GUARANTEES:
//   1. Closed intervals everywhere: rejection uses strict inequality (<),
//      so equality (touching at an edge or a single corner vertex) is a hit.
//   2. Cardinal angles (0, +/-90, 180 deg) snap to exact integer sin/cos
//      (-1, 0, 1), eliminating floating-point trig drift on axis-aligned shapes.
//   3. Exact geometry: pixel-art shapes test their exact minimal opaque rect
//      sets; vector SVG shapes test their exact rendered triangles via 2D SAT.
//   4. Swept missiles: continuous time-of-impact (t in [0, 1]) via exact
//      Minkowski slab / 5-axis continuous SAT so fast missiles never tunnel
//      through thin targets and snap to the exact moment of first contact.
//   5. Pure and deterministic: zero DOM, canvas, or wall-clock dependencies;
//      directly portable to Rust / Godot.

import { BLOCK_PITCH, BORDER_PAD, BUILDING_SIZE } from './maze.js';
import { CAR_COLLISION_RECTS, ENEMY_PURSUING_RED_TRIS } from './collision_shapes.js';

export const DIR_ANGLE = {
  right: 0,
  down: Math.PI * 0.5,
  left: Math.PI,
  up: -Math.PI * 0.5,
};

// svg/enemy_pursuing_red.svg is authored pointing DOWN (+Y).
export const ENEMY_DIR_ANGLE = {
  down: 0,
  right: -Math.PI * 0.5,
  left: Math.PI * 0.5,
  up: Math.PI,
};

/**
 * Exact sin/cos helper that snaps multiples of pi/2 to exact integers (-1, 0, 1).
 */
export function exactCosSin(angle) {
  const twoPi = Math.PI * 2;
  let a = angle % twoPi;
  if (a < 0) a += twoPi;
  const q = Math.round(a / (Math.PI * 0.5));
  if (Math.abs(a - q * Math.PI * 0.5) < 1e-12) {
    const k = ((q % 4) + 4) % 4;
    if (k === 0) return { cos: 1, sin: 0, isCardinal: true };
    if (k === 1) return { cos: 0, sin: 1, isCardinal: true };
    if (k === 2) return { cos: -1, sin: 0, isCardinal: true };
    return { cos: 0, sin: -1, isCardinal: true };
  }
  return { cos: Math.cos(angle), sin: Math.sin(angle), isCardinal: false };
}

/**
 * Closed-interval AABB vs AABB test.
 * Corner-to-corner contact (a.maxX === b.minX && a.maxY === b.minY) returns true.
 */
export function aabbTouchesAabb(a, b) {
  return (
    a.minX <= b.maxX &&
    a.maxX >= b.minX &&
    a.minY <= b.maxY &&
    a.maxY >= b.minY
  );
}

function triBounds(tri) {
  const ax = tri[0], ay = tri[1], bx = tri[2], by = tri[3], cx = tri[4], cy = tri[5];
  return {
    minX: Math.min(ax, bx, cx),
    minY: Math.min(ay, by, cy),
    maxX: Math.max(ax, bx, cx),
    maxY: Math.max(ay, by, cy),
  };
}

/**
 * Closed-interval AABB vs Triangle test via exact 5-axis 2D SAT
 * (X axis, Y axis, and the 3 triangle edge normals).
 * Touching at a single vertex or along an edge returns true; any gap returns false.
 */
export function aabbTouchesTri(box, tri) {
  const ax = tri[0], ay = tri[1], bx = tri[2], by = tri[3], cx = tri[4], cy = tri[5];

  // Axes 1 & 2: X and Y
  const tMinX = Math.min(ax, bx, cx);
  const tMaxX = Math.max(ax, bx, cx);
  if (box.maxX < tMinX || tMaxX < box.minX) return false;

  const tMinY = Math.min(ay, by, cy);
  const tMaxY = Math.max(ay, by, cy);
  if (box.maxY < tMinY || tMaxY < box.minY) return false;

  // Box center and half-extents for exact interval projection onto arbitrary normal n
  const bcx = (box.minX + box.maxX) * 0.5;
  const bcy = (box.minY + box.maxY) * 0.5;
  const hx = (box.maxX - box.minX) * 0.5;
  const hy = (box.maxY - box.minY) * 0.5;

  // Axes 3..5: the 3 edge normals of the triangle
  const edges = [
    [bx - ax, by - ay],
    [cx - bx, cy - by],
    [ax - cx, ay - cy],
  ];
  for (let i = 0; i < 3; i++) {
    const nx = -edges[i][1];
    const ny = edges[i][0];
    if (nx === 0 && ny === 0) continue;

    const p0 = ax * nx + ay * ny;
    const p1 = bx * nx + by * ny;
    const p2 = cx * nx + cy * ny;
    const tMin = Math.min(p0, p1, p2);
    const tMax = Math.max(p0, p1, p2);

    const bCenter = bcx * nx + bcy * ny;
    const bRad = hx * Math.abs(nx) + hy * Math.abs(ny);
    if (bCenter + bRad < tMin || tMax < bCenter - bRad) return false;
  }
  return true;
}

/**
 * Closed-interval Triangle vs Triangle test via exact 6-axis 2D SAT.
 */
export function triTouchesTri(t1, t2) {
  const b1 = triBounds(t1);
  const b2 = triBounds(t2);
  if (!aabbTouchesAabb(b1, b2)) return false;

  const testNormals = (ta, tb) => {
    for (let i = 0; i < 3; i++) {
      const i0 = i * 2;
      const i1 = ((i + 1) % 3) * 2;
      const nx = -(ta[i1 + 1] - ta[i0 + 1]);
      const ny = ta[i1] - ta[i0];
      if (nx === 0 && ny === 0) continue;

      const a0 = ta[0] * nx + ta[1] * ny;
      const a1 = ta[2] * nx + ta[3] * ny;
      const a2 = ta[4] * nx + ta[5] * ny;
      const aMin = Math.min(a0, a1, a2);
      const aMax = Math.max(a0, a1, a2);

      const p0 = tb[0] * nx + tb[1] * ny;
      const p1 = tb[2] * nx + tb[3] * ny;
      const p2 = tb[4] * nx + tb[5] * ny;
      const pMin = Math.min(p0, p1, p2);
      const pMax = Math.max(p0, p1, p2);

      if (aMax < pMin || pMax < aMin) return false;
    }
    return true;
  };

  return testNormals(t1, t2) && testNormals(t2, t1);
}

/**
 * Build a world-space collision shape from a baked normalized [-0.5, 0.5] shape.
 * Supports arbitrary scale (sx, sy), rotation (angle in radians), and flipX / flipY.
 *
 * @param {{
 *   kind: 'rects' | 'tris',
 *   data: number[][] | number[],
 *   x: number,
 *   y: number,
 *   sx: number,
 *   sy?: number,
 *   angle?: number,
 *   flipX?: boolean,
 *   flipY?: boolean,
 * }} desc
 */
export function buildWorldShape(desc) {
  const x = desc.x;
  const y = desc.y;
  const sx = desc.sx * (desc.flipX ? -1 : 1);
  const sy = (desc.sy ?? desc.sx) * (desc.flipY ? -1 : 1);
  const angle = desc.angle ?? 0;
  const { cos, sin, isCardinal } = exactCosSin(angle);

  const tx = (lx, ly) => {
    const px = lx * sx;
    const py = ly * sy;
    return [x + px * cos - py * sin, y + px * sin + py * cos];
  };

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

  if (desc.kind === 'rects' && isCardinal) {
    const rects = [];
    for (let i = 0; i < desc.data.length; i++) {
      const r = desc.data[i];
      const [x0, y0] = tx(r[0], r[1]);
      const [x1, y1] = tx(r[2], r[3]);
      const rMinX = Math.min(x0, x1);
      const rMaxX = Math.max(x0, x1);
      const rMinY = Math.min(y0, y1);
      const rMaxY = Math.max(y0, y1);
      rects.push({ minX: rMinX, minY: rMinY, maxX: rMaxX, maxY: rMaxY });
      if (rMinX < minX) minX = rMinX;
      if (rMaxX > maxX) maxX = rMaxX;
      if (rMinY < minY) minY = rMinY;
      if (rMaxY > maxY) maxY = rMaxY;
    }
    return { kind: 'rects', bounds: { minX, minY, maxX, maxY }, rects, tris: null };
  }

  // Non-cardinal rotation of rects or triangle-based SVG shape -> world triangles.
  const tris = [];
  if (desc.kind === 'rects') {
    for (let i = 0; i < desc.data.length; i++) {
      const r = desc.data[i];
      const [ax, ay] = tx(r[0], r[1]);
      const [bx, by] = tx(r[2], r[1]);
      const [cx, cy] = tx(r[2], r[3]);
      const [dx, dy] = tx(r[0], r[3]);
      tris.push([ax, ay, bx, by, cx, cy]);
      tris.push([ax, ay, cx, cy, dx, dy]);
      minX = Math.min(minX, ax, bx, cx, dx);
      maxX = Math.max(maxX, ax, bx, cx, dx);
      minY = Math.min(minY, ay, by, cy, dy);
      maxY = Math.max(maxY, ay, by, cy, dy);
    }
  } else {
    const d = desc.data;
    for (let i = 0; i < d.length; i += 6) {
      const [ax, ay] = tx(d[i], d[i + 1]);
      const [bx, by] = tx(d[i + 2], d[i + 3]);
      const [cx, cy] = tx(d[i + 4], d[i + 5]);
      tris.push([ax, ay, bx, by, cx, cy]);
      minX = Math.min(minX, ax, bx, cx);
      maxX = Math.max(maxX, ax, bx, cx);
      minY = Math.min(minY, ay, by, cy);
      maxY = Math.max(maxY, ay, by, cy);
    }
  }
  return { kind: 'tris', bounds: { minX, minY, maxX, maxY }, rects: null, tris };
}

function rectsToTris(rects) {
  const tris = [];
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    tris.push([r.minX, r.minY, r.maxX, r.minY, r.maxX, r.maxY]);
    tris.push([r.minX, r.minY, r.maxX, r.maxY, r.minX, r.maxY]);
  }
  return tris;
}

function overlapCenter(a, b) {
  const minX = Math.max(a.minX, b.minX);
  const maxX = Math.min(a.maxX, b.maxX);
  const minY = Math.max(a.minY, b.minY);
  const maxY = Math.min(a.maxY, b.maxY);
  return { x: (minX + maxX) * 0.5, y: (minY + maxY) * 0.5 };
}

/**
 * Test whether two world-space shapes touch under the closed-interval Touch Rule.
 * Returns { hit: true, contactX, contactY } on contact, or null on miss.
 */
export function shapesTouch(shapeA, shapeB) {
  if (!aabbTouchesAabb(shapeA.bounds, shapeB.bounds)) return null;

  if (shapeA.kind === 'rects' && shapeB.kind === 'rects') {
    for (let i = 0; i < shapeA.rects.length; i++) {
      const ra = shapeA.rects[i];
      if (!aabbTouchesAabb(ra, shapeB.bounds)) continue;
      for (let j = 0; j < shapeB.rects.length; j++) {
        const rb = shapeB.rects[j];
        if (aabbTouchesAabb(ra, rb)) {
          const c = overlapCenter(ra, rb);
          return { hit: true, contactX: c.x, contactY: c.y };
        }
      }
    }
    return null;
  }

  if (shapeA.kind === 'rects' && shapeB.kind === 'tris') {
    for (let i = 0; i < shapeA.rects.length; i++) {
      const ra = shapeA.rects[i];
      if (!aabbTouchesAabb(ra, shapeB.bounds)) continue;
      for (let j = 0; j < shapeB.tris.length; j++) {
        const tb = shapeB.tris[j];
        if (aabbTouchesTri(ra, tb)) {
          const c = overlapCenter(ra, triBounds(tb));
          return { hit: true, contactX: c.x, contactY: c.y };
        }
      }
    }
    return null;
  }

  if (shapeA.kind === 'tris' && shapeB.kind === 'rects') {
    return shapesTouch(shapeB, shapeA);
  }

  // Both triangle sets
  const trisA = shapeA.tris || rectsToTris(shapeA.rects);
  const trisB = shapeB.tris || rectsToTris(shapeB.rects);
  for (let i = 0; i < trisA.length; i++) {
    const ta = trisA[i];
    const ba = triBounds(ta);
    if (!aabbTouchesAabb(ba, shapeB.bounds)) continue;
    for (let j = 0; j < trisB.length; j++) {
      const tb = trisB[j];
      if (triTouchesTri(ta, tb)) {
        const c = overlapCenter(ba, triBounds(tb));
        return { hit: true, contactX: c.x, contactY: c.y };
      }
    }
  }
  return null;
}

/**
 * Exact continuous swept AABB vs static AABB (closed interval, t in [0, 1]).
 * Moving box has center P(t) = (x0, y0) + t * (x1 - x0, y1 - y0) and half-extents (hx, hy).
 * Returns earliest contact time t in [0, 1], or null on miss.
 */
export function sweptAabbTouchesAabb(x0, y0, x1, y1, hx, hy, box) {
  const minX = box.minX - hx;
  const maxX = box.maxX + hx;
  const minY = box.minY - hy;
  const maxY = box.maxY + hy;

  const dx = x1 - x0;
  const dy = y1 - y0;

  let tMin = 0;
  let tMax = 1;

  if (dx === 0) {
    if (x0 < minX || x0 > maxX) return null;
  } else {
    const inv = 1 / dx;
    let t1 = (minX - x0) * inv;
    let t2 = (maxX - x0) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }

  if (dy === 0) {
    if (y0 < minY || y0 > maxY) return null;
  } else {
    const inv = 1 / dy;
    let t1 = (minY - y0) * inv;
    let t2 = (maxY - y0) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }

  return tMin;
}

/**
 * Exact continuous swept AABB vs static Triangle via 5-axis Minkowski continuous SAT.
 * Because the Minkowski difference of an AABB and a triangle has face normals
 * strictly equal to {X, Y, tri edge normals}, clipping t in [0, 1] against those
 * 5 slabs is 100% exact for any sweep direction (horizontal, vertical, or diagonal).
 * Returns earliest contact time t in [0, 1], or null on miss.
 */
export function sweptAabbTouchesTri(x0, y0, x1, y1, hx, hy, tri) {
  const ax = tri[0], ay = tri[1], bx = tri[2], by = tri[3], cx = tri[4], cy = tri[5];
  const vx = x1 - x0;
  const vy = y1 - y0;

  let tEnter = 0;
  let tExit = 1;

  const clipAxis = (nx, ny) => {
    if (nx === 0 && ny === 0) return true;
    const p0 = ax * nx + ay * ny;
    const p1 = bx * nx + by * ny;
    const p2 = cx * nx + cy * ny;
    const tMin = Math.min(p0, p1, p2);
    const tMax = Math.max(p0, p1, p2);

    const bCenter = x0 * nx + y0 * ny;
    const bRad = hx * Math.abs(nx) + hy * Math.abs(ny);
    const bMin = bCenter - bRad;
    const bMax = bCenter + bRad;

    const v = vx * nx + vy * ny;
    if (v === 0) {
      return !(bMax < tMin || tMax < bMin);
    }
    let s0 = (tMin - bMax) / v;
    let s1 = (tMax - bMin) / v;
    if (s0 > s1) { const tmp = s0; s0 = s1; s1 = tmp; }
    if (s0 > tEnter) tEnter = s0;
    if (s1 < tExit) tExit = s1;
    return tEnter <= tExit;
  };

  // Axis 1 & 2: X and Y
  if (!clipAxis(1, 0)) return null;
  if (!clipAxis(0, 1)) return null;

  // Axes 3..5: triangle edge normals
  if (!clipAxis(-(by - ay), bx - ax)) return null;
  if (!clipAxis(-(cy - by), cx - bx)) return null;
  if (!clipAxis(-(ay - cy), ax - cx)) return null;

  return tEnter;
}

/**
 * Test a swept axis-aligned rectangle (e.g., a missile moving from (x0,y0) to (x1,y1)
 * with half-extents (hx, hy)) against any world-space ShapeInstance.
 * Returns { hit: true, t, x, y } for the earliest contact in [0, 1], or null on miss.
 */
export function sweptRectTouchesShape(x0, y0, x1, y1, hx, hy, targetShape) {
  // Broadphase against target outer AABB
  if (sweptAabbTouchesAabb(x0, y0, x1, y1, hx, hy, targetShape.bounds) === null) {
    return null;
  }

  let bestT = Infinity;

  if (targetShape.kind === 'rects') {
    for (let i = 0; i < targetShape.rects.length; i++) {
      const t = sweptAabbTouchesAabb(x0, y0, x1, y1, hx, hy, targetShape.rects[i]);
      if (t !== null && t < bestT) bestT = t;
    }
  } else {
    for (let i = 0; i < targetShape.tris.length; i++) {
      const t = sweptAabbTouchesTri(x0, y0, x1, y1, hx, hy, targetShape.tris[i]);
      if (t !== null && t < bestT) bestT = t;
    }
  }

  if (bestT === Infinity) return null;
  return {
    hit: true,
    t: bestT,
    x: x0 + (x1 - x0) * bestT,
    y: y0 + (y1 - y0) * bestT,
  };
}

/**
 * Return the exact half-extents (hx, hy) of an axis-aligned missile facing dir.
 */
export function missileHalfExtents(dir, length, width) {
  if (dir === 'left' || dir === 'right') {
    return { hx: length * 0.5, hy: width * 0.5 };
  }
  return { hx: width * 0.5, hy: length * 0.5 };
}

/**
 * Return a world-space ShapeInstance for a missile at (x, y) facing dir.
 */
export function makeMissileShape(x, y, dir, length, width) {
  const { hx, hy } = missileHalfExtents(dir, length, width);
  const rect = { minX: x - hx, minY: y - hy, maxX: x + hx, maxY: y + hy };
  return { kind: 'rects', bounds: rect, rects: [rect], tris: null };
}

/**
 * Return a world-space ShapeInstance for the StarBuggy using its exact baked opaque pixel rects.
 */
export function makeCarShape(car, carSize) {
  const frame = (car.wheelFrame || 0) & 3;
  return buildWorldShape({
    kind: 'rects',
    data: CAR_COLLISION_RECTS[frame],
    x: car.x,
    y: car.y,
    sx: carSize,
    sy: carSize,
    angle: DIR_ANGLE[car.dir] ?? 0,
  });
}

/**
 * Return a world-space ShapeInstance for an enemy / dummy using the exact baked SVG triangles.
 */
export function makeEnemyShape(entity, size) {
  const angle = typeof entity.angle === 'number'
    ? entity.angle
    : (ENEMY_DIR_ANGLE[entity.dir] ?? 0);
  return buildWorldShape({
    kind: 'tris',
    data: ENEMY_PURSUING_RED_TRIS,
    x: entity.x,
    y: entity.y,
    sx: size,
    sy: size,
    angle,
    flipX: !!entity.flipX,
    flipY: !!entity.flipY,
  });
}

/**
 * Exact maze-local AABB for building (col, row).
 */
export function makeBuildingRect(col, row) {
  const cx = BORDER_PAD + col * BLOCK_PITCH + BLOCK_PITCH * 0.5;
  const cy = BORDER_PAD + row * BLOCK_PITCH + BLOCK_PITCH * 0.5;
  const h = BUILDING_SIZE * 0.5;
  return { minX: cx - h, minY: cy - h, maxX: cx + h, maxY: cy + h };
}

/**
 * Test a swept missile against all buildings in the maze.
 * Returns earliest { hit: true, t, x, y, col, row, rect } or null.
 */
export function sweptRectTouchesBuildings(x0, y0, x1, y1, hx, hy, maze) {
  const sweepMinX = Math.min(x0, x1) - hx;
  const sweepMaxX = Math.max(x0, x1) + hx;
  const sweepMinY = Math.min(y0, y1) - hy;
  const sweepMaxY = Math.max(y0, y1) + hy;

  const col0 = Math.max(0, Math.floor((sweepMinX - BORDER_PAD) / BLOCK_PITCH));
  const col1 = Math.min(maze.buildingsPerSide - 1, Math.floor((sweepMaxX - BORDER_PAD) / BLOCK_PITCH));
  const row0 = Math.max(0, Math.floor((sweepMinY - BORDER_PAD) / BLOCK_PITCH));
  const row1 = Math.min(maze.buildingsPerSide - 1, Math.floor((sweepMaxY - BORDER_PAD) / BLOCK_PITCH));

  let best = null;
  for (let row = row0; row <= row1; row++) {
    for (let col = col0; col <= col1; col++) {
      const rect = makeBuildingRect(col, row);
      const t = sweptAabbTouchesAabb(x0, y0, x1, y1, hx, hy, rect);
      if (t !== null && (best === null || t < best.t)) {
        best = {
          hit: true,
          t,
          x: x0 + (x1 - x0) * t,
          y: y0 + (y1 - y0) * t,
          col,
          row,
          rect,
        };
      }
    }
  }
  return best;
}

/**
 * Test a swept missile against the outer playfield border [0, maze.innerSize].
 * Triggers the moment the missile's drawn rect touches or crosses the inner border wall.
 * Returns { hit: true, t, x, y, side } or null.
 */
export function sweptRectTouchesOuterBorder(x0, y0, x1, y1, hx, hy, maze) {
  const limitMinX = hx;
  const limitMaxX = maze.innerSize - hx;
  const limitMinY = hy;
  const limitMaxY = maze.innerSize - hy;

  const dx = x1 - x0;
  const dy = y1 - y0;

  let bestT = Infinity;
  let bestSide = null;

  if (x0 <= limitMinX) { bestT = 0; bestSide = 'left'; }
  else if (x0 >= limitMaxX) { bestT = 0; bestSide = 'right'; }
  else if (y0 <= limitMinY) { bestT = 0; bestSide = 'top'; }
  else if (y0 >= limitMaxY) { bestT = 0; bestSide = 'bottom'; }
  else {
    if (dx < 0 && x1 <= limitMinX) {
      const t = (limitMinX - x0) / dx;
      if (t >= 0 && t <= 1 && t < bestT) { bestT = t; bestSide = 'left'; }
    } else if (dx > 0 && x1 >= limitMaxX) {
      const t = (limitMaxX - x0) / dx;
      if (t >= 0 && t <= 1 && t < bestT) { bestT = t; bestSide = 'right'; }
    }
    if (dy < 0 && y1 <= limitMinY) {
      const t = (limitMinY - y0) / dy;
      if (t >= 0 && t <= 1 && t < bestT) { bestT = t; bestSide = 'top'; }
    } else if (dy > 0 && y1 >= limitMaxY) {
      const t = (limitMaxY - y0) / dy;
      if (t >= 0 && t <= 1 && t < bestT) { bestT = t; bestSide = 'bottom'; }
    }
  }

  if (bestSide === null) return null;
  return {
    hit: true,
    t: bestT,
    x: x0 + dx * bestT,
    y: y0 + dy * bestT,
    side: bestSide,
  };
}
