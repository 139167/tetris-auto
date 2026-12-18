#!/usr/bin/env node
/**
 * Deterministic black-box tuner for the planner weights.
 *
 * This is "training" in the practical sense used by game bots: evaluate a
 * population of parameter sets on identical 7-bag seeds, keep the best result
 * on a validation batch, and write the winning weights as JSON. It is not a
 * neural network, and the saved metadata makes runs reproducible.
 *
 *   node lab/train.js --trials 12 --games 2 --pieces 250 --depth 1
 *   node lab/train.js --trials 20 --games 3 --pieces 800 --depth 2 --out lab/trained-weights.json
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { DEFAULT_WEIGHTS } from './planner.js';
import { runGame } from './sim.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const args = {
    trials: 10,
    games: 2,
    pieces: 300,
    depth: 2,
    seed: 2026,
    out: path.join(here, 'trained-weights.json'),
    base: null,
    profile: 'balanced',
    json: false,
    quiet: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const name = token.slice(2);
    if (name === 'json') args.json = true;
    else if (name === 'quiet') args.quiet = true;
    else if (['out', 'base', 'profile'].includes(name)) args[name] = argv[++i];
    else if (['trials', 'games', 'pieces', 'depth', 'seed'].includes(name)) args[name] = Number(argv[++i]);
  }
  return args;
}

function rngFrom(seed) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

const lerp = (a, b, t) => a + (b - a) * t;

/**
 * Parameter ranges are intentionally narrow around the known-good El-Tetris
 * surface. The tuner explores scoring pressure and spin-construction pressure
 * without allowing the stack-quality terms to collapse.
 */
const SEARCH_SPACE = {
  pointWeight: [0.012, 0.055],
  spinSlot: [0, 10],
  spinPartial: [0, 0.8],
  spinCavity: [0, 2.5],
  generalSlot: [0, 9],
  generalCavity: [0, 2.5],
  miniSlot: [0, 4],
  futureDecay: [0.45, 0.75],
  optionLimit: [12, 20],
  holes: [-10.5, -7.2],
  maxHeight: [-4.5, -2.3],
  aggregateHeight: [-0.35, -0.05],
};

function candidate(index, total, base, random) {
  if (index === 0) return { ...base };
  const weights = { ...base };
  // Keep the population anchored: two or three dimensions move at a time, so
  // the search does not abandon the known-good board-shape foundation.
  const keys = Object.keys(SEARCH_SPACE);
  const changes = 2 + Math.floor(random() * 3);
  for (let i = 0; i < changes; i += 1) {
    const key = keys[Math.floor(random() * keys.length)];
    const [lo, hi] = SEARCH_SPACE[key];
    const anchor = index === total - 1 ? base[key] : weights[key];
    const localLo = Math.max(lo, anchor - (hi - lo) * 0.28);
    const localHi = Math.min(hi, anchor + (hi - lo) * 0.28);
    const value = lerp(localLo, localHi, random());
    weights[key] = key === 'optionLimit' ? Math.round(value) : value;
  }
  return weights;
}

export function scoreCandidate(weights, { games, pieces, depth, seed, profile = 'balanced' }) {
  const results = [];
  let topOuts = 0;
  let totalScore = 0;
  let totalPieces = 0;
  let totalLines = 0;
  let totalSpins = 0;
  let totalSpinClears = 0;
  let totalAttack = 0;
  for (let i = 0; i < games; i += 1) {
    const result = runGame({
      seed: seed + i * 7919,
      pieces,
      profile,
      depth,
      weights,
      stopOnTopOut: true,
    });
    results.push(result);
    topOuts += result.topOuts;
    totalScore += result.score;
    totalPieces += result.pieces;
    totalLines += result.lines;
    totalSpins += result.spins;
    totalSpinClears += result.spinClears;
    totalAttack += result.attack;
  }
  const meanScore = totalScore / games;
  const meanPieces = totalPieces / games;
  const spinRate = totalSpins / Math.max(1, totalPieces);
  // A top-out is catastrophic even if its short game had a high score rate.
  // Among surviving candidates, reward score per piece plus a small bonus for
  // converting spins into clears rather than only parking spin shapes.
  const fitness =
    meanScore -
    topOuts * 50000 +
    (spinRate * 2000 + (totalSpinClears / Math.max(1, totalPieces)) * 4000) * (topOuts ? 0 : 1);

  return {
    fitness,
    topOuts,
    meanScore,
    meanPieces,
    meanLines: totalLines / games,
    meanSpins: totalSpins / games,
    meanSpinClears: totalSpinClears / games,
    meanAttack: totalAttack / games,
    spinRate,
    results,
  };
}

