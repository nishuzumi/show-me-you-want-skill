# smyw (Show Me What You Want)

> **v0.3.0 · 真页直映 + 增量 Patch 评审模式**

让 AI 在真正改项目代码之前，先通过**本地同源反向代理**直接映射你运行中的真实页面，并在页面上叠加一份**最小增量 Patch**——让你在 100% 原项目真实样式上左右对比、滑块擦除、点选任意元素批注，并在网页里与 Agent 实时对话热更新方案；确认满意后再动手写业务代码。

---

## 为什么用「真页直映 + 增量 Patch」？

- **改动前 = 0 Token，100% 像素级保真**：直接代理你本地运行中的真实开发服务（如 `http://localhost:3000`），无论项目用的是 Ant Design、Element Plus、MUI、Tailwind 还是自研 CSS，侧栏、导航、表格与原有样式全部原样呈现，不靠失真线框重画。
- **改动后 = 最小增量 Patch**：AI 复用原页面 DOM 与框架类名，只输出真正改动的几处增量代码与交互弹层（弹窗、抽屉、折叠面板、表单联动均可真实点击）。复杂页面实测比线框重画再省 ~28% 输出 Token、比整页重写省 ~41%–50%。
- **绝不污染项目源码**：所有方案文件放在 `.smyw/<feature>/`（已 `.gitignore`），通过同源反向代理动态注入，原仓库保持干净。
- **零外部依赖**：纯 Node.js（≥ 18）标准库实现反向代理、SSE 实时通信、文件监听热重载与 CLI 桥接，无需 `npm install`。

---

## 安装

### 方式一：Vercel `skills` CLI（推荐）

```bash
npx skills add nishuzumi/show-me-you-want-skill -g
```

### 方式二：手动克隆

```bash
git clone https://github.com/nishuzumi/show-me-you-want-skill.git
cp -r show-me-you-want-skill/skills/smyw ~/.claude/skills/smyw
```

---

## 快速体验内置示例

仓库内置了一个基于 Ant Design 5 风格的「订单风控审核工作台」完整示例（[skills/smyw/examples/risk-console](skills/smyw/examples/risk-console)），一条命令即可启动评审：

```bash
node skills/smyw/scripts/serve.mjs skills/smyw/examples/risk-console/plan.json --open
```

浏览器将打开 `http://127.0.0.1:<port>/__smyw/`，你可以体验：

- **无限画布与 1:1 交互预览**：左右对比 / 滑块对比无缝切换，次级弹窗/抽屉沿主画布右侧按层级展开并用原型蓝线相连；点击进入 1:1 交互预览可真实点击体验所有改动与弹窗；
- **画布直接编辑与拖拽连线**：直接修改文案、调整布局、拖拽组件或将区块转为弹窗/抽屉，也可拖动蓝色触发连线重绑弹窗入口并在 1:1 交互预览中实时生效；
- **改动高亮、编号图钉与点选批注**：点击左侧改动清单（`1`–`7`）平滑定位真页元素，按 `C` 悬停点选任意 DOM 节点记录精确选择器并挂载批注；
- **流程变化 / 后端与数据 / 反馈与决策**：流程步骤支持「在画布中定位」直达界面元素，流程与表结构支持直接编辑并自动保留改前对比；
- **实时 Agent 对话标签页**：右侧检查器内置 Agent 对话与草稿附带开关，支持附带选中元素与画布编辑直发 Agent，方案更新后画布无闪烁热刷新，点击「确认方案」进入正式代码实现。

---

## 接入你自己的真实项目

1. 正常启动你项目的本地开发服务（例如 `http://localhost:3000` 或 Vite `http://localhost:5173`）。
2. 在对话里告诉 AI 你的需求并加上「**先用 smyw 给我看看方案，别直接改代码**」。
3. AI 会在 `.smyw/<feature>/` 生成 `plan.json` 与 `patches/<page>.js`，校验后启动代理服务：

```bash
# 校验方案与补丁路径
node skills/smyw/scripts/serve.mjs .smyw/<feature>/plan.json --check

# 启动同源反代评审服务（自动剥离 X-Frame-Options / CSP 并注入 Patch SDK）
node skills/smyw/scripts/serve.mjs .smyw/<feature>/plan.json --target http://localhost:3000 --open

# 后台静默等待网页端实时消息（零轮询、零空闲 token 消耗）
node skills/smyw/scripts/bridge.mjs wait .smyw/<feature>/plan.json --brief --timeout 0
```

4. 收到消息后，AI 局部修改 `patches/*.js` / `plan.json`，调用 `bridge.mjs reply` 触发浏览器热刷新；你点「✓ 确认方案」后，`bridge.mjs stop` 关闭服务并正式修改项目业务代码。

> 从 0 到 1 的全新页面（原项目还没有对应路由）同样支持：在 `plan.json` 的页面项里填写 `"html": "pages/new-page.html"` 即可在同一个评审壳里交互预览与批注。

---

## 目录结构

```text
skills/smyw/
  SKILL.md                     # Skill 指令与实时协作工作流 (v0.3.0)
  references/
    plan-format.md             # plan.json 结构与 window.__smyw 补丁 SDK 文档
  assets/
    shell.html / shell.css / shell.js   # 评审壳（画布对比/直接编辑/原型连线/1:1 预览/流程/后端/实时 Agent）
    inject.js                  # 自动注入真页的轻量 SDK（高亮图钉/直接编辑/触发路由/样式自检）
  scripts/
    lib.mjs                    # plan.json 校验、路径解析与静态样式审计
    serve.mjs                  # 同源反向代理 + 静态兜底 + SSE + 热重载服务
    bridge.mjs                 # Agent 桥接 CLI（wait / status / reply / info / stop）
  examples/
    risk-console/              # 内置 Ant Design 5 风格风控台完整示例
tests/
  live.mjs                     # 服务端与桥接集成测试（校验/反代注入/桥接/草稿吸收/样式审计）
  browser.mjs                  # 无头 Chromium 端到端回归测试（编辑态挂载/转弹窗/1:1 触发路由/隔离预览/撤销吸收）
```

## 运行测试

```bash
node tests/live.mjs
node tests/browser.mjs
```
