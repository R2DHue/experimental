// Raw WebGL 2 renderer for StarBuggy (zero third-party libraries).
//
// Design goals for native portability (Godot / Rust / Metal / Vulkan):
// - Every coordinate is in game units; one orthographic projection uniform maps
//   world game units to clip space, scaling cleanly to any screen size or DPR.
// - Static maze geometry (road backdrop, rounded fuchsia border, instanced
//   buildings) is uploaded once per screen into GPU buffers (STATIC_DRAW).
// - Repeated shapes (buildings, brake lights, and future roof dots / missiles)
//   go through one instanced-quad helper (drawArraysInstanced).
// - Smooth 120 Hz motion via linear interpolation between prev and curr sim state.
// - Clean webglcontextlost / webglcontextrestored recovery for iOS Safari.

import {
  BUILDING_SIZE,
  FRAME_CORNER_RADIUS,
  FRAME_STROKE,
  getBuildingCenters,
} from '../sim/maze.js';
import { CAR_SIZE, LOOKS } from '../sim/state.js';

const DIR_ANGLE = {
  right: 0,
  down:  Math.PI * 0.5,
  left:  Math.PI,
  up:    -Math.PI * 0.5,
};

// Shader 1: Colored triangle meshes (backdrop, rounded border, baked car frames).
const MESH_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec4 aColor;
uniform vec2 uWorldSize;
uniform vec2 uTranslate;
uniform vec2 uScale;
uniform float uAngle;
out vec4 vColor;
void main() {
  float c = cos(uAngle);
  float s = sin(uAngle);
  vec2 scaled = aPos * uScale;
  vec2 rotated = vec2(scaled.x * c - scaled.y * s, scaled.x * s + scaled.y * c);
  vec2 world = rotated + uTranslate;
  // Convert world (+x right, +y down) to WebGL clip space (-1..1, +y up)
  vec2 clip = vec2(
    (world.x / uWorldSize.x) * 2.0 - 1.0,
    1.0 - (world.y / uWorldSize.y) * 2.0
  );
  gl_Position = vec4(clip, 0.0, 1.0);
  vColor = aColor;
}
`;

const MESH_FS = `#version 300 es
precision highp float;
in vec4 vColor;
out vec4 outColor;
void main() {
  outColor = vColor;
}
`;

// Shader 2: Instanced colored quads (all N x N buildings in 1 draw call, brake lights, etc.).
const INST_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aQuadPos;      // unit quad [-0.5, 0.5]
layout(location = 1) in vec4 aRect;         // (cx, cy, w, h) in world units
layout(location = 2) in vec4 aColor;        // RGBA 0..1
uniform vec2 uWorldSize;
out vec4 vColor;
void main() {
  vec2 world = aQuadPos * aRect.zw + aRect.xy;
  vec2 clip = vec2(
    (world.x / uWorldSize.x) * 2.0 - 1.0,
    1.0 - (world.y / uWorldSize.y) * 2.0
  );
  gl_Position = vec4(clip, 0.0, 1.0);
  vColor = aColor;
}
`;

const INST_FS = `#version 300 es
precision highp float;
in vec4 vColor;
out vec4 outColor;
void main() {
  outColor = vColor;
}
`;

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('Shader compile failed: ' + log);
  }
  return sh;
}

function createProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error('Program link failed: ' + log);
  }
  return prog;
}

