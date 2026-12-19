/**
 * Local-only modern Tetris rules engine for the spin research lab.
 *
 * It models the parts that matter to the experiment:
 *   - 10x20 visible playfield, SRS+ rotation/kicks, 7-bag randomizer
 *   - reachable hard-drop placements (including rotation into overhangs)
 *   - Standard, All-Mini, All-Mini+ and All-Spin rotation classification
 *   - No Hold and Invisible mods (the planner receives a persistent board memory)
 *   - Guideline-style score, combo, B2B, perfect-clear and TETR.IO-like attack
 *
 * It is deliberately not connected to any remote game client.
 */

export const COLS = 10;
export const ROWS = 20;
export const PIECE_NAMES = Object.freeze(['I', 'J', 'L', 'O', 'S', 'T', 'Z']);
export const PIECE_ID = Object.freeze({ I: 1, J: 2, L: 3, O: 4, S: 5, T: 6, Z: 7, G: 8 });
export const ID_PIECE = Object.freeze({ 1: 'I', 2: 'J', 3: 'L', 4: 'O', 5: 'S', 6: 'T', 7: 'Z', 8: 'G' });

const SPAWN = {
  I: [[0, 1], [1, 1], [2, 1], [3, 1]],
  J: [[0, 0], [0, 1], [1, 1], [2, 1]],
  L: [[2, 0], [0, 1], [1, 1], [2, 1]],
  O: [[1, 0], [2, 0], [1, 1], [2, 1]],
  S: [[1, 0], [2, 0], [0, 1], [1, 1]],
  T: [[1, 0], [0, 1], [1, 1], [2, 1]],
  Z: [[0, 0], [1, 0], [1, 1], [2, 1]],
};

const normalise = (cells) => {
  const minX = Math.min(...cells.map((c) => c[0]));
  const minY = Math.min(...cells.map((c) => c[1]));
  return cells
    .map(([x, y]) => [x - minX, y - minY])
    .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
};

const rotateCW = (cells) => normalise(cells.map(([x, y]) => [3 - y, x]));
const shapeKey = (cells) => cells.map(([x, y]) => `${x},${y}`).join(';');

const ROTATIONS = {};
const REPRESENTATIVE = {};
const SHAPE_INDEX = new Map();
for (const name of PIECE_NAMES) {
  const states = [normalise(SPAWN[name])];
  for (let i = 1; i < 4; i += 1) states.push(rotateCW(states[i - 1]));
  ROTATIONS[name] = states;
  REPRESENTATIVE[name] = states.map((state, rot) => {
    const key = shapeKey(state);
    if (!SHAPE_INDEX.has(key)) SHAPE_INDEX.set(key, rot);
    return SHAPE_INDEX.get(key);
  });
}

export function cellsFor(name, rot) {
  const states = ROTATIONS[name];
  if (!states) throw new Error(`unknown piece: ${name}`);
  return states[((rot % 4) + 4) % 4];
}

export function representativeRot(name, rot) {
  return REPRESENTATIVE[name][((rot % 4) + 4) % 4];
}

export function pieceWidth(nameOrCells, maybeRot = 0) {
  const cells = typeof nameOrCells === 'string' ? cellsFor(nameOrCells, maybeRot) : nameOrCells;
  return Math.max(...cells.map(([x]) => x)) + 1;
}

export function shapeSignature(nameOrCells, maybeRot = 0) {
  const cells = typeof nameOrCells === 'string' ? cellsFor(nameOrCells, maybeRot) : nameOrCells;
  return shapeKey(cells);
}

// SRS+ tables. y is positive upwards here and negated when applied to the board.
const KICKS_JLSTZ = {
  '0>1': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  '1>0': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  '1>2': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  '2>1': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  '2>3': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
  '3>2': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  '3>0': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  '0>3': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
};

const KICKS_I = {
  '0>1': [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]],
  '1>0': [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]],
  '1>2': [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]],
  '2>1': [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]],
  '2>3': [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]],
  '3>2': [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]],
  '3>0': [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]],
  '0>3': [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]],
};

const kickTable = (name) => (name === 'I' ? KICKS_I : KICKS_JLSTZ);

export const SPIN_RULES = Object.freeze([
  'standard',
  'all-mini',
  'all-mini-plus',
  'all-spin',
]);

export function normalizeSpinRule(rule) {
  return SPIN_RULES.includes(rule) ? rule : 'standard';
}

/**
 * `allSpin` is kept as a compatibility alias for earlier callers:
 *   false -> standard, true -> all-spin.
 * New code should pass the explicit spinRule string.
 */
export function resolveSpinRule(options = {}) {
  if (options.spinRule !== undefined) return normalizeSpinRule(options.spinRule);
  if (options.allSpin) return 'all-spin';
  return 'standard';
}

export function emptyBoard(cols = COLS, rows = ROWS) {
  return new Uint8Array(cols * rows);
}

export function cloneBoard(board) {
  return Uint8Array.from(board);
}

export function collides(board, cells, x, y, cols = COLS, rows = ROWS) {
  for (const [cx, cy] of cells) {
    const px = x + cx;
    const py = y + cy;
    if (px < 0 || px >= cols || py >= rows) return true;
    if (py >= 0 && board[py * cols + px]) return true;
  }
  return false;
}

