// Deterministic 32-bit seeded PRNG (Mulberry32).
// Stored as a single uint32 inside GameState (state.rng) so the simulation
// is 100% reproducible across replays and maps cleanly to Rust/Godot later.

/**
 * Advance state.rng and return a float in [0, 1).
 * @param {{ rng: number }} state
 * @returns {number}
 */
export function nextRandom(state) {
  let t = (state.rng = (state.rng + 0x6d2b79f5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
