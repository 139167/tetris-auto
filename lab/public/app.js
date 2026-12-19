import {
  COLS,
  ROWS,
  SCENARIO_NAMES,
  SpinLabGame,
  boardMetrics,
} from '/engine.js';

const COLORS = {
  I: '#52ceac',
  J: '#6652ce',
  L: '#ce8152',
  O: '#cec552',
  S: '#80ce52',
  T: '#d15ad9',
  Z: '#e25c66',
  G: '#7d8294',
};
const PIECE_BY_ID = ['', 'I', 'J', 'L', 'O', 'S', 'T', 'Z', 'G'];
const SCENARIO_LABELS = {
  empty: '空棋盘',
  tsd: 'T-Spin Double 槽',
  tmini: 'T-Spin Mini 槽',
  sspin: 'S 形奇巧 Spin 槽',
  combo: 'Combo 井',
  ragged: '崎岖残局',
};
const CELL = 30;

const $ = (id) => document.getElementById(id);
const canvas = $('board');
const ctx = canvas.getContext('2d');

let game = null;
let driver = null;
let driverMeta = { name: '未注入', detail: '' };
let running = false;
let speed = Number($('speed').value);
let timer = 0;
let flashRows = [];
let flashUntil = 0;
let lastAction = null;
let lastError = null;
let recentLocks = [];
let lastPlanMs = 0;
let requestSerial = 0;

const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));

function currentScenario() {
  return $('scenario').value;
}

function currentSeed() {
  const value = Number($('seed').value);
  return Number.isFinite(value) ? Math.floor(value) : 1;
}

function populateScenarios() {
  const select = $('scenario');
  select.textContent = '';
  for (const name of SCENARIO_NAMES) {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = SCENARIO_LABELS[name] || name;
    select.appendChild(option);
  }
  select.value = 'empty';
}

function setStatus(text, tone = '') {
  const el = $('status');
  el.textContent = text;
  el.dataset.tone = tone;
}

function resetGame(options = {}) {
  clearTimeout(timer);
  const rules = options.rules ? { ...game.rules, ...options.rules } : game ? { ...game.rules } : {};
  if (options.seed !== undefined) $('seed').value = String(options.seed);
  if (options.scenario !== undefined && SCENARIO_NAMES.includes(options.scenario)) {
    $('scenario').value = options.scenario;
  }
  game = new SpinLabGame({
    seed: currentSeed(),
    scenario: currentScenario(),
    rules,
  });
  flashRows = [];
  flashUntil = 0;
  lastAction = null;
  lastError = null;
  recentLocks = [];
  lastPlanMs = 0;
  $('clear-feed').textContent = '';
  render();
  if (running) schedule(0);
  return snapshot();
}

function snapshot() {
  return game.observe();
}

function pushClearFeed(result) {
  if (!result.cleared && !result.spin) return;
  const feed = $('clear-feed');
  const row = document.createElement('div');
  const SPIN_LABELS = {
    tspin: 'T',
    'tspin-mini': 'T-MINI',
    'all-spin': 'ALL',
    'all-spin-mini': 'MINI',
  };
  const spin = result.spin ? SPIN_LABELS[result.spin] || result.spin.toUpperCase() : '';
  const clear = result.cleared ? ['', 'SINGLE', 'DOUBLE', 'TRIPLE', 'TETRIS'][result.cleared] : 'NO LINE';
  row.className = `feed-row${result.b2bApplied ? ' b2b' : ''}`;
  row.textContent = `${result.piece} ${spin ? `${spin}-SPIN ` : ''}${clear}  +${result.points}${result.attack ? ` / ${result.attack} atk` : ''}`;
  feed.prepend(row);
  while (feed.children.length > 6) feed.lastElementChild.remove();
}

