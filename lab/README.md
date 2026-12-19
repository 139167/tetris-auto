# Spin Lab：本地 spin 搭建与刷分研究台

这是一个只在本机运行的俄罗斯方块研究环境。它把规则、搜索、训练和浏览器交互拆开，方便观察“机器人怎样主动留出槽位，再用 spin 兑现”，以及不同参数对分数、spin 频率和生存率的影响。

它不读取远程游戏画布、不合成键盘事件、不连接任何在线游戏服务。[`dist/spin-lab-agent.js`](../dist/spin-lab-agent.js) 也会在非 `localhost` / `127.0.0.1` 页面直接拒绝挂载。

## 一分钟启动

```bash
node scripts/build-spin-lab.mjs
LAB_NO_OPEN=1 node lab/server.js --port 7810
```

然后用自己选择的现代浏览器打开 `http://127.0.0.1:7810`，点击“注入本地 JS”。页面加载的就是单文件产物 [`dist/spin-lab-agent.js`](../dist/spin-lab-agent.js)。

## 单文件 Userscript

[`userscript/spin-lab.user.js`](../userscript/spin-lab.user.js) 是同一套引擎、规划器和控制面板的 Tampermonkey / Violentmonkey 单文件版本：

1. 在 Tampermonkey 或 Violentmonkey 中选择“添加新脚本”，粘贴该文件内容并保存；也可以直接导入该 `.user.js` 文件。
2. 启动本地实验台，然后打开 `http://127.0.0.1:7810`。
3. 脚本会在 `document-idle` 自动挂载，把控制和策略选项填进左侧“本地 Agent”，并自动开始；不需要再点击页面里的“注入本地 JS”。

userscript 元数据只匹配 `http://127.0.0.1/*` 与 `http://localhost/*`，运行时还会再次检查 loopback hostname。它不包含任何在线游戏站点的 `@match`。如果页面按钮和 userscript 同时存在，也只会挂载一个实例。

修改 `lab/engine.js`、`lab/planner.js` 或 `lab/agent-main.js` 后运行：

```bash
node scripts/build-spin-lab.mjs
```

会同时重新生成 `dist/spin-lab-agent.js` 和 `userscript/spin-lab.user.js`，两者除 userscript 元数据头外保持相同。

页面里可以操作：

- 场景：空棋盘、T-Spin Double、独立 T-Spin Mini、S 形奇巧 All-Spin、Combo 井、崎岖残局。
- 速度：0.5–30 块/秒。它是目标间隔；实际速度还受当前机器上的搜索耗时限制。
- 策略：平衡、刷分、生存、All-Mini+、All-Spin、奇形 Spin。
- Mods：No Hold 与 Invisible；Invisible 下每 5 秒显形约 0.5 秒，垃圾块始终可见。观察者画布始终显示完整棋盘：隐身期间普通块降到约 16% 亮度，显形窗口内平滑升到 100% 再平滑降回暗色；机器人输入仍使用不可见的 `visualBoard` 与自身记忆。
- 模拟攻击：可选 1–8 行与下一块/2 块/3 块后生效；界面显示待生效与已进入行数。
- 前瞻：1–3 块。depth 2 是默认值，本地通常约 35–60 ms/块；depth 3 更适合低速观察。
- 重放：同一场景与随机种子产生同一 7-bag 序列，速度和暂停不会改变决策。

## 规则模型

[`engine.js`](engine.js) 实现实验需要的现代俄罗斯方块规则：

