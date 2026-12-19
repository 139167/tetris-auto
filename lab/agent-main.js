import { PLANNER_PROFILES, createShadowPlanner } from './planner.js';
import { SPIN_RULES } from './engine.js';

/**
 * Browser-side controller injected into the local lab. It deliberately refuses
 * to run anywhere except a loopback hostname, then registers a planner driver
 * with the page's simulator API.
 */

let attachedAgent = null;

export function isLoopbackHostname(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1';
}

export function attachSpinLabAgent(options = {}) {
  const host = options.hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '');
  if (!isLoopbackHostname(host)) {
    throw new Error('SpinLabAgent refuses to run outside localhost/127.0.0.1');
  }
  if (attachedAgent && !options.force) return attachedAgent;

  const api = options.api ?? (typeof window !== 'undefined' ? window.__spinLab : null);
  if (!api) throw new Error('local lab API window.__spinLab is not ready');
  const root = options.root ?? document;
  const panel = root.getElementById('agent-controls');
  if (!panel) throw new Error('agent controls container not found');

  const initialProfile =
    options.profile && PLANNER_PROFILES[options.profile] ? options.profile : 'balanced';
  const state = {
    profile: initialProfile,
    depth: Math.max(1, Math.min(3, Number(options.depth || 2))),
    spinRule:
      options.spinRule || PLANNER_PROFILES[initialProfile].spinRule || 'standard',
    noHold: !!options.noHold,
    invisible: !!options.invisible,
    autoStart: options.autoStart !== false,
  };
  let active = true;

  panel.textContent = '';
  const grid = root.createElement('div');
  grid.className = 'agent-grid';

  const profileLabel = root.createElement('label');
  profileLabel.textContent = '策略';
  const profileSelect = root.createElement('select');
  profileSelect.id = 'agent-profile';
  profileSelect.dataset.testid = 'agent-profile';
  for (const [key, profile] of Object.entries(PLANNER_PROFILES)) {
    const option = root.createElement('option');
    option.value = key;
    option.textContent = profile.label;
    profileSelect.appendChild(option);
  }
  profileSelect.value = state.profile;
  profileLabel.appendChild(profileSelect);

  const depthLabel = root.createElement('label');
  depthLabel.textContent = '前瞻';
  const depthSelect = root.createElement('select');
  depthSelect.id = 'agent-depth';
  depthSelect.dataset.testid = 'agent-depth';
  for (const depth of [1, 2, 3]) {
    const option = root.createElement('option');
    option.value = String(depth);
    option.textContent = depth === 1 ? '1 块（快）' : depth === 2 ? '2 块（默认）' : '3 块（慢）';
    depthSelect.appendChild(option);
  }
  depthSelect.value = String(state.depth);
  depthLabel.appendChild(depthSelect);

  const ruleLabel = root.createElement('label');
  ruleLabel.textContent = 'Spin 判定';
  const ruleSelect = root.createElement('select');
  ruleSelect.id = 'agent-spin-rule';
  ruleSelect.dataset.testid = 'agent-spin-rule';
  const RULE_LABELS = {
    standard: '标准 T-spin',
    'all-mini': 'All-Mini',
    'all-mini-plus': 'All-Mini+',
    'all-spin': 'All-Spin',
  };
  for (const rule of SPIN_RULES) {
    const option = root.createElement('option');
    option.value = rule;
    option.textContent = RULE_LABELS[rule] || rule;
    ruleSelect.appendChild(option);
  }
  ruleSelect.value = state.spinRule;
  ruleLabel.appendChild(ruleSelect);
  grid.append(profileLabel, depthLabel, ruleLabel);

  const checkLabel = root.createElement('label');
  checkLabel.className = 'agent-check';
  const autoStart = root.createElement('input');
  autoStart.type = 'checkbox';
  autoStart.id = 'agent-autostart';
  autoStart.checked = state.autoStart;
  const autoText = root.createElement('span');
  autoText.textContent = '注入后自动开始';
  checkLabel.append(autoStart, autoText);

  const noHoldLabel = root.createElement('label');
  noHoldLabel.className = 'agent-check';
  const noHold = root.createElement('input');
  noHold.type = 'checkbox';
  noHold.id = 'agent-no-hold';
  noHold.checked = state.noHold;
  const noHoldText = root.createElement('span');
  noHoldText.textContent = 'No Hold（禁用暂存）';
  noHoldLabel.append(noHold, noHoldText);

  const invisibleLabel = root.createElement('label');
  invisibleLabel.className = 'agent-check';
  const invisible = root.createElement('input');
  invisible.type = 'checkbox';
  invisible.id = 'agent-invisible';
  invisible.checked = state.invisible;
  const invisibleText = root.createElement('span');
  invisibleText.textContent = 'Invisible（每 5 秒显形）';
  invisibleLabel.append(invisible, invisibleText);

  const hint = root.createElement('div');
  hint.className = 'hint';
  panel.append(grid, checkLabel, noHoldLabel, invisibleLabel, hint);

  const shadowPlanner = createShadowPlanner();
  const driver = {
    plan(observation) {
      return shadowPlanner.plan(observation, {
        profile: state.profile,
        depth: state.depth,
      });
    },
  };

  const describe = () => {
    const profile = PLANNER_PROFILES[state.profile];
    const mods = [
      state.spinRule,
      state.noHold ? 'No Hold' : null,
      state.invisible ? 'Invisible' : null,
    ].filter(Boolean);
    return `${profile.label} · depth ${state.depth} · ${mods.join(' · ')}`;
  };
  const register = () => {
    api.setDriver(driver, {
      name: 'SpinLabAgent',
      detail: describe(),
    });
    const notes = [`每块探索 1–${state.depth} 块。`];
    if (state.spinRule === 'all-mini') notes.push('非 T 的固定旋转记为 All-Spin Mini。');
    if (state.spinRule === 'all-mini-plus') notes.push('非 T 记 mini，T 不可移动时可补记 mini。');
    if (state.spinRule === 'all-spin') notes.push('非 T 的固定旋转记为完整 All-Spin。');
    if (state.noHold) notes.push('Hold 动作和分支已被搜索器完全移除。');
    if (state.invisible) notes.push('画面每 5 秒显形；规划器使用持续维护的盘面记忆。');
    notes.push('正常回合使用机器人自己的影子棋盘，不再读取页面给出的真实棋盘。');
    hint.textContent = notes.join(' ');
  };
  const syncRules = () => {
    api.setRules({
      spinRule: state.spinRule,
      noHold: state.noHold,
      invisible: state.invisible,
    });
    register();
  };

  profileSelect.addEventListener('change', () => {
    if (!active) return;
    state.profile = profileSelect.value;
    state.spinRule = PLANNER_PROFILES[state.profile].spinRule || state.spinRule;
    ruleSelect.value = state.spinRule;
    syncRules();
  });
  depthSelect.addEventListener('change', () => {
    if (!active) return;
    state.depth = Math.max(1, Math.min(3, Number(depthSelect.value)));
    register();
  });
  autoStart.addEventListener('change', () => {
    state.autoStart = autoStart.checked;
  });
  ruleSelect.addEventListener('change', () => {
    if (!active) return;
    state.spinRule = ruleSelect.value;
    syncRules();
  });
  noHold.addEventListener('change', () => {
    if (!active) return;
    state.noHold = noHold.checked;
    syncRules();
  });
  invisible.addEventListener('change', () => {
    if (!active) return;
    state.invisible = invisible.checked;
    syncRules();
  });

  syncRules();
  if (state.autoStart) api.setRunning(true);

  const handle = {
    version: 1,
    active: true,
    state,
    api,
    driver,
    shadowPlanner,
    inspectShadow() {
      return shadowPlanner.inspect();
    },
    setProfile(profile) {
      if (!PLANNER_PROFILES[profile]) throw new Error(`unknown profile: ${profile}`);
      profileSelect.value = profile;
      profileSelect.dispatchEvent(new Event('change'));
      return attachedAgent;
    },
    setDepth(depth) {
      depthSelect.value = String(Math.max(1, Math.min(3, Number(depth))));
      depthSelect.dispatchEvent(new Event('change'));
      return attachedAgent;
    },
    setRule(rule) {
      if (!SPIN_RULES.includes(rule)) throw new Error(`unknown spin rule: ${rule}`);
      ruleSelect.value = rule;
      ruleSelect.dispatchEvent(new Event('change'));
      return attachedAgent;
    },
    setNoHold(enabled) {
      noHold.checked = !!enabled;
      noHold.dispatchEvent(new Event('change'));
      return attachedAgent;
    },
    setInvisible(enabled) {
      invisible.checked = !!enabled;
      invisible.dispatchEvent(new Event('change'));
      return attachedAgent;
    },
    detach() {
      active = false;
      handle.active = false;
      if (api.setDriver) api.setDriver(null);
      shadowPlanner.reset();
      panel.textContent = '';
      if (attachedAgent === handle) attachedAgent = null;
    },
  };
  attachedAgent = handle;
  if (typeof window !== 'undefined') window.__spinLabAgent = handle;
  return handle;
}

export function bootstrapSpinLabAgent() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  if (!isLoopbackHostname(window.location.hostname)) {
    console.warn('[spin-lab] refused on non-loopback host:', window.location.hostname);
    return null;
  }
  const run = () => attachSpinLabAgent();
  if (window.__spinLab) return run();
  window.addEventListener('spinlab:ready', run, { once: true });
  return null;
}