// Build triangle vertices [x, y, r, g, b, a] for the playfield road backdrop
// and the rounded-corner fuchsia frame stroke. Uploaded once per maze size.
function buildStaticMazeMesh(maze, lookColors) {
  const verts = [];
  const pushTri = (ax, ay, bx, by, cx, cy, col) => {
    verts.push(
      ax, ay, col[0], col[1], col[2], 1,
      bx, by, col[0], col[1], col[2], 1,
      cx, cy, col[0], col[1], col[2], 1
    );
  };
  const pushQuad = (x0, y0, x1, y1, col) => {
    pushTri(x0, y0, x1, y0, x1, y1, col);
    pushTri(x0, y0, x1, y1, x0, y1, col);
  };

  const L = maze.playfieldX;
  const T = maze.playfieldY;
  const R = L + maze.innerSize;
  const B = T + maze.innerSize;

  // 1. Road background fill inside the playfield
  pushQuad(L, T, R, B, lookColors.road);

  // 2. Rounded fuchsia frame stroke (outer/inner ring along 4 straight sides + 4 arcs)
  const hw = FRAME_STROKE * 0.5;
  const rMid = FRAME_CORNER_RADIUS;
  const rIn = Math.max(0.2, rMid - hw);
  const rOut = rMid + hw;
  const fc = lookColors.frame;

  // Top, bottom, left, right straight segments
  pushQuad(L + rMid, T - hw, R - rMid, T + hw, fc);
  pushQuad(L + rMid, B - hw, R - rMid, B + hw, fc);
  pushQuad(L - hw, T + rMid, L + hw, B - rMid, fc);
  pushQuad(R - hw, T + rMid, R + hw, B - rMid, fc);

  // 4 rounded corner arcs (10 segments each for silky antialiased corners)
  const corners = [
    { cx: R - rMid, cy: T + rMid, a0: -Math.PI * 0.5, a1: 0 },
    { cx: R - rMid, cy: B - rMid, a0: 0,              a1: Math.PI * 0.5 },
    { cx: L + rMid, cy: B - rMid, a0: Math.PI * 0.5,  a1: Math.PI },
    { cx: L + rMid, cy: T + rMid, a0: Math.PI,        a1: Math.PI * 1.5 },
  ];
  const segs = 10;
  for (const c of corners) {
    for (let i = 0; i < segs; i++) {
      const t0 = c.a0 + ((c.a1 - c.a0) * i) / segs;
      const t1 = c.a0 + ((c.a1 - c.a0) * (i + 1)) / segs;
      const ix0 = c.cx + Math.cos(t0) * rIn,  iy0 = c.cy + Math.sin(t0) * rIn;
      const ox0 = c.cx + Math.cos(t0) * rOut, oy0 = c.cy + Math.sin(t0) * rOut;
      const ix1 = c.cx + Math.cos(t1) * rIn,  iy1 = c.cy + Math.sin(t1) * rIn;
      const ox1 = c.cx + Math.cos(t1) * rOut, oy1 = c.cy + Math.sin(t1) * rOut;
      pushTri(ix0, iy0, ox0, oy0, ox1, oy1, fc);
      pushTri(ix0, iy0, ox1, oy1, ix1, iy1, fc);
    }
  }

  return new Float32Array(verts);
}

/**
 * Create the WebGL 2 renderer bound to a canvas element.
 * Returns null if WebGL 2 is unavailable so the caller can show a clear message.
 */
