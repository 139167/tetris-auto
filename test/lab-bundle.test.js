import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { describe, it } from 'node:test';

function runBundle(code, filename = 'dist/spin-lab-agent.js') {
  const sandbox = {
    console,
    performance: { now: () => Date.now() },
    setTimeout,
    clearTimeout,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename });
  return { sandbox, runtime: sandbox.SpinLabRuntime, code };
}

function loadBundle() {
  return runBundle(fs.readFileSync('dist/spin-lab-agent.js', 'utf8'));
}

describe('spin lab injectable bundle', () => {
  it('builds a single classic script exposing a self-contained runtime', () => {
    const { runtime, code } = loadBundle();
    assert.ok(runtime);
    assert.equal(runtime.version, 1);
    assert.equal(runtime.localOnly, true);
    assert.equal(typeof runtime.chooseMove, 'function');
    assert.equal(typeof runtime.createShadowPlanner, 'function');
    assert.equal(typeof runtime.SpinLabGame, 'function');
    assert.equal(typeof runtime.ScorePlacement, 'undefined');
    assert.equal(typeof runtime.scorePlacement, 'function');
    assert.ok(code.length > 20000);
  });

  it('accepts loopback hosts and refuses every other hostname', () => {
    const { runtime } = loadBundle();
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
      assert.equal(runtime.isLoopbackHostname(host), true, host);
    }
    for (const host of ['tetr.io', 'example.com', '127.0.0.1.example.com', '']) {
      assert.equal(runtime.isLoopbackHostname(host), false, host);
    }
    assert.throws(
      () =>
        runtime.attachSpinLabAgent({
          hostname: 'tetr.io',
          api: {},
          root: {},
        }),
      /refuses to run outside localhost/,
    );
  });

  it('contains no remote-client or input-synthesis implementation', () => {
    const { code } = loadBundle();
    for (const forbidden of ['XMLHttpRequest', 'WebSocket', 'readPixels', 'KeyboardEvent', 'dispatchEvent(new Keyboard', 'fetch(']) {
      assert.equal(code.includes(forbidden), false, `unexpected ${forbidden}`);
    }
    assert.equal(code.includes('tetr.io'), false);
  });

  it('ships the same self-contained runtime as a Tampermonkey-compatible userscript', () => {
    const userscript = fs.readFileSync('userscript/spin-lab.user.js', 'utf8');
    const bundle = fs.readFileSync('dist/spin-lab-agent.js', 'utf8');
    assert.match(userscript, /^\/\/ ==UserScript==/);
    assert.match(userscript, /^\/\/ @name\s+Spin Lab Local Research Agent$/m);
    assert.match(userscript, /^\/\/ @run-at\s+document-idle$/m);
    assert.match(userscript, /^\/\/ @grant\s+none$/m);
    assert.equal(userscript.endsWith(bundle), true, 'userscript body should match the classic bundle');

    const { runtime } = runBundle(userscript, 'userscript/spin-lab.user.js');
    assert.equal(runtime.localOnly, true);
    assert.equal(typeof runtime.attachSpinLabAgent, 'function');
    for (const forbidden of ['XMLHttpRequest', 'WebSocket', 'readPixels', 'KeyboardEvent', 'fetch(']) {
      assert.equal(userscript.includes(forbidden), false, `unexpected ${forbidden}`);
    }
    assert.equal(userscript.includes('tetr.io'), false);
  });

  it('matches only loopback origins in userscript metadata', () => {
    const userscript = fs.readFileSync('userscript/spin-lab.user.js', 'utf8');
    const matches = [...userscript.matchAll(/^\/\/ @match\s+(\S+)$/gm)].map((match) => match[1]);
    assert.deepEqual(matches, ['http://127.0.0.1/*', 'http://localhost/*']);
    assert.equal(matches.some((pattern) => pattern.includes('https://')), false);
    assert.equal(matches.some((pattern) => pattern.includes('tetr.io')), false);
  });
});
