#!/usr/bin/env node
// Build-time asset baker for the native StarBuggy engine.
// Runs in Node on the dev machine (never shipped to the browser).
// Converts pixel-art PNG strips and curved SVG art into flat triangle arrays
// in normalized [-0.5, 0.5] coordinates so WebGL 2 (and later Godot/Rust)
// can upload them straight to the GPU with zero runtime parsing.

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_PATH = path.join(ROOT, 'engine', 'assets', 'shapes.json');

const round4 = (n) => Math.round(n * 10000) / 10000;
const round3 = (n) => Math.round(n * 1000) / 1000;

// -------------------- 1. Minimal pure-Node PNG decoder (8-bit RGBA/RGB) --------------------

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('Not a PNG: ' + filePath);

  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idatChunks = [];
  let offset = 8;
  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
        throw new Error(`Unsupported PNG format in ${filePath}: depth=${bitDepth}, colorType=${colorType}`);
      }
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + len;
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const pixels = new Uint8Array(width * height * 4);
  const prevRow = new Uint8Array(stride);
  const currRow = new Uint8Array(stride);

  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[src++];
    for (let x = 0; x < stride; x++) {
      const byte = raw[src++];
      const a = x >= bpp ? currRow[x - bpp] : 0;
      const b = prevRow[x];
      const c = x >= bpp ? prevRow[x - bpp] : 0;
      let val = byte;
      if (filter === 1) val = (byte + a) & 0xff;
      else if (filter === 2) val = (byte + b) & 0xff;
      else if (filter === 3) val = (byte + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (byte + paethPredictor(a, b, c)) & 0xff;
      currRow[x] = val;
    }
    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 4;
      const s = x * bpp;
      pixels[dst] = currRow[s];
      pixels[dst + 1] = currRow[s + 1];
      pixels[dst + 2] = currRow[s + 2];
      pixels[dst + 3] = bpp === 4 ? currRow[s + 3] : 255;
    }
    prevRow.set(currRow);
  }
  return { width, height, pixels };
}

// Merge pixel-art frame into minimal axis-aligned rectangles (horizontal runs,
// then vertical merging of identical spans) and emit 2 triangles per rectangle.
function bakePixelFrame(pixels, sheetWidth, frameX, frameSize) {
  // Collect horizontal runs per row
  const rowRuns = [];
  for (let y = 0; y < frameSize; y++) {
    const runs = [];
    let x = 0;
    while (x < frameSize) {
      const idx = (y * sheetWidth + (frameX + x)) * 4;
      const a = pixels[idx + 3];
      if (a < 16) { x++; continue; }
      const r = pixels[idx], g = pixels[idx + 1], b = pixels[idx + 2];
      const key = `${r},${g},${b},${a}`;
      let x1 = x + 1;
      while (x1 < frameSize) {
        const i2 = (y * sheetWidth + (frameX + x1)) * 4;
        if (pixels[i2] !== r || pixels[i2 + 1] !== g || pixels[i2 + 2] !== b || pixels[i2 + 3] !== a) break;
        x1++;
      }
      runs.push({ x0: x, x1, y0: y, y1: y + 1, r, g, b, a, key });
      x = x1;
    }
    rowRuns.push(runs);
  }

  // Merge runs vertically when [x0, x1, color] matches the row directly above
  const active = new Map();
  const merged = [];
  for (let y = 0; y < frameSize; y++) {
    const nextActive = new Map();
    for (const run of rowRuns[y]) {
      const id = `${run.x0}:${run.x1}:${run.key}`;
      const prev = active.get(id);
      if (prev) {
        prev.y1 = run.y1;
        nextActive.set(id, prev);
        active.delete(id);
      } else {
        nextActive.set(id, run);
      }
    }
    for (const done of active.values()) merged.push(done);
    active.clear();
    for (const [k, v] of nextActive) active.set(k, v);
  }
  for (const done of active.values()) merged.push(done);

  // Convert merged rectangles to normalized [-0.5, 0.5] interleaved triangles:
  // [x, y, r, g, b, a] per vertex, 6 vertices per rectangle.
  const verts = [];
  const inv = 1 / frameSize;
  for (const rc of merged) {
    const x0 = round4(rc.x0 * inv - 0.5);
    const x1 = round4(rc.x1 * inv - 0.5);
    const y0 = round4(rc.y0 * inv - 0.5);
    const y1 = round4(rc.y1 * inv - 0.5);
    const r = round3(rc.r / 255);
    const g = round3(rc.g / 255);
    const b = round3(rc.b / 255);
    const a = round3(rc.a / 255);
    verts.push(
      x0, y0, r, g, b, a,
      x1, y0, r, g, b, a,
      x1, y1, r, g, b, a,
      x0, y0, r, g, b, a,
      x1, y1, r, g, b, a,
      x0, y1, r, g, b, a
    );
  }
  return { rectCount: merged.length, triangleCount: merged.length * 2, verts };
}