function applyAction(action) {
  if (!game || game.gameOver) return null;
  const result = game.apply(action);
  const now = performance.now();
  recentLocks.push(now);
  while (recentLocks.length && recentLocks[0] < now - 2000) recentLocks.shift();
  if (result.cleared) {
    flashRows = result.placement.clearedRows.slice();
    flashUntil = now + 110;
  }
  lastAction = {
    piece: result.placement.played,
    spin: result.spin,
    cleared: result.cleared,
    points: result.points,
    attack: result.attack,
    b2bApplied: result.b2bApplied,
    combo: result.combo,
    perfectClear: result.perfectClear,
  };
  pushClearFeed(lastAction);
  if (result.gameOver) {
    running = false;
    setStatus('Top-out：重置后可继续同一实验', 'bad');
  }
  render();
  return result;
}

function schedule(delay = null) {
  clearTimeout(timer);
  if (!running) return;
  const wait = delay ?? Math.max(0, 1000 / speed);
  timer = setTimeout(tick, wait);
}

function tick() {
  if (!running || !game) return;
  if (game.gameOver) {
    running = false;
    render();
    return;
  }
  if (!driver) {
    running = false;
    setStatus('已暂停：等待注入本地 agent', 'idle');
    render();
    return;
  }
  const serial = ++requestSerial;
  const started = performance.now();
  try {
    const action = driver.plan(snapshot());
    lastPlanMs = performance.now() - started;
    if (serial !== requestSerial) return;
    if (!action) {
      running = false;
      setStatus('规划器没有找到合法落点', 'bad');
      render();
      return;
    }
    applyAction(action);
  } catch (error) {
    running = false;
    lastError = error;
    setStatus(`Agent 错误：${error.message}`, 'bad');
    console.error('[spin-lab] agent failure', error);
    render();
    return;
  }
  if (running) schedule();
  else render();
}

function drawBoard() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#0c1018';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.strokeStyle = 'rgba(126, 151, 189, 0.09)';
  ctx.lineWidth = 1;
  for (let x = 1; x < COLS; x += 1) {
    ctx.beginPath();
    ctx.moveTo(x * CELL + 0.5, 0);
    ctx.lineTo(x * CELL + 0.5, canvas.height);
    ctx.stroke();
  }
  for (let y = 1; y < ROWS; y += 1) {
    ctx.beginPath();
    ctx.moveTo(0, y * CELL + 0.5);
    ctx.lineTo(canvas.width, y * CELL + 0.5);
    ctx.stroke();
  }

  const observerVisibility = game.rules.invisible ? game.boardVisibility() : null;
  for (let y = 0; y < ROWS; y += 1) {
    for (let x = 0; x < COLS; x += 1) {
      const id = game.board[y * COLS + x];
      if (!id) continue;
      const mx = x * CELL;
      const my = y * CELL;
      const alpha =
        observerVisibility && id >= 1 && id <= 7
          ? observerVisibility.observerAlpha
          : 1;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = COLORS[PIECE_BY_ID[id]] || COLORS.G;
      ctx.fillRect(mx + 1, my + 1, CELL - 2, CELL - 2);
      const grad = ctx.createLinearGradient(mx, my, mx, my + CELL);
      grad.addColorStop(0, 'rgba(255,255,255,.22)');
      grad.addColorStop(0.45, 'rgba(255,255,255,.02)');
      grad.addColorStop(1, 'rgba(0,0,0,.28)');
      ctx.fillStyle = grad;
      ctx.fillRect(mx + 1, my + 1, CELL - 2, CELL - 2);
      ctx.fillStyle = 'rgba(255,255,255,.18)';
      ctx.fillRect(mx + 4, my + 4, CELL - 8, 2);
      ctx.globalAlpha = 1;
    }
  }

  if (flashRows.length && performance.now() < flashUntil) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.26)';
    for (const row of flashRows) ctx.fillRect(0, row * CELL, canvas.width, CELL);
  }
}

