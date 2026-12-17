# smyw · Show Me What You Want

> **v0.4.0 · 静态快照 + 增量 Patch 实时评审工作台**

让 AI 在真正修改项目源码之前，先把你的真实页面**冻结成静态快照**，再在快照上叠加一份**最小增量 Patch 与模拟数据**——让你在 100% 原项目真实样式上左右对比、滑块擦除、直接拖拽编辑、重绑弹窗触发连线、1:1 交互预览，并在网页右侧与 Agent 实时对话热更新方案；确认满意后再动手写业务代码。评审全程离线，不接入、不启动、不修改运行中的项目服务和数据。

![无限画布总览](docs/screenshots/01-canvas-overview.png)

---

## 为什么用「静态快照 + 增量 Patch」？

- **改动前 = 0 Token，100% 像素级保真**：`snapshot.mjs` 用本机 Chrome 打开你运行中的页面**一次**（只读，写请求一律拦截），把渲染结果冻结成静态目录：脚本全部去掉、画布转图片、表单值写回 DOM、样式和字体下载到本地。无论项目使用 Ant Design、Element Plus、MUI、Tailwind 还是自研 CSS，侧栏、导航、表格与原有样式原样呈现，不靠失真线框重画。
- **不碰真实服务和数据**：评审页只服务本地静态目录，找不到的路径一律 404，页面带 CSP 禁止对外连接。在评审页里点按钮、发消息、提交表单都不会打到真实后端；Before 与 After 互不影响，对比稳定、可复现。
- **改动后 = 最小增量 Patch + 模拟数据**：AI 复用原页面 DOM 与框架类名，只输出真正改动的增量代码与真实可点击弹层，交互结果用模拟数据演示，比整页重写大幅节省输出 Token；支持静态 + CSSOM 双向样式自检，防止拼错或虚构类名。
- **Figma 式画布直接编辑 + 1:1 运行时同步**：不只是「看图提意见」——你可以直接在画布上改字、调布局、把卡片一键转为弹窗/抽屉、拖动原型蓝线改绑弹窗触发按钮，并立刻进入 **1:1 交互预览** 亲手点着试。
- **绝不污染项目源码**：快照、方案与补丁集中在 `.smyw/<feature>/`（已加入 `.gitignore`），确认方案前零业务代码改动。
- **零外部依赖**：纯 Node.js 标准库实现静态服务、SSE 实时通信、文件监听热重载与 CLI 桥接，无需 `npm install`。评审服务需要 Node ≥ 18；快照命令需要 Node ≥ 22（用全局 `WebSocket` 连接 Chrome DevTools Protocol）和本机 Chrome / Chromium。

---

## 安装

### 方式一：Vercel `skills` CLI（推荐）

支持自动安装到 Claude Code、Cursor、Codex 等主流支持 `SKILL.md` 的 Agent：

```bash
# 全局安装（所有项目可用）
npx skills add nishuzumi/show-me-you-want-skill -g

# 或仅安装到当前项目
npx skills add nishuzumi/show-me-you-want-skill
```

### 方式二：手动克隆

```bash
git clone https://github.com/nishuzumi/show-me-you-want-skill.git
cd show-me-you-want-skill

# Claude Code（全局可用）
ln -s "$PWD/skills/smyw" ~/.claude/skills/smyw
# 或复制到目标项目
cp -r skills/smyw <你的项目>/.claude/skills/smyw
```

---

## 快速体验内置示例

仓库内置了基于 Ant Design 5 风格的「订单风控审核工作台」完整示例（[`skills/smyw/examples/risk-console`](skills/smyw/examples/risk-console)），一条命令即可启动评审：

```bash
node skills/smyw/scripts/serve.mjs skills/smyw/examples/risk-console/plan.json --open
```

浏览器将打开 `http://127.0.0.1:<port>/__smyw/`，下方所有截图均直接采集自该内置示例。

---

## 功能导览

### 1. 无限画布：Before vs After 左右对比 + 次级弹层展开

