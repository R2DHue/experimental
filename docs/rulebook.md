# StarBuggy Behavior Rulebook (Plain-English Design Spec)

This document specifies how StarBuggy behaves in plain English with concrete numbers. The new JavaScript engine (`engine/`) is written strictly against this rulebook—never by translating or porting 6502 assembly or ROM tables. It is also the blueprint for future native ports (Godot + Rust, Swift, or Kotlin).

---

## 1. Simulation Clock & Determinism (Phase 1 — Complete)

- **Fixed update rate:** `60 Hz` (`dt = 1 / 60` seconds per simulation step).
- **Accumulator loop:** Real frame delta time is clamped to at most `0.10` seconds (6 steps max per frame) to prevent spiral-of-death stalls on backgrounded tabs or slow frames.
- **Render interpolation:** The renderer interpolates moving object positions between the previous simulation state and the current simulation state using `alpha = accumulator / dt`, giving smooth motion on 120 Hz iPad Pro displays while keeping simulation speed identical on every refresh rate.
- **Determinism:** The simulation layer (`engine/sim/`) is pure data transformation: `step(state, input, dt)`. It uses no DOM, no canvas, no audio, no `Date`/`performance`, and no `Math.random()`. All randomness comes from a 32-bit seeded PRNG (`state.rng`) stored inside the plain-data JSON-serializable state object. Given the same initial seed and the same sequence of per-tick input records, the simulation produces the exact same final state on every run and every platform.

---

## 2. Coordinate System & Maze Geometry (Phase 1 — Complete)

All simulation coordinates are in **game units**, independent of screen pixels or device pixel ratio.

- **Grid size (`N`):** The maze has `N × N` square buildings and `(N + 1)` horizontal roads and `(N + 1)` vertical roads.
  - Default `N = 8` (8×8 buildings, 9×9 roads).
  - Supports any integer `N >= 2` (selectable via `?maze=N`, e.g., `?maze=8` or `?maze=9`).
- **Standard dimensions (in game units):**
  - `BLOCK_PITCH = 24.0` — center-to-center distance between adjacent parallel roads.
  - `BUILDING_SIZE = 16.0` — width and height of each square building.
  - `ROAD_WIDTH = 8.0` — clear gap between adjacent buildings (`24 - 16 = 8`).
  - `BORDER_PAD = 5.0` — symmetric distance from each outermost road centerline to the inner edge of the playfield border frame.
  - `HEADER_HEIGHT = 16.0` — scoreboard band reserved above the playfield frame.
  - `OUTER_MARGIN = 4.0` — black margin around the playfield frame.
- **Derived playfield geometry:**
  - Inner playfield square size: `INNER_SIZE = N * BLOCK_PITCH + 2 * BORDER_PAD = 24 * N + 10`.
    - For `N = 8`: `202 × 202` game units.
    - For `N = 9`: `226 × 226` game units.
  - Road centerlines (maze-local, relative to inner playfield top-left `(0, 0)`):
    - Vertical road `i` (`i = 0 .. N`): `x = BORDER_PAD + i * BLOCK_PITCH = 5 + 24 * i`.
    - Horizontal road `j` (`j = 0 .. N`): `y = BORDER_PAD + j * BLOCK_PITCH = 5 + 24 * j`.
  - Building `(col, row)` (`0 <= col < N`, `0 <= row < N`):
    - Center: `(BORDER_PAD + col * 24 + 12, BORDER_PAD + row * 24 + 12)`.
    - Top-left: `(BORDER_PAD + col * 24 + 4, BORDER_PAD + row * 24 + 4)`, size `16 × 16`.
  - Total world bounds (including header & outer margin):
    - `WORLD_W = INNER_SIZE + 2 * OUTER_MARGIN`
    - `WORLD_H = HEADER_HEIGHT + INNER_SIZE + 2 * OUTER_MARGIN`
- **Playfield border frame:**
  - Rounded rectangle tracing the inner playfield boundary, stroke width `1.28` game units, inner corner radius `3.0` game units, fuchsia color `rgb(241, 5, 255)`.
