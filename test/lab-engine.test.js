import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  COLS,
  DEFAULT_RULES,
  PIECE_NAMES,
  ROWS,
  SevenBag,
  SpinLabGame,
  detectSpin,
  emptyBoard,
  garbageMaskFromHoles,
  insertGarbageRows,
  placements,
  scorePlacement,
  tSpinInfo,
} from '../lab/engine.js';

function boardFrom(rows) {
  const board = emptyBoard();
  rows.forEach((line, y) => {
    for (let x = 0; x < COLS; x += 1) if (line[x] === '#') board[y * COLS + x] = 8;
  });
  return board;
}

describe('spin lab engine: randomizer and placement search', () => {
  it('produces each tetromino exactly once per 7-bag', () => {
    const bag = new SevenBag(123);
    for (let round = 0; round < 4; round += 1) {
      const pieces = Array.from({ length: 7 }, () => bag.next()).sort();
      assert.deepEqual(pieces, PIECE_NAMES.slice().sort());
    }
  });

  it('finds a full T-spin double that is only reachable by rotating into the overhang', () => {
    const game = new SpinLabGame({ scenario: 'tsd' });
    const spins = placements(game.board, 'T').filter((placement) => placement.spin);
    assert.equal(spins.length > 0, true);
    const tsd = spins.find((placement) => placement.cleared === 2 && placement.spin.kind === 'tspin');
    assert.ok(tsd, 'expected a reachable full T-spin double');
    assert.equal(tsd.rot, 1);
    assert.equal(tsd.col, 4);
    assert.equal(tsd.row, 17);
    assert.ok(tsd.path.some((step) => step.rotate));
  });

  it('does not include flat-drop-only placements for a closed spin pocket', () => {
    const game = new SpinLabGame({ scenario: 'tsd' });
    const first = game.legalActions().find((action) => action.useHold === false && action.cleared === 2 && action.spin);
    assert.ok(first);
    assert.ok(first.path.at(-1).rotate !== undefined || first.path.some((step) => step.rotate));
  });
});

describe('spin lab engine: spin classification', () => {
  it('uses front-corner occupancy to separate T-spins from T-spin minis', () => {
    const board = emptyBoard();
    const cells = [
      [1, 0],
      [0, 1],
      [1, 1],
      [2, 1],
    ];
    const col = 3;
    const row = 5;
    // Centre is (4,6). Front corners for rot-0 are (3,5) and (5,5).
    board[5 * COLS + 3] = 8; // front-left
    board[7 * COLS + 3] = 8; // back-left
    board[7 * COLS + 5] = 8; // back-right
    assert.equal(tSpinInfo(board, cells, col, row).kind, 'tspin-mini');
    board[5 * COLS + 5] = 8; // front-right
    assert.equal(tSpinInfo(board, cells, col, row).kind, 'tspin');
  });

  it('distinguishes All-Mini, All-Mini+ and All-Spin for non-T immobile rotations', () => {
    const board = emptyBoard();
    const o = [
      [1, 0],
      [2, 0],
      [1, 1],
      [2, 1],
    ];
    const col = 4;
    const row = 5;
    for (const x of [4, 5]) {
      board[4 * COLS + x] = 8;
      board[7 * COLS + x] = 8;
    }
    for (const y of [5, 6]) {
      board[y * COLS + 3] = 8;
      board[y * COLS + 6] = 8;
    }
    assert.equal(detectSpin(board, 'O', 0, col, row, { allSpin: false }), null);
    assert.equal(
      detectSpin(board, 'O', 0, col, row, { spinRule: 'all-mini' })?.kind,
      'all-spin-mini',
    );
    assert.equal(
      detectSpin(board, 'O', 0, col, row, { spinRule: 'all-mini-plus' })?.kind,
      'all-spin-mini',
    );
    assert.equal(
      detectSpin(board, 'O', 0, col, row, { spinRule: 'all-spin' })?.kind,
      'all-spin',
    );
  });

  it('finds rotation-reachable weird spins for S under All-Spin', () => {
    const game = new SpinLabGame({ scenario: 'sspin', rules: { spinRule: 'all-spin' } });
    const standard = placements(game.board, 'S', { spinRule: 'standard' });
    assert.equal(standard.some((placement) => placement.spin), false);
    const spins = placements(game.board, 'S', { spinRule: 'all-spin' }).filter(
      (placement) => placement.spin,
    );
    assert.ok(spins.some((placement) => placement.spin.kind === 'all-spin'));
  });
});