export function dropY(board, cells, x, cols = COLS, rows = ROWS) {
  if (collides(board, cells, x, 0, cols, rows)) return -1;
  let y = 0;
  while (!collides(board, cells, x, y + 1, cols, rows)) y += 1;
  return y;
}

export function place(board, cells, x, y, id, cols = COLS, rows = ROWS) {
  const next = cloneBoard(board);
  for (const [cx, cy] of cells) {
    const px = x + cx;
    const py = y + cy;
    if (py >= 0 && py < rows) next[py * cols + px] = id;
  }

  let cleared = 0;
  let eroded = 0;
  const clearedRows = [];
  for (let row = rows - 1; row >= 0; row -= 1) {
    let full = true;
    for (let col = 0; col < cols; col += 1) {
      if (!next[row * cols + col]) {
        full = false;
        break;
      }
    }
    if (!full) continue;

    cleared += 1;
    clearedRows.push(row);
    for (const [, cy] of cells) {
      if (y + cy === row) eroded += 1;
    }
    for (let r = row; r > 0; r -= 1) {
      next.copyWithin(r * cols, (r - 1) * cols, r * cols);
    }
    next.fill(0, 0, cols);
    row += 1;
  }

  return { board: next, cleared, eroded, clearedRows };
}

export function garbageMaskFromHoles(holes) {
  let mask = 0;
  for (const x of holes) {
    if (Number.isInteger(x) && x >= 0 && x < COLS) mask |= 1 << x;
  }
  return mask & ((1 << COLS) - 1);
}

/**
 * Push the existing stack upward by `holeMasks.length` rows and insert garbage
 * (piece id 8) along the bottom. A set bit in a mask is an empty hole; every
 * other column in that garbage row is filled. `overflow` reports blocks pushed
 * above the visible 20-row playfield.
 */
export function insertGarbageRows(board, holeMasks = []) {
  const rows = Math.max(0, Math.min(ROWS, holeMasks.length));
  if (!rows) return { board: cloneBoard(board), overflow: false, rows: 0 };
  const next = emptyBoard();
  let overflow = false;
  for (let y = 0; y < ROWS; y += 1) {
    const nextY = y - rows;
    for (let x = 0; x < COLS; x += 1) {
      const value = board[y * COLS + x];
      if (!value) continue;
      if (nextY < 0) {
        overflow = true;
      } else {
        next[nextY * COLS + x] = value;
      }
    }
  }

  const columnMask = (1 << COLS) - 1;
  for (let i = 0; i < rows; i += 1) {
    const y = ROWS - rows + i;
    const holes = Number(holeMasks[i]) & columnMask;
    for (let x = 0; x < COLS; x += 1) {
      if ((holes & (1 << x)) === 0) next[y * COLS + x] = 8;
    }
  }
  return { board: next, overflow, rows };
}

export function boardIsEmpty(board) {
  for (let i = 0; i < board.length; i += 1) if (board[i]) return false;
  return true;
}

export function boardMetrics(board, cols = COLS, rows = ROWS) {
  let height = 0;
  let holes = 0;
  let blocks = 0;
  const heights = new Array(cols).fill(0);
  for (let x = 0; x < cols; x += 1) {
    let seen = false;
    for (let y = 0; y < rows; y += 1) {
      if (board[y * cols + x]) {
        blocks += 1;
        if (!seen) {
          seen = true;
          heights[x] = rows - y;
          height = Math.max(height, heights[x]);
        }
      } else if (seen) {
        holes += 1;
      }
    }
  }
  return { height, holes, blocks, heights };
}

/** Centre cell of a T tetromino: the unique cell touching the other three. */
export function tCentre(cells) {
  for (const [x, y] of cells) {
    let sameRow = 0;
    let sameCol = 0;
    for (const [ox, oy] of cells) {
      if (ox === x && oy === y) continue;
      if (oy === y) sameRow += 1;
      else if (ox === x) sameCol += 1;
    }
    if ((sameRow === 2 && sameCol === 1) || (sameRow === 1 && sameCol === 2)) return [x, y];
  }
  return null;
}

function tGeometry(cells) {
  const centre = tCentre(cells);
  if (!centre) return null;
  const neighbours = cells.filter(([x, y]) => x !== centre[0] || y !== centre[1]);

  // Two neighbours are opposite side arms; the remaining one is the direction
  // the T points (its stem). Front corners are the diagonals on the stem side.
  let nub = null;
  for (let i = 0; i < neighbours.length; i += 1) {
    const [ax, ay] = neighbours[i];
    const opposite = neighbours.some(
      ([bx, by], j) => j !== i && centre[0] - ax === bx - centre[0] && centre[1] - ay === by - centre[1],
    );
    if (!opposite) {
      nub = [ax - centre[0], ay - centre[1]];
      break;
    }
  }
  if (!nub) return null;
  const corners = [
    [centre[0] - 1, centre[1] - 1],
    [centre[0] + 1, centre[1] - 1],
    [centre[0] - 1, centre[1] + 1],
    [centre[0] + 1, centre[1] + 1],
  ];
  const front = corners.filter(([cx, cy]) => {
    const dx = cx - centre[0];
    const dy = cy - centre[1];
    return dx * nub[0] + dy * nub[1] > 0;
  });
  return { centre, corners, front };
}

