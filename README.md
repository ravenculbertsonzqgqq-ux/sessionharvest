# SessionHarvest · 云浏览器登录态采集与迁移工具包

> 针对「**云浏览器（比特 / AdsPower / 紫鸟 / GoLogin…）** → 取授权 token → 用**网址便签脚本 / 插件脚本**读取**所有标签页**的登录信息与 F12 级数据 → **迁移复用登录态**」这一整套需求的可执行方案。
>
> **v2.1 新增「悬浮球坞」**：把「完整采集」做成一颗悬浮在页面上的球 —— 装好之后
> **每个标签页自动出现**，球上直接显示本页凭据数量，点开即可发起完整采集并查看结果，
> 不需要逐页点插件、不需要点书签。同一份内核同时提供
> **Chrome/Edge 插件版**（含 HttpOnly Cookie）与**跨浏览器用户脚本版**（Tampermonkey/Violentmonkey）。
>
> v2.0 借鉴了 GitHub 上三个同类项目的做法并做了强化：
> **nsozturk/storagedump**（IndexedDB/CacheStorage/SW 全量导出）、
> **ravitejakamalapuram/session-transfer**（AES-256-GCM 加密包 + Playwright storageState 导出）、
> **rebel6969/chrome-fiddler**（CDP 抓包 + Copy as cURL）。

---

## ★ 已上线（网页版）

| 入口 | 地址 |
|---|---|
| **正式站点 · GitHub Pages**（安装便签 / 收集台 / 生成器 / 配套工具下载） | **https://ravenculbertsonzqgqq-ux.github.io/sessionharvest/** |
| **备用站点 · Surge.sh**（同源镜像，主站故障时用） | **https://sessionharvest.surge.sh/** |
| GitHub 仓库（完整项目源码，`main` 分支） | https://github.com/ravenculbertsonzqgqq-ux/sessionharvest |
| GitHub Pages 站点源码（`gh-pages` 分支） | https://github.com/ravenculbertsonzqgqq-ux/sessionharvest/tree/gh-pages |

**站点能做什么**

1. **悬浮球坞**：每个标签页自动浮出一颗球，显示本页凭据数量，点开即可完整采集并查看结果
   （插件版 `.zip` / 跨浏览器用户脚本版 `.user.js`，均在站点下载）；
2. 把 4 个便签（完整采集 / 找 Token / 复制 Token / 抓请求）拖进书签栏；
3. 在任意**已登录**页面点一下便签 → 浮层出现，采集 Cookie、localStorage、sessionStorage、IndexedDB、环境指纹；
4. 点「发送到收集台」→ **自动弹出收集台窗口**并投递数据；
5. 收集台把凭据**智能归类**（access_token / refresh_token / JWT / session …，含有效期识别），一键导出
   `session.json` / `storage-state.json`（Playwright）/ `cookies.txt` / `cookies.json` / `tokens.txt` / `tokens.csv` / `env.json`；
6. 现场生成**自定义便签**（勾选采集项与输出方式，实时出代码，可拖可复制）；
7. 下载悬浮球插件版、跨浏览器用户脚本版与 CDP 脚本版。

> 便签里的「收集台地址」是**候选列表**（当前域名优先 + 备用域名），
> 投递时逐个尝试，第一个应答 `sh-ack` 的即被采用 —— 所以同一份便签换域名也不会失效。

**已用你的 GitHub 账号上线：** 仓库 `ravenculbertsonzqgqq-ux/sessionharvest` 已建好，
`main` 放完整项目（扩展 / CDP / 工具包 / 测试），`gh-pages` 放站点产物，
Pages 已启用并构建成功。

**重新发布（改了站点源码后）：**

```bash
# 1) 重建便签 + 用户脚本（让收集台指向你的正式域名）
npm run build:site
npm run build:userscript

# 2) 推到 GitHub Pages
export GH_TOKEN=<你的 PAT>          # 需 repo + workflow 权限
bash site/deploy-github-pages.sh   # 内部会调用 build-publish.sh 组装完整发布目录

# 3) 同步到备用站（可选）
export SURGE_LOGIN=... SURGE_TOKEN=...
bash site/deploy-surge.sh

# 4) 线上验收
node test/live.test.mjs https://ravenculbertsonzqgqq-ux.github.io/sessionharvest/
```

> `site/build-publish.sh` 是唯一的发布目录组装入口：站点 + 扩展 + CDP + vendor +
> `downloads/*.zip` + `userscript/*.user.js` 一次成型，两套部署脚本共用。

---

## 0.5 ★ 悬浮球坞（v2.1 新增，主推形态）

「完整采集」不再是一个要点的按钮，而是一颗**自动浮在每个页面上的球**。

```
extension/content/floating-ball.js   ← 共享内核（一份代码，三处复用）
site/userscript/sessionharvest-ball.user.js  ← 由内核自动生成（跨浏览器发行版）
site/build-userscript.mjs            ← 用户脚本构建脚本（勿手改产物）
```

### 能力