export function createWebGL2Renderer(canvas, shapes) {
  const gl = canvas.getContext('webgl2', {
    antialias: true,
    alpha: false,
    depth: false,
    stencil: false,
    desynchronized: true,
    powerPreference: 'high-performance',
  });
  if (!gl) return null;

  let lost = false;
  let res = null;
  let cachedMazeKey = '';

  function buildResources() {
    const meshProg = createProgram(gl, MESH_VS, MESH_FS);
    const instProg = createProgram(gl, INST_VS, INST_FS);

    const meshLoc = {
      uWorldSize: gl.getUniformLocation(meshProg, 'uWorldSize'),
      uTranslate: gl.getUniformLocation(meshProg, 'uTranslate'),
      uScale: gl.getUniformLocation(meshProg, 'uScale'),
      uAngle: gl.getUniformLocation(meshProg, 'uAngle'),
    };
    const instLoc = {
      uWorldSize: gl.getUniformLocation(instProg, 'uWorldSize'),
    };

    // Helper to create a VAO+VBO for an interleaved [x,y,r,g,b,a] mesh
    const makeMeshVao = (floatData, usage = gl.STATIC_DRAW) => {
      const vao = gl.createVertexArray();
      const vbo = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      if (floatData) gl.bufferData(gl.ARRAY_BUFFER, floatData, usage);
      const stride = 6 * 4;
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 2 * 4);
      gl.bindVertexArray(null);
      return { vao, vbo, count: floatData ? floatData.length / 6 : 0 };
    };

    // Upload baked StarBuggy car frames once
    const carMeshes = shapes.carFrames.map((arr) => makeMeshVao(new Float32Array(arr)));

    // Static maze mesh (populated on first render or when maze size / look changes)
    const mazeMesh = makeMeshVao(null, gl.STATIC_DRAW);

    // Instanced quad helper (shared unit quad VBO + per-instance buffer)
    const unitQuadVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, unitQuadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(shapes.unitQuad), gl.STATIC_DRAW);

    const makeInstanceLayer = (usage) => {
      const vao = gl.createVertexArray();
      const instVbo = gl.createBuffer();
      gl.bindVertexArray(vao);

      gl.bindBuffer(gl.ARRAY_BUFFER, unitQuadVbo);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, instVbo);
      const stride = 8 * 4; // [cx, cy, w, h, r, g, b, a]
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 0);
      gl.vertexAttribDivisor(1, 1);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 4 * 4);
      gl.vertexAttribDivisor(2, 1);

      gl.bindVertexArray(null);
      return { vao, vbo: instVbo, count: 0, usage };
    };

    const buildingLayer = makeInstanceLayer(gl.STATIC_DRAW);
    const dynamicLayer = makeInstanceLayer(gl.DYNAMIC_DRAW);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    res = { meshProg, instProg, meshLoc, instLoc, carMeshes, mazeMesh, buildingLayer, dynamicLayer };
    cachedMazeKey = '';
  }

  function uploadStaticMaze(maze, lookName) {
    const lookColors = LOOKS[lookName] || LOOKS.blue;
    // 1. Upload road backdrop + rounded fuchsia border
    const staticVerts = buildStaticMazeMesh(maze, lookColors);
    gl.bindBuffer(gl.ARRAY_BUFFER, res.mazeMesh.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, staticVerts, gl.STATIC_DRAW);
    res.mazeMesh.count = staticVerts.length / 6;

    // 2. Upload all N x N buildings into the instanced buffer once
    const centers = getBuildingCenters(maze);
    const bData = new Float32Array(centers.length * 8);
    const [br, bg, bb] = lookColors.building;
    for (let i = 0; i < centers.length; i++) {
      const o = i * 8;
      bData[o]     = maze.playfieldX + centers[i].cx;
      bData[o + 1] = maze.playfieldY + centers[i].cy;
      bData[o + 2] = BUILDING_SIZE;
      bData[o + 3] = BUILDING_SIZE;
      bData[o + 4] = br;
      bData[o + 5] = bg;
      bData[o + 6] = bb;
      bData[o + 7] = 1.0;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, res.buildingLayer.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, bData, gl.STATIC_DRAW);
    res.buildingLayer.count = centers.length;

    cachedMazeKey = `${maze.buildingsPerSide}:${lookName}`;
  }

  // Handle iOS/browser WebGL context loss and restoration cleanly.
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    lost = true;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    lost = false;
    buildResources();
  });

  buildResources();

  function resize(cssWidth, cssHeight) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(cssWidth * dpr));
    const h = Math.max(1, Math.round(cssHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    if (!lost) gl.viewport(0, 0, canvas.width, canvas.height);
  }

  function drawInstances(layer, worldW, worldH) {
    if (layer.count <= 0) return;
    gl.useProgram(res.instProg);
    gl.uniform2f(res.instLoc.uWorldSize, worldW, worldH);
    gl.bindVertexArray(layer.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, layer.count);
  }

  function render(state, alpha) {
    if (lost || !res) return;

    const maze = state.maze;
    const key = `${maze.buildingsPerSide}:${state.look}`;
    if (key !== cachedMazeKey) {
      uploadStaticMaze(maze, state.look);
    }

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    // 1. Draw static road backdrop and rounded fuchsia frame (1 draw call)
    gl.useProgram(res.meshProg);
    gl.uniform2f(res.meshLoc.uWorldSize, maze.worldW, maze.worldH);
    gl.uniform2f(res.meshLoc.uTranslate, 0, 0);
    gl.uniform2f(res.meshLoc.uScale, 1, 1);
    gl.uniform1f(res.meshLoc.uAngle, 0);
    gl.bindVertexArray(res.mazeMesh.vao);
    gl.drawArrays(gl.TRIANGLES, 0, res.mazeMesh.count);

    // 2. Draw all N x N buildings in a single instanced draw call
    drawInstances(res.buildingLayer, maze.worldW, maze.worldH);

    // 3. Draw the StarBuggy with 120 Hz position interpolation
    const car = state.car;
    const interpX = car.prevX + (car.x - car.prevX) * alpha;
    const interpY = car.prevY + (car.y - car.prevY) * alpha;
    const carWorldX = maze.playfieldX + interpX;
    const carWorldY = maze.playfieldY + interpY;
    const angle = DIR_ANGLE[car.dir] ?? 0;
    const carMesh = res.carMeshes[car.wheelFrame % res.carMeshes.length];

    gl.useProgram(res.meshProg);
    gl.uniform2f(res.meshLoc.uWorldSize, maze.worldW, maze.worldH);
    gl.uniform2f(res.meshLoc.uTranslate, carWorldX, carWorldY);
    gl.uniform2f(res.meshLoc.uScale, CAR_SIZE, CAR_SIZE);
    gl.uniform1f(res.meshLoc.uAngle, angle);
    gl.bindVertexArray(carMesh.vao);
    gl.drawArrays(gl.TRIANGLES, 0, carMesh.count);

    // 4. Blinking red rear brake lights when emergency brake is engaged
    if (car.braking && (car.brakeTimer % 1.0) < 0.5) {
      const cosA = Math.cos(angle), sinA = Math.sin(angle);
      const back = -CAR_SIZE * 0.46;
      const side = CAR_SIZE * 0.28;
      const quads = [];
      for (const s of [-side, side]) {
        const lx = carWorldX + back * cosA - s * sinA;
        const ly = carWorldY + back * sinA + s * cosA;
        // Soft red glow + bright core
        quads.push(lx, ly, 3.0, 3.0, 1.0, 0.12, 0.08, 0.55);
        quads.push(lx, ly, 1.3, 1.3, 1.0, 0.82, 0.75, 0.95);
      }
      const dArr = new Float32Array(quads);
      gl.bindBuffer(gl.ARRAY_BUFFER, res.dynamicLayer.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, dArr, gl.DYNAMIC_DRAW);
      res.dynamicLayer.count = quads.length / 8;
      drawInstances(res.dynamicLayer, maze.worldW, maze.worldH);
    }

    gl.bindVertexArray(null);
  }

  return { resize, render, isLost: () => lost };
}
