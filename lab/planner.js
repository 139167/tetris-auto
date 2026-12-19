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

import {
  COLS,
  ROWS,
  PIECE_ID,
  actionKey,
  cellsFor,
  cloneBoard,
  findGeneralSpinSlots,
  findSpinSlots,
  insertGarbageRows,
  normalizeSpinRule,
  place,
  placements,
  scorePlacement,
} from './engine.js';

export const DEFAULT_WEIGHTS = Object.freeze({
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

export const PLANNER_PROFILES = Object.freeze({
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
export function evaluateBoard(board, weights = DEFAULT_WEIGHTS, context = {}) {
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
export function chooseMove(observation, options = {}) {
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

export function createPlanner(baseOptions = {}) {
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
export function createShadowPlanner(baseOptions = {}) {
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
export function applyPlannedAction(game, action) {
  // SpinLabGame.apply recomputes legalActions itself. The action's representative
  // rotation and spin kind are stable under that enumeration.
  return game.apply(action);
}

export { actionKey, cellsFor, PIECE_ID };