默认以 Figma 风格无限画布展开页面：**左侧 Before = 原页面静态快照，右侧 After = 叠加增量 Patch 后的快照**，弹窗与抽屉沿 After 右侧按层级自动展开（支持多级嵌套如「抽屉 → 二次确认弹窗」），并以蓝色贝塞尔连线标注触发入口。双指滑动、拖拽空白处或按住空格可平移，⌘/Ctrl + 滚轮平滑缩放。

![无限画布总览](docs/screenshots/01-canvas-overview.png)

### 2. 像素级滑块对比（Wipe Compare）

点击底部工具栏一键切换为滑块擦除对比，原样叠加 Before 与 After 两层页面，拖动中间蓝色手柄即可逐像素核对新增卡片、表格列与按钮变化，且不重载 iframe、零闪烁切换。

![滑块对比](docs/screenshots/02-wipe-compare.png)

### 3. 画布直接编辑（改字 / 调布局 / 排序 / 组件拖入）

点击 After 画板或次级弹窗内的任意真实元素即可直接选中并编辑：支持修改文案、切换横向/纵向/网格排列与宽度、上下调整顺序、复制/隐藏元素，以及从左侧「资源」面板拖入项目原样组件块。右侧检查器同步展示关联的弹层与业务流程步骤。

![画布直接编辑](docs/screenshots/03-direct-edit.png)

### 4. 一键转为弹窗 / 抽屉

在右侧检查器点击「转换为弹层 → 弹窗 / 抽屉」，选中的卡片会就地替换为触发按钮，同时在画布右侧平滑长出对应的弹窗/抽屉画板与蓝色触发连线，视角自动缩放以同时框住原页面与新弹层，底部提供一键撤销。

![一键转为弹窗](docs/screenshots/04-convert-modal.png)

### 5. 拖拽原型连线重绑触发器（1:1 实时生效）

拖动蓝色触发连线的任意端点（或点击弹层检查器里的「重新指定触发按钮」），即可将弹窗/抽屉的触发入口改连到页面上的任意其他按钮。重绑后的规则会**实时编译为运行时 Trigger Router**——不仅画布连线同步更新，进入 1:1 交互预览后点击新按钮会直接弹出该弹窗，原按钮则自动屏蔽提示。

![拖拽原型连线重绑](docs/screenshots/05-wire-relink.png)

### 6. 1:1 交互预览模式

点击右上角 `▶` 进入全屏 1:1 交互预览，可在页面中自由切换「改动后 / 改动前」并亲手点击所有新增按钮、抽屉、多级弹窗与重绑后的触发入口；你在次级弹窗内直接修改过的文案也会同步生效。若重绑目标无法在当前 DOM 原地挂载，自动降级为隔离预览弹层。

![1:1 交互预览](docs/screenshots/06-interact-1to1.png)

### 7. 改动编号图钉与点选元素批注

点击左侧改动列表或画布编号图钉（`1`–`7`）可平滑定位改动元素；按 `C` 或点击批注工具悬停点选页面任意节点，自动捕获精确 CSS 选择器并支持按「必须改 / 疑问 / 建议」与分类记录批注，或一键直发 Agent。

![点选元素批注](docs/screenshots/07-comment-pin.png)

### 8. 流程变化（多泳道差异时间线）

「流程变化」页以 Metro-Rail 多角色泳道清晰呈现改动前后的步骤增删与字符级 Diff，支持直接点击步骤在右侧编辑文案、角色、关联接口与排序，也可一键「在画布中定位」跳回对应界面改动。

![流程变化](docs/screenshots/08-flows-diff.png)

### 9. 后端与数据（表结构 & API 前后对比）

「后端与数据」页自动拆分数据表结构与后端服务/接口，采用 GitHub Diff 风格展示新增字段、枚举扩展、索引与废弃接口，同样支持直接在右侧检查器增删改字段定义并自动保留改前对比。

![后端与数据](docs/screenshots/09-backend-diff.png)

### 10. 实时 Agent 对话与反馈决策闭环

「反馈与决策」页汇总所有待确认问题选项、批注、画布直接编辑与风格标签，支持一键复制/下载结构化 Markdown（`smyw-edit@1`）。右侧检查器内置 **Agent 实时对话**标签页，支持一键切换「附带编辑 ✓ / 不附带编辑」（纯问答不误清草稿），Agent 更新 Patch 后画布自动无闪烁热刷新并自动吸收已落地编辑，点击「确认方案」即可通知 Agent 开始修改正式业务代码。

