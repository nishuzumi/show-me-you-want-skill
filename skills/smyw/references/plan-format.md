# smyw `plan.json` 与增量 Patch 规范

`smyw` 只服务本地静态目录：**改动前（Before）= `snapshot.mjs` 冻结的原页面静态快照（0 token）**，**改动后（After）= 同一份快照 + AI 编写的最小增量 Patch 与模拟数据**。评审阶段不接入、不启动、不修改运行中的项目服务和数据。

## 1. 目录结构

将方案文件放在项目根目录的 `.smyw/<feature>/` 下（已加入 `.gitignore`，绝不污染项目源码）：

```text
.smyw/<feature>/
  app/                   # snapshot.mjs 生成的静态快照（target 指向这里）
    risk/orders/index.html
    _snapshot/           # 快照下载到本地的样式、字体、图片、画布截图
  plan.json              # 方案清单（页面、改动列表、流程、后端、待确认问题）
  patches/<page>.js      # 改动后增量 DOM / 交互补丁（复用原项目 CSS 类名）
  patches/<page>.css     # 可选：仅当原项目没有对应样式类时补充少量样式
```

## 2. `plan.json` 格式

```json
{
  "id": "risk-console-ai",
  "title": "订单风控审核工作台：接入 AI 风险归因与批量处置",
  "summary": "用 2–3 句人话讲清楚这次改了什么、为什么这样改。",
  "stage": "prototype",
  "version": 1,
  "target": "./app",
  "pages": [
    {
      "id": "risk-orders",
      "name": "订单审核队列",
      "path": "/risk/orders",
      "patch": "patches/risk-orders.js",
      "css": "patches/risk-orders.css",
      "viewport": 1400,
      "changes": [
        { "id": "chg-kpi", "type": "added", "title": "新增 4 卡 KPI 监控条", "note": "复用原项目 Statistic + Progress" },
        { "id": "chg-filter", "type": "modified", "title": "筛选栏升级并新增批量拦截", "note": "替换旧清空按钮" }
      ]
    }
  ],
  "flows": [
    {
      "id": "flow-1",
      "name": "高危订单 AI 辅助审核",
      "change": "modified",
      "note": "引入 AI 预归因，省去手工查日志步骤",
      "steps": [
        { "id": "s1", "actor": "system", "text": "风险分 ≥ 85 异步生成 AI 归因", "before": { "text": "风险分 ≥ 85 写入待审队列" }, "fn": "RiskAttributionJob.precompute()", "change": "modified" },
        { "id": "s2", "actor": "user", "text": "手工复制设备指纹去日志平台查关联账号", "change": "removed" },
        { "id": "s3", "actor": "user", "text": "查看归因并一键填入理由", "page": "risk-orders", "target": "chg-ai", "change": "added" },
        { "id": "s4", "actor": "db", "text": "更新 risk_orders 并写入 device_blacklist", "before": { "text": "仅更新 risk_orders.status" }, "change": "modified" }
      ]
    }
  ],
  "backend": [
    {
      "id": "be-1",
      "name": "RiskAttributionService",
      "kind": "service",
      "change": "added",
      "note": "AI 归因与关联图谱服务",
      "items": [
        { "id": "b1", "kind": "api", "name": "GET /api/risk/orders/:id/ai-summary", "change": "added", "note": "返回预计算归因摘要" }
      ]
    },
    {
      "id": "db-risk-orders",
      "name": "risk_orders（订单风控表）",
      "kind": "model",
      "change": "modified",
      "items": [
        { "id": "f1", "kind": "field", "name": "status: ENUM('pending','blocked','approved','escalated')", "change": "modified", "before": { "name": "status: ENUM('pending','blocked','approved')" } },
        { "id": "f2", "kind": "field", "name": "ai_summary: TEXT", "change": "added", "note": "预生成的 AI 归因文本" },
        { "id": "f3", "kind": "index", "name": "idx_risk_orders_status_score", "change": "added" }
      ]
    }
  ],
  "questions": [
    { "id": "q1", "q": "批量拦截超 20 单是否需要二次验证码？", "options": ["弹窗确认即可（推荐）", "接入短信验证码"] }
  ]
}
```

