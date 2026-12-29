# StarBuggy Master Feature & Behavior Checklist

This is the master inventory of every gameplay, visual, audio, input, and UI system in StarBuggy as of v217 (branch `maze-8x8`), tracking who owns each item today and when it lands in the 100% original native JavaScript engine (`?engine=new`).

## Summary Counts

| Category | Count |
|---|---:|
| **Total tracked features** | **56** |
| Owned by **native JS** today (may still read ROM state) | **32** |
| Owned by **ROM + hook** today | **17** |
| Owned by **ROM** only today | **7** |
| **Done in new engine (Phases 1–2)** | **17** |
| Remaining for Phases 3–6 | **39** |

---

## 1. Maze, Coordinates & Visual Shell

| Feature / Behavior | Owner Today | New Engine Status | Target Stage |
|---|---|---|---|
| N×N switchable maze geometry (`?maze=N`, default 8, supports 9×9 and any N) | ROM + hook | **done** | Phase 1 |
| Full-resolution playfield projection (eliminates 8×8 zoom stretch) | native JS (zoom workaround) | **done** | Phase 1 |
| Rounded fuchsia outer playfield border frame | native JS | **done** | Phase 1 |
| Color themes / Looks (`?look=blue`, `black`, `night`) | native JS | **done** | Phase 1 |
| Deterministic 60 Hz fixed-timestep simulation clock + render interpolation | ROM (~105 Hz) + JS glide | **done** | Phase 1 |
| Picture buildings (`buildings.png` art swapped onto building tiles) | native JS | not started | Phase 2 |
| Scoreboard LED display (1P/2P score, HI-SCORE, CREDITS, extra-car icons & `+x`) | native JS (hooks retire ROM) | not started | Phase 5 |
| Custom SKID pixel typeface & text screens | native JS | not started | Phase 5 |

## 2. StarBuggy (Player Car) Movement & Controls

| Feature / Behavior | Owner Today | New Engine Status | Target Stage |
|---|---|---|---|
| Straight-road driving & cruise speed (~75 game units/sec) | ROM + hook | **done** | Phase 1 |
| Strictly 4-way steering & buffered intersection turning | ROM + hook | **done** | Phase 1 |
| Outer border clamping (no wrap) & corner auto-turning | ROM + hook | **done** | Phase 1 |
| 180° reverse braking & tire-skid sound trigger | ROM + hook | **done** | Phase 1 |
| Emergency brake (`B` key / double-tap joystick ball) & blinking red brake lights | native JS (hooks ROM speed) | **done** | Phase 1 |
| Burned-rubber tire marks left on road during emergency brake | native JS | not started | Phase 2 |
| Baked vector/pixel-art StarBuggy with 4-frame wheel animation | native JS (`car_*.png`) | **done** | Phase 1 |
| StarBuggy player death explosion (shatter dots + frame gap cutting + white flash) | native JS | not started | Phase 2 |

## 3. Weapons, Missiles, Mines & Hyperspace

| Feature / Behavior | Owner Today | New Engine Status | Target Stage |
|---|---|---|---|
| Primary player missile (movement, speed, wall stop) | ROM + hook | **done** | Phase 2 |
| Extra missiles (continuous evenly-spaced stream while FIRE held) | native JS (writes ROM) | **done** | Phase 2 |
| Unified "all missiles are created equal" list (every missile hits every target) | not unified today | **done** | Phase 2 |
| Four-Way Pill missile streams (simultaneous 4-direction fire + blink indicator) | native JS | started (4-way fire wired; pill pickup in Phase 3) | Phase 3 |
| Mines (lay up to 3 mines, X-sheet animation, mine pips UI, enemy/alien trap) | native JS | not started | Phase 3 |
| Hyperspace jump (smooth warp canvas effect, safe teleport, cooldown/button) | native JS (freezes ROM) | not started | Phase 3 |

## 4. Collision Detection

| Feature / Behavior | Owner Today | New Engine Status | Target Stage |
|---|---|---|---|
| Touch-Rule shape-vs-shape collision (drawn shapes touching, incl. corner-to-corner; any gap = miss) | not in old engine | **done** | Phase 2 |
| Swept segment missile collision (no tunneling through targets) | not in old engine | **done** | Phase 2 |
| Car vs. regular enemy collision | ROM + hook (`carTouchesEnemy`) | engine ready (dummy-tested; enemies in Phase 4) | Phase 4 |
| Car vs. hatched alien (Spectar) collision | ROM (8×8 cell test) | engine ready (aliens in Phase 4) | Phase 4 |
| Car vs. extra alien collision | native JS | engine ready (aliens in Phase 4) | Phase 4 |
| Missile vs. enemy & hatched alien collision | ROM + hook (8×8 cell test) | engine ready (dummy-tested; enemies/aliens in Phase 4) | Phase 4 |
| Hit-area debug overlay switch (`?hitboxes=1`) | not in old engine | **done** | Phase 2 |