| 能力 | 插件版（Chromium） | 用户脚本版（非 Chromium） |
|---|---|---|
| **每个标签页自动出现**，无需点击 | ✔ 内容脚本全站注入 | ✔ `@match http(s)://*/*` |
| 球上显示本页凭据数量 + 命中高亮 | ✔ | ✔ |
| 浏览器工具栏徽标同步 | ✔ `chrome.action` | ✘（浏览器限制） |
| 完整采集：Cookie / localStorage / sessionStorage / IndexedDB | ✔ | ✔ |
| **HttpOnly Cookie** | ✔ `chrome.cookies` API | ✘ 浏览器不允许脚本读取 |
| 拖动换位置 + 位置持久化 | ✔ `chrome.storage.local` | ✔ `localStorage` |
| 复制 token / 下载 JSON / tokens.txt / cookies.txt | ✔ | ✔ |
| 一键「发送到收集台」 | ✔ | ✔ |
| 「扫描所有标签页」 | ✔ 后台 `SCAN` | ✘ |
| 隐藏 / 恢复 | ✔ | ✔ |

### 安装

* **插件版**：下载 `downloads/sessionharvest-extension.zip` → 解压 → `chrome://extensions`
  → 开发者模式 → 「加载已解压的扩展程序」→ 选 `extension/` 目录。
  装完**所有标签页**都会自动出现悬浮球（无需重启浏览器，已开的页面刷新一次即可）。
* **用户脚本版**：下载 `userscript/sessionharvest-ball.user.js` → 装 Tampermonkey /
  Violentmonkey / Greasemonkey → 新建脚本 → 粘贴 → 保存。Firefox、Safari、Edge、
  国产浏览器等**非 Chromium** 环境用这个。

### 「装完看不到悬浮球」的四类原因

| 现象 | 原因 | 怎么办 |
|---|---|---|
| **装之前就开着的标签页没有球** | 浏览器的内容脚本只在**页面加载时**注入；装扩展前开着的标签页不会自动有 | 刷新那些页面即可。插件版在 `onInstalled`/`onStartup` 时会**自动补注入**到所有已打开的 http(s) 标签页；也可点插件图标 →「给当前所有标签页补注入悬浮球」 |
| `chrome://`、应用商店、`file://`、扩展页没有球 | 这些是浏览器**受限页面**，禁止任何扩展注入 | 换个普通网页看。**这是浏览器的限制，任何工具都做不到** |
| 工具栏找不到扩展 | 默认装的是「未固定」状态 | 点拼图图标 → 找到 SessionHarvest → 固定；或点它打开面板，顶部有「悬浮球坞」卡片与补注入按钮 |
| 球之前被隐藏过 | 面板里「隐藏球」会记住选择 | 清掉该站点的浏览器数据即可恢复默认显示 |

### 可见性验证（不只看 DOM 存在）

「页面上有 `host` 元素」**不等于**用户看得见。测试里因此逐项验证：
计算样式（display/visibility/opacity）、绘制几何（`getBoundingClientRect` 有面积且在视口内）、
**命中测试**（`document.elementFromPoint(球中心)` 命中的就是球 → 没被页面元素挡住）、
以及**真实鼠标点击**（Playwright 用 `mouse.click` 点球，看面板是否真的打开）。

对应测试：`test/floating-visibility.mjs`（4 种页面：浅色/深色/滚动/嵌套 iframe）。

### 设计要点（踩过的坑）

* **内核必须跑在扩展的隔离世界里**。早期版本把内核 `<script src>` 注入到**页面主世界**，
  结果内容脚本拿不到 `chrome.runtime`，`GET_TAB_COOKIES`（HttpOnly）永远失败、
  工具栏徽标也刷不出来 —— 现在内核直接作为 content script 运行，与包装器同世界。
* **跨世界不能靠 DOM expando 传数据**。隔离世界给 DOM 节点挂 `host.__shData`，
  页面主世界**读不到**（expando 是按世界隔离的）。采集结果改为
  「内容脚本 → `chrome.runtime.sendMessage` → 后台 → `chrome.storage.session`」回传，
  敏感数据全程留在扩展侧，页面脚本也拿不到。
* **Service Worker 不能给自己发消息**，`chrome.runtime.sendMessage` 在 SW 里会报
  “Receiving end does not exist”。测试里改为直接读 `chrome.storage.session`。
* 用户脚本由 `site/build-userscript.mjs` 从共享内核生成，**不要手改产物**，
  否则两份代码会分叉。
* **`mount()` 必须防并发**。`mount()` 里有 `await storeGet()`，两次并发调用会双双通过
  `isMounted()` 检查，然后**各建一个 host** —— 页面上出现两个球。
  内容脚本自动注入 + 后台补注入同时发生就会踩到。现在用 `mounting` Promise 串行化，
  并在创建 host 前清理同 id 的残留节点（DOM 级兜底，跨世界也生效）。
  ⚠️ 查重复球要用 `querySelectorAll('#id')` 而不是 `getElementById` ——
  后者只返回第一个重复 id 的元素，会**掩盖**「其实有两个球」的问题。
