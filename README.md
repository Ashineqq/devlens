# DevLens — 让 AI 直接读懂浏览器控制台与首屏性能

[![test](https://github.com/Ashineqq/devlens/actions/workflows/test.yml/badge.svg)](https://github.com/Ashineqq/devlens/actions/workflows/test.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

> 以前看首屏慢，要自己打开 DevTools：Network 一条条翻、Console 一条条看、Performance 录一段再对着瀑布图猜。
> DevLens 把这些数据直接交给 AI：**网络请求、控制台报错、未捕获异常、Core Web Vitals、长任务、布局偏移**，并且已经做好归因——输出一份带评分、证据和优化建议的诊断报告。

零依赖（Node ≥ 22 内置 WebSocket / fetch，直连 Chrome DevTools Protocol），既能作为 **MCP 服务器**接入 AI 客户端，也能作为 **CLI** 给人和脚本用。

## 演示效果

仓库自带一个故意做慢的演示站点（`demo/server.js`），同一套代码、两个页面：

| | 慢速首屏 `/` | 优化后 `/fast` |
|---|---|---|
| 评分 | **19 / 100（F）** | **100 / 100（A）** |
| TTFB / FCP / LCP | 909ms / 1.33s / 2.98s | 2ms / 40ms / 40ms |
| CLS / TBT | 0.151 / 502ms | 0 / 0ms |
| 请求数 / 传输量 | 9 个 / 598.3 KB | 3 个 / 2.7 KB |
| 首屏 JS | 295.3 KB（单个 vendor.js 238.7 KB，阻塞渲染） | 0 B |
| 报错 | 1 个未捕获异常 + 1 条 console.error + 404/500 | 无 |

慢速页被自动识别出的问题（节选）：

- 🔴 存在 2 个失败请求（`/img/missing.png` 404、`/api/ads` 500）
- 🔴 未捕获异常：`TypeError: Cannot read properties of undefined (reading 'track')`（`/static/app.js:55`）
- 🟠 TTFB 偏慢（909ms）、LCP 偏慢（2.98s，LCP 元素 `img#hero-img`，图片 268 KB）
- 🟠 首屏 JS 体积过大（2 个文件 295.3 KB）、单个 JS 文件过大（vendor.js 238.7 KB）
- 🟠 CLS 过大（0.151，定位到 `section.hero / section.products` 被挤出视口）
- 🟠 TBT 过长（502ms，2 个长任务 421ms + 180ms）、2 个阻塞渲染资源、app.js 未开启压缩、慢请求 2 个……

完整输出见 [`demo/reports/slow-demo.txt`](demo/reports/slow-demo.txt)，可视化报告直接用浏览器打开 [`demo/reports/slow-demo.html`](demo/reports/slow-demo.html)（评分环、指标卡片、问题清单、带 FCP/LCP/DCL/Load 标记的瀑布图、资源构成、控制台、全部请求表）。

## 接入 MCP 客户端（以 ZCode 为例）

在 `~/.zcode/cli/config.json` 的 `mcp.servers` 下加入 `devlens`（把路径换成你本机的实际路径）：

```json
{
  "mcp": {
    "servers": {
      "devlens": {
        "type": "stdio",
        "command": "node",
        "args": ["/absolute/path/to/devlens/src/mcp.js"],
        "timeoutMs": 60000
      }
    }
  }
}
```

> Windows 下 `command` 建议写 `node.exe` 的绝对路径（例如 `C:\\Program Files\\nodejs\\node.exe`），`args[0]` 写 `src\\mcp.js` 的绝对路径；配置文件的 `mcp.servers` 不展开 `${...}` 模板。
> **重启 ZCode（或新开会话）后生效**，可在 **设置 → MCP** 里看到 `devlens` 已连接，AI 侧会出现 13 个 `mcp__devlens__*` 工具。

之后直接对 AI 说：

> 用 devlens 打开 http://localhost:5173 ，看看首屏为什么慢。

AI 会调用 `open_page` 拿到诊断报告，再按需调用 `get_requests` / `get_console` / `get_performance` / `evaluate` 深入排查，改完代码后 `reload_page` 复测。

### 其他 MCP 客户端

任何支持 stdio MCP 的客户端都可以用同样的 JSON（无 `type` 字段的客户端按标准写法传 `command` + `args`）：

```json
{
  "mcpServers": {
    "devlens": {
      "command": "node",
      "args": ["<项目路径>/src/mcp.js"]
    }
  }
}
```

MCP 服务器自带的 `instructions` 已写明推荐流程，AI 不需要额外提示词就能用对。

## MCP 工具（13 个）

| 工具 | 作用 |
|---|---|
| `open_page` | 打开 URL 并录制整次加载，等待稳定后直接返回诊断报告。参数：`url`、`ignoreCache`(默认 true 冷启动)、`newTab`、`waitUntil`、`timeoutMs`、`settleMs`、`emulate` |
| `attach_page` | 附加到浏览器里**已经打开**的标签页（如你正在调试的本地开发页）；默认 `reload=true` 重载以完整录制；`reload=false` 只读当前页面（Resource Timing + 之后的实时事件） |
| `list_pages` | 列出受控浏览器的标签页（targetId / 标题 / URL），标出当前采集页 |
| `get_requests` | 请求明细表；可按 `type`（逗号分隔）、`domain`、`failedOnly`、`minSizeBytes`、`search` 过滤，`sortBy=time\|size\|duration\|status`，支持 `limit/offset` 分页 |
| `get_console` | 控制台汇总：未捕获异常（含堆栈）、console.error/warn/info/log/debug、浏览器与网络错误（404/500/CORS 等）；可按 `level`、`search` 过滤 |
| `get_performance` | Core Web Vitals 与评级、导航时间线、主线程耗时、长任务、资源类型/域名构成、最大/最慢请求 |
| `analyze_page` | 重新生成完整诊断（`format=text` 可读文本 / `format=json` 结构化报告，便于 AI 二次处理） |
| `reload_page` | 重新加载当前受控页并重新录制（改完代码 / 设置 emulate 后复测） |
| `evaluate` | 在页面里执行任意 JS 表达式（支持 Promise），用于自定义探测 |
| `screenshot` | 截当前视口 / 整页 PNG，保存到 `~/.devlens/reports/` 并内联返回图片（AI 能直接“看”页面） |
| `emulate` | CPU 降速（`cpuRate`）、网络限速（`slow3g/fast3g/4g/none`）、设备视口（如 390×844 移动端）；`reset=true` 清除。设置会保留到之后的 `open_page` / `reload_page` |
| `generate_report` | 生成自包含 HTML 报告（瀑布图 + 全部明细 + 控制台），返回文件路径 |
| `close_browser` | 关闭受控标签页（默认）或整个受控浏览器实例（`all=true`） |

典型 AI 对话里的调用序列：`open_page` → `get_requests(type="script", sortBy="size")` → `get_console(level="error")` → `evaluate(...)` → 改代码 → `reload_page` → `generate_report`。

## CLI 用法

```bash
# 1. 启动演示站点（可选，用来体验）
node demo/server.js                 # http://127.0.0.1:4173 慢速页，/fast 优化页

# 2. 采集并诊断
node bin/devlens.js open http://127.0.0.1:4173/
node bin/devlens.js open http://localhost:5173/ --report          # 同时生成 HTML 报告
node bin/devlens.js open http://localhost:5173/ --mobile --cpu 4 --network slow3g   # 模拟中端机弱网

# 3. 看明细（读取上一次采集，不会重新打开浏览器）
node bin/devlens.js requests --type script --sort size --limit 10
node bin/devlens.js requests --failed
node bin/devlens.js console --level error
node bin/devlens.js perf
node bin/devlens.js analyze --json
node bin/devlens.js report out.html

# 4. 附加到你手动打开的页面 / 重新采集 / 其他
node bin/devlens.js pages
node bin/devlens.js attach --match localhost:3000
node bin/devlens.js reload
node bin/devlens.js eval "document.querySelectorAll('script').length"
node bin/devlens.js screenshot shot.png --full
node bin/devlens.js emulate --cpu 4 --mobile
node bin/devlens.js close --all     # 关闭受控浏览器
node bin/devlens.js doctor          # 检查环境（Node/浏览器/数据目录/CDP 状态）
node bin/devlens.js help
```

## 工作原理

```
AI 客户端 (ZCode / 任意 MCP Client)          CLI / 脚本
            │ MCP stdio (JSON-RPC 2.0)             │
            ▼                                       ▼
        src/mcp.js  ────────────  src/index.js (DevLens 门面)  ────────────  bin/devlens.js
                                       │
              ┌────────────────────────┼─────────────────────────┐
              ▼                        ▼                         ▼
      src/browser.js            src/session.js             src/analyze.js
   启动/复用 Chrome              PageSession 采集           纯函数诊断引擎
   (独立 profile)         Network / Runtime / Log /      CWV 计算 + 20 条规则
                           Page / Performance 事件       评分/归因/建议
                                       │                         │
                                       ▼                         ▼
                              CDP (WebSocket)           src/format.js (文本)
                              Chrome 159                src/report.js (HTML 瀑布图)
```

- **连接方式**：DevLens 用独立 profile（`~/.devlens/profile`）启动专属 Chrome/Edge（`--remote-debugging-port`），不会碰你日常浏览器；也可以用 `DEVLENS_CDP_URL` 连接已有的 CDP 端点。下次运行自动复用这个浏览器和上次的标签页。
- **采集**：通过 `Target.attachToTarget(flatten)` 拿到页面会话，开启 `Network`、`Runtime`、`Log`、`Page`、`Performance` 域，收集请求全生命周期（发起、重定向、响应头、大小、耗时、render-blocking 状态、失败原因）、console、未捕获异常、浏览器网络日志；`decodedBodySize` / `renderBlockingStatus` 等与页面 Resource Timing 合并补齐。
- **Web Vitals**：在文档开始执行前注入一小段 `PerformanceObserver`（通过 `Page.addScriptToEvaluateOnNewDocument`），捕获 LCP（元素、尺寸、URL、加载/渲染时间）、CLS（每次偏移的值、时间、受影响元素）、longtask（用于 TBT）；配合 Navigation/Paint Timing 得到 TTFB、FCP、DCL、Load。
- **等待策略**：`load` 事件 + 网络空闲（500ms 无活跃请求）+ 至少再观察 800ms（`settleMs`），超时默认 20s；超过 5s 仍未完成的轮询/流式请求不会卡住等待。
- **分析**：`analyze(snapshot)` 是纯函数（CLI、MCP、单测共用）：计算指标 → 套用 Web Vitals 阈值和 20 条启发式规则 → 每条问题带 `severity / detail / evidence / suggestion / penalty` → 汇总评分（100 减去扣分）、等级、主要瓶颈。导航失败时直接给 0 分并只报根因，不会输出"假健康"页面。
- **快照**：每次采集都会写入 `~/.devlens/last.json`，CLI 的 `requests/console/perf/analyze/report` 在独立进程里也能读取它。

### 诊断规则一览

| 维度 | 规则（finding id） |
|---|---|
| Core Web Vitals | `slow-ttfb`（>800ms 警告 / >1800ms 严重）、`slow-fcp`（1.8s/3s）、`slow-lcp`（2.5s/4s，附 LCP 元素、时间构成、FCP→LCP 间隔、针对性建议）、`high-cls`（0.1/0.25，附偏移来源元素）、`high-tbt`（200/600ms，附长任务时间点） |
| 体积 | `large-script`（单文件 ≥100KB 警告 / ≥250KB 严重）、`large-bundle`（首屏 JS ≥200KB / ≥500KB）、`heavy-css`（≥100KB / ≥250KB）、`large-lcp-image`（LCP 图 ≥150KB / ≥300KB）、`large-images`（≥500KB / ≥1.5MB） |
| 渲染与网络 | `render-blocking`（≥2 个阻塞渲染资源）、`uncompressed`（JS/CSS 无 content-encoding）、`third-party-heavy`（第三方占比 >40%）、`many-requests`（≥80 / ≥150）、`slow-requests`（≥1s 警告 / ≥3s 严重）、`failed-requests`（4xx 警告，5xx/网络失败严重） |
| 错误 | `console-errors`、`uncaught-exceptions`（附堆栈位置）、`navigation-failed`（直接 0 分） |
| 提示 | `late-resources`（DCL 之后才发起的 ≥3 个资源）、`cache-headers`（静态资源缺少有效缓存头） |
| 正向 | 无严重/警告时输出 `all-good` |

评分：100 − 各问题 penalty 之和（严重 8–18、警告 4–8、提示 0），A ≥ 90、B ≥ 80、C ≥ 65、D ≥ 50，其余 F。

## 环境变量与数据目录

| 变量 | 说明 |
|---|---|
| `DEVLENS_CHROME` | 指定浏览器可执行文件（默认自动查找 Windows/macOS/Linux 上的 Chrome / Chromium / Edge） |
| `DEVLENS_HEADLESS=1` | 无头模式启动浏览器（默认有窗口，方便你看到页面） |
| `DEVLENS_HOME` | 数据目录（默认 `~/.devlens`） |
| `DEVLENS_PORT` | 指定 CDP 端口（默认优先 9222，被占用则自动选空闲端口） |
| `DEVLENS_CDP_URL` | 连接已有的 CDP 端点，如 `http://127.0.0.1:9222` |

`~/.devlens/` 下：`profile/`（专属浏览器配置）、`state.json`（端口、上次标签页）、`last.json`（上次采集快照）、`reports/`（HTML 报告与截图默认目录）。

## 项目结构

```
devlens/
├─ bin/devlens.js        CLI 入口
├─ src/
│  ├─ mcp.js             MCP stdio 服务器（13 个工具）
│  ├─ index.js           DevLens 门面（open / attach / reload / collect / analyze / report / emulate…）
│  ├─ browser.js         浏览器发现、启动、复用，目标/会话管理
│  ├─ cdp.js             CDP WebSocket 客户端（内置 WebSocket，支持 flattened session）
│  ├─ session.js         PageSession：事件采集、等待策略、快照构建、注入脚本
│  ├─ analyze.js         computeVitals + analyze（纯函数诊断引擎）
│  ├─ format.js          AI/终端可读文本渲染（请求表、控制台、性能、诊断报告）
│  ├─ report.js          自包含 HTML 报告（内联 CSS，瀑布图 + 明细）
│  ├─ paths.js           数据目录 / 状态读写
│  └─ util.js            字节/时间格式化、URL 解析、HTML 转义
├─ demo/server.js        演示站点：慢速页 / 与优化页 /fast（零依赖）
├─ demo/reports/         预生成的演示报告（slow-demo / fast-demo 的 html + txt）
├─ test/
│  ├─ unit.test.js       分析引擎与格式化单元测试（合成快照）
│  ├─ e2e.test.js        真实 headless Chrome + 演示站的端到端测试
│  └─ mcp.test.js        以 JSON-RPC 驱动真实 MCP 子进程的集成测试
└─ package.json
```

## 测试

```bash
npm test           # 33 个测试：11 单元 + 9 端到端 + 13 MCP 集成，约 22s
npm run test:unit  # 仅单元测试（不需要浏览器）
```

端到端测试会启动自己的 headless Chrome（独立临时 profile、随机端口）和演示站点，验证请求大小/耗时/状态码/render-blocking、Web Vitals（CLS、TBT、LCP 元素）、console/异常/网络日志、13 条诊断结论、attach/emulate/retry 行为以及导航失败处理。MCP 测试用真实子进程走完 `initialize → tools/list → open_page → get_requests → get_console → get_performance → analyze_page → evaluate → screenshot → emulate/reload → generate_report → close_browser` 全流程。

## 已知限制

- `attach_page` 且 `reload=false` 时，CDP 无法回溯附加之前的网络与 console，只能用页面 Resource Timing 重建资源列表、并记录附加之后的实时事件，CLS/TBT 可能不完整——需要完整数据时保持 `reload=true`。
- 跨域且未设置 `Timing-Allow-Origin` 的资源，浏览器不会暴露体积明细，只能拿到 CDP 侧的传输字节数。
- TBT 是对观察窗口内所有长任务（>50ms）的近似求和，不是 Lighthouse 的完整 TTI 口径；CLS 不含用户交互后的偏移（`hadRecentInput` 的偏移会被忽略）。
- WebSocket 帧、Service Worker 内部请求不展开记录；`data:` URI 不计入请求列表。
- 首次启动专属浏览器前会包含少量浏览器自身请求（被过滤在页面会话之外，不影响统计）。
- 默认禁用缓存模拟冷启动；要测“二次访问”请传 `ignoreCache: false`（或 CLI `--warm`）。本地 dev server 本身通常也不缓存，影响较小。
- Windows 上刚结束占用某端口的进程后，短时间内重新绑定同一端口可能遇到 `EADDRINUSE`（TIME_WAIT），换端口或稍等即可。