const filledAt = (board, x, y, cols = COLS, rows = ROWS) =>
  x < 0 || x >= cols || y >= rows || (y >= 0 && !!board[y * cols + x]);

export function tSpinInfo(board, cells, col, row, kickIndex = 0) {
  const geometry = tGeometry(cells);
  if (!geometry) return null;
  const { centre, corners, front } = geometry;
  const cx = col + centre[0];
  const cy = row + centre[1];
  const blocked = corners.map(([x, y]) => filledAt(board, cx + x - centre[0], cy + y - centre[1]));
  const cornerCount = blocked.filter(Boolean).length;
  if (cornerCount < 3) return null;
  const frontFilled = front.every(([x, y]) => filledAt(board, cx + x - centre[0], cy + y - centre[1]));
  const full = frontFilled || kickIndex === 4;
  return { kind: full ? 'tspin' : 'tspin-mini', full, corners: cornerCount, frontCorners: front.length };
}

export function isTSpin(board, cells, col, row) {
  return !!tSpinInfo(board, cells, col, row);
}

export function isImmobile(board, name, rot, col, row) {
  const cells = cellsFor(name, rot);
  return (
    collides(board, cells, col - 1, row) &&
    collides(board, cells, col + 1, row) &&
    collides(board, cells, col, row + 1) &&
    collides(board, cells, col, row - 1)
  );
}

export function detectSpin(
  board,
  name,
  rot,
  col,
  row,
  { lastRotate = true, kickIndex = 0, allSpin = false, spinRule } = {},
) {
  if (!lastRotate) return null;
  const rule = resolveSpinRule({ spinRule, allSpin });
  const cells = cellsFor(name, rot);
  if (name === 'T') {
    const info = tSpinInfo(board, cells, col, row, kickIndex);
    if (info) return info;
    if (
      (rule === 'all-mini-plus' || rule === 'all-spin') &&
      isImmobile(board, name, rot, col, row)
    ) {
      return { kind: 'tspin-mini', full: false, corners: 0, frontCorners: 0, immobile: true };
    }
    return null;
  }
  if (rule === 'standard') return null;
  if (isImmobile(board, name, rot, col, row)) {
    return rule === 'all-spin'
      ? { kind: 'all-spin', full: true, corners: 0, frontCorners: 0, immobile: true }
      : {
          kind: 'all-spin-mini',
          full: false,
          corners: 0,
          frontCorners: 0,
          immobile: true,
        };
  }
  return null;
}

export function actionKey(placement) {
  return `${placement.rot},${placement.col},${placement.row},${placement.spin ? placement.spin.kind : 'none'}`;
}

/**
 * Every landing reachable from spawn by moving, rotating with SRS+ kicks and
 * then hard-dropping. The BFS is what makes rotation-only cavities reachable.
 */
export function placements(board, name, options = {}) {
  const spinRule = resolveSpinRule(options);
  const kicks = kickTable(name);
  const start = { rot: 0, x: 3, y: 0, path: [], lastRotate: false, kickIndex: 0 };
  const seen = new Set(['0,3,0']);
  const queue = [start];
  const landings = new Map();

  const fits = (rot, x, y) => !collides(board, cellsFor(name, rot), x, y);

  for (let head = 0; head < queue.length; head += 1) {
    const state = queue[head];
    const cells = cellsFor(name, state.rot);
    if (fits(state.rot, state.x, state.y)) {
      let row = state.y;
      while (fits(state.rot, state.x, row + 1)) row += 1;
      const key = `${state.rot},${state.x},${row}`;
      if (!landings.has(key)) {
        landings.set(key, {
          rot: state.rot,
          col: state.x,
          row,
          path: state.path,
          lastRotate: state.lastRotate,
          kickIndex: state.kickIndex,
        });
      }
    }

    for (const dx of [-1, 1]) {
      const nx = state.x + dx;
      if (nx < -2 || nx > COLS + 1 || !fits(state.rot, nx, state.y)) continue;
      const key = `${state.rot},${nx},${state.y}`;
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push({
        rot: state.rot,
        x: nx,
        y: state.y,
        path: state.path.concat({ move: dx }),
        lastRotate: false,
        kickIndex: 0,
      });
    }

    for (const dir of [1, -1]) {
      const toRot = (state.rot + dir + 4) % 4;
      const table = kicks[`${state.rot}>${toRot}`] || [[0, 0]];
      for (let kickIndex = 0; kickIndex < table.length; kickIndex += 1) {
        const [kx, ky] = table[kickIndex];
        const nx = state.x + kx;
        const ny = state.y - ky;
        if (nx < -2 || nx > COLS + 1 || ny < -2 || ny > ROWS - 1) continue;
        if (!fits(toRot, nx, ny)) continue;
        const key = `${toRot},${nx},${ny}`;
        if (seen.has(key)) continue;
        seen.add(key);
        queue.push({
          rot: toRot,
          x: nx,
          y: ny,
          path: state.path.concat({ rotate: dir, kickIndex }),
          lastRotate: true,
          kickIndex,
        });
      }
    }
  }

  const id = PIECE_ID[name];
  const out = [];
  for (const landing of landings.values()) {
    const cells = cellsFor(name, landing.rot);
    if (collides(board, cells, landing.col, landing.row)) continue;
    const result = place(board, cells, landing.col, landing.row, id);
    const spin = detectSpin(board, name, landing.rot, landing.col, landing.row, {
      lastRotate: landing.lastRotate,
      kickIndex: landing.kickIndex,
      spinRule,
    });
    const pieceHeight = Math.max(...cells.map(([, y]) => y)) + 1;
    out.push({
      piece: name,
      rot: representativeRot(name, landing.rot),
      internalRot: landing.rot,
      col: landing.col,
      row: landing.row,
      cells,
      path: landing.path,
      spin,
      cleared: result.cleared,
      eroded: result.eroded,
      clearedRows: result.clearedRows,
      board: result.board,
      landingHeight: ROWS - landing.row - pieceHeight / 2,
    });
  }

  out.sort(
    (a, b) =>
      b.cleared - a.cleared ||
      Number(!!b.spin) - Number(!!a.spin) ||
      a.col - b.col ||
      a.rot - b.rot ||
      b.row - a.row,
  );
  return out;
}