describe('spin lab engine: scoring state', () => {
  it('applies combo, B2B and a full T-spin double payout', () => {
    const board = emptyBoard();
    board[ROWS - 1] = 8;
    const first = scorePlacement({ combo: -1, b2b: 0 }, { cleared: 1, board }, null, DEFAULT_RULES);
    assert.equal(first.points, 100);
    assert.equal(first.combo, 0);
    assert.equal(first.b2b, 0);

    const combined = scorePlacement({ combo: 0, b2b: 0 }, { cleared: 1, board }, null, DEFAULT_RULES);
    assert.equal(combined.points, 150);
    assert.equal(combined.combo, 1);

    const tsd = scorePlacement(
      { combo: -1, b2b: 1 },
      { cleared: 2, board },
      { kind: 'tspin', full: true },
      DEFAULT_RULES,
    );
    assert.equal(tsd.base, 1800);
    assert.equal(tsd.points, 1800);
    assert.equal(tsd.b2bApplied, true);
    assert.equal(tsd.b2b, 2);
    assert.equal(tsd.attack, 5);
  });

  it('adds the perfect-clear bonus only when the placed board is empty', () => {
    const pc = scorePlacement(
      { combo: -1, b2b: 0 },
      { cleared: 4, board: emptyBoard() },
      null,
      DEFAULT_RULES,
    );
    assert.equal(pc.perfectClear, true);
    assert.equal(pc.points, 800 + 2000);
    const notPc = emptyBoard();
    notPc[0] = 1;
    const normal = scorePlacement(
      { combo: -1, b2b: 0 },
      { cleared: 4, board: notPc },
      null,
      DEFAULT_RULES,
    );
    assert.equal(normal.perfectClear, false);
    assert.equal(normal.points, 800);
  });

  it('varies mini-spin score and attack with the number of cleared lines', () => {
    const board = emptyBoard();
    board[0] = 8; // non-empty result so Perfect Clear does not affect the table
    const score = (cleared, spin) =>
      scorePlacement({ combo: -1, b2b: 0 }, { cleared, board }, spin, DEFAULT_RULES);

    const miniSingle = score(1, { kind: 'tspin-mini', full: false });
    const miniDouble = score(2, { kind: 'tspin-mini', full: false });
    const allMiniDouble = score(2, { kind: 'all-spin-mini', full: false });
    const fullDouble = score(2, { kind: 'all-spin', full: true });

    assert.equal(miniSingle.points, 200);
    assert.equal(miniSingle.attack, 1);
    assert.equal(miniDouble.points, 400);
    assert.equal(miniDouble.attack, 2);
    assert.equal(allMiniDouble.points, 400);
    assert.equal(fullDouble.points, 1200);
    assert.equal(fullDouble.attack, 4);
    assert.ok(miniDouble.points > miniSingle.points);
    assert.ok(fullDouble.points > allMiniDouble.points);
  });
});

describe('spin lab engine: game state and hold', () => {
  it('allows the first hold press to bank the active piece and keeps it in play', () => {
    const game = new SpinLabGame({ seed: 9 });
    const first = game.queue[0];
    const action = game.legalActions().find(
      (candidate) =>
        candidate.useHold &&
        candidate.played === first &&
        candidate.col === game.legalActions().find((normal) => !normal.useHold).col,
    );
    assert.ok(action, 'expected a first-hold variant of a legal placement');
    const result = game.apply(action);
    assert.equal(result.placement.useHold, true);
    assert.equal(game.hold, first);
    assert.equal(result.placement.played, first);
    assert.equal(game.pieces, 1);
    assert.notEqual(game.queue[0], undefined);
  });

  it('swaps with a populated hold slot and consumes only the active queue piece', () => {
    const game = new SpinLabGame({ seed: 12 });
    const banked = game.queue[0];
    const bankAction = game.legalActions().find((candidate) => candidate.useHold);
    game.apply(bankAction);

    const active = game.queue[0];
    const after = game.queue.slice(1, 4);
    const swap = game.legalActions().find(
      (candidate) => candidate.useHold && candidate.played === banked,
    );
    assert.ok(swap, 'expected a placement of the banked piece');
    const result = game.apply(swap);
    assert.equal(result.placement.played, banked);
    assert.equal(game.hold, active);
    assert.deepEqual(game.queue.slice(0, 3), after);
  });

  it('marks a blocked spawn as game over and exposes no further actions', () => {
    const game = new SpinLabGame({ seed: 4 });
    for (let i = 0; i < ROWS * COLS; i += 1) game.board[i] = 8;
    game.gameOver = false;
    game._refreshGameOver();
    assert.equal(game.gameOver, true);
    assert.deepEqual(game.legalActions(), []);
  });

  it('removes every hold action and held-piece fallback under No Hold', () => {
    const game = new SpinLabGame({ seed: 5, rules: { noHold: true } });
    assert.equal(game.hold, null);
    assert.equal(game.legalActions().some((action) => action.useHold), false);
    const normal = game.legalActions().find((action) => !action.useHold);
    assert.throws(() => game.apply({ ...normal, useHold: true }), /illegal or unreachable/);
  });

  it('hides non-garbage blocks between periodic flashes but preserves both visual and memory boards', () => {
    const game = new SpinLabGame({
      seed: 1,
      rules: { invisible: true, invisiblePeriodMs: 5000, invisibleFlashMs: 400 },
    });
    game.board[ROWS - 1] = 1;
    game.board[ROWS - 2] = 8;
    const start = game.startedAt;

    const fadeStart = game.boardVisibility(start);
    const fadeIn = game.boardVisibility(start + 100);
    const bright = game.boardVisibility(start + 250);
    const fadeOut = game.boardVisibility(start + 350);
    assert.ok(Math.abs(fadeStart.observerAlpha - fadeStart.hiddenAlpha) < 1e-9);
    assert.ok(fadeIn.observerAlpha > fadeStart.observerAlpha && fadeIn.observerAlpha < bright.observerAlpha);
    assert.equal(bright.observerAlpha, 1);
    assert.ok(fadeOut.observerAlpha < bright.observerAlpha && fadeOut.observerAlpha > fadeStart.observerAlpha);
    assert.equal(game.boardVisibility(start + 100).visible, true);
    const visible = game.visualBoard(start + 100);
    assert.equal(visible.includes(1), true);
    assert.equal(visible.includes(8), true);

    const hiddenVisibility = game.boardVisibility(start + 1000);
    assert.equal(hiddenVisibility.visible, false);
    assert.equal(hiddenVisibility.observerAlpha, hiddenVisibility.hiddenAlpha);
    const hidden = game.visualBoard(start + 1000);
    assert.equal(hidden.includes(1), false, 'regular blocks must be hidden');
    assert.equal(hidden.includes(8), true, 'garbage stays visible');
    assert.equal(game.board.includes(1), true, 'planner memory keeps the true board');
    assert.equal(game.observe(start + 1000).board.includes(1), true);
    assert.equal(game.observe(start + 1000).visualBoard.includes(1), false);
  });
});

