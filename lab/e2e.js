#!/usr/bin/env node
/**
 * Local Chromium end-to-end check. No Microsoft Edge and no remote site.
 *
 *   PLAYWRIGHT_BROWSERS_PATH=/private/tmp/spin-lab-playwright node lab/e2e.js
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { startLabServer } from './server.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const screenshot = path.join(here, 'screenshots', 'browser-e2e.png');
const invisibleObserverScreenshot = path.join(
  here,
  'screenshots',
  'invisible-observer.png',
);
const temporaryBrowserCache = '/private/tmp/spin-lab-playwright';
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync(temporaryBrowserCache)) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = temporaryBrowserCache;
}

async function waitFor(page, fn, timeout = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await page.evaluate(fn)) return;
    await page.waitForTimeout(100);
  }
  throw new Error(`timed out after ${timeout} ms`);
}

async function main() {
  const { chromium } = await import('playwright-core');
  const { server, url } = await startLabServer({ port: 0 });
  let browser;
  const pageErrors = [];
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1380, height: 980 } });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') pageErrors.push(message.text());
    });

    await page.goto(url, { waitUntil: 'networkidle' });
    assert.equal(await page.evaluate(() => !!window.__spinLab), true);
    assert.equal(await page.evaluate(() => !!window.__spinLabAgent), false);
    assert.equal(await page.locator('#status').textContent(), '本地实验台已就绪，等待注入 agent');

    // First verify an exact, deterministic spin: the TSD scenario must cash a
    // full T-spin double as the very first placement after injection.
    await page.selectOption('#scenario', 'tsd');
    await page.click('#load-agent');
    await waitFor(page, () => window.__spinLabAgent && window.__spinLab.getSnapshot().stats.pieces >= 1);
    let snapshot = await page.evaluate(() => window.__spinLab.getSnapshot());
    assert.equal(snapshot.stats.score >= 1200, true, `first TSD action scored ${snapshot.stats.score}`);
    assert.equal(snapshot.stats.spinClears >= 1, true, 'expected a spin that cleared lines');
    assert.equal(snapshot.stats.tSpins >= 1, true);
    assert.equal(await page.locator('#inject-status').textContent(), '已注入');

    // Now run a deterministic fresh game under the agent and change speed at
    // runtime. Wait for a real multi-piece session with score and lines.
    await page.evaluate(() => {
      window.__spinLab.setRunning(false);
      window.__spinLab.setSpeed(10);
      window.__spinLab.reset({ seed: 77, scenario: 'empty', rules: { allSpin: false } });
      window.__spinLab.setRunning(true);
    });
    await waitFor(page, () => window.__spinLab.getSnapshot().stats.pieces >= 20, 25000);
    snapshot = await page.evaluate(() => window.__spinLab.getSnapshot());
    assert.equal(snapshot.gameOver, false);
    assert.equal(snapshot.stats.pieces >= 20, true);
    assert.equal(snapshot.stats.lines > 0, true, 'agent should clear lines during a 20-piece run');
    assert.equal(snapshot.stats.score > 0, true, 'agent should earn score during a 20-piece run');
    const shadowMatches = await page.evaluate(() => {
      const shadow = window.__spinLabAgent.inspectShadow();
      const actual = window.__spinLab.getSnapshot().board;
      return (
        !!shadow &&
        shadow.board.length === actual.length &&
        shadow.board.every((value, index) => value === actual[index])
      );
    });
    assert.equal(shadowMatches, true, 'agent shadow board must match the simulated board');

    const firstPieces = snapshot.stats.pieces;
    await page.evaluate(() => {
      window.__spinLab.setSpeed(20);
      window.__spinTargetPieces = window.__spinLab.getSnapshot().stats.pieces + 10;
    });
    await waitFor(page, () => window.__spinLab.getSnapshot().stats.pieces >= window.__spinTargetPieces, 15000);
    assert.equal((await page.evaluate(() => window.__spinLab.getSnapshot().stats.pieces)) > firstPieces, true);
    const speedNow = await page.evaluate(() => window.__spinLab.getSnapshot().speed);
    assert.equal(speedNow, 20);

    await page.waitForTimeout(350);
    fs.mkdirSync(path.dirname(screenshot), { recursive: true });
    await page.screenshot({ path: screenshot, fullPage: true });

    snapshot = await page.evaluate(() => window.__spinLab.getSnapshot());

    // Exercise the mod-aware planner: weird non-T spin + No Hold + Invisible.
    await page.evaluate(() => {
      window.__spinLab.setRunning(false);
      window.__spinLabAgent.setProfile('weird');
      window.__spinLabAgent.setNoHold(true);
      window.__spinLabAgent.setInvisible(true);
      window.__spinLab.reset({ seed: 1, scenario: 'sspin' });
      window.__spinLab.setSpeed(8);
      window.__spinLab.setRunning(true);
    });
    await waitFor(
      page,
      () =>
        window.__spinLab.getSnapshot().stats.pieces >= 1 &&
        window.__spinLab.getSnapshot().stats.allSpins >= 1,
      15000,
    );
    await page.evaluate(() => window.__spinLab.setRunning(false));
    await page.waitForTimeout(650);
    const modView = await page.evaluate(() => {
      const current = window.__spinLab.getSnapshot();
      return {
        rules: current.rules,
        hold: current.hold,
        holdEnabled: current.holdEnabled,
        allSpins: current.stats.allSpins,
        pieces: current.stats.pieces,
        visibility: current.visibility,
        visualHasPlacedS: Array.from(current.visualBoard).includes(5),
        memoryHasPlacedS: Array.from(current.board).includes(5),
        rulesLabel: document.getElementById('rules-label').textContent,
      };
    });
    assert.equal(modView.rules.spinRule, 'all-spin');
    assert.equal(modView.rules.noHold, true);
    assert.equal(modView.rules.invisible, true);
    assert.equal(modView.hold, null);
    assert.equal(modView.holdEnabled, false);
    assert.equal(modView.allSpins >= 1, true);
    assert.equal(modView.visibility.visible, false);
    assert.equal(modView.visibility.observerAlpha <= 0.2, true);
    assert.equal(modView.visualHasPlacedS, false);
    assert.equal(modView.memoryHasPlacedS, true);
    assert.match(modView.rulesLabel, /No Hold/);
    assert.match(modView.rulesLabel, /Invisible/);
    assert.match(modView.rulesLabel, /观察者/);
    fs.mkdirSync(path.dirname(invisibleObserverScreenshot), { recursive: true });
    await page.screenshot({ path: invisibleObserverScreenshot, fullPage: true });

    // Queue a delayed two-row attack while Invisible + No Hold are active.
    // The planner must include it in lookahead, the engine inserts it after the
    // lock, and the shadow board must absorb the committed garbage event.
    const attackMasks = [
      (1 << 0) | (1 << 3) | (1 << 6),
      (1 << 1) | (1 << 4) | (1 << 8),
    ];
    await page.evaluate((masks) => {
      window.__spinLab.sendAttack(2, { delayPieces: 1, holeMasks: masks });
      window.__spinAttackTarget = window.__spinLab.getSnapshot().stats.pieces + 3;
      window.__spinLab.setRunning(true);
    }, attackMasks);
    await waitFor(
      page,
      () => window.__spinLab.getSnapshot().stats.pieces >= window.__spinAttackTarget,
      20000,
    );
    await page.evaluate(() => window.__spinLab.setRunning(false));
    await page.waitForTimeout(650);
    const attackView = await page.evaluate(() => {
      const current = window.__spinLab.getSnapshot();
      const shadow = window.__spinLabAgent.inspectShadow();
      const actual = Array.from(current.board);
      const visual = Array.from(current.visualBoard);
      return {
        pending: current.stats.garbagePending,
        received: current.stats.garbageReceived,
        revision: current.garbageRevision,
        shadowLastGarbageId: shadow.lastGarbageId,
        shadowMatches:
          shadow.board.length === actual.length &&
          shadow.board.every((value, index) => value === actual[index]),
        visualGarbage: visual.filter((value) => value === 8).length,
        memoryGarbage: actual.filter((value) => value === 8).length,
        row18: {
          holes: [0, 3, 6].every((x) => actual[18 * 10 + x] === 0),
          filled: [1, 2, 4, 5, 7, 8, 9].every((x) => actual[18 * 10 + x] === 8),
        },
        row19: {
          holes: [1, 4, 8].every((x) => actual[19 * 10 + x] === 0),
          filled: [0, 2, 3, 5, 6, 7, 9].every((x) => actual[19 * 10 + x] === 8),
        },
        visibility: current.visibility,
      };
    });
    assert.equal(attackView.pending, 0);
    assert.equal(attackView.received, 2);
    assert.equal(attackView.revision >= 1, true);
    assert.equal(attackView.shadowLastGarbageId, attackView.revision);
    assert.equal(attackView.shadowMatches, true);
    assert.equal(attackView.visualGarbage >= 14, true);
    assert.equal(attackView.memoryGarbage, attackView.visualGarbage);
    assert.equal(attackView.row18.holes, true);
    assert.equal(attackView.row18.filled, true);
    assert.equal(attackView.row19.holes, true);
    assert.equal(attackView.row19.filled, true);
    assert.equal(attackView.visibility.visible, false);

    // Load the built single-file userscript into a fresh loopback page. It must
    // attach itself automatically, without using the page's inject button.
    const userscriptPage = await browser.newPage({ viewport: { width: 1380, height: 980 } });
    const userscriptErrors = [];
    userscriptPage.on('pageerror', (error) => userscriptErrors.push(error.message));
    userscriptPage.on('console', (message) => {
      if (message.type() === 'error') userscriptErrors.push(message.text());
    });
    await userscriptPage.goto(url, { waitUntil: 'networkidle' });
    await userscriptPage.evaluate(() => {
      window.__spinLab.reset({ seed: 1, scenario: 'tsd' });
    });
    await userscriptPage.addScriptTag({
      path: path.join(root, 'userscript', 'spin-lab.user.js'),
    });
    await waitFor(
      userscriptPage,
      () =>
        window.__spinLabAgent &&
        window.__spinLab.getSnapshot().stats.pieces >= 1 &&
        window.__spinLab.getSnapshot().stats.score >= 1200,
      15000,
    );
    const userscriptSnapshot = await userscriptPage.evaluate(() => window.__spinLab.getSnapshot());
    assert.equal(userscriptSnapshot.stats.spinClears >= 1, true);
    assert.equal(userscriptSnapshot.stats.score >= 1200, true);
    assert.equal(await userscriptPage.locator('#inject-status').textContent(), '已注入');
    assert.equal(userscriptErrors.length, 0, `userscript errors: ${userscriptErrors.join(' | ')}`);
    await userscriptPage.close();

    assert.equal(pageErrors.length, 0, `browser errors: ${pageErrors.join(' | ')}`);
    console.log(
      JSON.stringify(
        {
          ok: true,
          browser: 'Playwright Chromium (headless)',
          url,
          firstRunTsdScore: 1200,
          normalRun: snapshot.stats,
          shadowBoardMatches: shadowMatches,
          modRun: modView,
          attackRun: attackView,
          userscript: {
            autoAttached: true,
            firstRunScore: userscriptSnapshot.stats.score,
            firstRunSpinClears: userscriptSnapshot.stats.spinClears,
            pageErrors: userscriptErrors,
          },
          targetSpeed: speedNow,
          screenshot: path.relative(root, screenshot),
          invisibleObserverScreenshot: path.relative(root, invisibleObserverScreenshot),
          pageErrors,
        },
        null,
        2,
      ),
    );
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
