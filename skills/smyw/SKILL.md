---
name: smyw
description: "在写代码前，把真实项目页面冻结成静态快照，叠加最小增量 Patch 和模拟数据，让用户直观对比改动前后、滑块擦除、点选元素批注，并在网页中与 Agent 实时对话热更新方案；评审全程离线，不接入运行中的服务。触发场景：改界面/加功能/做新需求前先看效果、需要用户确认原型/改版方案、\"先给我看看方案\"、\"先出个原型\"、\"不要直接写代码\"、\"show me\"、\"smyw\"。"
metadata:
  version: "0.4.0"
---

# smyw — 改代码前，在真实页面的静态快照上先看改版方案

用户提需求（改页面、加功能、调交互、改流程）时，**不要先改项目源码**，也不要把已有项目重新画成失真的线框。用 `smyw`：

- **改动前（Before）**：用 `snapshot.mjs` 把运行中的真实页面**只读访问一次**，冻结成静态目录（脚本全部去掉、画布转图片、表单值写回 DOM、样式和字体下载到本地）。之后评审全程离线，像素级还原原页面。
- **改动后（After）**：在快照上注入你写的最小增量 Patch（复用原页 DOM 与 CSS 类名），需要的交互（发消息、提交、弹窗、加载结果）都在 Patch 里用**模拟数据**演示。
- **评审闭环**：浏览器内提供无限画布左右对比、像素级滑块对比、次级弹窗展开与拖拽连线改绑、1:1 交互预览、直接编辑与点选批注、流程/后端变化页，以及右侧检查器内置 **实时 Agent 对话**，确认方案后再动手写正式业务代码。

## 工作流

1. **读懂原页面结构与样式约定**：
   - 找到目标页面对应的源码和它的地址（如 `http://localhost:3000/risk/orders`）。**服务没在运行就请用户启动并告诉你地址**，不要自己起服务、改配置或造假后端；全新页面（项目里还没有路由）直接写独立 `html` 页，不需要快照。
   - 记录原页面可直接复用的 DOM 选择器 / id 与框架 CSS 类名（如 `.ant-card`、`.el-button`、Tailwind 类等），**不需通读整套设计系统 CSS**。
2. **冻结静态快照**（Node ≥ 22，需本机 Chrome / Chromium；`--steps` 等参数见 [references/plan-format.md](references/plan-format.md#5-静态快照snapshotmjs)）：
   ```bash
   node <skill_dir>/scripts/snapshot.mjs http://localhost:3000/risk/orders .smyw/<feature>/app --wait '#app-content'
   ```
   - 页面要先到某个状态（展开侧栏、输入框里有字）时，用 `--steps` 点击 / 输入；**不要用步骤去发送、提交、下单**——快照期间所有非 GET 请求都会被拦截，这类状态改在 Patch 里用模拟数据演示。
   - 原页面已有的弹窗也要对比时，打开它再快照一份：`--steps '[{"click":"#btn-rules"}]' --file risk/orders/rules-open.html`，在 `panels[].beforePath` 里引用。
   - 终端会打印 `plan.json` 该填的 `target` 与页面 `path`。
3. **编写方案清单与最小增量 Patch**（格式见 [references/plan-format.md](references/plan-format.md)）：
   - 在 `.smyw/<feature>/` 下写入：
     - `plan.json`（`target: "./app"`，`pages[].path` 填快照路径，另含 `title`、`summary`、`pages[].changes`、`flows`、`backend`、`questions`）
     - `patches/<page>.js`（使用注入的 `window.__smyw` SDK，只写增量新增/修改/删除与弹窗抽屉交互，并用 `__smyw.mark(el, id, type)` 对齐编号图钉；若原页没有现成弹层样式，可用 `__smyw.modal()` / `__smyw.drawer()`）。快照里原页面的脚本已去掉，所有要演示的交互都在 Patch 里绑事件、用写死的模拟数据。
   - 先运行校验确保零错误（`--check` 会核对 Patch / 新页里用到的 CSS 类名是否存在于快照样式表中，并提示相近真实类名）：
     ```bash
     node <skill_dir>/scripts/serve.mjs .smyw/<feature>/plan.json --check
     ```
4. **启动评审服务**（后台常驻，零依赖，只服务本地静态目录）：
   ```bash
   node <skill_dir>/scripts/serve.mjs .smyw/<feature>/plan.json --open
   ```
   - 终端会输出评审地址 `http://127.0.0.1:<port>/__smyw/`，把它发给用户。
   - 接着在后台静默挂起接单等待（**零轮询、不耗 token**）：
     ```bash
     node <skill_dir>/scripts/bridge.mjs wait .smyw/<feature>/plan.json --brief --timeout 0
     ```
5. **响应实时对话与热更新**：
   - 收到用户消息后，读取返回的 `reqFile`（包含用户文字、选中的精确 CSS selector 与附带批注汇总）；若返回了 `editsFile`，一并读取用户在画布上做的直接编辑指令（`smyw-edit@1`，含改字、调布局、转弹窗 `convert`、改绑触发连线 `relink` 以及流程/后端 `planEdits`）。
   - 用 `bridge.mjs status` 推送进度 → 若只需问答讨论，直接回复且**不要递增 `version`**（系统会自动保留用户的画布草稿）；若需修改原型，局部更新 `patches/<page>.js` 与 `plan.json`（递增 `version`），校验通过后执行：
     ```bash
     node <skill_dir>/scripts/bridge.mjs reply .smyw/<feature>/plan.json --text "已更新为 v2：……"
     ```
   - `version` 递增后服务端会自动吸收本轮提交的画布草稿并通知浏览器无闪烁热刷新（如只需吸收指定 ID 可加 `--absorbed <id1,id2>`，需保留草稿可加 `--keep-edits`）。
   - 随后继续挂起 `bridge.mjs wait --brief --timeout 0` 等待下一条消息，直到收到 `kind === "approve"`（用户点击「确认方案」）。
6. **确认后落地代码并收尾**：
   - 用户确认方案后，执行 `node <skill_dir>/scripts/bridge.mjs stop .smyw/<feature>/plan.json` 关闭评审服务，再按照确认后的方案正式修改项目源代码。

## 原则

- **评审阶段只用静态快照和模拟数据**：不接入、不启动、不修改运行中的项目服务和数据；快照只做一次只读访问，之后全程离线。需要的交互在 Patch 里用模拟数据演示。`target` 只能是本地静态目录，写成 URL 会直接报错。
- **绝不污染项目源码**：评审阶段所有改动只存在于 `.smyw/<feature>/`，不修改项目业务代码。
- **最近途径复刻原 UI**：直接继承快照里的 DOM 与框架 className，只写增量变化；未改动区域 0 token。
- **不写死在页面上的假文案**：需要弹窗、抽屉、折叠面板、表单联动、发送后出结果的地方，直接在 Patch 里绑点击事件并填入模拟数据，让用户在「改动后（可交互）」里亲手试一遍。