- 10×20 可见棋盘、标准七种方块、7-bag 随机袋。
- SRS+ 旋转与踢墙；放置枚举是在 `(rotation, x, y)` 上做 BFS，所以只有旋转才能进入的屋檐槽位也会出现。
- T-spin 使用三转角规则；前缘两角不齐时记为 T-spin mini，使用第四踢墙位时记为完整 T-spin。
- Spin 判定可明确选择 `standard`、`all-mini`、`all-mini-plus`、`all-spin`：非 T 方块以旋转为最后一次移动并且四个方向都动不了时，在 All-Mini 系列中记作 `all-spin-mini`，在 All-Spin 中记作完整 `all-spin`；T 的三转角判定独立保留。
- No Hold：合法性枚举、换牌和搜索树都不会生成任何 Hold 动作或 Hold 分支。
- Invisible：规则层同时提供 `visualBoard` 与规划用 `board`。前者在不可见阶段隐藏 1–7 号普通块而保留 8 号垃圾块，供视觉输入模型使用；后者是模拟器持续维护的完美盘面记忆，所以决策不会因画面暂时消失而丢状态。页面画布不使用这个被遮罩的 `visualBoard` 作画，而是用观察者视图显示完整 `board`：普通块按 `observerAlpha` 平滑变暗/变亮，8 号垃圾块始终满亮度。`invisibleDimAlpha`（默认 0.16）与 `invisibleFadeMs`（默认 140 ms）可调，`boardVisibility()` 返回当前 `observerAlpha / hiddenAlpha / fadeMs`。
- 对手攻击：`scheduleGarbage(lines, { delayPieces, holeMasks })` 建立待生效队列；每次方块锁定并结算后，到期攻击才从底部进入。垃圾行会向上推高现有堆叠、按空洞掩码填入 8 号垃圾块，并检测是否把方块挤出顶行。未指定掩码时由独立垃圾随机流生成，不改变 7-bag 序列。
- Guideline 风格得分：Single/Double/Triple/Tetris、T-spin、mini、All-Spin、Combo、B2B ×1.5、Perfect Clear。
- 另有一套多人 attack 的近似计算，便于观察 combo 乘数与 B2B 对攻击值的影响；它不是完整在线模式模拟器，结果不用于线上对局。

Spin 的收益会随一次放置实际清掉的行数变化：

| 判定 | 0 行 | 1 行 | 2 行 | 3 行 |
| --- | ---: | ---: | ---: | ---: |
| T-Spin / All-Spin 完整 | 400 | 800 | 1200 | 1600 |
| T-Spin Mini / All-Spin Mini | 100 | 200 | 400 | — |
| 估算 attack：完整 spin | 0 | 2 | 4 | 6 |
| 估算 attack：mini spin | 0 | 1 | 2 | — |

Combo、B2B ×1.5 和 Perfect Clear 会在这张基础表上继续叠加；最终值以 [`engine.js`](engine.js) 的 `scorePlacement()` 返回的 `base / comboPoints / pcPoints / points / attack` 为准。

实验台省略了重力、锁延迟、40 行隐藏缓冲、实际对手状态和在线匹配。垃圾行采用确定性的本地攻击队列近似：支持延迟锁定、任意列空洞和 top-out，但不模拟完整在线对局的专用垃圾随机、蓄力或网络时序。搜索器直接规划合法硬降，迁移到完整游戏模拟时应重新接入这些真实时序。

## 搜索与 spin 搭建

[`planner.js`](planner.js) 是确定性的束搜索，不依赖随机数。它联合优化三类信号：

1. 本次落子的即时分数、attack、Combo 与 B2B。
2. El-Tetris 风格的表面质量：高度、洞、行/列切换、井、起伏与总高度。
3. 通用 spin 槽位特征：T 形槽会用屋檐、支撑和封角识别；开启 All-Mini / All-Spin 时，还会枚举 I/J/L/O/S/Z 的每种旋转，寻找“填满后四向全被挡住”的封闭空腔。对有意屋檐造成的“洞”会给予部分补偿，否则纯生存权重会把所有 spin 构造都当成错误。

Hold 是真正参与前瞻的动作：首回合可以把当前块放进 Hold 槽，之后可比较“打当前块”和“换 Hold 块”的两条分支。No Hold 会在候选生成前直接关闭这些分支。`chooseMove()` 返回的 `expected` 会列出规划器预估的消行、spin 类型、分数、B2B、规则、节点数和搜索深度。