* **Cookie 判定规则必须与收集台一致**。悬浮球的 `COOKIE_KEY_RE` 与站点
  `site/assets/formats.js` 的 `COOKIE_KEY` 是同一套正则 —— 否则悬浮球徽标显示
  6、收集台却列出 8，用户会怀疑数据丢了。测试里有交叉校验防止两边改岔。

---

## 0.6 ★ 无扩展网页采集台（没有书签 / 不能装任何东西的云电脑）

**场景**：云电脑**不允许安装任何辅助组件**、也没有书签可用，但同一个浏览器里
目标站点**已经是登录态**。这时「采集台」本身只能是一个**普通网页**。

站点入口：`web-collector.html`（线上：`/sessionharvest/web-collector.html`）

```
site/web-collector.html          无扩展网页采集台（页面）
site/assets/web-collector.js     三条路线的实现
site/assets/harvest-inline.js    目标页内联采集器（可内联进 javascript: 指令）
```

### 三条实测可行的路线

| 路线 | 用户要做的事 | 目标站要配合吗 | 能拿到什么 |
|---|---|---|---|
| **A · CORS 借道** | 填接口地址 → 点按钮（**零点击**） | 目标 API 需允许带凭据的 CORS | 响应体（很多后台直接返回 token）+ 会话已被带上的证明 |
| **B · 目标页内自采集** | 在**目标标签页地址栏**执行一条 `javascript:` 指令（**一次**） | 不需要 | 该页 `localStorage` / `sessionStorage` / `IndexedDB` / **非 HttpOnly** Cookie |
| **C · 登录态盲测** | 填一个探测地址 → 点按钮（**零点击**） | 不需要 | 只有「会话有效 / 无效」的**是/否**，拿不到 token |

### 路线 A 的判定逻辑（自动区分三种情况）

```
带凭据可读        → 目标 API 允许 ACAO+ACAC，会话已随请求发出
可读但无凭据      → 服务端允许 CORS 但没开 Access-Control-Allow-Credentials（或本页 origin 不在白名单）
会话被拒(401/403) → 请求确实带上了凭据，只是会话过期/无效
被浏览器拦截      → 没有任何可用 CORS 头，跨源读被同源策略挡下 → 只能改走路线 B
```

**跨站时的关键细节**：同站不同源（`a.corp.com` ↔ `b.corp.com`）时 `SameSite=Lax`
的会话 Cookie **会**随请求带出；真正跨站时**只有 `SameSite=None` 的 Cookie 才会带**
（实测：`Lax` 的不带、`None` 的带）。

### 路线 B 的执行要点（都是实测踩出来的）

* Chrome 地址栏粘贴时**可能**把 `javascript:` 前缀抹掉（安全策略）→ 最稳的做法是**手动键入前缀**再粘贴剩余部分，
  或用「控制台版」（首次在控制台粘贴需要先手动输入一次 `allow pasting`）。
* 采集结果靠 **URL 片段**回传（`#d=<base64>`），静态站点也能收，**不需要任何后端**；
  页面渲染后会把片段从地址栏清掉（避免密钥留在地址栏/历史里），结果缓存在 `sessionStorage`，刷新不丢。
* 目标页若有 `Content-Security-Policy: script-src 'self'`：**轻量版**（外部脚本）会被拦，
  **自包含版**（源码整段内联）仍然可用 —— 实测 Chrome 下 `javascript:` 指令本身**不受该 CSP 拦截**。
* 指令源码会被浏览器折行（粘贴时换行变空格），采集器源码**体内不含任何注释**且语句全带分号，
  折行后依然可执行（有自动化断言守着）。

### 硬限制（**实测**确认，不是理论推断）

| 目标 | 普通网页能不能拿到 | 实测依据 |
|---|---|---|
| 同源 cookie / localStorage / sessionStorage / IndexedDB | ✔ 能 | 页面脚本直接可读 |
| **跨源** cookie / storage / IndexedDB | ✘ **不能** | 同源策略；iframe 读也会被 `SecurityError` 拦下 |
| **同站**（同一可注册域）不同源的 iframe DOM | ✘ **不能**（同站≠同源） | `probe-dom-access.mjs` 6 组用例全部读不到 |
| `document.domain` 放宽 | ✘ 实际不可用 | 目标页不同时 opt-in，父页面读子框架照样被拦 |
| **HttpOnly Cookie** | ✘ **任何网页级代码都不能** | 同源 SW 的 `request.headers` 里**没有** cookie；`cookieStore.getAll()` 只返回非 HttpOnly，`allowHttpOnly:true` 也拿不到 |
| Service Worker 读别的源的 Cookie | ✘ 不能 | SW 作用域仅限自身源 |
| 目标 API 允许带凭据 CORS 时的响应体 | ✔ 能 | `fetch(credentials:'include')` 实测可读 |
| 别的标签页里的数据 | ✘ 不能 | 只有扩展 / CDP 能 |

> 结论一句话：**纯网页能拿到「目标 API 允许跨源读的那部分」+「目标页自己页面里可见的那部分」，
> 拿不到「HttpOnly」与「别的源的任何数据」**。想要 HttpOnly，只能回到扩展 / CDP 那条线。

### 自己复现这些结论