- **Color Looks (`?look=blue|black|night`, default `blue`):**
  - `blue`: road `rgb(0, 0, 255)`, building `rgb(255, 255, 0)`.
  - `black`: road `rgb(0, 0, 0)`, building `rgb(228, 174, 20)`.
  - `night`: road `rgb(0, 0, 0)`, building `rgb(52, 72, 190)`.

---

## 3. StarBuggy Driving Rules (Phase 1 — Complete)

### Measured Baseline (from running v217 in headless Chromium)
- Straight horizontal driving: `75.15` game units/sec (`121.0` units over `1.613 s`).
- Straight vertical driving: `75.59` game units/sec (`121.8` units over `1.618 s`).
- Road pitch: `24.0` game units -> cruise speed is `75.0` game units/sec = `3.125` blocks/sec = `1.25` game units per 60 Hz step.

### Rules
1. **Drawn size:** `9.4 × 9.4` game units, centered on the car's `(x, y)` position.
2. **Spawn position:** Bottom-right area of the maze on the bottommost horizontal road (`y = BORDER_PAD + N * 24`), just left of the bottom-right corner (`x = BORDER_PAD + N * 24 - 8`), facing `left`, ready to drive.
3. **Strictly 4-way movement:** Direction is one of `up`, `down`, `left`, `right`. Diagonal travel is never allowed; the car always travels along a road centerline.
4. **Cruise speed:** `75.0` game units/sec along the active road axis. Once moving, the StarBuggy continues driving automatically in its facing direction (classic arcade momentum) even if the player releases the stick, unless stopped by the brake or a perpendicular border wall.
5. **Buffered intersection turning:**
   - Pressing a perpendicular direction while between intersections stores it as `wantDir` (a buffered turn).
   - When the car's movement step reaches or crosses an intersection—or when the car is already within `TURN_WINDOW = 4.0` game units of an intersection centerline—the car snaps cleanly onto that perpendicular road centerline, switches `dir = wantDir`, carries over any remaining step distance onto the new road, and clears `wantDir`.
   - Pressing a turn that would drive immediately into an outer border wall (e.g., pressing `up` while on road `j = 0`) is ignored rather than stopping the car.
6. **Outer walls & corner auto-turning (no wrap):**
   - The playfield never wraps around. Car coordinates are clamped to `[BORDER_PAD, BORDER_PAD + N * 24]` on both axes.
   - If the car hits an outer **corner** (both X and Y at outer road limits) with no valid turn held, it automatically turns along the single remaining open perpendicular road so the player stays in motion.
   - If the car hits a straight outer border at a T-intersection with no turn held, it stops cleanly at the border road centerline until the player steers along the border road or reverses.
7. **180° Reverse & Tire Skid:**
   - Pushing the exact opposite direction while moving triggers a brief braking skid (`REVERSE_BRAKE_TIME = 0.28 s`), decelerating smoothly to zero while emitting a `skidStart` event (which plays `sounds/starbuggy_reverse.wav`).
   - Once speed reaches zero, the car reverses `dir` 180° and accelerates back up to `75.0` game units/sec over `0.12 s`.
   - If the player releases the opposite input or turns perpendicular before the car finishes reversing, the skid is canceled and a `skidStop` event is emitted.
8. **Emergency Brake:**
   - Triggered by pressing `B` on the keyboard, `B`/left trigger on an Xbox controller, or double-tapping the center ball of the on-screen joystick within `500 ms`.
   - Toggles `car.braking` on. The car halts immediately in place while keeping its facing direction, emits `brakeStop` if it was moving at speed, and blinks red rear brake lights (`1.0 s` cycle, lit for `50%`).
   - Pressing `B` again or pushing any valid direction releases the brake and resumes driving.
9. **Wheel animation:** The 4-frame StarBuggy wheel cycle advances proportionally to distance traveled (`1` frame per `2.0` game units moved), freezing when stopped.


