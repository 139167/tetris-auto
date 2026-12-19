# Spin Lab

一个在本机运行的现代俄罗斯方块研究项目，重点是规则模拟、spin 搭建、落点搜索和可视化实验。项目不需要连接任何在线游戏服务，浏览器部分只监听 `127.0.0.1` / `localhost`。

## 核心能力

- **规则引擎**：10×20 棋盘、七种标准方块、7-bag、SRS+ 旋转与踢墙。
- **Spin 判定**：T-Spin、T-Spin Mini、All-Mini、All-Mini+、All-Spin，以及非 T 方块的旋转可达封闭槽位。
- **计分状态**：Single / Double / Triple / Tetris、T-Spin、Mini、All-Spin、Combo、B2B 与 Perfect Clear。
- **Mod 支持**：No Hold、Invisible、可调 spin 判定规则。
- **攻击模拟**：延迟生效的垃圾行队列、多空洞掩码、堆叠上移与 top-out。
- **影子棋盘**：正常回合只依赖当前块、Next、Hold、规则状态和机器人自己的盘面记忆。
- **前瞻规划**：确定性束搜索，可比较 1–3 块前瞻、Hold 分支、spin 槽位与即将到来的垃圾行。
- **观察者画面**：Invisible 下机器人看不到被隐藏的普通块；人看到的画布保留完整棋盘，并用平滑渐变显示明暗状态。
- **实验工具**：固定随机种子、可调速度、无头批量模拟、参数训练和浏览器端到端测试。

## 在线 userscript：Spin Lab 引擎接进真实客户端

`userscript/tetris-spin-bot.user.js` 是把本仓库的 Spin Lab 引擎 + 规划器接到真实网页客户端上的篡改猴脚本（`@match https://tetr.io/*`）。

```bash
node scripts/build-spin-bot.mjs     # 重新生成 userscript（engine + planner + online-bot）
```

面板里可以选：

- **策略**：平衡 / 刷分 / 生存 / All-Mini+ / All-Spin / weird 等 profile
- **前瞻深度**：1–3 块
- **Spin 判定**：standard / all-mini / all-mini-plus / all-spin
- **Mods**：No Hold、Invisible（可以叠加，即复合 mod）
- **速度**：目标块/分钟（0 = 不限）

以及 F2 开始/停止、F3 框选棋盘、apply visual settings（棋盘不透明度 1、网格 0、ghost 1）。脚本会从画布读棋盘，从右侧 NEXT 预览列按颜色分带读队列，然后把 `chooseMove()` 的落点和路径翻译成按键。Hold 槽位由脚本自己跟踪。

安装：篡改猴 → 添加新脚本 → 粘贴 `userscript/tetris-spin-bot.user.js` → 保存。

## 快速启动

```bash
cd /Users/mimiter/Desktop/Projects/tetris-auto
node scripts/build-spin-lab.mjs
LAB_NO_OPEN=1 node lab/server.js --port 7810
```

打开本地实验台：

```text
http://127.0.0.1:7810
```

页面提供四种启动方式：

1. 点击页面里的“注入本地 JS”。
2. 在 Tampermonkey / Violentmonkey 中导入单文件 userscript，访问本地实验台后自动挂载。
3. 用 `npm run lab:sim` 或 `node lab/sim.js` 在终端运行无头实验。
4. 用 `window.__spinLab` 与 `window.__spinLabAgent` 从控制台控制实验。

## 单文件产物

构建命令会同时生成两个自包含脚本：

| 文件 | 用途 |
| --- | --- |
| [`dist/spin-lab-agent.js`](dist/spin-lab-agent.js) | 经典脚本，可在本地实验页注入或由页面按钮加载 |
| [`userscript/spin-lab.user.js`](userscript/spin-lab.user.js) | 带 userscript 元数据的单文件版本，可导入脚本管理器 |

两个文件都只匹配本地回环地址；运行时还会再次检查 hostname。它们不包含网络请求、在线客户端读取或输入合成代码。

重新构建：

```bash
node scripts/build-spin-lab.mjs
```

## 实验台操作

