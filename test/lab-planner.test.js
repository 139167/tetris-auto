import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  COLS,
  ROWS,
  SpinLabGame,
  boardMetrics,
  garbageMaskFromHoles,
} from '../lab/engine.js';
import {
  DEFAULT_WEIGHTS,
  chooseMove,
  createShadowPlanner,
  evaluateBoard,
} from '../lab/planner.js';

function signature(action) {
  return {
    useHold: action.useHold,
    played: action.played,
    rot: action.rot,
    col: action.col,
    row: action.row,
    spin: action.spin?.kind || null,
    cleared: action.cleared,
    points: action.expected.points,
  };
}

describe('spin lab planner', () => {
  it('takes the reachable full T-spin double in the TSD scenario', () => {
    const game = new SpinLabGame({ scenario: 'tsd', seed: 1 });
    const action = chooseMove(game.observe(), { profile: 'balanced', depth: 2 });
    assert.ok(action);
    assert.equal(action.played, 'T');
    assert.equal(action.spin?.kind, 'tspin');
    assert.equal(action.cleared, 2);
    assert.equal(action.expected.points, 1200);
    const result = game.apply(action);
    assert.equal(result.cleared, 2);
    assert.equal(game.score, 1200);
    assert.equal(game.spinClears, 1);
  });

  it('takes the isolated T-spin mini and records it separately from full spins', () => {
    const game = new SpinLabGame({ scenario: 'tmini', seed: 1 });
    const action = chooseMove(game.observe(), { profile: 'balanced', depth: 2 });
    assert.equal(action.spin?.kind, 'tspin-mini');
    assert.equal(action.cleared, 0);
    game.apply(action);
    assert.equal(game.tSpins, 1);
    assert.equal(game.miniSpins, 1);
    assert.equal(game.score, 100);
  });

  it('plans a weird S-piece All-Spin that standard rules do not classify as a spin', () => {
    const game = new SpinLabGame({
      scenario: 'sspin',
      seed: 1,
      rules: { spinRule: 'all-spin' },
    });
    const action = chooseMove(game.observe(), { profile: 'weird', depth: 2 });
    assert.equal(action.played, 'S');
    assert.equal(action.spin?.kind, 'all-spin');
    assert.equal(action.expected.points, 400);
    game.apply(action);
    assert.equal(game.allSpins, 1);
    assert.equal(game.spins, 1);
  });

  it('treats the same non-T pocket as a mini under All-Mini', () => {
    const game = new SpinLabGame({
      scenario: 'sspin',
      seed: 1,
      rules: { spinRule: 'all-mini' },
    });
    const action = chooseMove(game.observe(), { profile: 'allmini', depth: 2 });
    assert.equal(action.spin?.kind, 'all-spin-mini');
    assert.equal(action.expected.points, 100);
    game.apply(action);
    assert.equal(game.allSpins, 1);
    assert.equal(game.miniSpins, 1);
  });

  it('is deterministic for the same observation, profile and depth', () => {
    const game = new SpinLabGame({ seed: 2026 });
    for (let i = 0; i < 9; i += 1) game.apply(chooseMove(game.observe(), { depth: 1 }));
    const observation = game.observe();
    const a = chooseMove(observation, { profile: 'score', depth: 2 });
    const b = chooseMove(observation, { profile: 'score', depth: 2 });
    assert.deepEqual(signature(a), signature(b));
    assert.equal(a.expected.nodes, b.expected.nodes);
  });

  it('awards a heuristic bonus to a ready T-spin cavity', () => {
    const empty = new SpinLabGame({ scenario: 'empty' }).board;
    const slot = new SpinLabGame({ scenario: 'tsd' }).board;
    const noSpinWeights = { ...DEFAULT_WEIGHTS, spinSlot: 0, spinPartial: 0, spinCavity: 0 };
    const withSlot = evaluateBoard(slot, DEFAULT_WEIGHTS);
    const plain = evaluateBoard(slot, noSpinWeights);
    assert.ok(withSlot.readySlots >= 1);
    assert.ok(withSlot.score > plain.score, 'slot-aware evaluation should reward the constructed pocket');
    assert.equal(evaluateBoard(empty, DEFAULT_WEIGHTS).readySlots, 0);
  });

  it('survives and records spins over a multi-bag deterministic run', () => {
    const game = new SpinLabGame({ seed: 2 });
    let peak = 0;
    for (let i = 0; i < 80 && !game.gameOver; i += 1) {
      const action = chooseMove(game.observe(), { profile: 'balanced', depth: 2 });
      assert.ok(action, `no action at piece ${i}`);
      game.apply(action);
      peak = Math.max(peak, boardMetrics(game.board).height);
    }
    assert.equal(game.gameOver, false);
    assert.equal(game.pieces, 80);
    assert.ok(game.lines >= 20, `expected meaningful line clearing, got ${game.lines}`);
    assert.ok(peak <= 14, `planner built too tall: ${peak}`);
  });

  it('never chooses or depends on hold under the No Hold mod', () => {
    const game = new SpinLabGame({ seed: 13, rules: { noHold: true } });
    for (let i = 0; i < 18; i += 1) {
      const action = chooseMove(game.observe(), { profile: 'balanced', depth: 2 });
      assert.equal(action.useHold, false);
      assert.equal(action.expected.noHold, true);
      game.apply(action);
      assert.equal(game.hold, null);
    }
    assert.equal(game.pieces, 18);
  });

  it('plans from persistent memory when the Invisible mod hides the current board', () => {
    const visibleGame = new SpinLabGame({ seed: 21 });
    const invisibleGame = new SpinLabGame({ seed: 21, rules: { invisible: true } });
    visibleGame.board[ROWS * COLS - 1] = 1;
    invisibleGame.board[ROWS * COLS - 1] = 1;
    const normal = chooseMove(visibleGame.observe(), { profile: 'balanced', depth: 2 });
    const observation = invisibleGame.observe(invisibleGame.startedAt + 1000);
    assert.equal(observation.visibility.visible, false);
    assert.notDeepEqual(Array.from(observation.board), Array.from(observation.visualBoard));
    const hidden = chooseMove(observation, { profile: 'balanced', depth: 2 });
    assert.deepEqual(signature(hidden), signature(normal));
  });

  it('keeps its own board in sync from planned placements without rereading the client board', () => {
    const game = new SpinLabGame({ seed: 31 });
    const shadow = createShadowPlanner({ profile: 'balanced', depth: 2 });
    for (let i = 0; i < 20; i += 1) {
      const action = shadow.plan(game.observe());
      assert.ok(action, `shadow planner returned no action at piece ${i}`);
      game.apply(action);
      assert.deepEqual(
        Array.from(shadow.inspect().board),
        Array.from(game.board),
        `shadow board diverged after piece ${i}`,
      );
    }
    assert.equal(game.pieces, 20);
  });

  it('ignores a corrupted per-turn board once the shadow board has been initialized', () => {
    const game = new SpinLabGame({ seed: 37 });
    const shadow = createShadowPlanner({ profile: 'balanced', depth: 2 });
    game.apply(shadow.plan(game.observe()));

    const corrupted = {
      ...game.observe(),
      board: new Uint8Array(ROWS * COLS).fill(8),
    };
    const action = shadow.plan(corrupted);
    assert.ok(action, 'planner must use its shadow board, not the corrupted observation');
    assert.doesNotThrow(() => game.apply(action));
    assert.deepEqual(Array.from(shadow.inspect().board), Array.from(game.board));
  });

  it('is repeatable when the same uncommitted shadow turn is planned twice', () => {
    const game = new SpinLabGame({ seed: 41 });
    const shadow = createShadowPlanner({ profile: 'balanced', depth: 2 });
    for (let i = 0; i < 5; i += 1) game.apply(shadow.plan(game.observe()));
    const observation = game.observe();
    const first = shadow.plan(observation);
    const afterFirst = Array.from(shadow.inspect().board);
    const second = shadow.plan(observation);
    const afterSecond = Array.from(shadow.inspect().board);
    assert.deepEqual(signature(second), signature(first));
    assert.deepEqual(afterSecond, afterFirst);
  });

  it('includes pending garbage in lookahead and synchronizes committed rows into the shadow board', () => {
    const game = new SpinLabGame({ seed: 43 });
    const shadow = createShadowPlanner({ profile: 'balanced', depth: 2 });
    for (let i = 0; i < 3; i += 1) game.apply(shadow.plan(game.observe()));

    const masks = [garbageMaskFromHoles([2]), garbageMaskFromHoles([7])];
    game.scheduleGarbage(2, { delayPieces: 1, holeMasks: masks });
    const beforeAttack = shadow.plan(game.observe());
    assert.equal(beforeAttack.expected.incomingGarbageLines, 2);
    assert.equal(beforeAttack.expected.postGarbageOverflow, false);
    const attackResult = game.apply(beforeAttack);
    assert.equal(attackResult.garbageApplied.length, 1);
    assert.equal(game.garbageLinesReceived, 2);

    const afterAttack = shadow.plan(game.observe());
    assert.ok(afterAttack);
    game.apply(afterAttack);
    assert.equal(shadow.inspect().lastGarbageId, 1);
    assert.deepEqual(Array.from(shadow.inspect().board), Array.from(game.board));
    assert.equal(game.board[(ROWS - 2) * COLS + 2], 0);
    assert.equal(game.board[(ROWS - 1) * COLS + 7], 0);
  });
});