const SLOT_DEDUPE = new Set();

/**
 * Find empty T footprints that look like a spin construction: an overhanging
 * cavity, supported from below, with at least two blocked corners. A ready slot
 * has three blocked corners and at least one covered cell. These slots are the
 * main feature the planner is trained/tuned to preserve.
 */
export function findSpinSlots(board) {
  const slots = [];
  SLOT_DEDUPE.clear();
  for (let rot = 0; rot < 4; rot += 1) {
    const cells = cellsFor('T', rot);
    const geometry = tGeometry(cells);
    const width = Math.max(...cells.map(([x]) => x)) + 1;
    for (let row = 0; row < ROWS; row += 1) {
      for (let col = 0; col <= COLS - width; col += 1) {
        let empty = true;
        for (const [cx, cy] of cells) {
          const py = row + cy;
          if (py < 0 || py >= ROWS || board[py * COLS + col + cx]) {
            empty = false;
            break;
          }
        }
        if (!empty) continue;

        let supported = false;
        for (const [cx, cy] of cells) {
          if (filledAt(board, col + cx, row + cy + 1)) {
            supported = true;
            break;
          }
        }
        if (!supported) continue;

        const cx = col + geometry.centre[0];
        const cy = row + geometry.centre[1];
        let corners = 0;
        for (const [ox, oy] of geometry.corners) {
          if (filledAt(board, cx + ox - geometry.centre[0], cy + oy - geometry.centre[1])) corners += 1;
        }
        if (corners < 2) continue;

        let covered = 0;
        const cellIndexes = [];
        for (const [px, py] of cells) {
          let blockAbove = false;
          for (let y = row + py - 1; y >= 0; y -= 1) {
            if (board[y * COLS + col + px]) {
              blockAbove = true;
              break;
            }
          }
          if (blockAbove) covered += 1;
          cellIndexes.push((row + py) * COLS + col + px);
        }
        if (!covered) continue;

        const signature = cellIndexes.slice().sort((a, b) => a - b).join(',');
        if (SLOT_DEDUPE.has(signature)) continue;
        SLOT_DEDUPE.add(signature);
        slots.push({
          rot,
          col,
          row,
          corners,
          covered,
          ready: corners >= 3,
          cellIndexes,
        });
      }
    }
  }
  return slots;
}

const GENERAL_SPIN_VARIANTS = (() => {
  const variants = [];
  const seen = new Set();
  for (const name of ['I', 'J', 'L', 'O', 'S', 'Z']) {
    for (let rot = 0; rot < 4; rot += 1) {
      const cells = cellsFor(name, rot);
      const signature = `${name}:${shapeKey(cells)}`;
      if (seen.has(signature)) continue;
      seen.add(signature);
      variants.push({
        name,
        rot,
        cells,
        width: Math.max(...cells.map(([x]) => x)) + 1,
      });
    }
  }
  return Object.freeze(variants);
})();
const GENERAL_SLOT_DEDUPE = new Set();

/**
 * Find closed cavities for the non-T pieces used by All-Mini / All-Mini+ /
 * All-Spin. A candidate footprint must be empty, supported, covered and
 * immobile in all four directions. Different rotations that occupy the same
 * cells are collapsed into one slot.
 */
export function findGeneralSpinSlots(board, options = {}) {
  const spinRule = resolveSpinRule(options);
  if (spinRule === 'standard') return [];
  const slots = [];
  GENERAL_SLOT_DEDUPE.clear();

  // A supported, covered cavity cannot exist above the highest solid block.
  // Recording each column's first block also makes the "covered" test O(1).
  const firstBlock = new Array(COLS).fill(ROWS);
  let highestBlock = ROWS;
  for (let x = 0; x < COLS; x += 1) {
    for (let y = 0; y < ROWS; y += 1) {
      if (board[y * COLS + x]) {
        firstBlock[x] = y;
        if (y < highestBlock) highestBlock = y;
        break;
      }
    }
  }
  if (highestBlock === ROWS) return slots;

  for (const { name, rot, cells, width } of GENERAL_SPIN_VARIANTS) {
      for (let row = highestBlock; row < ROWS; row += 1) {
        for (let col = 0; col <= COLS - width; col += 1) {
          const indexes = [];
          let empty = true;
          let supported = false;
          let covered = 0;
          for (const [cx, cy] of cells) {
            const px = col + cx;
            const py = row + cy;
            if (py < 0 || py >= ROWS || board[py * COLS + px]) {
              empty = false;
              break;
            }
            if (filledAt(board, px, py + 1)) supported = true;
            if (firstBlock[px] < py) covered += 1;
            indexes.push(py * COLS + px);
          }
          if (!empty || !supported || !covered) continue;
          if (!isImmobile(board, name, rot, col, row)) continue;

          const signature = indexes.slice().sort((a, b) => a - b).join(',');
          if (GENERAL_SLOT_DEDUPE.has(signature)) continue;
          GENERAL_SLOT_DEDUPE.add(signature);
          slots.push({
            piece: name,
            rot,
            col,
            row,
            covered,
            cellIndexes: indexes,
            kind: spinRule === 'all-spin' ? 'all-spin' : 'all-spin-mini',
            ready: true,
          });
        }
      }
  }
  return slots;
}

