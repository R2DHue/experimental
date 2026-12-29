// Unified input manager for StarBuggy.
// Maps Keyboard, Gamepad API (Xbox controller), and the page's existing
// on-screen touch controls (#dpad, #fire, #hyper, #mine) into one clean
// abstract InputState consumed by engine/sim/step.js.

const KEY_DIR = {
  ArrowUp: 'up', KeyW: 'up',
  ArrowDown: 'down', KeyS: 'down',
  ArrowLeft: 'left', KeyA: 'left',
  ArrowRight: 'right', KeyD: 'right',
};

const BRAKE_DOUBLE_TAP_MS = 500;
const STICK_DEADZONE = 0.35;

export function createInputManager(onFirstGesture) {
  let gestured = false;
  const noteGesture = () => {
    if (!gestured) {
      gestured = true;
      if (onFirstGesture) onFirstGesture();
    }
  };

  // Directional stack so the most recently pressed key wins (strictly 4-way).
  const keyStack = [];
  const keysHeld = { fire: false, hyper: false, mine: false };
  const touchHeld = { dir: null, fire: false, hyper: false, mine: false };

  // Rising-edge latches cleared once consumed by poll()
  let pendingBrake = false;
  let pendingPause = false;

  // Gamepad previous button state for rising-edge detection
  let prevGpBrake = false;
  let prevGpPause = false;

  // ---- 1. Keyboard ----
  const onKeyDown = (e) => {
    noteGesture();
    if (e.code === 'KeyP' && !e.repeat) { pendingPause = true; return; }
    if (e.code === 'KeyB' && !e.repeat) { e.preventDefault(); pendingBrake = true; return; }
    if (e.code === 'Space' || e.code === 'KeyJ') { e.preventDefault(); keysHeld.fire = true; return; }
    if (e.code === 'KeyH' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') { e.preventDefault(); keysHeld.hyper = true; return; }
    if (e.code === 'KeyM') { e.preventDefault(); keysHeld.mine = true; return; }
    const d = KEY_DIR[e.code];
    if (d) {
      e.preventDefault();
      if (!keyStack.includes(d)) keyStack.push(d);
    }
  };

  const onKeyUp = (e) => {
    if (e.code === 'Space' || e.code === 'KeyJ') { keysHeld.fire = false; return; }
    if (e.code === 'KeyH' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') { keysHeld.hyper = false; return; }
    if (e.code === 'KeyM') { keysHeld.mine = false; return; }
    const d = KEY_DIR[e.code];
    if (d) {
      const idx = keyStack.indexOf(d);
      if (idx !== -1) keyStack.splice(idx, 1);
    }
  };

  const onBlur = () => {
    keyStack.length = 0;
    keysHeld.fire = keysHeld.hyper = keysHeld.mine = false;
    touchHeld.dir = null;
    touchHeld.fire = touchHeld.hyper = touchHeld.mine = false;
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  // ---- 2. Existing On-Screen Touch Controls ----
  const dpadEl = document.getElementById('dpad');
  const stickEl = document.getElementById('stick');
  const knobEl = document.getElementById('knob');
  const arrows = {
    up: document.getElementById('dup'),
    down: document.getElementById('ddown'),
    left: document.getElementById('dleft'),
    right: document.getElementById('dright'),
  };

  let stickPointerId = null;
  let lastBallTapMs = -1e9;

  const updateStickVisual = (dir, dx, dy) => {
    if (knobEl) {
      knobEl.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
    }
    for (const k of ['up', 'down', 'left', 'right']) {
      if (arrows[k]) arrows[k].classList.toggle('on', dir === k);
    }
  };

  const readStickPointer = (e) => {
    if (!stickEl) return;
    const r = stickEl.getBoundingClientRect();
    const cx = r.left + r.width * 0.5;
    const cy = r.top + r.height * 0.5;
    const dx = e.clientX - cx;
    const dy = e.clientY - cy;
    const dist = Math.hypot(dx, dy);
    const maxR = r.width * 0.32;
    const dead = r.width * 0.09;
    let dir = null;
    if (dist > dead) {
      dir = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
    }
    touchHeld.dir = dir;
    const clamp = dist > maxR ? maxR / dist : 1;
    updateStickVisual(dir, dx * clamp, dy * clamp);
  };

  if (dpadEl) {
    dpadEl.addEventListener('pointerdown', (e) => {
      noteGesture();
      e.preventDefault();
      stickPointerId = e.pointerId;
      dpadEl.setPointerCapture?.(e.pointerId);

      // Double-tap on the center joystick ball toggles the emergency brake.
      if (stickEl) {
        const r = stickEl.getBoundingClientRect();
        const dist = Math.hypot(e.clientX - (r.left + r.width * 0.5), e.clientY - (r.top + r.height * 0.5));
        if (dist <= r.width * 0.18) {
          const now = performance.now();
          if (now - lastBallTapMs <= BRAKE_DOUBLE_TAP_MS) {
            pendingBrake = true;
            lastBallTapMs = -1e9;
            return;
          }
          lastBallTapMs = now;
        }
      }
      readStickPointer(e);
    });

    dpadEl.addEventListener('pointermove', (e) => {
      if (e.pointerId !== stickPointerId) return;
      e.preventDefault();
      readStickPointer(e);
    });

    const endStick = (e) => {
      if (e.pointerId !== stickPointerId) return;
      stickPointerId = null;
      touchHeld.dir = null;
      updateStickVisual(null, 0, 0);
    };
    dpadEl.addEventListener('pointerup', endStick);
    dpadEl.addEventListener('pointercancel', endStick);
  }

  const wireButton = (id, key) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('pointerdown', (e) => {
      noteGesture();
      e.preventDefault();
      touchHeld[key] = true;
      el.classList.add('on');
    });
    const up = () => {
      touchHeld[key] = false;
      el.classList.remove('on');
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointerleave', up);
  };
  wireButton('fire', 'fire');
  wireButton('hyper', 'hyper');
  wireButton('mine', 'mine');

  // ---- 3. Gamepad API (Xbox / standard controller) ----
  function pollGamepad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    let dir = null, fire = false, hyper = false, mine = false;
    let gpBrake = false, gpPause = false;

    for (const gp of pads) {
      if (!gp || !gp.connected) continue;
      const b = gp.buttons;
      // Standard Gamepad mapping: D-pad 12=Up, 13=Down, 14=Left, 15=Right
      if (b[12]?.pressed) dir = 'up';
      else if (b[13]?.pressed) dir = 'down';
      else if (b[14]?.pressed) dir = 'left';
      else if (b[15]?.pressed) dir = 'right';
      else if (gp.axes && gp.axes.length >= 2) {
        const ax = gp.axes[0], ay = gp.axes[1];
        if (Math.hypot(ax, ay) > STICK_DEADZONE) {
          dir = Math.abs(ax) >= Math.abs(ay) ? (ax > 0 ? 'right' : 'left') : (ay > 0 ? 'down' : 'up');
        }
      }
      if (b[0]?.pressed || b[7]?.pressed) fire = true;   // A or RT
      if (b[2]?.pressed) hyper = true;                   // X
      if (b[3]?.pressed) mine = true;                    // Y
      if (b[1]?.pressed || b[6]?.pressed) gpBrake = true; // B or LT
      if (b[9]?.pressed) gpPause = true;                 // Start
      break;
    }

    if (gpBrake && !prevGpBrake) pendingBrake = true;
    if (gpPause && !prevGpPause) pendingPause = true;
    prevGpBrake = gpBrake;
    prevGpPause = gpPause;

    return { dir, fire, hyper, mine };
  }

  /**
   * Sample one abstract InputState for the current simulation tick.
   */
  function poll() {
    const gp = pollGamepad();
    const activeDir = touchHeld.dir || (keyStack.length ? keyStack[keyStack.length - 1] : null) || gp.dir;

    const brakePressed = pendingBrake;
    const pausePressed = pendingPause;
    pendingBrake = false;
    pendingPause = false;

    return {
      up: activeDir === 'up',
      down: activeDir === 'down',
      left: activeDir === 'left',
      right: activeDir === 'right',
      fire: keysHeld.fire || touchHeld.fire || gp.fire,
      hyper: keysHeld.hyper || touchHeld.hyper || gp.hyper,
      mine: keysHeld.mine || touchHeld.mine || gp.mine,
      brakePressed,
      pausePressed,
    };
  }

  function destroy() {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
  }

  return { poll, destroy };
}