### 影子棋盘与输入方块流

浏览器 agent 使用 `createShadowPlanner()`，不再把每回合的页面棋盘当真值：

1. 新局第一次规划时读取一次初始盘面，建立机器人自己的 `ShadowBoard`。
2. 正常回合只接收当前块、Next、Hold、Combo/B2B 和规则状态。
3. 规划器在自己的棋盘上搜索；待生效攻击会作为“锁定后到期”的垃圾行进入搜索树，因此候选落点看到的是加上即将到来垃圾行后的棋盘。
4. 动作确定后，用同一套 `place()` 与消行逻辑把落子写入自己的棋盘；客户端确认垃圾事件已经生效后，再按事件序号把同一批垃圾行插入影子棋盘。
5. 如果客户端因为重开、切换规则、垃圾历史缺失或外部落子导致计数不连续，影子棋盘会明确重新同步一次；同一未提交回合重复规划则是幂等的，不会重复落子。

本地测试会故意在第二回合传入一个全部填满的错误 `observation.board`，确认规划器仍使用自己的棋盘并给出能在真实模拟器执行的合法动作。`window.__spinLabAgent.inspectShadow()` 可查看当前影子棋盘。这个机制把“方块流/规则输入”和“盘面重建”解耦，适合以后接一个独立客户端适配器；当前仓库仍未实现在线客户端读取、输入合成或在线挂载。

对手攻击在 Invisible 下的信息流为：

```text
pending garbage 事件（行数、期限、holeMasks）
        ↓ 规划下一块时作为到期后棋盘参与前瞻
方块锁定 → 到期垃圾行进入正式棋盘
        ↓ garbageRevision + garbageEvents
影子棋盘按事件序号插入同样的垃圾行
```

可见画面里垃圾块不会被 Invisible 隐藏，因此既能从 `visualBoard` 校验垃圾空洞，也不需要重新识别被隐藏的普通块。

## 无头实验

跑一局：

```bash
node lab/sim.js --pieces 1000 --seed 7 --profile balanced --depth 2
```

比较固定种子批次：

```bash
node lab/sim.js --batch 5 --pieces 500 --seed 100 --profile score --depth 2
node lab/sim.js --batch 5 --pieces 500 --seed 100 --profile balanced --depth 1
node lab/sim.js --batch 3 --pieces 200 --seed 100 --profile weird --spin-rule all-spin --no-hold --invisible
```

载入训练权重：

```bash
node lab/sim.js --pieces 1000 --seed 7 --weights lab/trained-weights.json
```

输出包括：总分、分/块、行/块、spin 总数、消行 spin、T-spin、Mini、Perfect Clear、最大 Combo/B2B、峰值高度、洞和平均规划耗时。`--profile allmini/allspin/weird` 会在没有显式 `--spin-rule` 时带上该策略的默认判定；`--no-hold`、`--invisible` 可做正交组合。

## 小型参数训练

[`train.js`](train.js) 是确定性的黑盒参数搜索：同一批种子上评估多组权重，优先淘汰 top-out，再比较总分、spin 频率和消行 spin 比例；胜出者会在另一批种子上重新验证。它不是神经网络。

```bash
node lab/train.js \
  --trials 8 --games 2 --pieces 500 --depth 2 \
  --seed 2026 --out lab/trained-weights.json
```

仓库内 [`trained-weights.json`](trained-weights.json) 是一次 6 组候选、每组 150 块的小型训练结果。独立验证批次 2 局平均为：0 次 top-out、11625 分、10 次 spin、5.5 次消行 spin、17 点 attack。样本量很小，它的作用是提供可复现实验记录，不是声称全局最优。

## 浏览器端文件与 API

[`dist/spin-lab-agent.js`](../dist/spin-lab-agent.js) 是构建后的经典脚本（不是远程脚本），也可以直接在本地实验页的开发者工具里执行；[`userscript/spin-lab.user.js`](../userscript/spin-lab.user.js) 是带安装元数据、可自动挂载的同一构建。它们包含规则引擎、规划器和控制面板，不含网络请求或输入合成代码。