// Merge all opaque pixels (alpha >= 16, ignoring color) into minimal axis-aligned
// rectangles [x0, y0, x1, y1] in normalized [-0.5, 0.5] space.
// Exact 1:1 silhouette match with bakePixelFrame for Touch-Rule collision detection.
function bakePixelCollisionRects(pixels, sheetWidth, frameX, frameSize) {
  const rowRuns = [];
  for (let y = 0; y < frameSize; y++) {
    const runs = [];
    let x = 0;
    while (x < frameSize) {
      const idx = (y * sheetWidth + (frameX + x)) * 4;
      if (pixels[idx + 3] < 16) { x++; continue; }
      let x1 = x + 1;
      while (x1 < frameSize && pixels[(y * sheetWidth + (frameX + x1)) * 4 + 3] >= 16) x1++;
      runs.push({ x0: x, x1, y0: y, y1: y + 1 });
      x = x1;
    }
    rowRuns.push(runs);
  }

  const active = new Map();
  const merged = [];
  for (let y = 0; y < frameSize; y++) {
    const nextActive = new Map();
    for (const run of rowRuns[y]) {
      const id = `${run.x0}:${run.x1}`;
      const prev = active.get(id);
      if (prev) {
        prev.y1 = run.y1;
        nextActive.set(id, prev);
        active.delete(id);
      } else {
        nextActive.set(id, run);
      }
    }
    for (const done of active.values()) merged.push(done);
    active.clear();
    for (const [k, v] of nextActive) active.set(k, v);
  }
  for (const done of active.values()) merged.push(done);

  const inv = 1 / frameSize;
  return merged.map((rc) => [
    round4(rc.x0 * inv - 0.5),
    round4(rc.y0 * inv - 0.5),
    round4(rc.x1 * inv - 0.5),
    round4(rc.y1 * inv - 0.5),
  ]);
}

// Extract flat [ax, ay, bx, by, cx, cy, ...] position-only triangles from interleaved
// [x, y, r, g, b, a] vertex arrays so collision tests use the exact rendered triangles.
function extractCollisionTris(verts) {
  const tris = [];
  for (let i = 0; i < verts.length; i += 18) {
    tris.push(
      verts[i],      verts[i + 1],
      verts[i + 6],  verts[i + 7],
      verts[i + 12], verts[i + 13]
    );
  }
  return tris;
}

// -------------------- 2. SVG flattening & ear-clipping triangulator --------------------

function parseHexColor(str) {
  if (!str || str === 'none') return null;
  const s = str.trim();
  if (s.startsWith('#')) {
    let hex = s.slice(1);
    if (hex.length === 3) hex = hex[0]+hex[0]+hex[1]+hex[1]+hex[2]+hex[2];
    const n = parseInt(hex, 16);
    return [round3(((n >> 16) & 255) / 255), round3(((n >> 8) & 255) / 255), round3((n & 255) / 255), 1];
  }
  return [1, 1, 1, 1];
}

function flattenCubic(p0, p1, p2, p3, segments, out) {
  for (let i = 1; i <= segments; i++) {
    const t = i / segments;
    const mt = 1 - t;
    const x = mt*mt*mt*p0[0] + 3*mt*mt*t*p1[0] + 3*mt*t*t*p2[0] + t*t*t*p3[0];
    const y = mt*mt*mt*p0[1] + 3*mt*mt*t*p1[1] + 3*mt*t*t*p2[1] + t*t*t*p3[1];
    out.push([x, y]);
  }
}

function flattenQuad(p0, p1, p2, segments, out) {
  for (let i = 1; i <= segments; i++) {
    const t = i / segments;
    const mt = 1 - t;
    const x = mt*mt*p0[0] + 2*mt*t*p1[0] + t*t*p2[0];
    const y = mt*mt*p0[1] + 2*mt*t*p1[1] + t*t*p2[1];
    out.push([x, y]);
  }
}

