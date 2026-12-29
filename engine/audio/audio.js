// Event-driven Web Audio layer for StarBuggy.
// Decodes audio files into AudioBuffers once at boot so sounds trigger
// with minimal latency the exact tick the simulation emits an event.

const SOUND_FILES = {
  skid: 'sounds/starbuggy_reverse.wav',
};

export function createAudioEngine() {
  let ctx = null;
  let muted = false;
  const buffers = new Map();
  let skidSource = null;
  let skidGain = null;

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
        // Short tire chirp on emergency brake
        playSkid(0.6, 0.35);
      }
    }
  }

  function setMuted(m) {
    muted = !!m;
    if (muted) stopSkid(0.02);
  }

  return {
    unlock: ensureContext,
    handleEvents,
    setMuted,
    isMuted: () => muted,
  };
}