页面暴露 `window.__spinLab`：

```js
__spinLab.getObservation(); // 当前棋盘、队列、Hold、Combo/B2B
__spinLab.getSnapshot();    // 上述内容 + 统计 + 速度 + 运行状态
__spinLab.setSpeed(8);      // 目标块/秒
__spinLab.setRunning(true); // 开始/暂停
__spinLab.step();           // 用已注册 driver 走一步
__spinLab.sendAttack(2, {
  delayPieces: 1,
  holeMasks: [(1 << 2), (1 << 7)],
});                        // 本地模拟对手攻击
__spinLab.reset({
  seed: 77,
  scenario: 'sspin',
  rules: { spinRule: 'all-spin', noHold: true, invisible: true },
});
```

注入成功后会多出 `window.__spinLabAgent`：

```js
__spinLabAgent.setProfile('score');
__spinLabAgent.setDepth(1);
__spinLabAgent.setRule('all-spin');
__spinLabAgent.setNoHold(true);
__spinLabAgent.setInvisible(true);
__spinLabAgent.inspectShadow(); // { board, piecesAtPlan, ... }
__spinLabAgent.state;
```

## 自动验证

规则、搜索器和构建产物的 Node 测试：

```bash
node --test test/lab-*.test.js
npm test
```

本地 Chromium 端到端测试：

```bash
# 首次可在临时目录安装 Playwright 自带的 Chromium（不会使用 Edge）
PLAYWRIGHT_BROWSERS_PATH=/private/tmp/spin-lab-playwright \
  node node_modules/playwright-core/cli.js install chromium

npm run lab:e2e
```

如果浏览器没有装在 Playwright 的默认缓存里，可用 `PLAYWRIGHT_BROWSERS_PATH` 指向独立缓存；本次开发使用 `/private/tmp/spin-lab-playwright`，脚本会自动识别它。

测试只访问 `http://127.0.0.1`，使用 Playwright Chromium，不启动 Microsoft Edge。它会确认：

- 注入前 `__spinLabAgent` 不存在；
- 注入后 TSD 场景第一步拿到完整 T-spin Double；
- 在第二个本地页面单独执行 `spin-lab.user.js`，确认无需点击按钮即可自动挂载并拿到 TSD；
- 更换种子后能持续运行、得分和消行；
- 运行时把目标速度改为 20 块/秒；
- 在 S 槽、All-Spin、No Hold、Invisible 组合下选到奇形 spin；断言 Hold 禁用、可见盘面隐藏而记忆盘面仍完整；
- 在 Invisible 隐身阶段确认观察者视图进入暗色渐变（`observerAlpha <= 0.2`），同时 `visualBoard` 对被隐藏的普通块保持不可见；额外截图保存到 [`screenshots/invisible-observer.png`](screenshots/invisible-observer.png)；
- 在 Invisible 下发送两行延迟攻击，断言攻击参与前瞻、到期后进入棋盘、指定空洞正确、影子棋盘按事件同步且垃圾块仍然可见；
- 页面无脚本错误；截图保存到 [`screenshots/browser-e2e.png`](screenshots/browser-e2e.png)。

## 机制范围与边界

本地规则围绕现代俄罗斯方块的基础机制构建：SRS+、7-bag、Hold、三转角 T-Spin、T-Spin Mini、All-Mini、All-Mini+、All-Spin、Combo、B2B、Perfect Clear，以及 No Hold、Invisible 和垃圾行攻击。不同在线游戏的专用随机规则、蓄力方式和网络时序并不相同；本实验台只实现与搜索研究直接相关的确定性近似，所有计分与 attack 常量都明确写在 `lab/engine.js` 中，便于复核和修改。

这个项目的用途是离线研究规则、搜索与评分函数。不要把它改接成针对真人的在线自动对局；真实线上游戏的自动落子通常违反服务条款，也会破坏其他玩家对局的公平性。
