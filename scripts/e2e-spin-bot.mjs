#!/usr/bin/env node
/**
 * End-to-end check of userscript/tetris-spin-bot.user.js against the real client,
 * driven by Playwright's Chromium (not your own browser profile).
 *
 *   node scripts/e2e-spin-bot.mjs
 *   SB_PROXY=http://127.0.0.1:7897 node scripts/e2e-spin-bot.mjs   # via a proxy
 *   SB_HEADED=1 SB_SECONDS=60 node scripts/e2e-spin-bot.mjs        # watch it
 *
 * What it does:
 *   1. opens tetr.io, joins as an anonymous guest (username -> JOIN -> STAY ANONYMOUS)
 *   2. goes SOLO -> ZEN -> START, then injects the userscript into the page
 *   3. clicks "apply visual settings" (board opacity 1 / grid 0 / ghost 1)
 *   4. sets the playfield box (1280x900: 525,220 230x460), starts the bot
 *   5. prints the panel state every 3 s: pieces, lines, spins, hold, queue,
 *      last decision, tick/piece ms
 *
 * A Chromium build for Playwright is required once:
 *   PLAYWRIGHT_BROWSERS_PATH=$PWD/.pw-browsers \
 *     node node_modules/playwright-core/cli.js install chromium-headless-shell
 *
 * Screenshots are written to out/.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright-core';

const script = fs.readFileSync('userscript/tetris-spin-bot.user.js', 'utf8');
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

const HEADED = process.env.SB_HEADED === '1';
const PROXY = process.env.SB_PROXY || '';
const SECONDS = Number(process.env.SB_SECONDS || 24);
const VIEWPORT = { width: 1280, height: 900 };
const RECT = { x: 525, y: 220, width: 230, height: 460 };

fs.mkdirSync('out', { recursive: true });

const browser = await chromium.launch({
  headless: !HEADED,
  args: ['--enable-unsafe-swiftshader'],
  ...(PROXY ? { proxy: { server: PROXY } } : {}),
});
const ctx = await browser.newContext({ viewport: VIEWPORT, userAgent: UA });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 200)));

const vis = (sel) => page.locator(sel).first().isVisible().catch(() => false);
const anon = 'spinlab' + Math.floor(Math.random() * 1e6);

async function shot(name) {
  await page.screenshot({ path: `out/${name}.png` }).catch(() => {});
}

async function banMessage() {
  return page
    .evaluate(() => {
      const text = (document.body.innerText || '').replace(/\s+/g, ' ');
      const i = text.indexOf('BANNED FROM');
      return i >= 0 ? text.slice(Math.max(0, i - 20), i + 400) : null;
    })
    .catch(() => null);
}

try {
  await page.goto('https://tetr.io/', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(5000);

  await page.waitForSelector('#entry_username', { state: 'visible', timeout: 90000 });
  await page.fill('#entry_username', anon);
  await page.click('#entry_button', { force: true }).catch(() => {});

  const anonBtn = page.getByText('STAY ANONYMOUS', { exact: false }).first();
  await anonBtn.waitFor({ state: 'visible', timeout: 20000 });
  await anonBtn.click({ force: true });
  console.log('clicked STAY ANONYMOUS as', anon);
  await page.waitForTimeout(5000);
  await shot('spinbot-after-anon');

  const banned = await banMessage();
  if (banned) {
    console.log('BANNED:\n' + banned);
    await browser.close();
    process.exit(2);
  }

  if (await vis('#login_password')) {
    console.log('password prompt shown (the random name is taken) — rerun');
    await browser.close();
    process.exit(3);
  }
  if (await vis('#return_button')) await page.click('#return_button', { force: true }).catch(() => {});

  await page.waitForSelector('#play_solo', { state: 'visible', timeout: 30000 });
  await page.click('#play_solo', { force: true });
  await page.waitForSelector('#game_zen', { state: 'visible', timeout: 20000 });
  await page.click('#game_zen', { force: true });
  await page.waitForSelector('#start_zen', { state: 'visible', timeout: 20000 });
  for (let i = 0; i < 5 && (await vis('#start_zen')); i += 1) {
    await page.click('#start_zen', { force: true }).catch(() => {});
    await page.waitForTimeout(1500);
  }
  await page.waitForTimeout(2000);
  await shot('spinbot-ingame');

  await page.addScriptTag({ content: script });
  await page.waitForTimeout(500);
  const injected = await page.evaluate(() => !!window.__tetrisSpinBot);
  console.log('userscript injected:', injected);
  if (!injected) throw new Error('window.__tetrisSpinBot missing after injection');

  await page.evaluate((rect) => {
    const bot = window.__tetrisSpinBot;
    bot.settings.rect = rect;
    bot.settings.enabled = true;
    bot.state.startedAt = performance.now();
  }, RECT);
  await page.evaluate(() => document.querySelector('#sb-visual').click());
  await page.waitForTimeout(800);

  const rounds = Math.max(1, Math.round(SECONDS / 3));
  for (let i = 0; i < rounds; i += 1) {
    await page.waitForTimeout(3000);
    const s = await page.evaluate(() => {
      const b = window.__tetrisSpinBot;
      return {
        status: b.state.status,
        pieces: b.state.pieces,
        lines: b.state.lines,
        spins: b.state.spins,
        holds: b.state.holds,
        hold: b.state.hold,
        queue: b.state.queue,
        last: b.state.lastAction,
        tick: b.state.tickMs,
        pieceMs: b.state.pieceMs,
      };
    });
    console.log(i, JSON.stringify(s));
  }
  await shot('spinbot-live');
  console.log('done — screenshots in out/');
} catch (err) {
  console.log('ERR', err.message.split('\n')[0]);
  const banned = await banMessage();
  if (banned) console.log('BANNED:\n' + banned);
  await shot('spinbot-err');
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => {});
}