### 8x8 Pacing (v222 of the current game)
- The default maze is 8x8. Its roads are the same 24 game units apart as on 9x9, but it is only 8 blocks (192 units) from the first road to the last, against 9 blocks (216 units) on 9x9, and it is drawn zoomed by 240/216 = 10/9 to fill the screen.
- So at the old speeds everything crossed the maze in 8/9 of the time and moved 10/9 as fast on screen. The current game now runs its clock at MAZE_PACE = N / 9 (8/9 = 0.8889 on 8x8), tunable with ?speed=<factor> (1 = that default).
- The new engine should use the same pacing on 8x8: multiply every speed by N / 9.
  - StarBuggy cruise: 75.0 * 8/9 = 66.67 game units/sec on 8x8 (was 75.0).
  - Missiles: 165.0 * 8/9 = 146.67 game units/sec on 8x8 (was 165.0).
  - Crossing the maze then takes the same time as on 9x9, and on-screen speed is 80/81 of the 9x9 speed (about 1.2% slower).
  - Scale accelerations, turn timing and per-step timers by the same factor so the balance stays the same; the enemy hunt stages still change at 5, 3 and 1 enemies left.

---

## 4. Missiles & Unified Weapons (Phase 2 — Complete)

### Measured Baseline (from running v217 in headless Chromium)
- Missile speed: `gSpeed` converges to `~2.77` game units per 60 Hz frame (`166.2` game units/sec, ~`2.2×` car cruise speed) -> standardized to `165.0` game units/sec (`2.75` game units per 60 Hz step).
- Nose-to-nose spacing in a continuous straight-road stream: measured median `8.0` game units (average `8.14` game units).
- Quick tap volley: `4` total missiles (1 immediate + 3 follow-up shots) when `FIRE` is tapped briefly; holding `FIRE` sustains an unbroken stream with no artificial cap beyond the playfield borders (up to ~`25` simultaneous missiles along one full 8×8 road).
- Drawn dimensions: `6.0` game units long (tail to nose) × `3.0` game units wide, cycling through the 13-color StarBuggy shot palette.

### Rules
1. **All missiles are created equal:** Every player missile lives in one unified `state.missiles[]` array. There is no "primary ROM missile" vs. "extra JS missile" split; every target, building, and border responds identically to every missile in the pool.
2. **Spawn & direction:** Missiles spawn `4.2` game units ahead of the StarBuggy's center (at the nose) and travel in the car's facing direction at launch (`up`, `down`, `left`, `right`). Turning the car never bends or flips missiles already in flight. Firing works while driving, braking, or stopped at a border.
3. **Stream spacing & cadence:**
   - A fresh press of `FIRE` launches immediately and queues a `4`-missile volley.
   - Holding `FIRE` launches the next missile whenever the previous forward missile on the same road line is `>= 8.0` game units ahead of the spawn point (falling back to a `5`-tick = `0.083 s` cadence immediately after turning a corner or when no lead missile is ahead).
4. **Four-Way Pill support:** While `state.fourWayTimer > 0`, each launch slot emits missiles in all four cardinal directions simultaneously into the same `state.missiles[]` pool.
5. **Walls & outer border:** A missile terminates cleanly at the exact contact point when its swept rectangle touches any building face or the inner playfield border `[0, maze.innerSize]`.
6. **Rendering & audio:** All active missiles render in a single WebGL 2 `drawArraysInstanced` call. Firing emits `fireStart` / `fireStop` / `missileFire` events that play `sounds/pewpew.wav` through the Web Audio layer (with trailing silence trimmed so held fire loops seamlessly).

---

## 5. Collision Detection — The Touch Rule (Phase 2 — Complete)

### The Touch Rule
- **Rule:** Two adversarial objects collide if and only if their **actual drawn shapes** touch at their **actual drawn positions**, including corner-to-corner diagonal contact (e.g., two squares meeting only at a single vertex). Any gap at all—even a tiny sub-unit gap—is a miss.
- **Fair on both sides:** Applies identically to player-vs-enemy, player-vs-alien, missile-vs-enemy, missile-vs-alien, and missile-vs-building/border. There are no 8×8 character-cell approximations, no empty paired cells, and no oversized bounding boxes around pointy shapes.

### Exact Implementation (`engine/sim/collide.js`)
1. **Single source of truth for geometry:** `tools/bake_shapes.mjs` emits both the GPU meshes (`engine/assets/shapes.json`) and the exact normalized `[-0.5, 0.5]` collision shapes (`engine/sim/collision_shapes.js`):
   - Pixel-art shapes (StarBuggy `car_48.png`) are merged across all opaque pixels into exact minimal axis-aligned rectangles (`25` rects per wheel frame).
   - Curved SVG shapes (`svg/enemy_pursuing_red.svg`) use their exact rendered triangles (`103` triangles).
   - Instanced missiles use their exact drawn rectangle (`6.0 × 3.0` oriented along travel direction).
