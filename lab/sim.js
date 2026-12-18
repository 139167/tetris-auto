#!/usr/bin/env node
/**
 * Headless simulator and benchmark harness for the local spin lab.
 *
 *   node lab/sim.js --pieces 1000 --seed 7
 *   node lab/sim.js --batch 10 --pieces 1000 --profile score --depth 2
 *   node lab/sim.js --json --weights lab/best-weights.json
 */

import fs from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { SCENARIO_NAMES, SpinLabGame, boardMetrics } from './engine.js';
import { PLANNER_PROFILES, chooseMove } from './planner.js';

function parseArgs(argv) {
  const args = {
    pieces: 1000,
    seed: 1,
    batch: 1,
    scenario: 'empty',
    profile: 'balanced',
    depth: 2,
    json: false,
    allSpin: false,
    spinRule: null,
    noHold: null,
    invisible: null,
    weights: null,
    maxGames: 0,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const name = token.slice(2);
    if (name === 'json') args.json = true;
    else if (name === 'all-spin') args.allSpin = true;
    else if (name === 'no-hold') args.noHold = true;
    else if (name === 'invisible') args.invisible = true;
    else if (name === 'weights') args.weights = argv[++i];
    else {
      const value = argv[++i];
      if (['pieces', 'seed', 'batch', 'depth', 'max-games'].includes(name)) args[name === 'max-games' ? 'maxGames' : name] = Number(value);
      else if (['scenario', 'profile', 'spin-rule'].includes(name)) {
        args[name === 'spin-rule' ? 'spinRule' : name] = value;
      }
    }
  }
  return args;
}

export function runGame({
  seed = 1,
  pieces = 1000,
  scenario = 'empty',
  profile = 'balanced',
  depth = 2,
  weights = null,
  allSpin = undefined,
  spinRule = undefined,
  noHold = undefined,
  invisible = undefined,
  rules = {},
  stopOnTopOut = true,
  maxGames = 0,
  restarts = 0,
} = {}) {
  const profileDef = PLANNER_PROFILES[profile] || PLANNER_PROFILES.balanced;
  const effectiveRules = { ...rules };
  const hasExplicitSpinRule =
    spinRule !== undefined ||
    allSpin !== undefined ||
    effectiveRules.spinRule !== undefined ||
    effectiveRules.allSpin !== undefined;
  if (spinRule !== undefined) effectiveRules.spinRule = spinRule;
  else if (allSpin !== undefined) effectiveRules.allSpin = allSpin;
  else if (!hasExplicitSpinRule) effectiveRules.spinRule = profileDef.spinRule;
  if (noHold !== undefined) effectiveRules.noHold = noHold;
  if (invisible !== undefined) effectiveRules.invisible = invisible;

  const gameOptions = { seed, scenario, rules: effectiveRules };
  let game = new SpinLabGame(gameOptions);
  const started = performance.now();
  let maxHeight = 0;
  let maxHoles = 0;
  let movesMs = 0;
  let topOuts = 0;
  let restartsLeft = restarts;
  let games = 1;

  const plannerOptions = { profile, depth };
  if (weights) plannerOptions.weights = weights;

  while (game.pieces < pieces) {
    if (game.gameOver) {
      topOuts += 1;
      if (!stopOnTopOut && restartsLeft > 0) {
        restartsLeft -= 1;
        game = new SpinLabGame({
          seed: seed + games * 1009,
          scenario,
          rules: game.rules,
        });
        games += 1;
        continue;
      }
      break;
    }

    const planStarted = performance.now();
    const action = chooseMove(game.observe(), plannerOptions);
    movesMs += performance.now() - planStarted;
    if (!action) break;
    const result = game.apply(action);
    const metrics = boardMetrics(game.board);
    maxHeight = Math.max(maxHeight, metrics.height);
    maxHoles = Math.max(maxHoles, metrics.holes);
    if (result.gameOver) {
      topOuts += 1;
      if (!stopOnTopOut && restartsLeft > 0) {
        restartsLeft -= 1;
        game = new SpinLabGame({
          seed: seed + games * 1009,
          scenario,
          rules: game.rules,
        });
        games += 1;
      } else {
        break;
      }
    }
  }

  const elapsedMs = performance.now() - started;
  const finalMetrics = boardMetrics(game.board);
  return {
    seed,
    scenario,
    profile,
    depth,
    allSpin: game.rules.allSpin,
    spinRule: game.rules.spinRule,
    noHold: game.rules.noHold,
    invisible: game.rules.invisible,
    games,
    topOuts,
    pieces: game.pieces,
    lines: game.lines,
    score: game.score,
    attack: game.attack,
    linesPerPiece: game.lines / Math.max(1, game.pieces),
    scorePerPiece: game.score / Math.max(1, game.pieces),
    spins: game.spins,
    spinClears: game.spinClears,
    tSpins: game.tSpins,
    tSpinClears: game.tSpinClears,
    allSpins: game.allSpins,
    miniSpins: game.miniSpins,
    perfectClears: game.perfectClears,
    maxCombo: game.maxCombo,
    maxB2B: game.maxB2B,
    maxHeight,
    maxHoles,
    finalHeight: finalMetrics.height,
    finalHoles: finalMetrics.holes,
    gameOver: game.gameOver,
    elapsedMs,
    movesMs,
    msPerMove: movesMs / Math.max(1, game.pieces),
  };
}

