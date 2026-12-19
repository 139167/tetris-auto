#!/usr/bin/env node
/**
 * Build the "Spin Lab in the browser" userscript:
 *
 *   lab/engine.js  +  lab/planner.js  +  lab/online-bot.js
 *
 * The first two are the same readable ES modules the local lab uses; the last
 * one is the bridge that reads the playfield / NEXT queue from the real client
 * and turns chooseMove()'s answer into key presses.
 *
 *   node scripts/build-spin-bot.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sources = ['lab/engine.js', 'lab/planner.js', 'lab/online-bot.js'];

function stripModuleSyntax(source, file) {
  let output = source;
  output = output.replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\s*/gm, '');
  output = output.replace(/^export\s*\{[^}]*\};?\s*$/gm, '');
  output = output.replace(/^export\s+/gm, '');
  if (/^\s*(import|export)\s/m.test(output)) {
    throw new Error(`unhandled module syntax in ${file}`);
  }
  return output;
}

const body = sources
  .map((relative) => {
    const absolute = path.join(root, relative);
    const source = fs.readFileSync(absolute, 'utf8');
    return `\n// ─────────────────────────── ${relative} ───────────────────────────\n${stripModuleSyntax(source, relative)}`;
  })
  .join('\n');

const header = `// ==UserScript==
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
${body}
})(typeof globalThis !== 'undefined' ? globalThis : this);
`;

const outputs = ['userscript/tetris-spin-bot.user.js'];
for (const relative of outputs) {
  const destination = path.join(root, relative);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, header, 'utf8');
  console.log(`built ${relative} (${Buffer.byteLength(header)} bytes)`);
}
