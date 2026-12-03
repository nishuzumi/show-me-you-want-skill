# smyw · Show Me What You Want

> **v0.3.0 · 真页直映 + 增量 Patch 实时评审工作台**

让 AI 在真正修改项目源码之前，先通过**本地同源反向代理**直接映射你运行中的真实页面，并在真页上叠加一份**最小增量 Patch**——让你在 100% 原项目真实样式上左右对比、滑块擦除、直接拖拽编辑、重绑弹窗触发连线、1:1 交互预览，并在网页右侧与 Agent 实时对话热更新方案；确认满意后再动手写业务代码。

![无限画布总览](docs/screenshots/01-canvas-overview.png)

---

## 为什么用「真页直映 + 增量 Patch」？

- **改动前 = 0 Token，100% 像素级保真**：直接代理你本地运行中的真实开发服务（如 `http://localhost:3000`、`http://localhost:5173`），无论项目使用 Ant Design、Element Plus、MUI、Tailwind 还是自研 CSS，侧栏、导航、表格与原有样式原样呈现，不靠失真线框重画。
- **改动后 = 最小增量 Patch**：AI 复用原页面 DOM 与框架类名，只输出真正改动的增量代码与真实可点击弹层，比整页重写大幅节省输出 Token；支持静态 + CSSOM 双向样式自检，防止拼错或虚构类名。
- **Figma 式画布直接编辑 + 1:1 运行时同步**：不只是「看图提意见」——你可以直接在画布上改字、调布局、把卡片一键转为弹窗/抽屉、拖动原型蓝线改绑弹窗触发按钮，并立刻进入 **1:1 交互预览** 亲手点着试。
- **绝不污染项目源码**：所有方案文件集中在 `.smyw/<feature>/`（已加入 `.gitignore`），通过同源反代动态注入，确认方案前零业务代码改动。
- **零外部依赖**：纯 Node.js（≥ 18）标准库实现反向代理、SSE 实时通信、文件监听热重载与 CLI 桥接，无需 `npm install`。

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

默认以 Figma 风格无限画布展开页面：**左侧 Before = 原项目真页，右侧 After = 叠加增量 Patch 后的真实页面**，弹窗与抽屉沿 After 右侧按层级自动展开（支持多级嵌套如「抽屉 → 二次确认弹窗」），并以蓝色贝塞尔连线标注触发入口。双指滑动、拖拽空白处或按住空格可平移，⌘/Ctrl + 滚轮平滑缩放。

![无限画布总览](docs/screenshots/01-canvas-overview.png)

### 2. 像素级滑块对比（Wipe Compare）

点击底部工具栏一键切换为滑块擦除对比，原样叠加 Before 与 After 两层真页，拖动中间蓝色手柄即可逐像素核对新增卡片、表格列与按钮变化，且不重载 iframe、零闪烁切换。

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

点击右上角 `▶` 进入全屏 1:1 交互预览，可在真实页面中自由切换「改动后 / 改动前」并亲手点击所有新增按钮、抽屉、多级弹窗与重绑后的触发入口；你在次级弹窗内直接修改过的文案也会同步生效。若重绑目标无法在当前 DOM 原地挂载，自动降级为隔离预览弹层。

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

## 接入你自己的真实项目

1. 正常启动你项目的本地开发服务（例如 `http://localhost:3000` 或 Vite `http://localhost:5173`）。
2. 在对话里告诉 AI 你的需求并加上「**先用 smyw 给我看看方案，别直接改代码**」。
3. AI 会在 `.smyw/<feature>/` 生成 `plan.json` 与 `patches/<page>.js`，校验后启动代理服务：

```bash
# 校验方案、补丁路径与静态样式类名
node skills/smyw/scripts/serve.mjs .smyw/<feature>/plan.json --check

# 启动同源反代评审服务（自动剥离 X-Frame-Options / CSP 并注入 SDK）
node skills/smyw/scripts/serve.mjs .smyw/<feature>/plan.json --target http://localhost:3000 --open

# 后台静默等待网页端实时消息（零轮询、零空闲 Token 消耗）
node skills/smyw/scripts/bridge.mjs wait .smyw/<feature>/plan.json --brief --timeout 0
```

4. 收到消息后，AI 局部修改 `patches/*.js` / `plan.json`（递增 `version`），调用 `bridge.mjs reply --text "..."` 触发浏览器热刷新并吸收画布编辑；你点击「确认方案」后，`bridge.mjs stop` 关闭服务并正式修改项目业务代码。

> 从 0 到 1 的全新页面（原项目尚无对应路由）同样支持：在 `plan.json` 的页面项里填写 `"html": "pages/new-page.html"` 即可在同一个评审壳中并排预览、编辑与批注。

---

## 目录结构

```text
skills/smyw/
  SKILL.md                     # Skill 指令与实时协作工作流 (v0.3.0)
  references/
    plan-format.md             # plan.json、smyw-edit@1 与 window.__smyw SDK 规范
  assets/
    shell.html / shell.css / shell.js   # 评审壳（画布对比/直接编辑/原型连线/1:1 预览/流程/后端/实时 Agent）
    inject.js                  # 自动注入真页的轻量 SDK（高亮图钉/直接编辑/触发路由/样式自检）
  scripts/
    lib.mjs                    # plan.json 校验、路径解析与静态样式审计
    serve.mjs                  # 同源反向代理 + 静态兜底 + SSE + 热重载服务
    bridge.mjs                 # Agent 桥接 CLI（wait / status / reply / info / stop）
  examples/
    risk-console/              # 内置 Ant Design 5 风格风控台完整示例
docs/
  screenshots/                 # v0.3.0 高清功能截图
tests/
  live.mjs                     # 服务端与桥接集成测试（校验/反代注入/桥接/草稿吸收/样式审计）
  browser.mjs                  # 无头 Chromium 端到端回归测试（编辑态挂载/转弹窗/1:1 触发路由/隔离预览/撤销吸收）
```

## 运行测试

```bash
# 服务端、代理注入、桥接与样式审计集成测试
node tests/live.mjs

# 无头 Chromium 浏览器端到端回归测试（自动发现本机 Chrome / Chromium）
node tests/browser.mjs
```
