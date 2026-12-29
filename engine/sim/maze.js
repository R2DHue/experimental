// Pure-data N x N maze geometry model in game units (never pixels).
//
// Rust struct equivalent:
//   struct Maze {
//     buildings_per_side: u32,  // N (default 8, supports any N >= 2)
//     roads_per_side: u32,      // N + 1
//     block_pitch: f32,         // 24.0 game units (road center to road center)
//     building_size: f32,       // 16.0 game units
//     road_width: f32,          // 8.0 game units
//     border_pad: f32,          // 5.0 game units (outer road center to inner border)
//     inner_size: f32,          // 24 * N + 10
//     header_height: f32,       // 16.0 game units (scoreboard band above playfield)
//     outer_margin: f32,        // 4.0 game units
//     world_w: f32,
//     world_h: f32,
//     playfield_x: f32,         // inner playfield top-left X in world units
//     playfield_y: f32,         // inner playfield top-left Y in world units
//     min_road: f32,            // leftmost / topmost road center (maze-local)
//     max_road: f32,            // rightmost / bottommost road center (maze-local)
//   }

export const BLOCK_PITCH = 24.0;
export const BUILDING_SIZE = 16.0;
export const ROAD_WIDTH = 8.0;
export const BORDER_PAD = 5.0;
export const HEADER_HEIGHT = 16.0;
export const OUTER_MARGIN = 4.0;
export const FRAME_STROKE = 1.28;
export const FRAME_CORNER_RADIUS = 3.0;

/**
 * Create a plain-data maze descriptor for an N x N grid of buildings.
 * Coordinates inside the simulation are maze-local: (0, 0) is the top-left
 * corner of the inner playfield inside the fuchsia border frame.
 * @param {number} n - Buildings per side (default 8, clamped to [2, 24])
 */
export function createMaze(n = 8) {
  const buildingsPerSide = Math.max(2, Math.min(24, Math.floor(Number(n) || 8)));
  const roadsPerSide = buildingsPerSide + 1;
  const innerSize = buildingsPerSide * BLOCK_PITCH + 2 * BORDER_PAD;
  const playfieldX = OUTER_MARGIN;
  const playfieldY = OUTER_MARGIN + HEADER_HEIGHT;
  const worldW = innerSize + 2 * OUTER_MARGIN;
  const worldH = HEADER_HEIGHT + innerSize + 2 * OUTER_MARGIN;
  const minRoad = BORDER_PAD;
  const maxRoad = BORDER_PAD + buildingsPerSide * BLOCK_PITCH;

  return {
    buildingsPerSide,
    roadsPerSide,
    blockPitch: BLOCK_PITCH,
    buildingSize: BUILDING_SIZE,
    roadWidth: ROAD_WIDTH,
    borderPad: BORDER_PAD,
    innerSize,
    headerHeight: HEADER_HEIGHT,
    outerMargin: OUTER_MARGIN,
    playfieldX,
    playfieldY,
    worldW,
    worldH,
    minRoad,
    maxRoad,
  };
}

/** Return the maze-local coordinate of road index i (0 .. N). */
export function roadCenter(i) {
  return BORDER_PAD + i * BLOCK_PITCH;
}

/** Return the nearest valid road index (0 .. N) for a maze-local coordinate. */
export function nearestRoadIndex(coord, maze) {
  const idx = Math.round((coord - BORDER_PAD) / BLOCK_PITCH);
  return Math.max(0, Math.min(maze.buildingsPerSide, idx));
}

/** Return the maze-local centerline coordinate of the nearest valid road. */
export function nearestRoadCenter(coord, maze) {
  return roadCenter(nearestRoadIndex(coord, maze));
}

/**
 * Return all building rectangles in maze-local coordinates (for rendering and
 * future collision / building-claim checks).
 */
export function getBuildingCenters(maze) {
  const out = [];
  for (let row = 0; row < maze.buildingsPerSide; row++) {
    for (let col = 0; col < maze.buildingsPerSide; col++) {
      out.push({
        col,
        row,
        cx: BORDER_PAD + col * BLOCK_PITCH + BLOCK_PITCH * 0.5,
        cy: BORDER_PAD + row * BLOCK_PITCH + BLOCK_PITCH * 0.5,
      });
    }
  }
  return out;
}