function parseSvgPathToPolygon(d, curveSteps = 8) {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?/g) || [];
  const pts = [];
  let i = 0, cmd = '', cx = 0, cy = 0, sx = 0, sy = 0;
  const num = () => parseFloat(tokens[i++]);
  while (i < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[i])) cmd = tokens[i++];
    if (cmd === 'M' || cmd === 'm') {
      const x = num() + (cmd === 'm' ? cx : 0);
      const y = num() + (cmd === 'm' ? cy : 0);
      cx = sx = x; cy = sy = y;
      pts.push([cx, cy]);
      cmd = cmd === 'M' ? 'L' : 'l';
    } else if (cmd === 'L' || cmd === 'l') {
      const x = num() + (cmd === 'l' ? cx : 0);
      const y = num() + (cmd === 'l' ? cy : 0);
      cx = x; cy = y;
      pts.push([cx, cy]);
    } else if (cmd === 'H' || cmd === 'h') {
      cx = num() + (cmd === 'h' ? cx : 0);
      pts.push([cx, cy]);
    } else if (cmd === 'V' || cmd === 'v') {
      cy = num() + (cmd === 'v' ? cy : 0);
      pts.push([cx, cy]);
    } else if (cmd === 'C' || cmd === 'c') {
      const rel = cmd === 'c';
      const x1 = num() + (rel ? cx : 0), y1 = num() + (rel ? cy : 0);
      const x2 = num() + (rel ? cx : 0), y2 = num() + (rel ? cy : 0);
      const x = num() + (rel ? cx : 0), y = num() + (rel ? cy : 0);
      flattenCubic([cx, cy], [x1, y1], [x2, y2], [x, y], curveSteps, pts);
      cx = x; cy = y;
    } else if (cmd === 'Q' || cmd === 'q') {
      const rel = cmd === 'q';
      const x1 = num() + (rel ? cx : 0), y1 = num() + (rel ? cy : 0);
      const x = num() + (rel ? cx : 0), y = num() + (rel ? cy : 0);
      flattenQuad([cx, cy], [x1, y1], [x, y], curveSteps, pts);
      cx = x; cy = y;
    } else if (cmd === 'Z' || cmd === 'z') {
      cx = sx; cy = sy;
    } else {
      i++;
    }
  }
  // Remove consecutive duplicate points
  const clean = [];
  for (const p of pts) {
    const prev = clean[clean.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-4) clean.push(p);
  }
  if (clean.length > 1 && Math.hypot(clean[0][0] - clean[clean.length-1][0], clean[0][1] - clean[clean.length-1][1]) < 1e-4) {
    clean.pop();
  }
  return clean;
}

function polygonArea(poly) {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % poly.length];
    area += x0 * y1 - x1 * y0;
  }
  return area * 0.5;
}

function cross2d(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function pointInTriangle(p, a, b, c) {
  const c1 = cross2d(a, b, p);
  const c2 = cross2d(b, c, p);
  const c3 = cross2d(c, a, p);
  return c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9;
}

// Own ear-clipping triangulator for simple polygons (no third-party Earcut).
function earClip(points) {
  if (points.length < 3) return [];
  const poly = points.slice();
  // Ensure counter-clockwise winding in screen coordinates (positive signed area)
  if (polygonArea(poly) < 0) poly.reverse();

  const idx = poly.map((_, i) => i);
  const tris = [];
  let guard = idx.length * idx.length;

  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const iPrev = idx[(i - 1 + idx.length) % idx.length];
      const iCurr = idx[i];
      const iNext = idx[(i + 1) % idx.length];
      const a = poly[iPrev], b = poly[iCurr], c = poly[iNext];
      if (cross2d(a, b, c) <= 1e-9) continue; // reflex or collinear
      let hasInside = false;
      for (let j = 0; j < idx.length; j++) {
        const k = idx[j];
        if (k === iPrev || k === iCurr || k === iNext) continue;
        if (pointInTriangle(poly[k], a, b, c)) { hasInside = true; break; }
      }
      if (!hasInside) {
        tris.push(a, b, c);
        idx.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) break;
  }
  if (idx.length === 3) {
    tris.push(poly[idx[0]], poly[idx[1]], poly[idx[2]]);
  }
  return tris;
}

function bakeSvg(filePath) {
  const xml = fs.readFileSync(filePath, 'utf8');
  const vbMatch = xml.match(/viewBox="([^"]+)"/);
  const [vx, vy, vw, vh] = vbMatch ? vbMatch[1].trim().split(/[\s,]+/).map(Number) : [0, 0, 100, 100];
  const norm = ([x, y]) => [round4((x - vx) / vw - 0.5), round4((y - vy) / vh - 0.5)];
  const verts = [];

  const pushTri = (a, b, c, col) => {
    const [ax, ay] = norm(a), [bx, by] = norm(b), [cx, cy] = norm(c);
    verts.push(ax, ay, ...col, bx, by, ...col, cx, cy, ...col);
  };

  // Match <path>, <rect>, <circle> elements in document order
  const tagRe = /<(path|rect|circle)\b([^>]*?)\/?>/g;
  let m;
  while ((m = tagRe.exec(xml)) !== null) {
    const tag = m[1], attrs = m[2];
    const getAttr = (name) => {
      const am = attrs.match(new RegExp(name + '="([^"]*)"'));
      return am ? am[1] : null;
    };
    const col = parseHexColor(getAttr('fill'));
    if (!col) continue;

    if (tag === 'path') {
      const d = getAttr('d');
      if (!d) continue;
      const poly = parseSvgPathToPolygon(d, 8);
      const tris = earClip(poly);
      for (let i = 0; i < tris.length; i += 3) pushTri(tris[i], tris[i + 1], tris[i + 2], col);
    } else if (tag === 'rect') {
      const x = parseFloat(getAttr('x') || '0');
      const y = parseFloat(getAttr('y') || '0');
      const w = parseFloat(getAttr('width') || '0');
      const h = parseFloat(getAttr('height') || '0');
      pushTri([x, y], [x + w, y], [x + w, y + h], col);
      pushTri([x, y], [x + w, y + h], [x, y + h], col);
    } else if (tag === 'circle') {
      const cx = parseFloat(getAttr('cx') || '0');
      const cy = parseFloat(getAttr('cy') || '0');
      const r = parseFloat(getAttr('r') || '0');
      const segs = 24;
      for (let s = 0; s < segs; s++) {
        const a0 = (s / segs) * Math.PI * 2;
        const a1 = ((s + 1) / segs) * Math.PI * 2;
        pushTri([cx, cy], [cx + Math.cos(a0) * r, cy + Math.sin(a0) * r], [cx + Math.cos(a1) * r, cy + Math.sin(a1) * r], col);
      }
    }
  }
  return { triangleCount: verts.length / 18, verts };
}