```bash
npm run test:limits   # 浏览器安全边界实测（22 条）+ 跨源 DOM 访问矩阵（6 组）
npm run test:web      # 无扩展网页采集台端到端（47 项）
```

## 0. 先分清四种「东西」

| # | 是什么 | 典型形态 | 在哪 | 便签脚本能拿到吗 |
|---|---|---|---|---|
| ① | **云浏览器平台自己的 API Token** | `API Key` / `Bearer xxx` / header `token:` | 厂商账号后台（服务端） | ❌ 只能在厂商控制台生成 |
| ② | **目标网站在该环境里的登录凭据** | `access_token` / `refresh_token` / session cookie / JWT | 浏览器环境内的 storage / cookie / IndexedDB | ✅ 能拿（当前页） |
| ③ | **CDP 调试地址**（"全量 F12"的钥匙） | `ws://127.0.0.1:58229/devtools/browser/<uuid>` | 启动浏览器时动态分配 | ❌ 靠 ① 调接口换 |
| ④ | **可迁移的登录态包** | storageState JSON / cookies.txt / 加密包 | 你自己的磁盘 | — 这是②的**可复用形态** |

**完整链路：**

```
① 平台 API Token ──调「打开环境」──▶ ③ CDP 调试地址
                                      │
                                      ├─▶ ② 目标站凭据（storage / cookie / IndexedDB / 请求头）
                                      └─▶ ④ 导出成可迁移包 ──写回──▶ 另一个环境/浏览器复用
```

**结论：**

* 便签脚本只能读**当前页**的 storage/cookie，**不是 F12**，拿不到其它标签页、HttpOnly Cookie、请求体。
* 要「所有标签页」→ Chrome 插件；要「等价 F12」→ **CDP**。
* 要「迁移复用登录态」→ 插件导出 `storageState`/`cookies.txt`，或用 CDP 的 `export-state.mjs` / `restore-state.mjs`。

---

## 1. 三条路线能力对照

| 能力 | 便签脚本<br>`bookmarklet/` | 悬浮球坞<br>插件 / 用户脚本 | Chrome 插件 v2<br>`extension/` | CDP<br>`cdp/` |
|---|---|---|---|---|
| **每个标签页自动出现、零点击** | ✘ | ✔ | ✘ | ✘ |
| 当前页 localStorage / sessionStorage | ✅ | ✅ | ✅ | ✅ |
| **所有标签页**的存储 | ❌ | ⚠️ 插件可扫全部标签页 | ✅ | ✅ |
| HttpOnly Cookie | ❌ | ✅ 插件版 / ❌ 用户脚本 | ✅ `chrome.cookies` | ✅ `Storage.getCookies` |
| **partitioned (CHIPS)** Cookie | ❌ | ✅ 插件版 | ✅ | ✅ |
| 请求头 **Authorization** | ❌ | ❌ | ✅ `webRequest` | ✅ |
| **IndexedDB**（含 Map/Set/BigInt/循环引用） | ❌ | ✅ | ✅ | ✅ |
| **CacheStorage / ServiceWorker** | ❌ | ❌ | ✅ | ⚠️ 仅 SW 注册 |
| 环境指纹线索（UA/时区/分辨率/WebGL/Canvas） | ❌ | ✅ | ✅ | ✅ |
| **网络请求 + 响应体**（F12 Network） | ❌ | ❌ | ⚠️ 需授权 `debugger` | ✅ |
| **控制台日志**（F12 Console） | ❌ | ❌ | ⚠️ 需授权 `debugger` | ✅ |
| **导出可迁移包** | ❌ | ⚠️ JSON/tokens/cookies.txt | ✅ 6 种格式 | ✅ 3 种格式 |
| **写回登录态（迁移）** | ❌ | ❌ | ✅ 插件内导入恢复 | ✅ `restore-state.mjs` |
| 非 Chromium 浏览器可用 | ✅ | ✅ 用户脚本版 | ❌ | ❌ |
| 免安装随开随用 | ✅ | ⚠️ 需装脚本管理器 | ❌ | ❌ |

---

## 2. 路线 A：便签脚本（4 种形态，免安装）

```
bookmarklet/install.html          ← 用浏览器打开，拖到书签栏
bookmarklet/dump.js               ← ① FULL 完整采集面板
bookmarklet/variants/peek.js      ← ② PEEK 极简找 Token
bookmarklet/variants/copy.js      ← ③ COPY 一键复制到剪贴板
bookmarklet/variants/curl.js      ← ④ CURL 挂钩 fetch/XHR 生成 cURL
```

| 形态 | 做什么 | 适用场景 |
|---|---|---|
| **FULL** | 弹 JSON 面板：storage + cookies + token 列表，带复制按钮 | 存档、排查 token 落在哪 |
| **PEEK** | 代码最短（~1.2KB），右上角只列「键 = 值」 | 快速确认 token 位置 |
| **COPY** | 不弹面板，直接把 token 列表写进剪贴板 + 小提示条 | 直接喂给脚本/发给自己 |
| **CURL** | 挂钩 `fetch`/`XHR`，实时生成可重放的 cURL（含 Authorization、请求体） | 复现接口调用 |