### 字段说明
- `id`：稳定方案 ID（推荐填写，保证更新 `plan.json` 后用户已保存的批注和问题选择不丢失）。
- `target`：本地静态目录路径（相对于 `plan.json`），通常是 `snapshot.mjs` 的输出目录 `./app`。CLI 传入 `--target` 可覆盖它。**不能是 URL**：写成 `http://…` 时 `--check` 和启动都会报错并给出快照命令。目录里找不到的路径一律 404，不做 SPA 回退、不做任何转发；页面文档带 CSP，禁止向外部发起 fetch / XHR / WebSocket / 表单提交。
- `pages[]`：
  - **存量页面改造**：填 `path`（快照里的页面路径，快照命令会打印；按原路由冻结时就是原路由，如 `/risk/orders`）+ `patch`（增量 JS 补丁）+ 可选 `css`。
  - **从 0 到 1 新页面**：填 `html`（相对于 `plan.json` 的独立 HTML 文件路径），评审壳自动以单视图交互模式展示。
  - `changes[]`：每一项的 `id` 与补丁里 `__smyw.mark(el, id, type)` 对应，评审壳左侧列表或画布数字角标点击时会自动高亮定位并打开批注抽屉。
  - `panels[]`（可选，推荐用于弹窗 / 抽屉 / 浮层 / 多级子页面）：在画布模式主页面「改动后」右侧**按层级逐步展开**，并用连线从主页面的触发按钮（`fromSelector` / `from`）直连到次级面板的「改动前 vs 改动后」对比卡片；支持用 `parent: "<panelId>"` 声明二级/三级子面板（如按钮 1 打开抽屉 → 抽屉内按钮 2 打开二次确认弹窗）。常用字段：`id`、`name`、`kind`（`modal | drawer | popover | subpage`）、`change`（`added | modified | removed`）、`from`（主页面 change id）、`fromSelector`（触发按钮选择器）、`parent`（上级 panel id）、`triggerLabel`（连线标签）、`width`（画板宽度 px，最小 300，无上限；高度按内容自适应，最高 2400）、`afterAction`（支持 `;` 串联多步如 `"click:#p-open-graph;click:#d-graph-block-all"`）、`extract`（隔离展示的选择器，如 `"#d-graph .ant-drawer"`；也可以是嵌在应用根节点里的区块，如 `".agent"`，画板只保留它和祖先链，沿途的兄弟节点全部隐藏）、`beforeAction` / `beforeExtract` / `beforePath`（修改已有弹窗时用于左侧「改动前」对比）。
- `flows[]`：评审壳「流程变化」页会自动渲染**改动前 vs 改动后多泳道对比图**。`actor` 支持 `user | frontend | backend | db | external | system`；`before` 填写改前文案/角色/函数；`fn` 展示关联接口或方法；`target` 指向页面改动 `id`（支持「↗ 在界面定位」跳转）。
- `backend[]`：评审壳「后端与数据」页会自动拆分为**数据库表与字段变化**（`kind: "model"`）与**后端服务与接口变化**（`kind: "service" | "api" | "job" | "config"`）两组，呈现改动前 vs 改动后对比；子项 `items[]` 的 `kind` 支持 `api | function | field | index | config`，`modified` 项可用 `before` 标注改前定义。
- `stage`：`prototype`（默认）/ `implementing` / `done`；每轮按用户反馈修改后递增 `version`。

## 3. 增量补丁 SDK：`window.__smyw`

`serve.mjs` 会在 After iframe 中自动注入 `window.__smyw`，写补丁时**优先复用原项目页面已有的 CSS 类名与组件结构**（如 Ant Design 的 `.ant-card` / `.ant-btn` / `.ant-tag`，Tailwind 工具类，Element 的 `.el-*` 等），避免手写大量 CSS。

快照里原页面的脚本已经去掉：Before 里原有按钮点了不会有反应（`beforeAction` 也就点不开原有弹窗），After 里要演示的每个交互都由 Patch 自己绑事件。需要「发送 → 出结果」「提交 → 列表多一行」这类效果时，在 Patch 里写死模拟数据，直接改 DOM 呈现，**不要请求任何后端**（CSP 也会拦截）。原页面已有弹窗的「改动前」状态，用 `snapshot.mjs --steps … --file …` 另存一份快照，在 `panels[].beforePath` 引用。

| API | 说明 |
|---|---|
| `__smyw.ready(selector, fn)` | 等待目标节点渲染就绪后执行（支持 React / Vue / Next.js SPA 异步挂载） |
| `__smyw.el(html)` | 将 HTML 字符串解析为 DOM 元素 |
| `__smyw.mark(el, id, type, title?)` | 给改动节点打上 `added` / `modified` / `removed` 高亮框和可点击编号图钉，`id` 对应 `plan.json` 的 `changes[].id` |
| `__smyw.insert(selector, pos, html, { id, type })` | `ready + insertAdjacentElement + mark` 一步到位（`pos`: `beforebegin` / `afterbegin` / `beforeend` / `afterend` / `replace`） |
| `__smyw.remove(selector, { id })` | 标记元素删除（开启「改动高亮」时红虚线划掉，关闭时直接隐藏） |
| `__smyw.modal({ id?, title, width?, body, footer? })` | 创建自动吸取原页主题色的通用中性弹窗，返回 `{ mask, box, open, close }` |
| `__smyw.drawer({ id?, title, width?, body, footer? })` | 创建自动吸取原页主题色的通用中性抽屉，返回 `{ mask, box, open, close }` |
| `__smyw.toast(msg)` | 弹出轻量反馈提示（用于模拟按钮提交效果） |