// -------------------- 3. Bake all Phase 1 assets --------------------

const carPng = decodePng(path.join(ROOT, 'car_48.png'));
const frameCount = Math.round(carPng.width / carPng.height);
const carFrames = [];
const carCollisionRects = [];
for (let f = 0; f < frameCount; f++) {
  carFrames.push(bakePixelFrame(carPng.pixels, carPng.width, f * carPng.height, carPng.height));
  carCollisionRects.push(bakePixelCollisionRects(carPng.pixels, carPng.width, f * carPng.height, carPng.height));
}

const enemySample = bakeSvg(path.join(ROOT, 'svg', 'enemy_pursuing_red.svg'));
const enemyPursuingRedCollisionTris = extractCollisionTris(enemySample.verts);

const shapes = {
  meta: {
    generator: 'tools/bake_shapes.mjs',
    coordinateSpace: 'normalized [-0.5, 0.5], +x right, +y down',
    vertexFormat: '[x, y, r, g, b, a] interleaved floats (6 per vertex, 3 vertices per triangle)',
  },
  // Unit quad for instanced buildings, missiles, and backdrops (position only, colored per instance)
  unitQuad: [
    -0.5, -0.5,  0.5, -0.5,  0.5,  0.5,
    -0.5, -0.5,  0.5,  0.5, -0.5,  0.5,
  ],
  carFrames: carFrames.map((f) => f.verts),
  carCollisionRects,
  // Curved SVG path + circle triangulation pipeline (used by Phase 2 dummies and Phase 4 enemies)
  enemyPursuingRed: enemySample.verts,
  enemyPursuingRedCollisionTris,
};

fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(OUT_PATH, JSON.stringify(shapes));

// Also emit a pure-JS module for engine/sim/ so simulation and Node tests import the
// exact same baked collision geometry synchronously without fetch() or DOM access.
const COLLISION_OUT_PATH = path.join(ROOT, 'engine', 'sim', 'collision_shapes.js');
const collisionJs = `// Auto-generated by tools/bake_shapes.mjs — DO NOT EDIT BY HAND.
// Exact normalized [-0.5, 0.5] collision geometry matching engine/assets/shapes.json.
// Single source of truth shared by engine/sim/collide.js and engine/render/webgl2.js.

// Minimal axis-aligned opaque pixel rectangles [x0, y0, x1, y1] per car wheel frame.
export const CAR_COLLISION_RECTS = ${JSON.stringify(carCollisionRects)};

// Exact rendered triangles [ax, ay, bx, by, cx, cy, ...] for svg/enemy_pursuing_red.svg.
export const ENEMY_PURSUING_RED_TRIS = ${JSON.stringify(enemyPursuingRedCollisionTris)};
`;
fs.writeFileSync(COLLISION_OUT_PATH, collisionJs);

const bytes = fs.statSync(OUT_PATH).size;
const colBytes = fs.statSync(COLLISION_OUT_PATH).size;
console.log(`Baked shapes -> ${path.relative(ROOT, OUT_PATH)} (${(bytes / 1024).toFixed(1)} KB)`);
console.log(`Baked collision shapes -> ${path.relative(ROOT, COLLISION_OUT_PATH)} (${(colBytes / 1024).toFixed(1)} KB)`);
console.log(`  car_48.png: ${frameCount} frames, render rects: [${carFrames.map(f => f.rectCount).join(', ')}], collision rects: [${carCollisionRects.map(r => r.length).join(', ')}]`);
console.log(`  enemy_pursuing_red.svg: ${enemySample.triangleCount} triangles`);