**使用**：打开 `install.html` → 把按钮拖到书签栏 → 在目标站点点一下。

**已处理的坑**

* 代码里刻意不含 `# % " < > & \` 等 URL 敏感字符 —— 否则拖拽/收藏时会被浏览器截断（`#` 之后全变 fragment）。测试里有自动校验。
* `CURL` 变体**刷新页面后钩子失效**，刷新后需再点一次便签。
* `CURL` 变体看不到浏览器自动附加的 `Cookie` 头（那是网络层加的），要真实请求头请用 CDP 或插件的 `debugger` 模式。

---

## 3. 路线 B：Chrome 插件 v2（通用，浏览器插件形态）

```
extension/manifest.json     ← 通用 MV3 清单，可直接"加载已解压的扩展程序"
extension/background.js     ← 采集 / 抓包 / 恢复
extension/exporter.js       ← 导出格式转换 + ZIP 打包 + 加密
extension/popup.html|.js    ← 操作界面
```

**安装到云浏览器**

* **比特浏览器**：环境 → 插件 → 安装本地插件（解压目录）；或调 `/browser/open` 时传
  `{"id":"xxx","loadExtensions":true,"args":["--load-extension=/绝对路径/extension"]}`
* **AdsPower**：客户端「插件」页安装自定义插件，或在环境启动参数加 `--load-extension=...`
* **普通 Chrome/Edge**：`chrome://extensions` → 开启开发者模式 → 「加载已解压的扩展程序」→ 选 `extension/` 目录

**功能**

1. **扫描**当前标签页 / 所有标签页
2. **采集**：Cookie（含 HttpOnly、partitioned）、localStorage、sessionStorage（**含跨源 iframe**）、IndexedDB（Map/Set/BigInt/循环引用都保留）、CacheStorage、ServiceWorker 注册、**环境指纹线索**（UA / UA-CH / 时区 / 分辨率 / WebGL / Canvas 哈希）
3. **自动识别** token / JWT（localStorage、sessionStorage、cookie、IndexedDB、请求头）
4. **6 种导出格式**：

   | 格式 | 用途 |
   |---|---|
   | `session-*.json` 完整包 | 全部数据 + token 索引 + 环境指纹 |
   | `storage-state-*.json` | **Playwright/Puppeteer** 直接 `context.storageState(path)` 加载 |
   | `cookies-*.txt` | Netscape 格式，喂给 `curl` / `requests` |
   | `cookies-*.json` | browser_cookie3 / EditThisCookie 风格 |
   | `curl-*.txt` | 抓包生成的 cURL 命令 |
   | `session-*.zip` | 上面全部打进一个 ZIP（无依赖纯 JS 实现） |

5. **加密**：填口令即用 **AES-256-GCM + PBKDF2-SHA256(600k)** 加密整个包（口令可空=不加密）；导入时同一口令解密
6. **脱敏**：勾选后导出里 token 只留首尾（分享给他人时用）
7. **迁移恢复**：导入一个包 → 写回 Cookie 与 localStorage → 刷新即恢复登录
8. **抓包**：点「开始抓包」会申请 `debugger` 权限（授权后可用 CDP 抓真实请求头、响应体，并生成 DevTools 风格 cURL）

---

## 4. 路线 C：CDP（真·F12 + 迁移闭环）

```
cdp/dump.mjs            ← 全浏览器 F12 等价采集（storage/cookie/console/network/响应体）
cdp/export-state.mjs    ← 导出可迁移登录态（state / bundle / cookies.txt）
cdp/restore-state.mjs   ← 把登录态写回另一个环境
```

### 4.1 先换到 CDP 调试地址

```bash
export BITBROWSER_API_TOKEN=xxxx   # 比特开放平台（云端 API）才需要
export ADSPOWER_API_KEY=xxxx       # AdsPower 开了安全校验才需要

node vendor/open.mjs --vendor bitbrowser --id <窗口ID>
node vendor/open.mjs --vendor adspower  --id <user_id>
```
各家 API Token 在哪拿、端口/字段对照见 **`vendor/api-token.md`**。

### 4.2 全量 F12 采集

```bash
node --experimental-websocket cdp/dump.mjs 58229
node --experimental-websocket cdp/dump.mjs 58229 --capture 15 --reload --out tokens.json
```
* `--capture 15` 抓 15 秒网络流量（含请求头、响应头、JSON 响应体）
* `--reload` 先刷新每个标签页，把「首屏」请求也抓进来（像 F12 从零开始看）
* 自动识别 token/JWT，输出 `tokenIndex`

### 4.3 导出 → 迁移 → 复用

```bash
# A 环境导出
node --experimental-websocket cdp/export-state.mjs 58229 --format state   --out state.json
node --experimental-websocket cdp/export-state.mjs 58229 --format bundle  --out bundle.json
node --experimental-websocket cdp/export-state.mjs 58229 --format cookiestxt --out cookies.txt

# B 环境写回
node --experimental-websocket cdp/restore-state.mjs 6832 --in state.json
node --experimental-websocket cdp/restore-state.mjs 6832 --in state.json --reload
```
`restore-state.mjs` 自动识别输入格式（Playwright storageState / 本工具 bundle / cookies.txt），
cookie 走 `Storage.setCookies`（覆盖所有 browser context），localStorage 走 `DOMStorage.setDOMStorageItem`，
sessionStorage 走页面内 `sessionStorage.setItem`，没有对应标签页时自动开一个临时标签页写完再关。

