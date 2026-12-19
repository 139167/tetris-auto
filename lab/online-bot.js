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