function drawNext() {
  const next = $('next');
  next.textContent = '';
  for (const name of game.queue.slice(1, 7)) {
    const pip = document.createElement('span');
    pip.className = 'next-piece';
    pip.style.setProperty('--piece', COLORS[name]);
    pip.textContent = name;
    next.appendChild(pip);
  }
  const hold = $('hold');
  hold.textContent = game.hold || '—';
  hold.style.setProperty('--piece', game.hold ? COLORS[game.hold] : '#667085');
}

function render() {
  if (!game) return;
  drawBoard();
  drawNext();
  const metrics = boardMetrics(game.board);
  $('score').textContent = game.score.toLocaleString('en-US');
  $('lines').textContent = String(game.lines);
  $('pieces').textContent = String(game.pieces);
  $('spins').textContent = String(game.spins);
  $('spin-clears').textContent = String(game.spinClears);
  $('mini-spins').textContent = String(game.miniSpins);
  $('combo').textContent = String(game.combo >= 0 ? game.combo : 0);
  $('max-combo').textContent = String(game.maxCombo);
  $('b2b').textContent = String(game.b2b);
  $('max-b2b').textContent = String(game.maxB2B);
  $('perfect-clears').textContent = String(game.perfectClears);
  $('attack').textContent = String(game.attack);
  $('garbage-pending').textContent = String(
    game.garbageQueue.reduce((sum, entry) => sum + entry.lines, 0),
  );
  $('garbage-received').textContent = String(game.garbageLinesReceived);
  $('stack').textContent = `${metrics.height} / ${metrics.holes}`;
  $('lpp').textContent = (game.lines / Math.max(1, game.pieces)).toFixed(2);
  $('spp').textContent = (game.score / Math.max(1, game.pieces)).toFixed(1);
  $('plan-ms').textContent = `${lastPlanMs.toFixed(1)} ms`;
  const visibility = game.boardVisibility();
  const ruleLabels = [game.rules.spinRule];
  if (game.rules.noHold) ruleLabels.push('No Hold');
  if (game.rules.invisible) {
    ruleLabels.push(
      `Invisible · 观察者 ${Math.round(visibility.observerAlpha * 100)}%`,
    );
  }
  $('rules-label').textContent = ruleLabels.join(' · ');

  const now = performance.now();
  while (recentLocks.length && recentLocks[0] < now - 2000) recentLocks.shift();
  const actual = recentLocks.length / 2;
  $('actual-speed').textContent = actual.toFixed(1);
  $('speed-label').textContent = Number(speed).toFixed(speed < 5 ? 1 : 0);
  $('speed').value = String(speed);

  $('decision').textContent = lastAction
    ? `${lastAction.piece}${lastAction.spin ? ` ${lastAction.spin}` : ''} · ${lastAction.cleared ? `${lastAction.cleared} 行` : '无消行'} · +${lastAction.points}`
    : '—';
  $('decision-sub').textContent = lastAction
    ? `attack +${lastAction.attack}${lastAction.b2bApplied ? ' · B2B ×1.5' : ''}${lastAction.combo >= 0 ? ` · combo ${lastAction.combo}` : ''}`
    : '等待第一步';

  $('driver-name').textContent = driverMeta.name;
  $('driver-detail').textContent = driverMeta.detail || '尚未注入本地 agent';
  $('play').textContent = running ? '暂停' : '运行';
  $('play').classList.toggle('active', running);
  $('step').disabled = !driver || game.gameOver;
  $('inject-status').textContent = window.__spinLabAgent
    ? '已注入'
    : driver
      ? 'driver 已注册'
      : '未注入';

  if (lastError) setStatus(`Agent 错误：${lastError.message}`, 'bad');
  else if (!driver) setStatus('本地实验台已就绪，等待注入 agent', 'idle');
  else if (game.gameOver) setStatus('Top-out：实验结束', 'bad');
  else if (running) setStatus('运行中', 'good');
  else setStatus('已暂停', 'idle');
}