---

## 5. 迁移登录态的实操要点

**token 常见落点**

| 位置 | 读取方式 |
|---|---|
| `localStorage` 的 `access_token` / `refresh_token` / `rt` | 便签 / 插件 / CDP 都行 |
| `sessionStorage` | 同上 |
| Cookie 的 `refresh_token` / `__Secure-refresh` / `rt` | **HttpOnly 的话只有插件 / CDP 能读** |
| 登录接口 JSON 响应体（`{"access_token":..,"refresh_token":..,"expires_in":3600}`） | 只能 CDP（`--capture` 抓 `/login`、`/oauth/token`） |
| `__NEXT_DATA__` / `window.__INITIAL_STATE__` / Pinia·Redux store | 都行（工具会递归解析 JSON 字符串） |
| **IndexedDB**（很多 B 端站点把 token 存这） | 插件 / CDP 才行 |

**续期**

```bash
curl -X POST https://target.com/api/oauth/token \
  -H 'Content-Type: application/json' \
  -d '{"grant_type":"refresh_token","refresh_token":"<RT>","client_id":"<id>"}'
```
部分站点要求同时带 `Authorization: Bearer <RT>` 或原 `Cookie` 头。拿到新 RT 后**记得回写**到 storage/cookie。

**迁移后必做**

* 目标环境的 **UA / 时区 / 分辨率 / WebGL / Canvas** 要与源环境一致 → 插件导出的 `env.json` 就是用来对表的。
* 代理 IP 尽量同段；很多站点的 refresh token 与 UA/IP/fingerprint 绑定。
* 迁移后先调一次 `/api/me` 验证 200 而不是 401。

**搬不走的**（业界共识，session-transfer 项目的说明里也写了）：WebAuthn/通行密钥、硬件级凭据、TLS 绑定的会话状态。

---

## 6. 踩坑清单（含本次实测踩到的）

| 现象 | 原因 | 处理 |
|---|---|---|
| 插件**完全没反应**、SW 无响应 | SW 模块里任何一处抛错都会导致它每次启动都失败 | 把可选能力包 `try/catch`；消息监听器**必须最先注册** |
| 同上 | `chrome.webRequest.onBeforeRequest` 的 `types` 里写了 `'fetch'` —— **ResourceType 没有 fetch**（fetch 归为 `xmlhttprequest`），会抛 TypeError | 改成 `types: ['xmlhttprequest']` |
| 同上 | `debugger` 是可选权限，未授权时 `chrome.debugger` 是 `undefined` | `if (typeof chrome.debugger !== 'undefined')` 守卫 |
| 注入脚本报 `Unexpected property: 'matchOriginAsFallback'` | 部分 Chrome 版本 schema 不认这个字段 | 捕获后回退到 `{tabId, allFrames:true}` |
| 注入永久挂起 | IndexedDB 被别的连接的 versionchange 事务卡住 | 给 `indexedDB.open/getAll` 加超时；`executeScript` 外面再套一层 20s 超时 |
| 便签在书签栏点不动 / 代码被截断 | `javascript:` URL 里的 `#` 之后全变 fragment | 代码里避免 `# % " < > & \`（本项目已做，并写了自动校验） |
| CURL 便签抓不到请求 | 刷新页面后钩子失效 | 刷新后重新点一次便签 |
| CURL 便签没有 Cookie 头 | 浏览器自动附加的 Cookie 是网络层加的，页面 JS 看不到 | 要真实请求头用 CDP 或插件 `debugger` 模式 |
| 悬浮球不出现 / 采不到 HttpOnly | 内核被注入到**页面主世界**，内容脚本的隔离世界拿不到 `chrome.runtime` | 内核直接作为 content script 运行，与包装器同世界 |
| 采集结果页面读不到 | 隔离世界给 DOM 挂的 expando（`host.__shData`）**不跨世界共享** | 改走「内容脚本 → 后台 → `chrome.storage.session`」通道 |
| Service Worker 里发消息报 “Receiving end does not exist” | SW 不能给自己发 `chrome.runtime.sendMessage` | 改成直接读 `chrome.storage.session` |
| 端口连不上 | 比特默认开端口扫描保护 | 指纹里设 `"portScanProtect": "0"` |
| CDP 端口连不上 | 用了管理面端口（50325 / 54345）而不是 CDP 端口 | `curl http://host:port/json/version` 能返回 `webSocketDebuggerUrl` 才是 CDP |

---

## 7. 自测