export const DEFAULT_RULES = Object.freeze({
  spinRule: 'standard',
  allSpin: false,
  noHold: false,
  invisible: false,
  invisiblePeriodMs: 5000,
  invisibleFlashMs: 500,
  invisibleFadeMs: 140,
  invisibleDimAlpha: 0.16,
  combo: true,
  b2b: true,
  perfectClear: true,
  pointScale: 1,
});

// Guideline-style base values.
const BASE_SCORE = [0, 100, 300, 500, 800];
const BASE_MINI = [100, 200, 400, 0, 0];
const BASE_TSPIN = [400, 800, 1200, 1600, 0];
const BASE_ALLSPIN = [400, 800, 1200, 1600, 0];
const PC_BONUS = [0, 800, 1200, 1800, 2000];

function baseAttackFor(cleared, spin) {
  if (!cleared) return spin ? 0 : 0;
  if (spin?.kind === 'tspin' || spin?.kind === 'all-spin') {
    return [0, 2, 4, 6, 0][cleared] || 0;
  }
  if (spin?.kind === 'tspin-mini' || spin?.kind === 'all-spin-mini') return cleared === 1 ? 1 : 2;
  return [0, 0, 1, 2, 4][cleared] || 0;
}

/**
 * Score one placement. `prev` only needs {combo, b2b}; the returned state can
 * be passed straight back as `prev` for the next piece.
 */
export function scorePlacement(prev, result, spin, rules = DEFAULT_RULES) {
  const cleared = result.cleared;
  const mini =
    spin?.kind === 'tspin-mini' ||
    spin?.kind === 'all-spin-mini' ||
    (!!spin && spin.full === false);
  let base = 0;
  if (spin?.kind === 'tspin') base = BASE_TSPIN[cleared];
  else if (spin?.kind === 'all-spin') base = BASE_ALLSPIN[cleared];
  else if (mini) base = BASE_MINI[cleared];
  else base = BASE_SCORE[cleared];

  const difficult = cleared === 4 || (!!spin && cleared > 0);
  const b2bApplied = !!(rules.b2b && difficult && (prev.b2b || 0) > 0);
  if (b2bApplied) base = Math.floor(base * 1.5);

  let combo = cleared > 0 ? ((prev.combo ?? -1) >= 0 ? prev.combo + 1 : 0) : -1;
  if (!rules.combo) combo = cleared > 0 ? 0 : -1;
  const comboPoints = cleared > 0 && rules.combo ? 50 * combo : 0;

  const perfectClear = cleared > 0 && rules.perfectClear && boardIsEmpty(result.board);
  let pcPoints = 0;
  if (perfectClear) {
    pcPoints = cleared === 4 && b2bApplied ? 3200 : PC_BONUS[cleared] || 0;
    if (spin?.kind === 'tspin') pcPoints += 400;
    if (mini) pcPoints = Math.max(1200, pcPoints);
  }

  let b2bNext = prev.b2b || 0;
  if (cleared > 0) b2bNext = difficult ? (prev.b2b || 0) + 1 : 0;

  const pointsBeforeScale = base + comboPoints + pcPoints;
  const points = Math.round(pointsBeforeScale * (rules.pointScale ?? 1));

  // TETR.IO's multiplayer attack is separate from player score. This mirrors
  // its documented combo multiplier and B2B bonus closely enough for strategy
  // research; it is not used to contact the live service.
  let attackBase = baseAttackFor(cleared, spin);
  if (b2bApplied && difficult) attackBase += 1;
  let attack = 0;
  if (attackBase > 0) {
    attack = Math.floor(attackBase * (1 + 0.25 * Math.max(0, combo)));
  } else if (cleared > 0 && combo >= 1) {
    attack = Math.floor(Math.log(1 + 1.25 * combo));
  }

  return {
    points,
    base,
    combo,
    comboPoints,
    b2b: b2bNext,
    b2bApplied,
    perfectClear,
    pcPoints,
    attack,
    difficult,
    cleared,
    spin: spin?.kind || null,
  };
}