### 写 Patch 的最佳实践
1. **绝不重画未改动区域**：侧栏、顶栏、原有数据行直接保留，只用 DOM 增量插拔修改部分。
2. **用真实交互替代文字说明**：弹窗、抽屉、下拉菜单、折叠面板、表单联动直接绑 `onclick`，数据用写死的模拟值，让用户在「1:1 交互预览」里真正点着试。
3. **补丁可安全重复/热重载**：不要修改原项目源码文件；保存 `plan.json` 或 `patches/*.js` 后浏览器会在 ~140ms 内自动无闪烁热刷新。

## 4. 画布直接编辑指令：`smyw-edit@1`

用户在画布上直接修改文案、调整布局、转换弹层或拖拽连线重绑触发器后，发送消息时会在 `editsFile` 中附带结构化 JSON（`format: "smyw-edit@1"`）：

| `op` | 含义与落地方式 |
|---|---|
| `text` | 修改指定元素（主页面或 `panel` 内）文案 `from` → `to` |
| `style` | 调整布局（`row/col/grid2/grid3`）、宽度（`50%/100%`）或按钮样式变体 |
| `move` / `dup` / `hide` / `insert` | 调整节点位置、复制、删除/隐藏或插入组件块 |
| `convert` | 将 `target` 区块转为 `modal` / `drawer`：在 Patch 中改为触发按钮 + 弹层，并在 `plan.json` 的 `panels[]` 登记 |
| `relink` | 将 `panel` 的触发入口改绑到新的 `fromSelector`（及可选上级 `parent`）：同步更新 Patch 点击事件与 `panels[]` 的 `fromSelector` / `afterAction` / `triggerLabel` |
| `planEdits` | 用户在「流程变化」或「后端与数据」页直接修改后的 `flows` / `backend` 完整数组，可直接合并进 `plan.json` |

## 5. 静态快照：`snapshot.mjs`

```bash
node <skill_dir>/scripts/snapshot.mjs <url> <outDir> [--viewport 1440x900] [--wait <selector>] [--steps <json|steps.json>] [--file <path.html>] [--delay 500] [--timeout 30000] [--chrome <path>]
```

用本机 Chrome（临时空白配置，不读写 cookie、localStorage，不记录请求头）打开页面一次，把渲染后的 DOM 冻结进 `<outDir>`。需要 Node ≥ 22（用全局 `WebSocket` 连 Chrome DevTools Protocol），零 npm 依赖；Chrome 路径可用 `--chrome` 或环境变量 `SMYW_CHROME` 指定。

- **冻结内容**：去掉所有 `<script>`、modulepreload / preload / prefetch、内联 `on*` 事件和 `javascript:` 链接；`<canvas>` 转成同尺寸 `<img>`；input / textarea / select / checkbox 的当前值写回 DOM（密码框不写）；元素滚动位置记在 `data-smyw-scroll`，评审时自动恢复；CSS-in-JS 与 adoptedStyleSheets 从 CSSOM 序列化成 `<style>`；开放的 Shadow DOM 以声明式 Shadow DOM 保留。
- **资源本地化**：样式表（含 `@import`）、字体、图片、图标、媒体全部下载到 `<outDir>/_snapshot/`，链接改为相对路径；下载失败的资源置为 `data:,` 并在终端提示。同源的绝对链接改为站内路径，不会跳回运行中的项目。内嵌 iframe 置空。
- **输出位置**：默认按 URL 路径存放（`/risk/orders` → `<outDir>/risk/orders/index.html`，`plan.json` 的 `path` 填 `/risk/orders`）；`--file` 另存为指定路径，用于同一路由的不同状态。多个页面可以共用一个 `<outDir>`。
- **只读**：快照期间所有非 GET / HEAD / OPTIONS 请求都会被拦截并列出（WebSocket 无法拦截，步骤里不要触发发送类操作）。需要登录才能看到的页面会因为空白配置而停在登录页，请用户提供可直接访问的地址。
- **`--wait <selector>`**：页面加载后等待该元素出现且可见再继续。
- **`--steps`**：冻结前依次执行的步骤，JSON 数组（直接写或给 `.json` 文件路径），每步一个动作：

| 步骤 | 说明 |
|---|---|
| `{ "click": "<selector>" }` | 滚动到元素并用真实鼠标事件点击 |
| `{ "fill": "<selector>", "value": "文本" }` | 聚焦、全选后输入文本（触发框架的 input 事件） |
| `{ "press": "Enter" }` | 按键：`Enter` / `Tab` / `Escape` / `Backspace` / `Delete` / 方向键 / `Space` 或单个字符 |
| `{ "wait": "<selector>" }` | 等待元素出现且可见 |
| `{ "sleep": 500 }` | 等待毫秒数 |

示例：展开 Agent 面板并在输入框里留一段草稿，再冻结。

```bash
node <skill_dir>/scripts/snapshot.mjs http://localhost:5173/ .smyw/agent-flow/app \
  --wait '[data-testid=chart]' \
  --steps '[{"click":"[data-testid=agent-toggle]"},{"fill":"[data-testid=chat-input]","value":"改看 ETH，1 小时级别"}]'
```