export function runBatch(options = {}) {
  const batch = options.batch ?? 1;
  const results = [];
  for (let i = 0; i < batch; i += 1) {
    results.push(runGame({ ...options, seed: (options.seed ?? 1) + i * 7919 }));
  }
  const sum = (key) => results.reduce((total, result) => total + result[key], 0);
  const mean = (key) => sum(key) / Math.max(1, results.length);
  return {
    batch,
    results,
    aggregate: {
      games: batch,
      topOuts: sum('topOuts'),
      pieces: mean('pieces'),
      lines: mean('lines'),
      score: mean('score'),
      attack: mean('attack'),
      scorePerPiece: mean('scorePerPiece'),
      linesPerPiece: mean('linesPerPiece'),
      spins: mean('spins'),
      spinClears: mean('spinClears'),
      tSpins: mean('tSpins'),
      allSpins: mean('allSpins'),
      miniSpins: mean('miniSpins'),
      perfectClears: mean('perfectClears'),
      maxCombo: Math.max(...results.map((result) => result.maxCombo)),
      maxB2B: Math.max(...results.map((result) => result.maxB2B)),
      maxHeight: Math.max(...results.map((result) => result.maxHeight)),
      msPerMove: mean('msPerMove'),
      elapsedMs: mean('elapsedMs'),
    },
  };
}

function loadWeights(file) {
  if (!file) return null;
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  return parsed.weights || parsed;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!SCENARIO_NAMES.includes(args.scenario)) {
    console.error(`unknown scenario "${args.scenario}". choose: ${SCENARIO_NAMES.join(', ')}`);
    process.exit(1);
  }
  if (!PLANNER_PROFILES[args.profile] && args.profile !== 'custom') {
    console.error(`unknown profile "${args.profile}". choose: ${Object.keys(PLANNER_PROFILES).join(', ')}`);
    process.exit(1);
  }

  const weights = loadWeights(args.weights);
  const result = runBatch({
    pieces: args.pieces,
    seed: args.seed,
    batch: args.batch,
    scenario: args.scenario,
    profile: args.profile === 'custom' ? 'balanced' : args.profile,
    depth: args.depth,
    weights,
    allSpin: args.allSpin ? true : undefined,
    spinRule: args.spinRule || undefined,
    noHold: args.noHold === null ? undefined : args.noHold,
    invisible: args.invisible === null ? undefined : args.invisible,
    restarts: args.maxGames > 1 ? args.maxGames - 1 : 0,
    stopOnTopOut: args.maxGames <= 1,
  });

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (args.batch === 1) {
    const r = result.results[0];
    console.log(
      [
        `seed ${r.seed} | ${r.profile} depth ${r.depth} | spin ${r.spinRule}${r.noHold ? ' | no-hold' : ''}${r.invisible ? ' | invisible' : ''}`,
        `pieces ${r.pieces}  lines ${r.lines}  score ${r.score}  attack ${r.attack}`,
        `spins ${r.spins}  spin-clears ${r.spinClears}  T-spins ${r.tSpins}  mini ${r.miniSpins}  PC ${r.perfectClears}`,
        `max-combo ${r.maxCombo}  max-B2B ${r.maxB2B}  max-height ${r.maxHeight}  holes ${r.maxHoles}`,
        `score/piece ${r.scorePerPiece.toFixed(2)}  lines/piece ${r.linesPerPiece.toFixed(3)}  ${r.msPerMove.toFixed(2)} ms/move`,
        r.gameOver ? 'result: TOP-OUT' : 'result: survived target',
      ].join('\n'),
    );
    return;
  }

  const a = result.aggregate;
  console.log(
    [
      `batch ${a.games} | pieces/game ${a.pieces.toFixed(1)} | top-outs ${a.topOuts}`,
      `score ${a.score.toFixed(0)} (${a.scorePerPiece.toFixed(2)}/piece) | attack ${a.attack.toFixed(1)}`,
      `spins ${a.spins.toFixed(1)} | spin-clears ${a.spinClears.toFixed(1)} | T-spins ${a.tSpins.toFixed(1)} | mini ${a.miniSpins.toFixed(1)} | PC ${a.perfectClears.toFixed(1)}`,
      `max-combo ${a.maxCombo} | max-B2B ${a.maxB2B} | peak-height ${a.maxHeight} | ${a.msPerMove.toFixed(2)} ms/move`,
    ].join('\n'),
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