```bash
npm i -D playwright && npx playwright install chromium
npm test              # = cdp + bookmarklet + extension + floating + roundtrip + site
npm run test:cdp
npm run test:bookmarklet
npm run test:extension
npm run test:floating  # 悬浮球坞端到端（多标签自动出现 / 采集 / 拖动 / 工具栏徽标 / 用户脚本 / 可见性）
npm run test:floating:visibility  # 可见性深检：渲染 / 视口 / 命中测试 / 真实鼠标点击
npm run test:floating:inject  # 补注入（装前就开着的标签页）+ 扩展图标
npm run test:floating:race  # 并发挂载不得产生重复球
npm run test:floating:dup    # 重复注入不得产生第二个球 / 主世界污染
npm run test:floating:live   # 线上悬浮球验收（下载线上插件包与用户脚本后真机验证）
npm run test:roundtrip
npm run test:site     # 网页版本地端到端（起静态服务 + fixture 站点）
npm run test:web      # 无扩展网页采集台端到端（CORS 借道 / 地址栏指令 / 盲测 / 导出）
npm run test:limits   # 浏览器安全边界实测（跨源、HttpOnly、SW、document.domain、SameSite）
npm run test:web:live # 线上采集台真机验收（线上生成指令 → 本地目标页执行 → 回传线上渲染）
npm run test:live     # 网页版线上验收（node test/live.test.mjs https://sessionharvest.surge.sh/）
npm run build:userscript  # 由共享内核重新生成用户脚本
```

已验证通过（全部真实浏览器端到端，非 mock）：

* **CDP**：多标签页 storage、HttpOnly Cookie、请求头、网络请求与 JSON 响应体、控制台回放、token 自动识别
* **插件 v2**：IndexedDB 采集（含库内 token 识别）、跨 iframe storage、环境指纹、Playwright state、Netscape cookies.txt、ZIP 魔数校验、AES 加密往返、脱敏、cURL 生成、恢复写入
* **便签 4 形态**：面板出现、token 命中、cURL 含 Authorization 与请求体
* **迁移闭环**：A 环境登录 → 导出 → B 环境（全新、未登录）导入 → **HttpOnly session cookie 值完全一致**、localStorage token 恢复、IndexedDB 进包
* **悬浮球坞**（26 项，真实 Chromium）：两个标签页**自动**出现悬浮球、徽标计数与高亮、点开面板、
  完整采集拿到 IndexedDB/token、**扩展补齐 HttpOnly Cookie**（含 `httpOnly` 标记）、
  采集结果经后台消息通道取回、拖动换位且位置持久化、工具栏徽标与标题同步、
  用户脚本版（非 Chromium 路线）自动注入并采到 IndexedDB 与 token，
  外加**真实可见性**（渲染出来 / 在视口内 / 命中测试没被遮挡 / 页面只有 1 个球 / 主世界未被污染）
* **悬浮球可见性**（4 种页面：浅色长页 / 深色页 / 滚动页 / 嵌套 iframe）：
  计算样式、绘制几何、`elementFromPoint` 命中测试、**真实鼠标点击**开面板并完成采集
* **悬浮球补注入**（9 项）：模拟「装扩展前就开着的标签页」，`INJECT_BALL_ALL` 后球立刻出现；
  重复补注入不产生重复球；受限页面不抛错；扩展图标已配置、文件存在且可被扩展读取
* **悬浮球并发**（3 项）：4 标签页 × 3 次并发补注入，每页仍恰好 1 个球且可正常采集
* **网页版本地**（15 项）：无 JS 报错、4 便签就绪、**悬浮球坞章节与插件/用户脚本入口齐全、
  用户脚本可下载且内容正确**、生成器产物 URL 安全且可执行、收集台统计与智能归类、
  导出下载、便签面板与 IndexedDB/token 采集、跨页投递到收集台
* **无扩展网页采集台**（47 项，真实 Chromium）：
  路线 A 能读出带凭据的 CORS 响应（并确认 HttpOnly Cookie **确实随请求发出**、页面却读不到）、
  无 CORS 被拦 / 无凭据可读 / 401 会话被拒 三种判定都正确、跨站时 Lax Cookie 不带；
  路线 B 的**轻量版 / 自包含版 / 折行版**指令都能把目标页的 localStorage、sessionStorage、
  IndexedDB 记录、非 HttpOnly Cookie 采回来并回传到采集台，**且确认拿不到 HttpOnly**，
  目标页有 CSP 时轻量版失效而自包含版仍可用；路线 C 盲测能区分 200 与 401；
  结果渲染、token 清单、6 种导出格式下载内容全部正确
* **浏览器安全边界实测**（22 + 6 项）：跨源 iframe 读不到 cookie/storage、HttpOnly 不在页面上下文、
  同源 SW 的 `request.headers` 里没有 cookie、`cookieStore` 只返回非 HttpOnly、
  `document.domain` 放宽无效、同站≠同源、SameSite 决定 Cookie 带不带、
  `javascript:` 可执行、跨源 `sendBeacon`/`no-cors POST` 可投递、`<img>` 盲测可区分 200/401
* **网页版线上**（16 项，对着线上地址实跑）：上面全部 + 首页 200 + 收集台弹窗真实回传
  + 用户脚本与插件包可下载