2. **Closed-interval tests:**
   - AABB vs. AABB uses `<=` / `>=` (strict `<` rejection), so shared edges and single-vertex corners return `true`.
   - AABB vs. Triangle and Triangle vs. Triangle use exact closed-interval 2D Separating Axis Theorem (SAT).
   - Cardinal orientations (`0°`, `±90°`, `180°`) snap `sin`/`cos` to exact integers `{-1, 0, 1}` so rotated pixel rects have zero floating-point drift. Arbitrary angles and `flipX`/`flipY` are also supported.
3. **Swept missile collision (zero tunneling):**
   - Each missile sweeps continuously from `(prevX, prevY)` to `(nextX, nextY)` using exact Minkowski-sum slab tests (vs. rects) and exact 5-axis continuous SAT (vs. triangles), returning the earliest time of impact `t ∈ [0, 1]`.
   - Fast missiles can never skip through thin targets, and every hit snaps the missile to its exact first-contact position `P(t)`.
4. **Guaranteed drawn-vs-sim agreement at contact:**
   - During normal flight, render interpolation `lerp(prev, curr, alpha)` keeps visual lag strictly under 1 sim tick (`< 16.67 ms`), never the multi-hop glide lag of the old engine.
   - On the tick of contact, the simulation snaps the colliding objects' positions to exact contact and sets `prevX = x, prevY = y` on stopped/hit objects (and records exact contact snapshots for missiles), so `lerp(prev, curr, alpha) === simPos` for all `alpha ∈ [0, 1)`. Drawn shapes and collision shapes agree bit-for-bit at contact.
5. **Debug verification switches:**
   - `?hitboxes=1` draws every object's exact collision geometry (car rects in cyan, enemy/dummy triangles in lime, missile rects in yellow, missile sweep segments in orange) and highlights touching pairs in magenta/white with a contact crosshair.
   - `?dummies=1` spawns Phase 2 stationary target dummies (test scaffolding using the baked `enemy_pursuing_red.svg` art; replaced by full enemies in Phase 4) that flash and vanish on missile contact and stop the car on car contact.

---

## 6. Enemies & Hatched Aliens (Phase 4 — Stub)

- **Regular enemies (10 per wave):** Spawn on valid N×N roads, patrol intersections, enter pursuit stages on line-of-sight, watch for missiles on their own road (no X-ray vision), avoid humans, and include red pursuing and blind-beacon variants.
- **Hatched aliens (old name: "Spectar"):** Hatch from the nest, pursue and evade the StarBuggy with missile awareness, stutter when hammered by a missile barrage, track hits-to-kill with the SVG health meter, ramp into beast mode, explode in blood particles with the histrionic death-throes sound, and spawn extra aliens if the player lingers.

---

### Enemy Ramp (current game, v223 recalibration)

This section describes the enemies in the current ROM-plus-overlay game, which the native engine (Phase 4) will reproduce.

**The original 1980 ramp, in plain words** (read from the ROM; enemies left = ACTIVE, `$B1`, 10 at the start of a screen):
- **Speed (`$2CF4`):** with 4 or more enemies left, every enemy moves at one pace: a delay of 4, one 2-pixel move every 5 ticks. There is no speed change at 5 left. With 3 or fewer left, the delay becomes (enemies left) + TARGDLY (`$28`). TARGDLY starts at 3 in the first game and drops by 1 at the start of each later screen, down to 0. So on the first screen the last three are *not* faster than the pack (3 left: delay 6; 2 left: 5; 1 left: 4). On later screens, with TARGDLY at 0, they are: 3 left: delay 3; 2 left: 2; 1 left: 1.
- **Aggression (`$29D7`):** with 4 or more left, an enemy chases only when the StarBuggy is within about 7 tiles. With 3 or fewer left, every enemy hunts all the time, wherever the StarBuggy is.
- **Aim (`$280B`):** with 3 or more left, an enemy that is not hunting picks a direction toward the StarBuggy only every so often (a counter reloaded with the number left). With fewer than 3 left, it heads toward the StarBuggy at every decision.
- **Looks:** the enemies' flashing lights turn red at 3 or fewer left.
- The ROM has no check for 5 enemies left. Its steps come at 3 or fewer left, and again below 3.
- Measured on the 8x8 maze with the ROM rules (a still StarBuggy, 6 trials): enemies moved 47, 53, 43 and 63 game px/s at 10, 5, 3 and 1 left, and the share of turns toward the StarBuggy rose from 0.60 to 0.72, 0.84 and 0.80. The median time to catch the still StarBuggy was 4.2, 4.5, 8.9 and 8.8 s.

