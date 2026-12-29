// Event-driven Web Audio layer for StarBuggy.
// Decodes audio files into AudioBuffers once at boot so sounds trigger
// with minimal latency the exact tick the simulation emits an event.

const SOUND_FILES = {
  skid: 'sounds/starbuggy_reverse.wav',
  pewpew: 'sounds/pewpew.wav',
  enemyHit: 'sounds/enemy_hit.wav',
};

const FIRE_GAIN = 0.625;
const ENEMY_HIT_GAIN = 0.85;

// Find the last audible sample time (in seconds) so looping pewpew.wav skips
// its trailing 0.5 s of silence while FIRE is held.
function findAudibleEnd(buf, threshold = 0.003) {
  const ch0 = buf.getChannelData(0);
  const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : ch0;
  let j = ch0.length - 1;
  while (j > 0 && Math.abs(ch0[j]) < threshold && Math.abs(ch1[j]) < threshold) {
    j--;
  }
  return Math.max(0.05, (j + 1) / buf.sampleRate);
}

export function createAudioEngine() {
  let ctx = null;
  let muted = false;
  const buffers = new Map();
  const audibleEnds = new Map();

  let skidSource = null;
  let skidGain = null;
  let fireSource = null;
  let fireGain = null;

  function ensureContext() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      preloadAll();
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  async function preloadAll() {
    if (!ctx) return;
    for (const [name, url] of Object.entries(SOUND_FILES)) {
      if (buffers.has(name)) continue;
      try {
        const resp = await fetch(url);
        if (!resp.ok) continue;
        const arr = await resp.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arr);
        buffers.set(name, decoded);
        audibleEnds.set(name, findAudibleEnd(decoded));
      } catch {
        // Offline or headless without audio decoder: stay silent cleanly.
      }
    }
  }

  function stopSkid(fadeSec = 0.06) {
    if (!skidSource || !ctx) return;
    try {
      const now = ctx.currentTime;
      if (skidGain) {
        skidGain.gain.cancelScheduledValues(now);
        skidGain.gain.setValueAtTime(skidGain.gain.value, now);
        skidGain.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
      }
      skidSource.stop(now + fadeSec + 0.02);
    } catch {}
    skidSource = null;
    skidGain = null;
  }

  function playSkid(gainLevel = 0.7, maxDuration = 4.0) {
    if (muted || !ctx || ctx.state !== 'running') return;
    const buf = buffers.get('skid');
    if (!buf) return;
    stopSkid(0.04);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gainLevel, ctx.currentTime);
    src.connect(g);
    g.connect(ctx.destination);
    src.onended = () => {
      if (skidSource === src) { skidSource = null; skidGain = null; }
    };
    src.start(0, 0, Math.min(buf.duration, maxDuration));
    skidSource = src;
    skidGain = g;
  }

  function startFireLoop() {
    if (muted || !ctx || ctx.state !== 'running') return;
    const buf = buffers.get('pewpew');
    if (!buf) return;
    stopFireLoop(true);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.loopStart = 0;
    src.loopEnd = audibleEnds.get('pewpew') || buf.duration;
    const g = ctx.createGain();
    g.gain.setValueAtTime(FIRE_GAIN, ctx.currentTime);
    src.connect(g);
    g.connect(ctx.destination);
    src.onended = () => {
      if (fireSource === src) { fireSource = null; fireGain = null; }
    };
    src.start(0);
    fireSource = src;
    fireGain = g;
  }

  function stopFireLoop(immediate = false) {
    if (!fireSource || !ctx) return;
    try {
      if (immediate) {
        const now = ctx.currentTime;
        if (fireGain) {
          fireGain.gain.cancelScheduledValues(now);
          fireGain.gain.setValueAtTime(fireGain.gain.value, now);
          fireGain.gain.linearRampToValueAtTime(0.0001, now + 0.03);
        }
        fireSource.stop(now + 0.04);
      } else {
        // Let the current shot tail finish cleanly without looping again.
        fireSource.loop = false;
      }
    } catch {}
    if (immediate) {
      fireSource = null;
      fireGain = null;
    }
  }

  function playOneShot(name, gainLevel) {
    if (muted || !ctx || ctx.state !== 'running') return;
    const buf = buffers.get(name);
    if (!buf) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gainLevel, ctx.currentTime);
    src.connect(g);
    g.connect(ctx.destination);
    src.start(0);
  }

  /**
   * Consume events emitted by engine/sim/step.js during the last tick.
   */
  function handleEvents(events) {
    if (!events || !events.length) return;
    for (const ev of events) {
      if (ev.type === 'skidStart') {
        playSkid(0.75, 4.0);
      } else if (ev.type === 'skidStop') {
        stopSkid(0.06);
      } else if (ev.type === 'brakeStop') {
        playSkid(0.6, 0.35);
      } else if (ev.type === 'fireStart') {
        startFireLoop();
      } else if (ev.type === 'fireStop') {
        stopFireLoop(false);
      } else if (ev.type === 'dummyHit') {
        playOneShot('enemyHit', ENEMY_HIT_GAIN);
      }
    }
  }

  function setMuted(m) {
    muted = !!m;
    if (muted) {
      stopSkid(0.02);
      stopFireLoop(true);
    }
  }

  return {
    unlock: ensureContext,
    handleEvents,
    setMuted,
    isMuted: () => muted,
  };
}