* **线上悬浮球**（19 项，**直接下载线上发布物**后真机跑）：线上插件包可下载/可解压/manifest 为 2.1.0、
  两个标签页自动出现悬浮球、徽标计数与高亮、点开面板、完整采集拿到 IndexedDB/token、
  **扩展补齐 HttpOnly Cookie**、工具栏徽标同步、线上用户脚本可注入并采到 IndexedDB

---

## 8. 文件清单

### 网页版（`site/`，即线上站点的全部源码）

```
site/index.html                 线上首页：安装便签 / 收集台 / 配套工具 / 生成器 / 能力边界
site/assets/formats.js          统一数据模型 + token/JWT 归类 + 有效期识别 + 7 种导出格式
site/assets/collector.js        收集台：接收 / 解析 / 智能归类 / 多格式预览与下载
site/assets/generator.js        自定义便签生成器（实时出码 + URL 安全校验）
site/web-collector.html         无扩展网页采集台页面（CORS 借道 / 指令生成 / 盲测 / 边界表）
site/assets/web-collector.js    网页采集台逻辑（三条路线 + 回传接收 + 渲染导出）
site/assets/harvest-inline.js   目标页内联采集器（可内联进 javascript: 指令；体内无注释）
site/assets/styles.css          深色响应式主题
site/bookmarklets/src/*.js      4 个便签的源码模板
site/bookmarklets/*.js          构建产物（勿手改）
site/build-bookmarklets.mjs     构建脚本：注入收集台候选 + 敏感字符校验 + 语法校验
site/build-userscript.mjs       由共享内核生成跨浏览器用户脚本
site/build-publish.sh           组装发布目录（站点 + 扩展 + CDP + vendor + 下载包）
site/deploy-github-pages.sh     一键发布到 GitHub Pages
site/deploy-surge.sh            一键发布到 Surge（备用站）
site/push-via-api.py            用 REST API 提交站点文件（不需要 git 凭据助手）
site/userscript/
  sessionharvest-ball.user.js   悬浮球用户脚本（构建产物，勿手改）
```

### 原有三路线

```
cloud-browser-token-kit/
├── README.md                    ← 本文件
├── package.json
├── extension/                   ← 通用 MV3 插件（可直接"加载已解压"）
│   ├── manifest.json
│   ├── background.js            ← 采集 / 抓包 / 恢复 / 悬浮球回传 / 补注入
│   ├── exporter.js
│   ├── popup.html
│   ├── popup.js
│   ├── icons/icon{16,32,48,128}.png  ← 扩展图标（工具栏认得出）
│   └── content/
│       ├── floating-ball.js     ← 悬浮球共享内核（插件 / 用户脚本 / 便签共用）
│       └── floating.js          ← MV3 内容脚本包装器（隔离世界内挂载内核）
├── bookmarklet/                 ← 便签脚本 4 种形态
│   ├── install.html
│   ├── dump.js                  (FULL)
│   └── variants/{peek,copy,curl}.js
├── cdp/                         ← CDP 全量 F12 + 迁移闭环
│   ├── dump.mjs
│   ├── export-state.mjs
│   └── restore-state.mjs
├── vendor/
│   ├── api-token.md             ← 各家 API Token 在哪拿 + 坑
│   └── open.mjs                 ← API → CDP 调试地址 桥接
└── test/                        ← 端到端自测（本地 fixture 站点）
    ├── fixture.mjs  helpers.mjs
    ├── run.mjs  ext.test.mjs  bookmarklet.test.mjs  roundtrip.mjs
    ├── floating.test.mjs        ← 悬浮球坞端到端（多标签 / HttpOnly / 拖动 / 徽标 / 可见性）
    ├── floating-visibility.mjs  ← 可见性深检（渲染 / 视口 / 命中测试 / 真实鼠标点击）
    ├── floating-inject.mjs      ← 补注入（装前就开着的标签页）+ 图标
    ├── floating-race.mjs        ← 并发挂载防重复球
    ├── floating-dup.mjs         ← 重复注入 / 主世界污染
    ├── floating-live.test.mjs   ← 线上悬浮球验收（用线上下载的插件包与用户脚本实跑）
    ├── web-collector.test.mjs   ← 无扩展网页采集台端到端（CORS 借道 / 地址栏指令 / 盲测 / 导出）
    ├── probe-browser-limits.mjs ← 浏览器安全边界实测（22 条：跨源 / HttpOnly / SW / SameSite）
    ├── probe-dom-access.mjs    ← 跨源 DOM 访问矩阵（6 组：同站≠同源 / document.domain）
    ├── web-collector-live.test.mjs ← 线上采集台真机验收（线上 ↔ 本地目标页全链路）
    └── live.test.mjs            ← 线上站点验收
```

---

## 9. 合规提醒

这套工具只适用于**你本人拥有或已获授权**的浏览器环境与账号。抓取会话凭据等同拿到账号权限，
导出文件（cookie.txt / storageState / cURL / 加密包）**必须按密码文件对待**：不要提交到公开仓库、不要贴到聊天记录、不要放进 CI 日志。
用它去绕过第三方站点的安全机制通常违反对方服务条款，也可能触犯法律。