**The add-on layers:**
- **v149–v212, the patrol rules:** enemies wander on patrol (white) and chase (red) only after they have seen the StarBuggy ahead of them in their lane. A red one can be shaken off by turning (5 turns ahead, or 4 wrong turns by v212). With 3 or fewer left, a red one stays red, and after 20 s even those that never saw you turn red. A red one drives at one move every 6 ticks, a little slower than the 1980 pack, and aims with chances 0.5 (near) and 0.25 (far). This layer has almost no ramp of its own.
- **v213, the hunt in stages:** at 10, 5, 3 and 1 left, a red enemy's ticks per move go 6, 5, 4, 3; its near aim 0.65, 0.80, 0.95, 1.00; its far aim 0.40, 0.60, 0.85, 1.00; and it "hears" the StarBuggy within 3, 6, 9, 30 tiles, even around corners. Shaking one off needs 6 turns ahead or 6 wrong turns, and the last ones that never saw you wake after 8 s instead of 20 s.
- **v214, missile awareness:** every enemy and alien watches for missiles on its own road. A red one's chance to dodge is 0.50, 0.60, 0.75, 0.90 by stage; a white one's 0.40; an alien's 0.60. Enemies also waited for missiles crossing in front of them, and the last enemy dodged when the StarBuggy was merely aiming at it before firing.

**v223 dials** (the owner: the red enemies "act like angry hornets now ... dial back the speed and aggressiveness a little"). Each dial keeps a share of what v213–v214 added:
- `?enemyspeed=<factor>`: share of the added speed boost kept (default 0.5). 0 = one move every 6 ticks at every stage; 1 = the full v214 stages. The boost is scaled in speed, and fractional ticks are spread over moves.
- `?aggro=<0..1>`: share of the added aggression kept (default 0.4): near/far aim, hearing, shaking off (5/4 before v213, 6/6 since), and the wake time (20 s before, 8 s since).
- `?dodge=<0..1>`: share of the missile awareness kept (default 0.5). 0 = nobody notices missiles.
- `?classic=1`: all v213–v214 additions off, giving the pre-v213 (v212) enemies with the patrol rules.
- Below full dodge strength, dodging is reactive: an enemy reacts only to a missile coming at it along its own road, only after that missile has been in sight for 0.35 s, and only with its (scaled) chance. It no longer waits for missiles crossing in front, and never dodges just because the StarBuggy is aiming at it.
- Defaults give red ticks per move of 6.00, 5.45, 4.80 and 4.00 at 10, 5, 3 and 1 left (v214: 6, 5, 4, 3), and dodge chances of 0.25, 0.30, 0.38 and 0.45.
- These dials are separate from the v222 pace: `MAZE_PACE` and `?speed` are unchanged.

## 7. Special Features, Flow & Audio (Phases 3–5 — Stub)

- **Mines (Phase 3):** Up to 3 active mines laid behind the car, trapping enemies and hatched aliens.
- **Hyperspace (Phase 3):** Safe teleport with GPU warp shader effect.
- **Building Claims (Phase 3):** Driving all 4 sides around a building in one continuous lap leaves evaporating pink tire tracks and reveals the dot-mosaic roof art.
- **Humans, Baby Rescue, Bobble, Pills (Phases 3–4):** Full native simulation and vector/instanced rendering.
- **Screen Flow & Audio (Phase 5):** Title/attract mode, coin drop, GET READY, wave CLEAR celebration, bonus screen, GAME OVER, and direct event-driven Web Audio playback for all effects.
