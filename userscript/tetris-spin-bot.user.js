// ==UserScript==
// @name         Tetris Spin Lab Bot
// @namespace    https://github.com/139167/tetris-auto
// @version      1.0.0
// @description  Spin Lab planner in the page: T-spin / mini / All-Spin rules, lookahead 1-3, hold, No Hold & Invisible mods, speed control.
// @author       MMiter, Rupert Li
// @match        https://tetr.io/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

/*
 * Spin Lab meets the real web client.
 *
 *   lab/engine.js   rules: SRS+ kicks, spin detection, scoring, mods
 *   lab/planner.js  beam search, lookahead, spin slots, garbage lookahead
 *   lab/online-bot.js  canvas reading, NEXT-queue reading, input, panel
 *
 * Options in the panel: profile (balanced / score / survival / all-mini+ /
 * all-spin / weird), lookahead depth 1-3, spin rule, mods (No Hold, Invisible -
 * they combine), and a target pieces-per-minute.
 */

(function spinLabOnline(global) {
  'use strict';

// ─────────────────────────── lab/engine.js ───────────────────────────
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

const COLS = 10;
const ROWS = 20;
const PIECE_NAMES = Object.freeze(['I', 'J', 'L', 'O', 'S', 'T', 'Z']);
const PIECE_ID = Object.freeze({ I: 1, J: 2, L: 3, O: 4, S: 5, T: 6, Z: 7, G: 8 });
const ID_PIECE = Object.freeze({ 1: 'I', 2: 'J', 3: 'L', 4: 'O', 5: 'S', 6: 'T', 7: 'Z', 8: 'G' });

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

function cellsFor(name, rot) {
  const states = ROTATIONS[name];
  if (!states) throw new Error(`unknown piece: ${name}`);
  return states[((rot % 4) + 4) % 4];
}

function representativeRot(name, rot) {
  return REPRESENTATIVE[name][((rot % 4) + 4) % 4];
}

function pieceWidth(nameOrCells, maybeRot = 0) {
  const cells = typeof nameOrCells === 'string' ? cellsFor(nameOrCells, maybeRot) : nameOrCells;
  return Math.max(...cells.map(([x]) => x)) + 1;
}

function shapeSignature(nameOrCells, maybeRot = 0) {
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

const SPIN_RULES = Object.freeze([
  'standard',
  'all-mini',
  'all-mini-plus',
  'all-spin',
]);

function normalizeSpinRule(rule) {
  return SPIN_RULES.includes(rule) ? rule : 'standard';
}

/**
 * `allSpin` is kept as a compatibility alias for earlier callers:
 *   false -> standard, true -> all-spin.
 * New code should pass the explicit spinRule string.
 */
function resolveSpinRule(options = {}) {
  if (options.spinRule !== undefined) return normalizeSpinRule(options.spinRule);
  if (options.allSpin) return 'all-spin';
  return 'standard';
}

function emptyBoard(cols = COLS, rows = ROWS) {
  return new Uint8Array(cols * rows);
}

function cloneBoard(board) {
  return Uint8Array.from(board);
}

function collides(board, cells, x, y, cols = COLS, rows = ROWS) {
  for (const [cx, cy] of cells) {
    const px = x + cx;
    const py = y + cy;
    if (px < 0 || px >= cols || py >= rows) return true;
    if (py >= 0 && board[py * cols + px]) return true;
  }
  return false;
}

function dropY(board, cells, x, cols = COLS, rows = ROWS) {
  if (collides(board, cells, x, 0, cols, rows)) return -1;
  let y = 0;
  while (!collides(board, cells, x, y + 1, cols, rows)) y += 1;
  return y;
}

function place(board, cells, x, y, id, cols = COLS, rows = ROWS) {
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

function garbageMaskFromHoles(holes) {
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
function insertGarbageRows(board, holeMasks = []) {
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

function boardIsEmpty(board) {
  for (let i = 0; i < board.length; i += 1) if (board[i]) return false;
  return true;
}

function boardMetrics(board, cols = COLS, rows = ROWS) {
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
function tCentre(cells) {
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

function tSpinInfo(board, cells, col, row, kickIndex = 0) {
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

function isTSpin(board, cells, col, row) {
  return !!tSpinInfo(board, cells, col, row);
}

function isImmobile(board, name, rot, col, row) {
  const cells = cellsFor(name, rot);
  return (
    collides(board, cells, col - 1, row) &&
    collides(board, cells, col + 1, row) &&
    collides(board, cells, col, row + 1) &&
    collides(board, cells, col, row - 1)
  );
}

function detectSpin(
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

function actionKey(placement) {
  return `${placement.rot},${placement.col},${placement.row},${placement.spin ? placement.spin.kind : 'none'}`;
}

/**
 * Every landing reachable from spawn by moving, rotating with SRS+ kicks and
 * then hard-dropping. The BFS is what makes rotation-only cavities reachable.
 */
function placements(board, name, options = {}) {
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
function findSpinSlots(board) {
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
function findGeneralSpinSlots(board, options = {}) {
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

const DEFAULT_RULES = Object.freeze({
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
function scorePlacement(prev, result, spin, rules = DEFAULT_RULES) {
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

function mulberry32(seed) {
  let state = Number(seed) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class SevenBag {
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

const SCENARIO_NAMES = Object.freeze(Object.keys(SCENARIOS));

/**
 * Complete local game state used by the browser lab, simulations and trainer.
 */
class SpinLabGame {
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


// ─────────────────────────── lab/planner.js ───────────────────────────
/**
 * Lookahead spin planner.
 *
 * The planner combines three signals:
 *   1. the points/attack earned by the immediate clear (including B2B/combo),
 *   2. a board-quality heuristic that keeps the stack alive and flat, and
 *   3. an explicit "ready T-spin slot" feature that compensates the hole
 *      penalty of a deliberate overhang.
 *
 * A small beam over the hold choice and the next queue pieces lets the planner
 * build a T-shaped pocket one piece and cash it with the next piece rather than
 * needing a perfectly arranged test board.
 */

const DEFAULT_WEIGHTS = Object.freeze({
  // El-Tetris-style shape terms.
  landingHeight: -4.500158825082766,
  eroded: 3.4181268101392694,
  rowTransitions: -3.2178882868487753,
  colTransitions: -9.348695305445199,
  holes: -8.2,
  wellSums: -3.3855972247263626,
  maxHeight: -3,
  bumpiness: -0.3,
  aggregateHeight: -0.15,

  // Spin construction terms.
  spinSlot: 6,
  spinPartial: 0.3,
  spinCavity: 1.5,
  // Non-T immobile pockets used by All-Mini / All-Spin and "weird" spins.
  generalSlot: 4.5,
  generalCavity: 1.3,
  miniSlot: 1.8,

  // Conversion of immediate in-game rewards into heuristic units.
  pointWeight: 0.03,
  attackWeight: 0.25,
  futureDecay: 0.68,

  optionLimit: 16,
});

const PLANNER_PROFILES = Object.freeze({
  balanced: {
    label: '平衡',
    weights: { ...DEFAULT_WEIGHTS },
    depth: 2,
    spinRule: 'standard',
  },
  score: {
    label: '刷分',
    weights: {
      ...DEFAULT_WEIGHTS,
      pointWeight: 0.043,
      spinSlot: 7.5,
      spinPartial: 0.4,
      spinCavity: 1.8,
      futureDecay: 0.72,
      holes: -8.6,
      maxHeight: -3.3,
      optionLimit: 18,
    },
    depth: 2,
    spinRule: 'standard',
  },
  survival: {
    label: '生存',
    weights: {
      ...DEFAULT_WEIGHTS,
      pointWeight: 0.012,
      spinSlot: 2.5,
      spinPartial: 0,
      spinCavity: 0.5,
      futureDecay: 0.52,
      holes: -10,
      colTransitions: -10.2,
      maxHeight: -4.2,
      aggregateHeight: -0.3,
    },
    depth: 2,
    spinRule: 'standard',
  },
  allmini: {
    label: 'All-Mini+',
    weights: {
      ...DEFAULT_WEIGHTS,
      pointWeight: 0.032,
      spinSlot: 5,
      generalSlot: 3,
      miniSlot: 2.8,
      generalCavity: 1.1,
      futureDecay: 0.68,
      optionLimit: 16,
    },
    depth: 2,
    spinRule: 'all-mini-plus',
  },
  allspin: {
    label: 'All-Spin',
    weights: {
      ...DEFAULT_WEIGHTS,
      pointWeight: 0.038,
      spinSlot: 5,
      spinPartial: 0.3,
      spinCavity: 1.3,
      generalSlot: 5.5,
      generalCavity: 1.5,
      futureDecay: 0.7,
    },
    depth: 2,
    spinRule: 'all-spin',
  },
  weird: {
    label: '奇形 Spin',
    weights: {
      ...DEFAULT_WEIGHTS,
      pointWeight: 0.042,
      spinSlot: 4.5,
      spinPartial: 0.3,
      spinCavity: 1.3,
      generalSlot: 7,
      generalCavity: 1.8,
      futureDecay: 0.72,
      holes: -8.5,
      maxHeight: -3.3,
      optionLimit: 18,
    },
    depth: 2,
    spinRule: 'all-spin',
  },
});

const at = (board, x, y) =>
  x < 0 || x >= COLS || y < 0 || y >= ROWS ? 0 : board[y * COLS + x] ? 1 : 0;

/**
 * Board-only heuristic. Lower stacks, fewer holes/transitions and preserved
 * T-spin cavities score better.
 */
function evaluateBoard(board, weights = DEFAULT_WEIGHTS, context = {}) {
  const spinRule = normalizeSpinRule(context.spinRule);
  let holes = 0;
  let rowTransitions = 0;
  let colTransitions = 0;
  let wellSums = 0;
  let aggregateHeight = 0;
  const heights = new Array(COLS).fill(0);

  for (let y = 0; y < ROWS; y += 1) {
    let prev = 1;
    for (let x = 0; x < COLS; x += 1) {
      const cur = at(board, x, y);
      if (cur !== prev) rowTransitions += 1;
      prev = cur;
    }
    if (prev !== 1) rowTransitions += 1;
  }

  for (let x = 0; x < COLS; x += 1) {
    let prev = 0;
    let seen = false;
    for (let y = 0; y < ROWS; y += 1) {
      const cur = at(board, x, y);
      if (cur !== prev) colTransitions += 1;
      if (cur) {
        if (!seen) {
          seen = true;
          heights[x] = ROWS - y;
          aggregateHeight += heights[x];
        }
      } else if (seen) {
        holes += 1;
      }
      prev = cur;
    }
    if (prev !== 1) colTransitions += 1;
  }

  for (let x = 0; x < COLS; x += 1) {
    let depth = 0;
    for (let y = 0; y < ROWS; y += 1) {
      const empty = !at(board, x, y);
      const leftFilled = x === 0 ? true : !!at(board, x - 1, y);
      const rightFilled = x === COLS - 1 ? true : !!at(board, x + 1, y);
      if (empty && leftFilled && rightFilled) {
        depth += 1;
        wellSums += depth;
      } else {
        depth = 0;
      }
    }
  }

  let bumpiness = 0;
  for (let x = 0; x + 1 < COLS; x += 1) bumpiness += Math.abs(heights[x] - heights[x + 1]);
  const maxHeight = Math.max(...heights);
  const dangerousHeight = Math.max(0, maxHeight - 11);

  const wantsTSlots =
    weights.spinSlot !== 0 || weights.spinPartial !== 0 || weights.spinCavity !== 0;
  const wantsGeneralSlots =
    spinRule !== 'standard' &&
    ((weights.generalSlot || 0) !== 0 ||
      (weights.miniSlot || 0) !== 0 ||
      (weights.generalCavity || 0) !== 0);
  let readySlots = 0;
  let partialSlots = 0;
  let relievedCavityCells = 0;
  if (wantsTSlots) {
    const slots = findSpinSlots(board);
    const coveredCells = new Set();
    for (const slot of slots) {
      if (slot.ready) {
        readySlots += 1;
        slot.cellIndexes.forEach((index) => coveredCells.add(index));
      } else {
        partialSlots += 1;
      }
    }
    relievedCavityCells = coveredCells.size;
  }
  let generalReady = 0;
  let generalCavityCells = 0;
  if (wantsGeneralSlots) {
    const generalSlots = findGeneralSpinSlots(board, { spinRule });
    generalReady = generalSlots.length;
    const coveredCells = new Set();
    for (const slot of generalSlots) {
      slot.cellIndexes.forEach((index) => coveredCells.add(index));
    }
    generalCavityCells = coveredCells.size;
  }
  const generalSlotWeight =
    spinRule === 'all-spin' ? weights.generalSlot || 0 : weights.miniSlot || 0;

  const score =
    weights.rowTransitions * rowTransitions +
    weights.colTransitions * colTransitions +
    weights.holes * holes +
    weights.wellSums * wellSums +
    weights.maxHeight * maxHeight +
    (weights.dangerHeight ?? -5) * dangerousHeight * dangerousHeight +
    weights.bumpiness * bumpiness +
    (weights.aggregateHeight || 0) * aggregateHeight +
    (weights.spinSlot || 0) * readySlots +
    (weights.spinPartial || 0) * partialSlots +
    (weights.spinCavity || 0) * relievedCavityCells +
    generalSlotWeight * generalReady +
    (weights.generalCavity || 0) * generalCavityCells;

  return {
    score,
    holes,
    rowTransitions,
    colTransitions,
    wellSums,
    aggregateHeight,
    bumpiness,
    maxHeight,
    readySlots,
    partialSlots,
    relievedCavityCells,
    generalReady,
    generalCavityCells,
    spinRule,
  };
}

function boardKey(board) {
  let key = '';
  for (let i = 0; i < board.length; i += 1) key += String.fromCharCode(48 + board[i]);
  return key;
}

function clipWeights(base, override = {}) {
  return { ...base, ...override };
}

function immediateScore(state, result, spin, rules) {
  return scorePlacement({ combo: state.combo, b2b: state.b2b }, result, spin, rules);
}

function applyQueuedGarbageAfterLock(board, state, nextPieces) {
  const pending = state.garbageQueue || [];
  let nextBoard = board;
  let overflow = false;
  let lines = 0;
  const remaining = [];
  for (const entry of pending) {
    if (entry.dueAtPiece <= nextPieces) {
      const inserted = insertGarbageRows(nextBoard, entry.holeMasks);
      nextBoard = inserted.board;
      overflow = overflow || inserted.overflow;
      lines += entry.lines ?? entry.holeMasks.length;
    } else {
      remaining.push(entry);
    }
  }
  return { board: nextBoard, remaining, overflow, lines };
}

/**
 * Generate pruned first-level actions for a search state. Every action carries
 * its heuristic and immediate game reward so callers don't recompute them.
 */
function candidateActions(state, weights, rules) {
  const out = [];
  const current = state.queue[0];
  if (!current) return out;

  const append = (useHold, piece, placement, holdAfter) => {
    const result = { board: placement.board, cleared: placement.cleared };
    const scored = immediateScore(state, result, placement.spin, rules);
    const nextPieces = (state.pieces ?? 0) + 1;
    const garbage = applyQueuedGarbageAfterLock(
      placement.board,
      state,
      nextPieces,
    );
    const heuristic = evaluateBoard(garbage.board, weights, {
      spinRule: rules.spinRule,
    });
    const nextState = {
      board: garbage.board,
      pieces: nextPieces,
      garbageQueue: garbage.remaining,
      postGarbageOverflow: garbage.overflow,
      queue: state.queue.slice(1),
      hold: holdAfter,
      combo: scored.combo,
      b2b: scored.b2b,
    };
    out.push({
      useHold,
      played: piece,
      rot: placement.rot,
      internalRot: placement.internalRot,
      col: placement.col,
      row: placement.row,
      cells: placement.cells,
      path: placement.path,
      spin: placement.spin,
      cleared: placement.cleared,
      eroded: placement.eroded,
      scored,
      heuristic: heuristic.score,
      heuristicFeatures: heuristic,
      nextBoard: garbage.board,
      incomingGarbageLines: garbage.lines,
      postGarbageOverflow: garbage.overflow,
      nextState,
    });
  };

  const currentPlacements = placements(state.board, current, {
    spinRule: rules.spinRule,
  });
  for (const placement of currentPlacements) {
    append(false, current, placement, state.hold);
  }

  if (!rules.noHold && state.hold && state.hold !== current) {
    for (const placement of placements(state.board, state.hold, {
      spinRule: rules.spinRule,
    })) {
      append(true, state.hold, placement, current);
    }
  }

  const rank = (action) =>
    action.scored.points * weights.pointWeight +
    action.scored.attack * weights.attackWeight +
    action.heuristic +
    (action.spin ? 2 : 0) -
    (action.postGarbageOverflow ? 1e9 : 0);
  out.sort(
    (a, b) =>
      rank(b) - rank(a) ||
      b.scored.points - a.scored.points ||
      Number(!!b.spin) - Number(!!a.spin) ||
      a.col - b.col ||
      a.rot - b.rot,
  );

  const limit = Math.max(1, Math.min(out.length, weights.optionLimit || 18));
  const primary = out.slice(0, limit);
  if (state.hold !== null || rules.noHold) return primary;

  // Storing the first active piece changes only the hold slot. Add clones of
  // the strongest primary actions after pruning so the beam evaluates both
  // "keep hold empty" and "bank this piece" futures without halving diversity.
  return primary.concat(
    primary.slice(0, Math.min(6, primary.length)).map((action) => ({
      ...action,
      useHold: true,
      nextState: { ...action.nextState, hold: current },
    })),
  );
}

/**
 * Pick the next move.
 *
 * @param {object} observation {board, queue, hold, combo, b2b, rules}
 * @param {object} options {profile, depth, weights, allSpin, optionLimit}
 */
function chooseMove(observation, options = {}) {
  const profile = PLANNER_PROFILES[options.profile] || PLANNER_PROFILES.balanced;
  const observationRules = observation.rules || {};
  const optionRules = options.rules || {};
  const rules = { ...observationRules, ...optionRules };
  let spinRule = rules.spinRule;
  if (options.spinRule !== undefined) spinRule = options.spinRule;
  else if (optionRules.spinRule !== undefined) spinRule = optionRules.spinRule;
  else if (options.allSpin !== undefined) spinRule = options.allSpin ? 'all-spin' : 'standard';
  else if (spinRule === undefined) spinRule = rules.allSpin ? 'all-spin' : 'standard';
  rules.spinRule = normalizeSpinRule(spinRule);
  rules.allSpin = rules.spinRule === 'all-spin';
  rules.noHold = !!(rules.noHold ?? observation.holdEnabled === false);

  const weights = clipWeights(profile.weights, options.weights);
  weights.optionLimit = options.optionLimit ?? options.weights?.optionLimit ?? weights.optionLimit;
  const depth = Math.max(1, Math.min(3, Number(options.depth ?? profile.depth ?? 2)));
  const decay = weights.futureDecay ?? 0.62;
  const memo = new Map();
  let nodes = 0;

  const terminalHeuristic = (state) =>
    state.postGarbageOverflow
      ? -1e9
      : evaluateBoard(state.board, weights, { spinRule: rules.spinRule }).score;

  const continuation = (state, remaining) => {
    nodes += 1;
    if (state.postGarbageOverflow) return -1e9;
    if (!state.queue.length) return terminalHeuristic(state);
    const garbageKey = (state.garbageQueue || [])
      .map((entry) => `${entry.id}:${entry.dueAtPiece}`)
      .join(',');
    const key = `${remaining}|${state.pieces ?? 0}|${garbageKey}|${state.hold || '-'}|${state.queue.slice(0, remaining).join('')}|${state.combo}|${state.b2b}|${boardKey(state.board)}`;
    if (memo.has(key)) return memo.get(key);

    const actions = candidateActions(state, weights, rules);
    let best = -Infinity;
    if (!actions.length) {
      best = terminalHeuristic(state) - 10000;
    } else if (remaining <= 1) {
      for (const action of actions) {
        const value =
          action.scored.points * weights.pointWeight +
          action.scored.attack * weights.attackWeight +
          action.heuristic;
        if (value > best) best = value;
      }
    } else {
      for (const action of actions) {
        const reward =
          action.scored.points * weights.pointWeight +
          action.scored.attack * weights.attackWeight;
        const value = reward + decay * continuation(action.nextState, remaining - 1);
        if (value > best) best = value;
      }
    }
    memo.set(key, best);
    return best;
  };

  const rootState = {
    board: observation.board,
    pieces: observation.pieces ?? 0,
    garbageQueue: (observation.garbageQueue || []).map((entry) => ({
      ...entry,
      holeMasks: entry.holeMasks.slice(),
    })),
    queue: observation.queue.slice(),
    hold: rules.noHold ? null : (observation.hold ?? null),
    combo: observation.combo ?? -1,
    b2b: observation.b2b ?? 0,
  };
  if (!rootState.queue.length || observation.gameOver) return null;

  nodes += 1;
  const roots = candidateActions(rootState, weights, rules);
  if (!roots.length) return null;

  let best = null;
  let bestValue = -Infinity;
  for (const action of roots) {
    const reward =
      action.scored.points * weights.pointWeight +
      action.scored.attack * weights.attackWeight;
    let value;
    if (action.postGarbageOverflow) {
      value = reward + action.heuristic - 1e9;
    } else if (depth <= 1) {
      value = reward + action.heuristic;
    } else {
      value = reward + decay * continuation(action.nextState, depth - 1);
    }
    // Prefer an immediate spin on exact ties, then the safer board.
    const tie = (action.spin ? 0.001 : 0) + action.heuristic * 1e-6 - action.col * 1e-9;
    if (value + tie > bestValue) {
      bestValue = value + tie;
      best = action;
    }
  }

  return {
    ...best,
    expected: {
      points: best.scored.points,
      attack: best.scored.attack,
      cleared: best.scored.cleared,
      spin: best.spin?.kind || null,
      spinRule: rules.spinRule,
      noHold: rules.noHold,
      pieces: (rootState.pieces ?? 0) + 1,
      incomingGarbageLines: best.incomingGarbageLines,
      postGarbageOverflow: best.postGarbageOverflow,
      combo: best.scored.combo,
      b2b: best.scored.b2b,
      b2bApplied: best.scored.b2bApplied,
      perfectClear: best.scored.perfectClear,
      heuristic: best.heuristic,
      value: bestValue,
      depth,
      nodes,
    },
  };
}

function createPlanner(baseOptions = {}) {
  return {
    options: { ...baseOptions },
    choose(observation, override = {}) {
      return chooseMove(observation, { ...baseOptions, ...override });
    },
  };
}

function shadowRulesSignature(observation) {
  const rules = observation.rules || {};
  return JSON.stringify({
    spinRule:
      rules.spinRule ?? (rules.allSpin ? 'all-spin' : 'standard'),
    noHold: rules.noHold ?? observation.holdEnabled === false,
    invisible: !!rules.invisible,
    invisiblePeriodMs: rules.invisiblePeriodMs ?? null,
    invisibleFlashMs: rules.invisibleFlashMs ?? null,
    combo: rules.combo ?? true,
    b2b: rules.b2b ?? true,
    perfectClear: rules.perfectClear ?? true,
    pointScale: rules.pointScale ?? 1,
  });
}

/**
 * Shadow-board planner for piece-stream clients.
 *
 * On a new game it takes one initial-board snapshot, then ignores the client's
 * board on subsequent turns. Each planned placement is applied to the internal
 * board with the same SRS placement/line-clear code as the rules engine. The
 * client only has to keep supplying current piece, queue, hold, stats and
 * rules; board recognition is no longer part of the per-turn information path.
 *
 * `inspect()` deliberately returns a copy for tests and diagnostics.
 */
function createShadowPlanner(baseOptions = {}) {
  const planner = createPlanner(baseOptions);
  let memory = null;

  const resetMemory = (observation) => {
    const board = cloneBoard(observation.board || new Uint8Array(COLS * ROWS));
    const events = observation.garbageEvents || [];
    const highestEventId = events.reduce(
      (highest, event) => Math.max(highest, Number(event.id) || 0),
      0,
    );
    memory = {
      board,
      seed: observation.seed ?? null,
      scenario: observation.scenario ?? null,
      rulesSignature: shadowRulesSignature(observation),
      piecesAtPlan: null,
      beforeBoard: cloneBoard(board),
      lastGarbageId: Math.max(highestEventId, Number(observation.garbageRevision) || 0),
    };
  };

  const syncCommittedGarbage = (observation) => {
    const revision = Number(observation.garbageRevision) || 0;
    if (revision < memory.lastGarbageId) return false;
    if (revision === memory.lastGarbageId) return true;
    const events = observation.garbageEvents || [];
    for (let expectedId = memory.lastGarbageId + 1; expectedId <= revision; expectedId += 1) {
      const event = events.find((candidate) => candidate.id === expectedId);
      if (!event) return false;
      memory.board = insertGarbageRows(memory.board, event.holeMasks).board;
      memory.lastGarbageId = expectedId;
    }
    return true;
  };

  return {
    plan(observation, override = {}) {
      const pieces = observation.pieces ?? 0;
      const rulesSignature = shadowRulesSignature(observation);
      const identityChanged =
        memory &&
        (memory.seed !== (observation.seed ?? null) ||
          memory.scenario !== (observation.scenario ?? null) ||
          memory.rulesSignature !== rulesSignature);

      if (!memory || pieces === 0 || identityChanged || pieces < memory.piecesAtPlan) {
        resetMemory(observation);
      } else if (pieces === memory.piecesAtPlan) {
        // The same turn was planned again before the client committed it.
        memory.board = cloneBoard(memory.beforeBoard);
      } else if (pieces !== memory.piecesAtPlan + 1) {
        // An external move (or several) bypassed this planner. Shadow tracking
        // cannot reconstruct an unobserved placement, so recover once from the
        // supplied reset/snapshot and resume self-tracking on the next turn.
        resetMemory(observation);
      }

      if (memory.piecesAtPlan !== null && !syncCommittedGarbage(observation)) {
        // Garbage history was truncated or otherwise inconsistent. Treat the
        // supplied snapshot as a new baseline and resume shadow tracking.
        resetMemory(observation);
      }

      memory.beforeBoard = cloneBoard(memory.board);
      memory.piecesAtPlan = pieces;
      const action = planner.choose(
        { ...observation, board: cloneBoard(memory.board) },
        override,
      );
      if (action) {
        const cells =
          action.cells ||
          cellsFor(action.played, action.internalRot ?? action.rot);
        const result = place(
          memory.board,
          cells,
          action.col,
          action.row,
          PIECE_ID[action.played],
        );
        memory.board = result.board;
      }
      return action;
    },

    inspect() {
      if (!memory) return null;
      return {
        board: cloneBoard(memory.board),
        beforeBoard: cloneBoard(memory.beforeBoard),
        piecesAtPlan: memory.piecesAtPlan,
        lastGarbageId: memory.lastGarbageId,
        seed: memory.seed,
        scenario: memory.scenario,
        rulesSignature: memory.rulesSignature,
      };
    },

    reset() {
      memory = null;
    },
  };
}

/**
 * Apply a planner action through the engine's public game API. This helper is
 * shared by the simulator and is intentionally strict: an action must still be
 * legal after recomputing reachability in the engine.
 */
function applyPlannedAction(game, action) {
  // SpinLabGame.apply recomputes legalActions itself. The action's representative
  // rotation and spin kind are stable under that enumeration.
  return game.apply(action);
}



// ─────────────────────────── lab/online-bot.js ───────────────────────────
/**
 * Online bridge: runs the Spin Lab engine + planner against the real web client.
 *
 * It is concatenated after lab/engine.js and lab/planner.js by
 * scripts/build-spin-bot.mjs, so every engine function (cellsFor, placements,
 * chooseMove, PLANNER_PROFILES, SPIN_RULES ...) is in scope.
 *
 * Responsibilities:
 *   - read the playfield out of the WebGL canvas (same alpha model as the solo bot)
 *   - read the NEXT queue from the preview column on the right
 *   - feed chooseMove() an observation and turn its action into key presses
 *   - expose the Spin Lab options (profile, depth, spin rule, mods, speed) in a panel
 */

const SB_LS = 'tetrisSpinBot:';

const SB_KEYS = {
  left: ['ArrowLeft', 37],
  right: ['ArrowRight', 39],
  softDrop: ['ArrowDown', 40],
  hardDrop: ['Space', 32],
  rotateCW: ['ArrowUp', 38],
  rotateCCW: ['KeyZ', 90],
  hold: ['KeyC', 67],
};

const SB_PALETTE = {
  1: [82, 206, 172],
  2: [102, 82, 206],
  3: [206, 129, 82],
  4: [206, 197, 82],
  5: [128, 206, 82],
  6: [195, 82, 206],
  7: [206, 82, 89],
  8: [128, 128, 128],
};

const SB_DEFAULTS = {
  enabled: false,
  profile: 'balanced',
  depth: 2,
  spinRule: 'standard',
  noHold: false,
  invisible: false,
  targetPPM: 0,
  rect: null,
  palette: SB_PALETTE,
  background: [0, 0, 0],
  solidMin: 0.55,
  ghostMin: 0.08,
  maxResidual: 30,
  ghostMode: 'outline',
  outlineMin: 135,
  outlineRatio: 0.35,
  tickMs: 16,
  tapMs: 12,
  holdDelayMs: 60,
};

const sbLoad = (key, fallback) => {
  try {
    const raw = localStorage.getItem(SB_LS + key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
};
const sbSave = (key, value) => {
  try {
    localStorage.setItem(SB_LS + key, JSON.stringify(value));
  } catch {
    /* private mode */
  }
};

const sbSettings = { ...SB_DEFAULTS };
for (const key of Object.keys(SB_DEFAULTS)) {
  if (key === 'palette') continue;
  sbSettings[key] = sbLoad(key, SB_DEFAULTS[key]);
}
sbSettings.palette = { ...SB_PALETTE, ...(sbLoad('palette', {}) || {}) };

const sbState = {
  busy: false,
  pieces: 0,
  lines: 0,
  spins: 0,
  holds: 0,
  hold: null,
  startedAt: 0,
  status: 'idle',
  readMs: 0,
  tickMs: 0,
  pieceMs: 0,
  pieceStart: 0,
  mismatch: 0,
  lastAction: '—',
  waitingLock: null,
  queue: [],
  shadow: null,
  combo: -1,
  b2b: 0,
  lastDropAt: 0,
  unseen: 0,
};

const sbSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ------------------------------------------------------------------ vision

const sbCanvas = () =>
  document.querySelector('canvas#pixi') ||
  [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];

const sbGl = (cv) => {
  try {
    return cv.getContext('webgl2') || cv.getContext('webgl') || null;
  } catch {
    return null;
  }
};

const sbClassify = (r, g, b) => {
  const bg = sbSettings.background;
  let best = { kind: 'empty', id: 0, alpha: 0, residual: Infinity };
  for (const [id, color] of Object.entries(sbSettings.palette)) {
    let num = 0;
    let den = 0;
    for (let i = 0; i < 3; i += 1) {
      const c = color[i] - bg[i];
      num += ([r, g, b][i] - bg[i]) * c;
      den += c * c;
    }
    let alpha = den > 0 ? num / den : 0;
    alpha = Math.min(1, Math.max(0, alpha));
    let sq = 0;
    for (let i = 0; i < 3; i += 1) {
      const predicted = bg[i] + alpha * (color[i] - bg[i]);
      sq += ([r, g, b][i] - predicted) ** 2;
    }
    const residual = Math.sqrt(sq / 3);
    if (residual < best.residual - 1e-6 || (Math.abs(residual - best.residual) <= 1e-6 && alpha > best.alpha)) {
      const kind =
        residual > sbSettings.maxResidual
          ? 'empty'
          : alpha >= sbSettings.solidMin
            ? 'solid'
            : alpha >= sbSettings.ghostMin
              ? 'ghost'
              : 'empty';
      best = { kind, id: kind === 'empty' ? 0 : Number(id), alpha, residual };
    }
  }
  return best;
};

/** Read the playfield. Must run inside rAF (the GL buffer is cleared on composite). */
const sbReadBoard = (cv, gl, rect) =>
  new Promise((resolve) => {
    if (!gl) return resolve(null);
    requestAnimationFrame(() => {
      const { x, y, width, height } = rect;
      const w = Math.max(1, Math.round(width));
      const h = Math.max(1, Math.round(height));
      const glY = cv.height - Math.round(y) - h;
      if (x < 0 || glY < 0 || Math.round(x) + w > cv.width || glY + h > cv.height) return resolve(null);
      const buf = new Uint8Array(w * h * 4);
      try {
        gl.readPixels(Math.round(x), glY, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      } catch {
        return resolve(null);
      }

      const solid = new Uint8Array(COLS * ROWS);
      const ghost = new Uint8Array(COLS * ROWS);
      const useOutline = sbSettings.ghostMode === 'outline';
      const cellW = w / COLS;
      const cellH = h / ROWS;
      const radius = Math.max(1, Math.floor(Math.min(cellW, cellH) * 0.16));

      for (let row = 0; row < ROWS; row += 1) {
        for (let col = 0; col < COLS; col += 1) {
          const cx = Math.round((col + 0.5) * cellW);
          const cy = Math.round(h - (row + 0.5) * cellH);
          let sr = 0;
          let sg = 0;
          let sb = 0;
          let n = 0;
          for (let dy = -radius; dy <= radius; dy += 1) {
            for (let dx = -radius; dx <= radius; dx += 1) {
              const px = cx + dx;
              const py = cy + dy;
              if (px < 0 || px >= w || py < 0 || py >= h) continue;
              const i = (py * w + px) * 4;
              sr += buf[i];
              sg += buf[i + 1];
              sb += buf[i + 2];
              n += 1;
            }
          }
          if (!n) continue;
          const result = sbClassify(sr / n, sg / n, sb / n);
          const idx = row * COLS + col;
          if (result.kind === 'solid') {
            solid[idx] = result.id;
            continue;
          }
          if (useOutline) {
            // A ghost cell is a hollow square drawn just inside the cell border.
            // Sample a 1..4px band along the inside of the cell.
            const x0 = Math.round(col * cellW);
            const x1 = Math.round((col + 1) * cellW) - 1;
            const yTop = Math.round(h - (row + 1) * cellH);
            const yBot = Math.round(h - row * cellH) - 1;
            let hit = 0;
            let total = 0;
            for (let d = 1; d <= 4; d += 1) {
              for (let px = x0 + d; px <= x1 - d; px += 1) {
                total += 2;
                if (px >= 0 && px < w && yTop + d - 1 >= 0 && yTop + d - 1 < h) {
                  const i = ((yTop + d - 1) * w + px) * 4;
                  if (buf[i] > sbSettings.outlineMin && buf[i + 1] > sbSettings.outlineMin && buf[i + 2] > sbSettings.outlineMin) hit += 1;
                }
                if (px >= 0 && px < w && yBot - d + 1 >= 0 && yBot - d + 1 < h) {
                  const i = ((yBot - d + 1) * w + px) * 4;
                  if (buf[i] > sbSettings.outlineMin && buf[i + 1] > sbSettings.outlineMin && buf[i + 2] > sbSettings.outlineMin) hit += 1;
                }
              }
              for (let py = yTop + d; py <= yBot - d; py += 1) {
                total += 2;
                if (x0 + d - 1 >= 0 && x0 + d - 1 < w && py >= 0 && py < h) {
                  const i = (py * w + x0 + d - 1) * 4;
                  if (buf[i] > sbSettings.outlineMin && buf[i + 1] > sbSettings.outlineMin && buf[i + 2] > sbSettings.outlineMin) hit += 1;
                }
                if (x1 - d + 1 >= 0 && x1 - d + 1 < w && py >= 0 && py < h) {
                  const i = (py * w + x1 - d + 1) * 4;
                  if (buf[i] > sbSettings.outlineMin && buf[i + 1] > sbSettings.outlineMin && buf[i + 2] > sbSettings.outlineMin) hit += 1;
                }
              }
            }
            if (total > 0 && hit / total >= sbSettings.outlineRatio) ghost[idx] = 8;
          } else if (result.kind === 'ghost') {
            ghost[idx] = result.id;
          }
        }
      }
      resolve({ solid, ghost });
    });
  });

/** Fit the ghost silhouette to a piece. Four cells, exact match. */
const sbIdentify = (ghost) => {
  const cells = [];
  for (let y = 0; y < ROWS; y += 1) for (let x = 0; x < COLS; x += 1) if (ghost[y * COLS + x]) cells.push([x, y]);
  if (cells.length !== 4) return null;

  let best = null;
  for (const name of PIECE_NAMES) {
    for (let rot = 0; rot < 4; rot += 1) {
      const shape = cellsFor(name, rot);
      const w = Math.max(...shape.map((c) => c[0])) + 1;
      for (let col = 0; col + w <= COLS; col += 1) {
        for (let top = 0; top < ROWS; top += 1) {
          let matched = 0;
          const used = new Set();
          for (const [cx, cy] of shape) {
            const x = col + cx;
            const y = top + cy;
            if (y >= ROWS) continue;
            if (ghost[y * COLS + x]) {
              matched += 1;
              used.add(y * COLS + x);
            }
          }
          if (matched < 4) continue;
          const extras = cells.length - used.size;
          const score = matched - 0.5 * extras;
          if (!best || score > best.score) {
            best = { name, rot: representativeRot(name, rot), col, row: top, matched, extras, score };
          }
        }
      }
    }
  }
  return best && best.matched === 4 && best.extras === 0 ? best : null;
};

/** Find the opaque active piece above the ghost, and return its top row. */
const sbActiveRow = (solid, piece) => {
  const shape = cellsFor(piece.name, piece.rot);
  const id = PIECE_ID[piece.name];
  let best = null;
  let mostVisible = 0;
  for (let y = -2; y <= piece.row; y += 1) {
    let visible = 0;
    const fits = shape.every(([cx, cy]) => {
      const py = y + cy;
      if (py < 0) return true;
      visible += 1;
      return py < ROWS && solid[py * COLS + piece.col + cx] === id;
    });
    if (fits && visible > mostVisible) {
      best = y;
      mostVisible = visible;
      if (visible === 4) break;
    }
  }
  return best;
};

const sbStripActive = (solid, piece) => {
  const board = Uint8Array.from(solid);
  const y = sbActiveRow(solid, piece);
  if (y !== null) {
    for (const [cx, cy] of cellsFor(piece.name, piece.rot)) {
      if (y + cy >= 0) board[(y + cy) * COLS + piece.col + cx] = 0;
    }
  }
  return board;
};

/** Discard cells that cannot exist (not connected to the floor). */
const sbDropFloating = (board) => {
  const keep = new Uint8Array(board.length);
  const stack = [];
  for (let x = 0; x < COLS; x += 1) {
    const idx = (ROWS - 1) * COLS + x;
    if (board[idx]) {
      keep[idx] = 1;
      stack.push([x, ROWS - 1]);
    }
  }
  while (stack.length) {
    const [x, y] = stack.pop();
    for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
      if (nx < 0 || nx >= COLS || ny < 0 || ny >= ROWS) continue;
      const idx = ny * COLS + nx;
      if (!board[idx] || keep[idx]) continue;
      keep[idx] = 1;
      stack.push([nx, ny]);
    }
  }
  const out = new Uint8Array(board.length);
  for (let i = 0; i < board.length; i += 1) if (board[i] && keep[i]) out[i] = board[i];
  return out;
};

// ------------------------------------------------------------------- queue

/**
 * Read the NEXT preview column.
 *
 * The previews are drawn as solid blocks in the piece colour to the right of the
 * playfield. We take the right-hand band, find the row bands that contain
 * piece-coloured pixels, and name each band by the dominant palette colour.
 */
const sbReadQueue = (cv, gl, rect) =>
  new Promise((resolve) => {
    requestAnimationFrame(() => {
      const x0 = Math.max(0, Math.round(rect.x + rect.width * 1.03));
      const x1 = Math.min(cv.width, Math.round(rect.x + rect.width * 1.78));
      const y0 = Math.max(0, Math.round(rect.y));
      const y1 = Math.min(cv.height, Math.round(rect.y + rect.height * 0.80));
      const w = x1 - x0;
      const h = y1 - y0;
      if (w < 16 || h < 32) return resolve([]);
      const buf = new Uint8Array(w * h * 4);
      try {
        gl.readPixels(x0, cv.height - y1, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      } catch {
        return resolve([]);
      }

      const rowHits = new Int32Array(h);
      const rowIds = new Array(h).fill(null);
      for (let row = 0; row < h; row += 1) {
        const counts = new Map();
        let hits = 0;
        for (let x = 0; x < w; x += 1) {
          const i = ((h - 1 - row) * w + x) * 4;
          const c = sbClassify(buf[i], buf[i + 1], buf[i + 2]);
          if (c.kind === 'solid' && c.id > 0) {
            hits += 1;
            counts.set(c.id, (counts.get(c.id) || 0) + 1);
          }
        }
        rowHits[row] = hits;
        if (hits > 2) {
          let bestId = 0;
          let bestN = 0;
          for (const [id, n] of counts) if (n > bestN) { bestN = n; bestId = id; }
          rowIds[row] = bestId;
        }
      }

      const bands = [];
      let start = -1;
      for (let i = 0; i <= h; i += 1) {
        const on = i < h && rowHits[i] > 2;
        if (on && start < 0) start = i;
        if (!on && start >= 0) {
          if (i - start >= 4) bands.push([start, i - 1]);
          start = -1;
        }
      }

      const names = [];
      for (const [a, b] of bands) {
        const counts = new Map();
        for (let row = a; row <= b; row += 1) {
          if (rowIds[row]) counts.set(rowIds[row], (counts.get(rowIds[row]) || 0) + 1);
        }
        let bestId = 0;
        let bestN = 0;
        for (const [id, n] of counts) if (n > bestN) { bestN = n; bestId = id; }
        if (bestId >= 1 && bestId <= PIECE_NAMES.length) names.push(PIECE_NAMES[bestId - 1]);
      }
      resolve(names);
    });
  });

// ------------------------------------------------------------------ input

const sbFire = (code, keyCode, key, type) => {
  const event = new KeyboardEvent(type, { code, key, bubbles: true, cancelable: true, composed: true });
  Object.defineProperty(event, 'keyCode', { get: () => keyCode });
  Object.defineProperty(event, 'which', { get: () => keyCode });
  document.body.dispatchEvent(event);
};

const sbTap = async (action) => {
  const [code, keyCode] = SB_KEYS[action];
  const key = code === 'Space' ? ' ' : code.startsWith('Key') ? code.slice(3).toLowerCase() : code;
  sbFire(code, keyCode, key, 'keydown');
  await sbSleep(sbSettings.tapMs);
  sbFire(code, keyCode, key, 'keyup');
};

// ------------------------------------------------------------------ layout

const sbGuessRect = (cv) => {
  const height = Math.round(cv.height * 0.511);
  const width = Math.round(height / 2);
  return { x: Math.round((cv.width - width) / 2), y: Math.round((cv.height - height) / 2), width, height };
};
const sbRect = () => sbSettings.rect || (sbCanvas() ? sbGuessRect(sbCanvas()) : null);

// --------------------------------------------------------------- execution

const sbSame = (a, b) => {
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
};

/**
 * Run the planner and press the keys.
 *
 * Returns after the action is committed (or the piece is left alone).
 */
async function sbStep(cv, gl, rect) {
  const board = await sbReadBoard(cv, gl, rect);
  if (!board) return;
  const t0 = performance.now();
  const piece = sbIdentify(board.ghost);
  if (!piece) {
    sbState.status = 'waiting for a piece';
    sbState.pieceStart = 0;
    return;
  }
  if (!sbState.pieceStart) sbState.pieceStart = performance.now();

  const settled = sbDropFloating(sbStripActive(board.solid, piece));

  // Waiting for the previous drop to appear on the board?
  if (sbState.waitingLock) {
    if (!sbSame(settled, sbState.waitingLock.board)) {
      sbState.status = 'verifying lock…';
      return;
    }
    const cleared = sbState.waitingLock.cleared;
    sbState.lines += cleared;
    if (cleared > 0) sbState.combo = sbState.combo < 0 ? 0 : sbState.combo + 1;
    else sbState.combo = -1;
    sbState.pieces += 1;
    sbState.waitingLock = null;
  }

  if (sbState.pieces === 0 && settled.every((v) => !v)) sbState.hold = null;

  const next = await sbReadQueue(cv, gl, rect);
  sbState.queue = next;

  const planningBoard = sbSettings.invisible && sbState.shadow ? sbState.shadow : settled;
  const queue = [piece.name, ...next].slice(0, 1 + Math.max(1, sbSettings.depth));
  const observation = {
    board: planningBoard,
    queue,
    hold: sbSettings.noHold ? null : sbState.hold,
    combo: sbState.combo,
    b2b: sbState.b2b,
    pieces: sbState.pieces,
    rules: { spinRule: sbSettings.spinRule, noHold: sbSettings.noHold },
  };

  let action;
  try {
    action = chooseMove(observation, {
      profile: sbSettings.profile,
      depth: sbSettings.depth,
      spinRule: sbSettings.spinRule,
      rules: { spinRule: sbSettings.spinRule, noHold: sbSettings.noHold },
    });
  } catch (err) {
    sbState.status = `planner error: ${err.message}`;
    return;
  }
  if (!action) {
    sbState.status = 'no legal placement';
    return;
  }

  sbState.lastAction = `${action.played}${action.spin ? ' SPIN' : ''} → rot ${action.rot} col ${action.col}`;

  if (action.useHold && !sbSettings.noHold) {
    await sbTap('hold');
    sbState.holds += 1;
    sbState.hold = piece.name;
    await sbSleep(sbSettings.holdDelayMs);
    sbState.status = `hold → ${action.played}`;
    return;
  }

  // Replay the planner's path from the spawn state.
  for (const step of action.path || []) {
    if (step.move) await sbTap(step.move > 0 ? 'right' : 'left');
    else if (step.rotate) await sbTap(step.rotate === 1 ? 'rotateCW' : 'rotateCCW');
  }

  // Confirm the ghost is on the planned (rot, col) before the drop.
  const after = await sbReadBoard(cv, gl, rect);
  const now = after && sbIdentify(after.ghost);
  if (!now || now.name !== piece.name) {
    sbState.status = 'piece vanished before drop';
    return;
  }
  if (now.rot !== action.rot || now.col !== action.col) {
    // one correction attempt
    if (now.rot !== action.rot) {
      const cw = (action.rot - now.rot + 4) % 4;
      await sbTap(cw <= 2 ? 'rotateCW' : 'rotateCCW');
      if (cw === 2) await sbTap('rotateCW');
    }
    if (now.col !== action.col) {
      const d = action.col - now.col;
      for (let i = 0; i < Math.abs(d); i += 1) await sbTap(d > 0 ? 'right' : 'left');
    }
    const check = await sbReadBoard(cv, gl, rect);
    const c2 = check && sbIdentify(check.ghost);
    if (!c2 || c2.rot !== action.rot || c2.col !== action.col) {
      sbState.status = 'not aligned — left to fall';
      sbState.mismatch += 1;
      return;
    }
  }

  await sbTap('hardDrop');

  const id = PIECE_ID[piece.name];
  const result = place(settled, cellsFor(piece.name, action.rot), action.col, action.row, id);
  sbState.waitingLock = { board: result.board, cleared: action.cleared };
  sbState.lastDropAt = performance.now();
  sbState.pieceMs = Math.round(performance.now() - sbState.pieceStart);
  sbState.pieceStart = 0;
  if (action.spin) sbState.spins += 1;
  if (sbSettings.invisible) sbState.shadow = result.board;
}

// ------------------------------------------------------------------- loop

let sbTimer = 0;

async function sbTick() {
  if (!sbSettings.enabled || sbState.busy) return;
  const cv = sbCanvas();
  if (!cv) return;
  const gl = sbGl(cv);
  if (!gl) {
    sbState.status = 'no webgl';
    return;
  }
  const rect = sbRect();
  if (!rect) return;

  sbState.busy = true;
  const started = performance.now();
  try {
    await sbStep(cv, gl, rect);
  } catch (err) {
    sbState.status = `error: ${err && err.message ? err.message : err}`;
  } finally {
    sbState.tickMs = Math.round(performance.now() - started);
    sbState.busy = false;
  }
}

function sbToggle() {
  sbSettings.enabled = !sbSettings.enabled;
  sbSave('enabled', sbSettings.enabled);
  if (sbSettings.enabled) {
    sbState.startedAt = performance.now();
    sbState.pieces = 0;
    sbState.lines = 0;
    sbState.spins = 0;
    sbState.holds = 0;
    sbState.hold = null;
    sbState.shadow = null;
    sbState.waitingLock = null;
    sbState.combo = -1;
    sbState.status = 'starting';
  } else {
    sbState.status = 'stopped';
  }
  sbRefreshPanel();
}

// --------------------------------------------------------------------- UI

let sbPanel = null;
let sbCalibration = null;

const sbStyle = document.createElement('style');
sbStyle.textContent = `
  #tsb-spin-panel{position:fixed;left:12px;bottom:12px;z-index:2147483646;font:12px/1.5 ui-monospace,Menlo,monospace;
    background:rgba(10,10,18,.93);color:#dfe3f0;border:1px solid #2b2b45;border-radius:8px;padding:10px 12px;
    width:238px;box-shadow:0 6px 22px rgba(0,0,0,.5);user-select:none;max-height:92vh;overflow:auto}
  #tsb-spin-panel h1{margin:0 0 6px;font-size:12px;letter-spacing:.12em;color:#7fd1ff;font-weight:600}
  #tsb-spin-panel .row{display:flex;justify-content:space-between;gap:10px}
  #tsb-spin-panel label{display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:4px}
  #tsb-spin-panel select,#tsb-spin-panel input[type=number]{background:#1b1b2c;color:#dfe3f0;border:1px solid #3a3a5c;
    border-radius:4px;font:inherit;padding:2px 4px}
  #tsb-spin-panel input[type=number]{width:70px}
  #tsb-spin-panel .mods{display:flex;gap:12px;margin-top:6px}
  #tsb-spin-panel .mods label{justify-content:flex-start}
  #tsb-spin-panel button{margin-top:7px;width:100%;padding:5px 8px;border-radius:5px;border:1px solid #3a3a5c;
    background:#1b1b2c;color:#dfe3f0;font:inherit;cursor:pointer}
  #tsb-spin-panel button:hover{background:#25253c}
  #tsb-spin-panel .on{background:#1f4d33;border-color:#2f7a4f}
  #tsb-spin-panel hr{border:0;border-top:1px solid #26263c;margin:7px 0}
  #tsb-spin-cal{position:fixed;inset:0;z-index:2147483645;display:none;cursor:crosshair;background:rgba(0,0,0,.35)}
  #tsb-spin-cal .box{position:absolute;border:2px solid #7fd1ff;background:rgba(127,209,255,.12);display:none}
  #tsb-spin-cal .hint{position:fixed;left:50%;top:16px;transform:translateX(-50%);color:#cfe8ff;
    font:13px ui-monospace,monospace;background:rgba(0,0,0,.7);padding:6px 12px;border-radius:6px}
`;
document.head
  ? document.head.appendChild(sbStyle)
  : document.addEventListener('DOMContentLoaded', () => document.head.appendChild(sbStyle), { once: true });

function sbEnsurePanel() {
  if (sbPanel || !document.body) return;
  sbPanel = document.createElement('div');
  sbPanel.id = 'tsb-spin-panel';
  const profileOptions = Object.entries(PLANNER_PROFILES)
    .map(([key, profile]) => `<option value="${key}">${profile.label} (${key})</option>`)
    .join('');
  const spinOptions = SPIN_RULES.map((rule) => `<option value="${rule}">${rule}</option>`).join('');
  sbPanel.innerHTML = `
    <h1>SPIN LAB · TETRIS BOT</h1>
    <div class="row"><span>status</span><b id="sb-status">idle</b></div>
    <div class="row"><span>pieces / lines</span><b id="sb-count">0 / 0</b></div>
    <div class="row"><span>spins / holds</span><b id="sb-spins">0 / 0</b></div>
    <div class="row"><span>hold</span><b id="sb-hold">–</b></div>
    <div class="row"><span>queue</span><b id="sb-queue">–</b></div>
    <div class="row"><span>last action</span><b id="sb-last">–</b></div>
    <div class="row"><span>tick / piece</span><b id="sb-perf">0 / 0 ms</b></div>
    <hr />
    <label>策略 <select id="sb-profile">${profileOptions}</select></label>
    <label>前瞻 <select id="sb-depth"><option value="1">1</option><option value="2">2</option><option value="3">3</option></select></label>
    <label>Spin 规则 <select id="sb-spin">${spinOptions}</select></label>
    <div class="mods">
      <label><input type="checkbox" id="sb-nohold" /> No Hold</label>
      <label><input type="checkbox" id="sb-invisible" /> Invisible</label>
    </div>
    <label>速度 <input type="number" id="sb-ppm" min="0" step="10" /> 块/分（0=不限）</label>
    <button id="sb-toggle">start (F2)</button>
    <button id="sb-calibrate">calibrate playfield (F3)</button>
    <button id="sb-visual">apply visual settings</button>
  `;
  document.body.appendChild(sbPanel);

  sbPanel.querySelector('#sb-profile').value = sbSettings.profile;
  sbPanel.querySelector('#sb-depth').value = String(sbSettings.depth);
  sbPanel.querySelector('#sb-spin').value = sbSettings.spinRule;
  sbPanel.querySelector('#sb-nohold').checked = !!sbSettings.noHold;
  sbPanel.querySelector('#sb-invisible').checked = !!sbSettings.invisible;
  sbPanel.querySelector('#sb-ppm').value = String(sbSettings.targetPPM || 0);

  sbPanel.querySelector('#sb-profile').addEventListener('change', (e) => {
    sbSettings.profile = e.target.value;
    sbSave('profile', sbSettings.profile);
  });
  sbPanel.querySelector('#sb-depth').addEventListener('change', (e) => {
    sbSettings.depth = Number(e.target.value) || 2;
    sbSave('depth', sbSettings.depth);
  });
  sbPanel.querySelector('#sb-spin').addEventListener('change', (e) => {
    sbSettings.spinRule = e.target.value;
    sbSave('spinRule', sbSettings.spinRule);
  });
  sbPanel.querySelector('#sb-nohold').addEventListener('change', (e) => {
    sbSettings.noHold = e.target.checked;
    sbSave('noHold', sbSettings.noHold);
  });
  sbPanel.querySelector('#sb-invisible').addEventListener('change', (e) => {
    sbSettings.invisible = e.target.checked;
    sbState.shadow = sbSettings.invisible
      ? (sbState.shadow || null)
      : null;
    sbSave('invisible', sbSettings.invisible);
  });
  sbPanel.querySelector('#sb-ppm').addEventListener('change', (e) => {
    sbSettings.targetPPM = Math.max(0, Number(e.target.value) || 0);
    sbSave('targetPPM', sbSettings.targetPPM);
  });
  sbPanel.querySelector('#sb-toggle').addEventListener('click', sbToggle);
  sbPanel.querySelector('#sb-calibrate').addEventListener('click', sbStartCalibration);
  sbPanel.querySelector('#sb-visual').addEventListener('click', sbApplyVisual);
}

function sbRefreshPanel() {
  if (!sbPanel) return;
  const s = sbState;
  sbPanel.querySelector('#sb-status').textContent = s.status;
  sbPanel.querySelector('#sb-count').textContent = `${s.pieces} / ${s.lines}`;
  sbPanel.querySelector('#sb-spins').textContent = `${s.spins} / ${s.holds}`;
  sbPanel.querySelector('#sb-hold').textContent = s.hold || '–';
  sbPanel.querySelector('#sb-queue').textContent = s.queue.length ? s.queue.join(' ') : '–';
  sbPanel.querySelector('#sb-last').textContent = s.lastAction;
  sbPanel.querySelector('#sb-perf').textContent = `${s.tickMs} / ${s.pieceMs} ms`;
  const button = sbPanel.querySelector('#sb-toggle');
  button.textContent = sbSettings.enabled ? 'stop (F2)' : 'start (F2)';
  button.classList.toggle('on', sbSettings.enabled);
}

function sbApplyVisual() {
  const set = (id, value) => {
    const el = document.querySelector('#' + id);
    if (!el) return false;
    el.value = String(value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  };
  const ok = [set('video_boardopacity', 1), set('video_gridopacity', 0), set('video_shadowopacity', 1)].filter(Boolean).length;
  sbState.status = ok ? 'visual settings applied' : 'open CONFIG first, then retry';
  sbRefreshPanel();
}

function sbStartCalibration() {
  if (sbSettings.enabled) sbToggle();
  if (sbCalibration) {
    sbCalibration.remove();
    sbCalibration = null;
    return;
  }
  sbCalibration = document.createElement('div');
  sbCalibration.id = 'tsb-spin-cal';
  sbCalibration.innerHTML = '<div class="box"></div><div class="hint">drag a box around the 10x20 playfield · Esc to cancel</div>';
  document.body.appendChild(sbCalibration);
  sbCalibration.style.display = 'block';
  const box = sbCalibration.querySelector('.box');
  let sx = 0;
  let sy = 0;
  let dragging = false;

  const onDown = (e) => {
    dragging = true;
    sx = e.clientX;
    sy = e.clientY;
    box.style.display = 'block';
    box.style.left = `${sx}px`;
    box.style.top = `${sy}px`;
    box.style.width = '0px';
    box.style.height = '0px';
  };
  const onMove = (e) => {
    if (!dragging) return;
    box.style.left = `${Math.min(sx, e.clientX)}px`;
    box.style.top = `${Math.min(sy, e.clientY)}px`;
    box.style.width = `${Math.abs(e.clientX - sx)}px`;
    box.style.height = `${Math.abs(e.clientY - sy)}px`;
  };
  const finish = (e) => {
    if (!dragging) return;
    dragging = false;
    const cv = sbCanvas();
    const scaleX = cv ? cv.width / cv.clientWidth : 1;
    const scaleY = cv ? cv.height / cv.clientHeight : 1;
    const x = Math.min(sx, e.clientX);
    const y = Math.min(sy, e.clientY);
    const w = Math.abs(e.clientX - sx);
    const h = Math.abs(e.clientY - sy);
    if (w > 40 && h > 80) {
      sbSettings.rect = {
        x: Math.round(x * scaleX),
        y: Math.round(y * scaleY),
        width: Math.round(w * scaleX),
        height: Math.round(h * scaleY),
      };
      sbSave('rect', sbSettings.rect);
      sbState.status = `calibrated ${sbSettings.rect.width}x${sbSettings.rect.height}`;
    }
    sbCalibration.remove();
    sbCalibration = null;
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      sbCalibration.remove();
      sbCalibration = null;
    }
  };
  sbCalibration.addEventListener('mousedown', onDown);
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', finish);
  window.addEventListener('keydown', onKey, true);
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'F2') {
    e.preventDefault();
    sbToggle();
  } else if (e.key === 'F3') {
    e.preventDefault();
    sbStartCalibration();
  } else if (e.key === 'F4') {
    e.preventDefault();
    sbState.startedAt = performance.now();
    sbState.pieces = 0;
    sbState.lines = 0;
    sbState.spins = 0;
    sbRefreshPanel();
  }
}, true);

// ------------------------------------------------------------------ boot

function sbBoot() {
  sbEnsurePanel();
  sbRefreshPanel();
  clearInterval(sbTimer);
  sbTimer = setInterval(async () => {
    await sbTick();
    sbRefreshPanel();
  }, sbSettings.tickMs);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', sbBoot, { once: true });
else sbBoot();

// exposed for debugging / automated tests
window.__tetrisSpinBot = {
  settings: sbSettings,
  state: sbState,
  toggle: sbToggle,
  refresh: sbRefreshPanel,
  step: sbTick,
  readQueue: sbReadQueue,
  readBoard: sbReadBoard,
  identify: sbIdentify,
  engine: { chooseMove, placements, PLANNER_PROFILES, SPIN_RULES },
};

})(typeof globalThis !== 'undefined' ? globalThis : this);