![实时 Agent 对话与反馈决策](docs/screenshots/10-agent-live-feedback.png)

---

## 用在你自己的项目上

1. 正常启动你项目的本地开发服务（例如 `http://localhost:3000` 或 Vite `http://localhost:5173`）。smyw 不会替你启动或修改它。
2. 在对话里告诉 AI 你的需求并加上「**先用 smyw 给我看看方案，别直接改代码**」。
3. AI 先把目标页面冻结成静态快照，再在 `.smyw/<feature>/` 生成 `plan.json`（`target: "./app"`）与 `patches/<page>.js`，校验后启动评审服务：

```bash
# 冻结页面（只读访问一次；--wait / --steps 可先把页面带到需要的状态）
node skills/smyw/scripts/snapshot.mjs http://localhost:3000/risk/orders .smyw/<feature>/app --wait '#app-content'

# 校验方案、补丁路径与静态样式类名
node skills/smyw/scripts/serve.mjs .smyw/<feature>/plan.json --check

# 启动评审服务（只服务本地静态目录，target 写成 URL 会直接报错）
node skills/smyw/scripts/serve.mjs .smyw/<feature>/plan.json --open

# 后台静默等待网页端实时消息（零轮询、零空闲 Token 消耗）
node skills/smyw/scripts/bridge.mjs wait .smyw/<feature>/plan.json --brief --timeout 0
```

4. 收到消息后，AI 局部修改 `patches/*.js` / `plan.json`（递增 `version`，需要演示的交互用模拟数据写在 Patch 里），调用 `bridge.mjs reply --text "..."` 触发浏览器热刷新并吸收画布编辑；你点击「确认方案」后，`bridge.mjs stop` 关闭服务并正式修改项目业务代码。

快照参数（`--viewport`、`--wait`、`--steps`、`--file` 等）见 [`references/plan-format.md`](skills/smyw/references/plan-format.md#5-静态快照snapshotmjs)。

> 从 0 到 1 的全新页面（原项目尚无对应路由）同样支持：在 `plan.json` 的页面项里填写 `"html": "pages/new-page.html"` 即可在同一个评审壳中并排预览、编辑与批注。

---

## 目录结构

```text
skills/smyw/
  SKILL.md                     # Skill 指令与实时协作工作流 (v0.4.0)
  references/
    plan-format.md             # plan.json、smyw-edit@1 与 window.__smyw SDK 规范
  assets/
    shell.html / shell.css / shell.js   # 评审壳（画布对比/直接编辑/原型连线/1:1 预览/流程/后端/实时 Agent）
    inject.js                  # 注入评审页面的轻量 SDK（高亮图钉/直接编辑/触发路由/样式自检）
  scripts/
    lib.mjs                    # plan.json 校验、路径解析与静态样式审计
    snapshot.mjs               # 用本机 Chrome 把运行中的页面冻结成静态目录（只读、离线）
    serve.mjs                  # 本地静态目录服务 + 补丁注入 + SSE + 热重载
    bridge.mjs                 # Agent 桥接 CLI（wait / status / reply / info / stop）
  examples/
    risk-console/              # 内置 Ant Design 5 风格风控台完整示例
docs/
  screenshots/                 # v0.3.0 高清功能截图
tests/
  live.mjs                     # 服务端与桥接集成测试（校验/静态服务与 CSP/桥接/草稿吸收/样式审计）
  snapshot.mjs                 # 快照端到端测试（去脚本/画布转图/表单值/资源本地化/写请求拦截）
  browser.mjs                  # 无头 Chromium 端到端回归测试（编辑态挂载/转弹窗/1:1 触发路由/隔离预览/撤销吸收）
```

## 运行测试

```bash
# 服务端、静态服务、桥接与样式审计集成测试
node tests/live.mjs

# 快照端到端测试（需要 Node ≥ 22 与本机 Chrome / Chromium，找不到时自动跳过）
node tests/snapshot.mjs

# 无头 Chromium 浏览器端到端回归测试（自动发现本机 Chrome / Chromium）
node tests/browser.mjs
```