## 5. Regular Enemies & AI

| Feature / Behavior | Owner Today | New Engine Status | Target Stage |
|---|---|---|---|
| 10-enemy wave spawning on valid N×N roads | ROM + hook | not started | Phase 4 |
| Enemy patrol movement, speed scaling by wave, and intersection turns | ROM + hook | not started | Phase 4 |
| Enemy pursuit / hunt stages & line-of-sight car awareness | ROM + hook | not started | Phase 4 |
| Red patrol / pursuing enemy variant & animated strobing sprites | native JS (reads ROM) | not started | Phase 4 |
| Blind enemies & blind-beacon SVG indicators | native JS | not started | Phase 4 |
| Enemy missile awareness & dodge (on own road, no X-ray vision; `?behind=1` option) | ROM + hook | not started | Phase 4 |
| Enemy human-avoidance steering | ROM + hook | not started | Phase 4 |
| Enemy shatter explosion & floating score popups | native JS | not started | Phase 4 |

## 6. Hatched Aliens (Old Name: "Spectar") & Nest

| Feature / Behavior | Owner Today | New Engine Status | Target Stage |
|---|---|---|---|
| Primary hatched alien movement, pursuit, evasion, car & missile awareness | ROM + hook | not started | Phase 4 |
| Alien nest appearance & hatch sequence (`spectar_nest.jpg`, nest ants) | ROM + hook | not started | Phase 4 |
| Multi-hit alien HP, barrage stutter when hammered by missiles & SVG health meter | native JS (hooks ROM) | not started | Phase 4 |
| Alien beast-mode speed ramp | native JS (hooks ROM) | not started | Phase 4 |
| Alien blood explosions & histrionic death throes sound effect | native JS | not started | Phase 4 |
| Alien kill bonus lottery & floating bonus readout | ROM + hook | not started | Phase 4 |
| Extra aliens (linger mechanic spawning additional aliens) | native JS (reads ROM) | not started | Phase 4 |

## 7. Special Gameplay Features

| Feature / Behavior | Owner Today | New Engine Status | Target Stage |
|---|---|---|---|
| Humans walking roads & crawling baby rescue | native JS | not started | Phase 4 |
| Bobble (bouncing/roaming hazard/target circle) | native JS | not started | Phase 4 |
| Pills (spawn, swirl sheet animation, pickup, Four-Way power-up) | native JS | not started | Phase 3 |
| Building claims (pink tire tracks around a building in one lap, evaporating tracks, dot-mosaic roof reveal, `?claim=0`) | native JS | not started | Phase 3 |

## 8. Scoring, Lives, Level Flow & Attract Mode

| Feature / Behavior | Owner Today | New Engine Status | Target Stage |
|---|---|---|---|
| Scoring, high-score tracking & free StarBuggy thresholds (2,450 / 10,000 / 15,000+) | native JS (hooks retire ROM) | not started | Phase 5 |
| Lives counter, life loss, respawn & GET READY transition | ROM | not started | Phase 5 |
| Level CLEAR celebration screen (`LEVEL #` / `CLEAR!` skid animation + fanfare) | ROM + hook + native JS | not started | Phase 5 |
| Bonus screen & clear bonus tally | ROM + hook | not started | Phase 5 |
| Title screen, falling quarter coin animation & attract-mode demo | ROM + native JS | not started | Phase 5 |
| GAME OVER screen & end-of-game voice quips | ROM + native JS | not started | Phase 5 |

## 9. Audio, Input & Settings

| Feature / Behavior | Owner Today | New Engine Status | Target Stage |
|---|---|---|---|
| Legacy sound-port decoder (`$5200/$5201`) replaced by direct event-driven Web Audio | ROM | started (Phase 1 stub + skid) | Phase 5 |
| Direct WAV/MP3/M4A sound effects (shot, explosions, alien screech/death throes, reverse skid, locomotion loop, coin, alarms, fanfares, voice lines) | native JS | started (skid, pewpew, enemy_hit wired) | Phase 5 |
| On-screen touch controls (4-way D-pad/joystick, FIRE, HYPER, MINE) | native JS | **done** (wired in Phase 1) | Phase 1 |
| Keyboard controls (Arrows/WASD, Space/J, H/Shift, M, B, P, 5, 1/2) & Xbox Gamepad API | native JS (keyboard only) | **done** (keyboard + gamepad) | Phase 1 |
| URL switches & settings (`?engine=new`, `?maze=N`, `?look=...`, `?claim=0`, `?dbg`, `?snd`, pause, mute) | native JS | started (`engine`, `maze`, `look`, `seed`, `dummies`, `hitboxes`) | Phase 5 |
| Final ROM, 6502 CPU emulator & hook deletion + clean-code audit | ROM | not started | Phase 6 |