export function mulberry32(seed) {
  let state = Number(seed) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SevenBag {
  constructor(seed = 1) {
    this.random = mulberry32(seed);
    this.bag = [];
  }

  next() {
    if (!this.bag.length) {
      this.bag = PIECE_NAMES.slice();
      for (let i = this.bag.length - 1; i > 0; i -= 1) {
        const j = Math.floor(this.random() * (i + 1));
        [this.bag[i], this.bag[j]] = [this.bag[j], this.bag[i]];
      }
    }
    return this.bag.pop();
  }
}

function boardFromPattern(startRow, rows) {
  const board = emptyBoard();
  rows.forEach((line, offset) => {
    for (let x = 0; x < COLS; x += 1) {
      if (line[x] === '#') board[(startRow + offset) * COLS + x] = 8;
    }
  });
  return board;
}

const SCENARIOS = {
  empty() {
    return { board: emptyBoard(), first: null, hold: null };
  },
  tsd() {
    const board = emptyBoard();
    // Two roof corners over a sideways T-shaped pocket. Rotating a T into rot 1
    // fills (4,17..19)+(5,18), clearing rows 18 and 19 (a full T-spin double).
    for (const [x, y] of [
      [3, 17],
      [5, 17],
      [0, 18],
      [1, 18],
      [2, 18],
      [3, 18],
      [6, 18],
      [7, 18],
      [8, 18],
      [9, 18],
      [0, 19],
      [1, 19],
      [2, 19],
      [3, 19],
      [5, 19],
      [6, 19],
      [7, 19],
      [8, 19],
      [9, 19],
    ]) {
      board[y * COLS + x] = 8;
    }
    return { board, first: 'T', hold: null };
  },
  tmini() {
    return {
      board: boardFromPattern(17, ['...#..####', '.####.####', '.#..#.#.#.']),
      first: 'T',
      hold: null,
    };
  },
  sspin() {
    return {
      board: boardFromPattern(17, ['##..####.#', '##...###.#', '#.##.#####']),
      first: 'S',
      hold: null,
    };
  },
  combo() {
    const board = emptyBoard();
    for (let y = 11; y < ROWS; y += 1) {
      for (let x = 0; x < COLS; x += 1) {
        if (x !== 9) board[y * COLS + x] = 8;
      }
    }
    return { board, first: 'I', hold: null };
  },
  ragged() {
    const board = emptyBoard();
    const heights = [8, 4, 10, 6, 3, 9, 5, 11, 7, 4];
    for (let x = 0; x < COLS; x += 1) {
      for (let y = ROWS - heights[x]; y < ROWS; y += 1) board[y * COLS + x] = 8;
    }
    return { board, first: null, hold: null };
  },
};

export const SCENARIO_NAMES = Object.freeze(Object.keys(SCENARIOS));

/**
 * Complete local game state used by the browser lab, simulations and trainer.
 */
export class SpinLabGame {
  constructor(options = {}) {
    this.reset(options);
  }

  reset(options = {}) {
    const previousRules = this.rules || {};
    const incomingRules = options.rules || {};
    const rules = { ...DEFAULT_RULES, ...previousRules, ...incomingRules };
    if (
      Object.prototype.hasOwnProperty.call(incomingRules, 'allSpin') &&
      !Object.prototype.hasOwnProperty.call(incomingRules, 'spinRule')
    ) {
      rules.spinRule = incomingRules.allSpin ? 'all-spin' : 'standard';
    }
    rules.spinRule = normalizeSpinRule(rules.spinRule);
    rules.allSpin = rules.spinRule === 'all-spin';
    rules.noHold = !!rules.noHold;
    rules.invisible = !!rules.invisible;
    const invisiblePeriod = Number(rules.invisiblePeriodMs);
    const invisibleFlash = Number(rules.invisibleFlashMs);
    rules.invisiblePeriodMs = Number.isFinite(invisiblePeriod)
      ? Math.max(500, invisiblePeriod)
      : 5000;
    rules.invisibleFlashMs = Number.isFinite(invisibleFlash)
      ? Math.max(0, Math.min(rules.invisiblePeriodMs, invisibleFlash))
      : 500;
    const invisibleFade = Number(rules.invisibleFadeMs);
    rules.invisibleFadeMs = Number.isFinite(invisibleFade)
      ? Math.max(0, Math.min(rules.invisibleFlashMs / 2, invisibleFade))
      : Math.min(140, rules.invisibleFlashMs / 2);
    const invisibleDimAlpha = Number(rules.invisibleDimAlpha);
    rules.invisibleDimAlpha = Number.isFinite(invisibleDimAlpha)
      ? Math.max(0.04, Math.min(0.8, invisibleDimAlpha))
      : 0.16;
    const seed = options.seed ?? this.seed ?? 1;
    const scenario = options.scenario ?? this.scenario ?? 'empty';
    const setup = (SCENARIOS[scenario] || SCENARIOS.empty)();

    this.seed = seed;
    this.scenario = SCENARIOS[scenario] ? scenario : 'empty';
    this.rules = rules;
    this.bag = new SevenBag(seed);
    this.board = setup.board;
    this.queue = [];
    this.hold = rules.noHold ? null : setup.hold;
    this.holdUsed = false;
    this.pieces = 0;
    this.lines = 0;
    this.score = 0;
    this.attack = 0;
    this.combo = -1;
    this.b2b = 0;
    this.maxCombo = 0;
    this.maxB2B = 0;
    this.spins = 0;
    this.spinClears = 0;
    this.tSpins = 0;
    this.tSpinClears = 0;
    this.allSpins = 0;
    this.miniSpins = 0;
    this.perfectClears = 0;
    this.topOuts = 0;
    this.gameOver = false;
    this.topOutReason = null;
    this.garbageQueue = [];
    this.activatedGarbage = [];
    this.garbageEventCounter = 0;
    this.garbageRevision = 0;
    this.garbageLinesReceived = 0;
    this.garbageRandom = mulberry32((Number(seed) ^ 0x9e3779b9) >>> 0);
    this.lastClear = null;
    this.history = [];
    this.startedAt = performance.now();

    this._fillQueue(7);
    if (setup.first) {
      const index = this.queue.indexOf(setup.first);
      if (index > 0) {
        this.queue.splice(index, 1);
        this.queue.unshift(setup.first);
      } else if (index < 0) {
        this.queue.unshift(setup.first);
      }
    }
    this._refreshGameOver();
    return this;
  }

  _fillQueue(size = 7) {
    while (this.queue.length < size) this.queue.push(this.bag.next());
  }

  boardVisibility(now = performance.now()) {
    const invisible = !!this.rules.invisible;
    const elapsedMs = Math.max(0, now - this.startedAt);
    const periodMs = this.rules.invisiblePeriodMs;
    const flashMs = this.rules.invisibleFlashMs;
    const fadeMs = this.rules.invisibleFadeMs;
    const hiddenAlpha = this.rules.invisibleDimAlpha;
    const phaseMs = elapsedMs % periodMs;
    const visible = !invisible || phaseMs < flashMs;
    let observerAlpha = 1;
    if (invisible) {
      if (phaseMs < flashMs) {
        const smooth = (t) => t * t * (3 - 2 * t);
        if (fadeMs > 0 && phaseMs < fadeMs) {
          observerAlpha =
            hiddenAlpha + (1 - hiddenAlpha) * smooth(phaseMs / fadeMs);
        } else if (fadeMs > 0 && phaseMs > flashMs - fadeMs) {
          observerAlpha =
            1 - (1 - hiddenAlpha) * smooth((phaseMs - (flashMs - fadeMs)) / fadeMs);
        } else {
          observerAlpha = 1;
        }
      } else {
        observerAlpha = hiddenAlpha;
      }
    }
    return {
      invisible,
      visible,
      elapsedMs,
      phaseMs,
      periodMs,
      flashMs,
      fadeMs,
      hiddenAlpha,
      observerAlpha,
      flashRemainingMs: invisible && visible ? Math.max(0, flashMs - phaseMs) : 0,
      nextFlashMs: invisible ? (visible ? periodMs : periodMs - phaseMs) : 0,
    };
  }

  visualBoard(now = performance.now()) {
    const visibility = this.boardVisibility(now);
    if (visibility.visible) return this.board;
    const masked = cloneBoard(this.board);
    for (let i = 0; i < masked.length; i += 1) {
      if (masked[i] >= 1 && masked[i] <= 7) masked[i] = 0;
    }
    return masked;
  }

  observe(now = performance.now()) {
    const visibility = this.boardVisibility(now);
    return {
      // Rules and planning use perfect memory. visualBoard models what the
      // player can actually see during the Invisible mod.
      board: this.board,
      visualBoard: this.visualBoard(now),
      visibility,
      queue: this.queue.slice(),
      hold: this.hold,
      holdEnabled: !this.rules.noHold,
      holdUsed: false,
      combo: this.combo,
      b2b: this.b2b,
      pieces: this.pieces,
      lines: this.lines,
      score: this.score,
      attack: this.attack,
      garbageQueue: this.garbageQueue.map((entry) => ({
        ...entry,
        holeMasks: entry.holeMasks.slice(),
      })),
      garbageEvents: this.activatedGarbage.map((entry) => ({
        ...entry,
        holeMasks: entry.holeMasks.slice(),
      })),
      garbageRevision: this.garbageRevision,
      garbagePendingLines: this.garbageQueue.reduce((sum, entry) => sum + entry.lines, 0),
      garbageReceived: this.garbageLinesReceived,
      topOutReason: this.topOutReason,
      rules: { ...this.rules },
      gameOver: this.gameOver,
      seed: this.seed,
      scenario: this.scenario,
    };
  }

  legalActions(piece = this.queue[0], allowHold = true) {
    if (this.gameOver) return [];
    const out = [];
    const spinOptions = { spinRule: this.rules.spinRule };
    const holdAllowed = allowHold && !this.rules.noHold;
    const current = placements(this.board, piece, spinOptions);
    for (const placement of current) {
      out.push({
        useHold: false,
        played: piece,
        holdAfter: this.hold,
        ...placement,
      });
    }
    if (holdAllowed && this.hold === null) {
      // First hold press stores the active piece and keeps it in play. It is
      // strategically free only for future turns, so the lookahead planner can
      // choose it even though the board after this lock is identical.
      for (const placement of current) {
        out.push({
          useHold: true,
          played: piece,
          holdAfter: piece,
          ...placement,
        });
      }
    } else if (holdAllowed && this.hold && this.hold !== piece) {
      const held = placements(this.board, this.hold, spinOptions);
      for (const placement of held) {
        out.push({
          useHold: true,
          played: this.hold,
          holdAfter: piece,
          ...placement,
        });
      }
    }
    return out;
  }

  _refreshGameOver() {
    const spinOptions = { spinRule: this.rules.spinRule };
    const current = placements(this.board, this.queue[0], spinOptions);
    let held = [];
    if (!this.rules.noHold && !current.length && this.hold && this.hold !== this.queue[0]) {
      held = placements(this.board, this.hold, spinOptions);
    }
    if (!current.length && !held.length) {
      this.gameOver = true;
      if (!this.topOutReason) this.topOutReason = 'block-out';
    }
  }

  /**
   * Queue a local opponent attack. `delayPieces` is measured in future locks and
   * a value of 0 or 1 both take effect after the next piece locks. Supplying
   * holeMasks gives exact garbage rows; otherwise holes are generated
   * deterministically from a garbage-only PRNG stream.
   */
  scheduleGarbage(lines = 1, options = {}) {
    if (this.gameOver) return [];
    const count = Math.max(1, Math.min(ROWS, Math.floor(Number(lines) || 1)));
    const delayPieces = Math.max(0, Math.min(20, Math.floor(Number(options.delayPieces ?? 1))));
    const holesPerLine = Math.max(
      1,
      Math.min(COLS - 1, Math.floor(Number(options.holesPerLine ?? 1))),
    );
    const supplied = Array.isArray(options.holeMasks) ? options.holeMasks : [];
    const holeMasks = [];
    for (let i = 0; i < count; i += 1) {
      if (supplied[i] !== undefined) {
        holeMasks.push(Number(supplied[i]) & ((1 << COLS) - 1));
        continue;
      }
      let mask = 0;
      while (this._bitCount(mask) < holesPerLine) {
        mask |= 1 << Math.floor(this.garbageRandom() * COLS);
      }
      holeMasks.push(mask);
    }
    const entry = {
      id: ++this.garbageEventCounter,
      lines: count,
      holeMasks,
      delayPieces,
      dueAtPiece: this.pieces + Math.max(1, delayPieces),
      source: options.source || 'local-demo',
      state: 'pending',
    };
    this.garbageQueue.push(entry);
    return [{ ...entry, holeMasks: holeMasks.slice() }];
  }

  _bitCount(value) {
    let n = value >>> 0;
    let count = 0;
    while (n) {
      n &= n - 1;
      count += 1;
    }
    return count;
  }

  _activateDueGarbage() {
    const due = [];
    const pending = [];
    for (const entry of this.garbageQueue) {
      if (entry.dueAtPiece <= this.pieces) due.push(entry);
      else pending.push(entry);
    }
    this.garbageQueue = pending;
    const applied = [];
    for (const entry of due) {
      const inserted = insertGarbageRows(this.board, entry.holeMasks);
      this.board = inserted.board;
      if (inserted.overflow) {
        this.gameOver = true;
        this.topOutReason = 'garbage';
        this.topOuts += 1;
      }
      const active = {
        ...entry,
        holeMasks: entry.holeMasks.slice(),
        state: 'active',
        appliedAtPiece: this.pieces,
        overflow: inserted.overflow,
      };
      this.activatedGarbage.push(active);
      this.garbageLinesReceived += entry.lines;
      applied.push({ ...active, holeMasks: active.holeMasks.slice() });
    }
    this.garbageRevision = this.activatedGarbage.length;
    return applied;
  }

  apply(action) {
    if (this.gameOver) throw new Error('game is already over');
    const current = this.queue[0];
    const legal = this.legalActions(current, true);
    const wanted = actionKey(action);
    const chosen = legal.find((candidate) => candidate.useHold === !!action.useHold && actionKey(candidate) === wanted);
    if (!chosen) throw new Error(`illegal or unreachable action: ${wanted}`);

    const before = { combo: this.combo, b2b: this.b2b };
    if (action.useHold) {
      if (this.hold === null) {
        this.hold = current;
      } else {
        const oldHold = this.hold;
        this.hold = current;
        this.queue[0] = oldHold;
      }
    }

    const played = this.queue.shift();
    const result = place(this.board, chosen.cells, chosen.col, chosen.row, PIECE_ID[played]);
    const scored = scorePlacement(before, result, chosen.spin, this.rules);

    this.board = result.board;
    this.combo = scored.combo;
    this.b2b = scored.b2b;
    this.pieces += 1;
    this.lines += result.cleared;
    this.score += scored.points;
    this.attack += scored.attack;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    this.maxB2B = Math.max(this.maxB2B, this.b2b);
    if (chosen.spin) {
      this.spins += 1;
      const tSpin = chosen.spin.kind.startsWith('tspin');
      const allSpin = chosen.spin.kind.startsWith('all-spin');
      const mini = chosen.spin.full === false;
      if (tSpin) this.tSpins += 1;
      if (allSpin) this.allSpins += 1;
      if (mini) this.miniSpins += 1;
      if (result.cleared > 0) {
        this.spinClears += 1;
        if (tSpin) this.tSpinClears += 1;
      }
    }
    if (scored.perfectClear) this.perfectClears += 1;

    this.lastClear = { ...scored, spin: chosen.spin?.kind || null, piece: played, rows: result.clearedRows };
    this.history.push({ piece: played, points: scored.points, lines: result.cleared, spin: chosen.spin?.kind || null });
    if (this.history.length > 100) this.history.shift();

    const garbageApplied = this._activateDueGarbage();
    this._fillQueue(7);
    if (!this.gameOver) this._refreshGameOver();
    return {
      ...scored,
      placement: chosen,
      garbageApplied,
      gameOver: this.gameOver,
      topOutReason: this.topOutReason,
    };
  }
}
