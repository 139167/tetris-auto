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
    assert.equal(modView.visualHasPlacedS, false);
    assert.equal(modView.memoryHasPlacedS, true);
    assert.match(modView.rulesLabel, /No Hold/);
    assert.match(modView.rulesLabel, /Invisible/);
    assert.match(modView.rulesLabel, /记忆中/);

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
          modRun: modView,
          userscript: {
            autoAttached: true,
            firstRunScore: userscriptSnapshot.stats.score,
            firstRunSpinClears: userscriptSnapshot.stats.spinClears,
            pageErrors: userscriptErrors,
          },
          targetSpeed: speedNow,
          screenshot: path.relative(root, screenshot),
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