- **场景**：空棋盘、T-Spin Double、独立 T-Spin Mini、S 形 All-Spin 槽、Combo 井、崎岖残局。
- **速度**：目标间隔为 0.5–30 块/秒，实际速度受当前规划耗时影响。
- **策略**：平衡、刷分、生存、All-Mini+、All-Spin、奇形 Spin。
- **前瞻**：1–3 块；默认 2 块。
- **Spin 判定**：`standard`、`all-mini`、`all-mini-plus`、`all-spin`。
- **No Hold**：从合法性枚举和搜索树中移除全部 Hold 动作。
- **Invisible**：机器人输入使用隐藏普通块后的可见棋盘与自身记忆；人看到的画布显示完整棋盘，普通块按周期平滑变暗和变亮，垃圾块保持正常亮度。
- **模拟攻击**：选择 1–8 行与延迟，在本地生成对手攻击，观察垃圾行进入后的规划。

更详细的规则、API、攻击队列、影子棋盘和测试说明见 [`lab/README.md`](lab/README.md)。

## 无头模拟与训练

运行固定种子的单局：

```bash
node lab/sim.js --pieces 1000 --seed 7 --profile balanced --depth 2
```

比较固定种子批次：

```bash
node lab/sim.js --batch 5 --pieces 500 --seed 100 --profile score --depth 2
node lab/sim.js --batch 5 --pieces 500 --seed 100 --profile balanced --depth 1
```

组合 mod：

```bash
node lab/sim.js \
  --pieces 200 --seed 3 \
  --profile weird --spin-rule all-spin \
  --no-hold --invisible
```

载入已训练权重：

```bash
node lab/sim.js --pieces 1000 --seed 7 --weights lab/trained-weights.json
```

运行小型参数搜索：

```bash
node lab/train.js \
  --trials 8 --games 2 --pieces 500 --depth 2 \
  --seed 2026 --out lab/trained-weights.json
```

## 目录结构

| 路径 | 作用 |
| --- | --- |
| [`lab/engine.js`](lab/engine.js) | 规则、旋转、spin 判定、计分、mod、垃圾行与观察者可见性 |
| [`lab/planner.js`](lab/planner.js) | 前瞻搜索、槽位评估、影子棋盘与垃圾行前瞻 |
| [`lab/agent-main.js`](lab/agent-main.js) | 浏览器 agent 控制面板与 API 注册 |
| [`lab/public/`](lab/public/) | 本地实验台页面与画布渲染 |
| [`lab/server.js`](lab/server.js) | 仅绑定回环地址的静态服务器 |
| [`lab/sim.js`](lab/sim.js) | 无头模拟与批量统计 |
| [`lab/train.js`](lab/train.js) | 确定性参数搜索 |
| [`lab/e2e.js`](lab/e2e.js) | 本机 Chromium 端到端测试 |
| [`scripts/build-spin-lab.mjs`](scripts/build-spin-lab.mjs) | 单文件构建脚本 |
| [`test/lab-*.test.js`](test/) | 规则、规划器、mod、垃圾行和构建产物测试 |
| [`lab/screenshots/`](lab/screenshots/) | 本地实验台截图 |

## 验证

```bash
npm test
npm run lab:e2e
```

当前测试覆盖：

- SRS+ 可达落点与旋转进入的槽位。
- T-Spin、Mini、All-Mini、All-Mini+、All-Spin 与奇形方块 spin。
- 不同消行数的 Mini / 完整 spin 分值与 attack。
- No Hold、Invisible 的可见棋盘与观察者画面。
- 影子棋盘的独立维护、错误棋盘隔离与重复规划幂等性。
- 延迟攻击、多空洞垃圾行、堆叠上移、top-out 和影子棋盘事件同步。
- 本地 userscript 的元数据、回环限制与自动挂载。

## 范围

本项目用于离线规则研究、搜索算法实验和本地可视化。它不连接在线游戏，不读取第三方客户端状态，也不合成在线游戏输入。即使某些流程只影响单人模式或只使用临时身份，在线客户端自动操作仍不属于当前实现范围。