export function train(options = {}) {
  const args = {
    trials: options.trials ?? 10,
    games: options.games ?? 2,
    pieces: options.pieces ?? 300,
    depth: options.depth ?? 2,
    seed: options.seed ?? 2026,
    profile: options.profile ?? 'balanced',
    base: options.base ?? DEFAULT_WEIGHTS,
    quiet: options.quiet ?? false,
  };
  const random = rngFrom(args.seed);
  const history = [];
  let best = null;

  for (let index = 0; index < args.trials; index += 1) {
    const weights = candidate(index, args.trials, { ...args.base }, random);
    const metrics = scoreCandidate(weights, args);
    const entry = {
      trial: index,
      fitness: metrics.fitness,
      topOuts: metrics.topOuts,
      meanScore: metrics.meanScore,
      meanPieces: metrics.meanPieces,
      meanSpins: metrics.meanSpins,
      meanSpinClears: metrics.meanSpinClears,
      meanAttack: metrics.meanAttack,
      weights,
    };
    history.push(entry);
    if (!best || metrics.fitness > best.metrics.fitness) {
      best = { entry, metrics, weights };
    }
    if (!args.quiet) {
      console.log(
        `trial ${String(index + 1).padStart(2)}/${args.trials}  fitness ${metrics.fitness.toFixed(0)}  ` +
          `pieces ${metrics.meanPieces.toFixed(0)}  score ${metrics.meanScore.toFixed(0)}  ` +
          `spins ${metrics.meanSpins.toFixed(1)}  spin-clears ${metrics.meanSpinClears.toFixed(1)}  ` +
          `top-outs ${metrics.topOuts}`,
      );
    }
  }

  // Re-evaluate the winner on fresh seeds so the saved metadata is a validation
  // result, not just the selection batch that produced it.
  const validation = scoreCandidate(best.weights, {
    ...args,
    seed: args.seed + 100000,
    games: Math.max(2, args.games),
  });
  return {
    name: `spin-lab-tuned-${args.seed}`,
    createdAt: new Date().toISOString(),
    objective: 'maximize surviving score, then spin frequency and spin clears',
    training: {
      trials: args.trials,
      gamesPerTrial: args.games,
      piecesPerGame: args.pieces,
      depth: args.depth,
      seed: args.seed,
      profile: args.profile,
    },
    weights: best.weights,
    selection: {
      fitness: best.entry.fitness,
      topOuts: best.entry.topOuts,
      meanScore: best.entry.meanScore,
      meanPieces: best.entry.meanPieces,
      meanSpins: best.entry.meanSpins,
      meanSpinClears: best.entry.meanSpinClears,
      meanAttack: best.entry.meanAttack,
    },
    validation: {
      topOuts: validation.topOuts,
      meanScore: validation.meanScore,
      meanPieces: validation.meanPieces,
      meanLines: validation.meanLines,
      meanSpins: validation.meanSpins,
      meanSpinClears: validation.meanSpinClears,
      meanAttack: validation.meanAttack,
    },
    history,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  let base = { ...DEFAULT_WEIGHTS };
  if (args.base) {
    const loaded = JSON.parse(fs.readFileSync(args.base, 'utf8'));
    base = { ...base, ...(loaded.weights || loaded) };
  }
  const report = train({ ...args, base });
  const output = {
    ...report,
    history: undefined,
  };
  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(output, null, 2) + '\n');

  if (args.json) {
    console.log(JSON.stringify(output, null, 2));
  } else {
    console.log('');
    console.log(`best saved to ${path.relative(process.cwd(), args.out)}`);
    const v = report.validation;
    console.log(
      `validation: top-outs ${v.topOuts}, score ${v.meanScore.toFixed(0)}, ` +
        `spins ${v.meanSpins.toFixed(1)}, spin-clears ${v.meanSpinClears.toFixed(1)}`,
    );
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
