---
name: smyw
description: "在写代码前，通过同源反向代理直映真实项目页面并叠加最小增量 Patch，让用户直观对比改动前后、滑块擦除、点选元素批注并在网页中与 Agent 实时对话热更新方案。触发场景：改界面/加功能/做新需求前先看效果、需要用户确认原型/改版方案、\"先给我看看方案\"、\"先出个原型\"、\"不要直接写代码\"、\"show me\"、\"smyw\"。"
metadata:
  version: "0.3.0"
---

# smyw — 改代码前，在真实页面上先看改版方案

用户提需求（改页面、加功能、调交互、改流程）时，**不要先改项目源码**，也不要把已有项目重新画成失真的线框。用 `smyw` 启动本地同源反向代理：

- **改动前（Before）**：直接映射项目本地运行中的真实页面（**0 token 重画**，100% 原样保真，无论项目用 Ant Design / Element / MUI / Tailwind / 自研 CSS）。
- **改动后（After）**：在真实页面上注入你编写的最小增量 Patch（复用原项目 DOM 与 CSS 类名），呈现像素级一致、真实可点击的改版效果。
- **评审闭环**：浏览器内提供无限画布左右对比、像素级滑块对比、次级弹窗展开与拖拽连线改绑、1:1 交互预览、直接编辑与点选批注、流程/后端变化页，以及右侧检查器内置 **实时 Agent 对话**，确认方案后再动手写正式业务代码。

## 工作流

1. **读懂原页面结构与样式约定**：
   - 找到目标页面对应的源码与本地开发服务 URL（如 `http://localhost:3000/risk/orders`；如果还没起，先确认端口或让用户告知，或者对无现成页面的新需求使用独立 `html` 页）。
   - 记录原页面可直接复用的 DOM 选择器 / id 与框架 CSS 类名（如 `.ant-card`、`.el-button`、Tailwind 类等），**不需通读整套设计系统 CSS**。
2. **编写方案清单与最小增量 Patch**（格式见 [references/plan-format.md](references/plan-format.md)）：
   - 在项目根目录的 `.smyw/<feature>/` 下写入：
     - `plan.json`（含 `title`、`summary`、`target`、`pages[].changes`、`flows`、`backend`、`questions`）
     - `patches/<page>.js`（使用注入的 `window.__smyw` SDK，只写增量新增/修改/删除与弹窗抽屉交互，并用 `__smyw.mark(el, id, type)` 对齐编号图钉；若目标项目本身没有现成弹层样式，可直接用 `__smyw.modal()` / `__smyw.drawer()` 自动吸取原页主题的通用中性容器）
   - 先运行校验确保零错误（`--check` 会自动核对 Patch / 新页里用到的 CSS 类名是否存在于项目样式表中，并提示相近真实类名）：
     ```bash
     node <skill_dir>/scripts/serve.mjs .smyw/<feature>/plan.json --check
     ```
3. **启动实时反向代理评审服务**（后台常驻，零依赖）：
   ```bash
   node <skill_dir>/scripts/serve.mjs .smyw/<feature>/plan.json --target http://localhost:3000 --open
   ```
   - 终端会输出评审地址 `http://127.0.0.1:<port>/__smyw/`，把它发给用户。
   - 接着在后台静默挂起接单等待（**零轮询、不耗 token**）：
     ```bash
     node <skill_dir>/scripts/bridge.mjs wait .smyw/<feature>/plan.json --brief --timeout 0
     ```
4. **响应实时对话与热更新**：
   - 收到用户消息后，读取返回的 `reqFile`（包含用户文字、选中的精确 CSS selector 与附带批注汇总）；若返回了 `editsFile`，一并读取用户在画布上做的直接编辑指令（`smyw-edit@1`，含改字、调布局、转弹窗 `convert`、改绑触发连线 `relink` 以及流程/后端 `planEdits`）。
   - 用 `bridge.mjs status` 推送进度 → 若只需问答讨论，直接回复且**不要递增 `version`**（系统会自动保留用户的画布草稿）；若需修改原型，局部更新 `patches/<page>.js` 与 `plan.json`（递增 `version`），校验通过后执行：
     ```bash
     node <skill_dir>/scripts/bridge.mjs reply .smyw/<feature>/plan.json --text "已更新为 v2：……"
     ```
   - `version` 递增后服务端会自动吸收本轮提交的画布草稿并通知浏览器无闪烁热刷新（如只需吸收指定 ID 可加 `--absorbed <id1,id2>`，需保留草稿可加 `--keep-edits`）。
   - 随后继续挂起 `bridge.mjs wait --brief --timeout 0` 等待下一条消息，直到收到 `kind === "approve"`（用户点击「确认方案」）。
5. **确认后落地代码并收尾**：
   - 用户确认方案后，执行 `node <skill_dir>/scripts/bridge.mjs stop .smyw/<feature>/plan.json` 关闭代理服务，再按照确认后的方案正式修改项目源代码。

## 原则

- **绝不污染项目源码**：评审阶段所有改动只存在于 `.smyw/<feature>/patches/`，不修改项目业务代码。
- **最近途径复刻原 UI**：直接继承原页面的 DOM 与框架 className，只写增量变化；未改动区域 0 token。
- **不写死在页面上的假文案**：需要弹窗、抽屉、折叠面板、表单联动的地方，直接在 Patch 里绑真实点击事件，让用户在「改动后（可交互）」里亲手试一遍。
