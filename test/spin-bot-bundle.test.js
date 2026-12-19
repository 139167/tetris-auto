import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { describe, it } from 'node:test';

/** Minimal DOM stubs: enough to load the online userscript in a VM. */
function fakeEl() {
  const el = {
    style: {},
    classList: { toggle() {}, add() {}, remove() {} },
    addEventListener() {},
    removeEventListener() {},
    appendChild() {},
    remove() {},
    querySelector: () => fakeEl(),
    querySelectorAll: () => [],
    textContent: '',
    innerHTML: '',
    value: '',
    checked: false,
    id: '',
  };
  return el;
}

function runUserscript() {
  const sandbox = {
    console,
    performance: { now: () => Date.now() },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
    localStorage: {
      _s: new Map(),
      getItem(k) {
        return this._s.get(k) ?? null;
      },
      setItem(k, v) {
        this._s.set(k, String(v));
      },
    },
    document: {
      readyState: 'loading',
      head: fakeEl(),
      body: fakeEl(),
      createElement: () => fakeEl(),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
    },
    KeyboardEvent: class {
      constructor(type, init) {
        Object.assign(this, init);
      }
    },
    Event: class {},
    requestAnimationFrame: () => 0,
    addEventListener() {},
    removeEventListener() {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync('userscript/tetris-spin-bot.user.js', 'utf8'), sandbox);
  return sandbox;
}

describe('tetris-spin-bot userscript', () => {
  const code = fs.readFileSync('userscript/tetris-spin-bot.user.js', 'utf8');

  it('has Tampermonkey metadata for the client page', () => {
    assert.match(code, /^\/\/ ==UserScript==/);
    assert.match(code, /^\/\/ @name\s+Tetris Spin Lab Bot$/m);
    assert.match(code, /^\/\/ @match\s+https:\/\/tetr\.io\/\*$/m);
    assert.match(code, /^\/\/ @grant\s+none$/m);
  });

  it('bundles the spin lab engine and planner', () => {
    for (const name of ['chooseMove', 'PLANNER_PROFILES', 'SPIN_RULES', 'placements', 'cellsFor', 'createShadowPlanner']) {
      assert.ok(code.includes(name), `missing ${name}`);
    }
    for (const option of ['balanced', 'score', 'survival', 'allmini', 'allspin']) {
      assert.ok(code.includes(option), `missing profile ${option}`);
    }
    for (const rule of ['standard', 'all-mini', 'all-mini-plus', 'all-spin']) {
      assert.ok(code.includes(rule), `missing spin rule ${rule}`);
    }
  });

  it('exposes the mods and speed controls', () => {
    for (const id of ['sb-nohold', 'sb-invisible', 'sb-ppm', 'sb-profile', 'sb-depth', 'sb-spin', 'sb-toggle']) {
      assert.ok(code.includes(`id="${id}"`), `missing control ${id}`);
    }
  });

  it('loads in a page and publishes its API', () => {
    const sandbox = runUserscript();
    const api = sandbox.__tetrisSpinBot;
    assert.ok(api);
    assert.equal(typeof api.toggle, 'function');
    assert.equal(typeof api.readQueue, 'function');
    assert.equal(typeof api.engine.chooseMove, 'function');
    assert.ok(Array.isArray(sandbox.__tetrisSpinBot.engine.SPIN_RULES));
    assert.equal(api.settings.profile, 'balanced');
    assert.equal(api.settings.depth, 2);
    assert.equal(api.settings.spinRule, 'standard');
    assert.equal(api.settings.noHold, false);
    assert.equal(api.settings.invisible, false);
  });
});