describe('spin lab engine: incoming garbage and attacks', () => {
  it('inserts garbage rows at the bottom while pushing the stack upward', () => {
    const board = emptyBoard();
    board[(ROWS - 1) * COLS + 2] = 1;
    const masks = [garbageMaskFromHoles([2]), garbageMaskFromHoles([7])];
    const inserted = insertGarbageRows(board, masks);
    assert.equal(inserted.overflow, false);
    assert.equal(inserted.board[(ROWS - 3) * COLS + 2], 1);
    for (let y = ROWS - 2; y < ROWS; y += 1) {
      const hole = y === ROWS - 2 ? 2 : 7;
      for (let x = 0; x < COLS; x += 1) {
        assert.equal(inserted.board[y * COLS + x], x === hole ? 0 : 8);
      }
    }

    const high = emptyBoard();
    high[1] = 1;
    assert.equal(insertGarbageRows(high, [garbageMaskFromHoles([0])]).overflow, true);
  });

  it('queues an attack, shows pending lines, and activates it after the delayed lock', () => {
    const game = new SpinLabGame({ seed: 1 });
    const masks = [garbageMaskFromHoles([2]), garbageMaskFromHoles([7])];
    game.scheduleGarbage(2, { delayPieces: 1, holeMasks: masks, source: 'test' });
    let observation = game.observe();
    assert.equal(observation.garbagePendingLines, 2);
    assert.equal(observation.garbageReceived, 0);
    assert.equal(observation.garbageQueue[0].state, 'pending');

    const result = game.apply(game.legalActions()[0]);
    assert.equal(result.garbageApplied.length, 1);
    assert.equal(result.garbageApplied[0].appliedAtPiece, 1);
    observation = game.observe();
    assert.equal(observation.garbagePendingLines, 0);
    assert.equal(observation.garbageReceived, 2);
    assert.equal(observation.garbageRevision, 1);
    assert.deepEqual(observation.garbageEvents.at(-1).holeMasks, masks);
    assert.equal(game.board[(ROWS - 2) * COLS + 2], 0);
    assert.equal(game.board[(ROWS - 1) * COLS + 7], 0);
    assert.equal(game.board[(ROWS - 2) * COLS + 0], 8);
  });

  it('generates identical garbage masks for the same seed without disturbing the piece bag', () => {
    const a = new SpinLabGame({ seed: 501 });
    const b = new SpinLabGame({ seed: 501 });
    a.scheduleGarbage(4, { delayPieces: 2 });
    b.scheduleGarbage(4, { delayPieces: 2 });
    assert.deepEqual(a.observe().garbageQueue[0].holeMasks, b.observe().garbageQueue[0].holeMasks);
    assert.deepEqual(a.queue.slice(), b.queue.slice());
  });

  it('keeps newly inserted garbage visible during the hidden Invisible phase', () => {
    const game = new SpinLabGame({ seed: 7, rules: { invisible: true } });
    game.scheduleGarbage(1, {
      delayPieces: 1,
      holeMasks: [garbageMaskFromHoles([3])],
    });
    game.apply(game.legalActions()[0]);
    const hidden = game.visualBoard(game.startedAt + 1000);
    const bottom = ROWS - 1;
    assert.equal(hidden[bottom * COLS + 3], 0);
    assert.equal(hidden[bottom * COLS + 0], 8);
    assert.equal(hidden.includes(8), true);
    assert.equal(game.board.includes(8), true);
  });
});
