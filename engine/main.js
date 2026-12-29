// Bootloader and fixed-timestep main loop for the native StarBuggy engine (?engine=new).
// Supports:
//   ?engine=new            launch this native engine instead of the 6502 emulator
//   ?maze=N                N x N buildings (default 8; supports 2..24, e.g. ?maze=9)
//   ?look=blue|black|night color palette (default blue)
//   ?seed=N                deterministic PRNG seed
//   ?dummies=1             Phase 2 debug scaffolding: stationary target dummies
//   ?hitboxes=1            draw exact collision geometry, missile sweeps & contact highlights

import { createState, FIXED_DT } from './sim/state.js';
import { step } from './sim/step.js';
import { createWebGL2Renderer } from './render/webgl2.js';
import { createInputManager } from './input/input.js';
import { createAudioEngine } from './audio/audio.js';

const MAX_FRAME_DT = 0.1; // cap catch-up to 6 sim steps (100 ms)

function readParams() {
  const sp = new URLSearchParams(location.search);
  const mazeRaw = parseInt(sp.get('maze') || '8', 10);
  const mazeSize = Number.isFinite(mazeRaw) ? Math.max(2, Math.min(24, mazeRaw)) : 8;
  const look = sp.get('look') || 'blue';
  const seedRaw = sp.get('seed');
  const seed = seedRaw !== null ? (parseInt(seedRaw, 10) >>> 0) : 0x57a8b099;
  const dummies = sp.get('dummies') === '1';
  const hitboxes = sp.get('hitboxes') === '1';
  return { mazeSize, look, seed, dummies, hitboxes };
}

function setupStageCanvas(worldW, worldH) {
  // Hide legacy 6502 canvases and coin/start buttons (native engine starts directly on the maze)
  for (const id of ['c', 'cw', 'fx', 'coin', 'start', 'start2']) {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  }
  const msg = document.getElementById('msg');
  if (msg) msg.style.display = 'none';

  const glCanvas = document.createElement('canvas');
  glCanvas.id = 'gl';
  glCanvas.style.position = 'absolute';
  glCanvas.style.left = '50%';
  glCanvas.style.top = '50%';
  glCanvas.style.transform = 'translate(-50%, -50%)';
  glCanvas.style.display = 'block';
  glCanvas.style.touchAction = 'none';
  document.body.insertBefore(glCanvas, document.body.firstChild);

  const aspect = worldW / worldH;

  function layoutCanvas() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const portrait = vh > vw;
    let availW, availH;
    if (portrait) {
      // Leave room below the board for touch controls on phones
      availW = vw;
      availH = vh * 0.64;
      glCanvas.style.top = '44px';
      glCanvas.style.transform = 'translate(-50%, 0)';
    } else {
      // Landscape (iPad / desktop): leave side columns for FIRE/HYPER/MINE and D-pad
      const sidePad = Math.min(vw * 0.22, 240);
      availW = Math.max(160, vw - 2 * sidePad);
      availH = vh;
      glCanvas.style.top = '50%';
      glCanvas.style.transform = 'translate(-50%, -50%)';
    }

    let cssW = availH * aspect;
    let cssH = availH;
    if (cssW > availW) {
      cssW = availW;
      cssH = availW / aspect;
    }
    cssW = Math.max(64, Math.floor(cssW));
    cssH = Math.max(64, Math.floor(cssH));
    glCanvas.style.width = cssW + 'px';
    glCanvas.style.height = cssH + 'px';
    return { cssW, cssH };
  }

  return { glCanvas, layoutCanvas };
}

function showFallbackError(text) {
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#000;color:#fff;font:600 18px/1.5 -apple-system,sans-serif;text-align:center;padding:24px;z-index:9999;';
  box.textContent = text;
  document.body.appendChild(box);
}

async function boot() {
  const params = readParams();
  const state = createState(params);

  let shapes;
  try {
    const resp = await fetch('./engine/assets/shapes.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    shapes = await resp.json();
  } catch (err) {
    showFallbackError('StarBuggy native engine could not load baked shapes: ' + err.message);
    return;
  }

  const { glCanvas, layoutCanvas } = setupStageCanvas(state.maze.worldW, state.maze.worldH);
  const renderer = createWebGL2Renderer(glCanvas, shapes);
  if (!renderer) {
    showFallbackError('WebGL 2 is required for the native StarBuggy engine, but this browser does not support it.');
    return;
  }

  const syncSize = () => {
    const { cssW, cssH } = layoutCanvas();
    renderer.resize(cssW, cssH);
  };
  syncSize();
  window.addEventListener('resize', syncSize);
  window.addEventListener('orientationchange', syncSize);

  const audio = createAudioEngine();
  const sndBtn = document.getElementById('snd');
  if (sndBtn) {
    sndBtn.addEventListener('click', () => {
      audio.unlock();
      audio.setMuted(!audio.isMuted());
      sndBtn.textContent = audio.isMuted() ? '🔇' : '🔊';
    });
  }

  const input = createInputManager(() => audio.unlock());

  // Expose inspection handle for automated tests and debugging.
  window.__starbuggyEngine = {
    getState: () => state,
    setHitboxes: (on) => { state.hitboxes = !!on; },
    stepOnce: (inp) => {
      step(state, inp || input.poll(), FIXED_DT);
      audio.handleEvents(state.events);
      renderer.render(state, 1);
      return state;
    },
    renderNow: (alpha = 1) => renderer.render(state, alpha),
    version: 'phase-2',
  };

  let lastTime = performance.now();
  let accumulator = 0;

  function frame(now) {
    const frameStart = performance.now();
    const rawDt = Math.max(0, (now - lastTime) / 1000);
    lastTime = now;
    accumulator += Math.min(rawDt, MAX_FRAME_DT);

    while (accumulator >= FIXED_DT) {
      const inp = input.poll();
      step(state, inp, FIXED_DT);
      audio.handleEvents(state.events);
      accumulator -= FIXED_DT;
    }

    const alpha = accumulator / FIXED_DT;
    renderer.render(state, alpha);
    window.__starbuggyEngine.lastWorkMs = performance.now() - frameStart;
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

boot();