function setRunning(value) {
  if (!game) return false;
  const next = !!value;
  if (next && game.gameOver) return false;
  running = next;
  if (running && !driver) {
    running = false;
    setStatus('请先注入本地 agent', 'idle');
  }
  if (running) schedule(0);
  else clearTimeout(timer);
  render();
  return running;
}

function stepOnce() {
  if (!driver || !game || game.gameOver) return null;
  clearTimeout(timer);
  const started = performance.now();
  const action = driver.plan(snapshot());
  lastPlanMs = performance.now() - started;
  if (!action) return null;
  const result = applyAction(action);
  if (!running) render();
  return result;
}

function setSpeed(value) {
  speed = clamp(Number(value) || 1, 0.5, 40);
  $('speed').value = String(speed);
  if (running) schedule();
  render();
  return speed;
}

function setDriver(next, meta = {}) {
  if (!next) {
    driver = null;
    driverMeta = { name: '未注入', detail: '' };
    running = false;
    clearTimeout(timer);
  } else {
    driver = typeof next.plan === 'function' ? next : { plan: next };
    driverMeta = {
      name: meta.name || '本地 planner',
      detail: meta.detail || '',
    };
  }
  render();
  return api;
}

function sendAttack(lines = Number($('attack-lines').value), options = {}) {
  if (!game || game.gameOver) return [];
  const delayPieces =
    options.delayPieces ?? Number($('attack-delay').value);
  const scheduled = game.scheduleGarbage(lines, {
    source: 'local-ui',
    ...options,
    delayPieces,
  });
  render();
  return scheduled;
}

function injectLocalAgent() {
  if (window.__spinLabAgent) return Promise.resolve(window.__spinLabAgent);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `/dist/spin-lab-agent.js?t=${Date.now()}`;
    script.dataset.spinLabAgent = 'true';
    script.onload = () => resolve(window.__spinLabAgent || true);
    script.onerror = () => reject(new Error('无法加载 dist/spin-lab-agent.js'));
    document.head.appendChild(script);
  }).catch((error) => {
    lastError = error;
    render();
    throw error;
  });
}

const api = {
  version: 1,
  localOnly: true,
  getObservation: snapshot,
  getSnapshot() {
    return {
      ...snapshot(),
      stats: {
        score: game.score,
        lines: game.lines,
        pieces: game.pieces,
        spins: game.spins,
        spinClears: game.spinClears,
        tSpins: game.tSpins,
        allSpins: game.allSpins,
        miniSpins: game.miniSpins,
        perfectClears: game.perfectClears,
        maxCombo: game.maxCombo,
        maxB2B: game.maxB2B,
        attack: game.attack,
        garbagePending: game.garbageQueue.reduce((sum, entry) => sum + entry.lines, 0),
        garbageReceived: game.garbageLinesReceived,
        garbageRevision: game.garbageRevision,
      },
      speed,
      running,
    };
  },
  apply: applyAction,
  reset: resetGame,
  setSpeed,
  setRunning,
  step: stepOnce,
  setDriver,
  sendAttack,
  setRules(rules = {}) {
    return resetGame({ rules });
  },
  injectLocalAgent,
};

window.__spinLab = api;

populateScenarios();
game = new SpinLabGame({ seed: currentSeed(), scenario: currentScenario() });

$('play').addEventListener('click', () => setRunning(!running));
$('step').addEventListener('click', stepOnce);
$('reset').addEventListener('click', () => {
  resetGame();
  setRunning(false);
});
$('scenario').addEventListener('change', () => {
  resetGame();
  setRunning(false);
});
$('seed').addEventListener('change', () => {
  resetGame();
  setRunning(false);
});
$('speed').addEventListener('input', (event) => setSpeed(event.target.value));
$('send-attack').addEventListener('click', () => {
  sendAttack();
});
$('load-agent').addEventListener('click', () => {
  injectLocalAgent().catch(() => {});
});

render();
window.dispatchEvent(new CustomEvent('spinlab:ready'));
setInterval(() => {
  if (game && (running || flashRows.length || game.rules.invisible)) render();
}, 80);
