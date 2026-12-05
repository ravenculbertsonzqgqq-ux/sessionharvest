# SessionHarvest · 云浏览器登录态采集与迁移工具包

> 针对「**云浏览器（比特 / AdsPower / 紫鸟 / GoLogin…）** → 取授权 token → 用**网址便签脚本 / 插件脚本**读取**所有标签页**的登录信息与 F12 级数据 → **迁移复用登录态**」这一整套需求的可执行方案。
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

1. 把 4 个便签（完整采集 / 找 Token / 复制 Token / 抓请求）拖进书签栏；
2. 在任意**已登录**页面点一下便签 → 浮层出现，采集 Cookie、localStorage、sessionStorage、IndexedDB、环境指纹；
3. 点「发送到收集台」→ **自动弹出收集台窗口**并投递数据；
4. 收集台把凭据**智能归类**（access_token / refresh_token / JWT / session …，含有效期识别），一键导出
   `session.json` / `storage-state.json`（Playwright）/ `cookies.txt` / `cookies.json` / `tokens.txt` / `tokens.csv` / `env.json`；
5. 现场生成**自定义便签**（勾选采集项与输出方式，实时出代码，可拖可复制）；
6. 下载配套 Chrome 插件版与 CDP 脚本版。

> 便签里的「收集台地址」是**候选列表**（当前域名优先 + 备用域名），
> 投递时逐个尝试，第一个应答 `sh-ack` 的即被采用 —— 所以同一份便签换域名也不会失效。

**已用你的 GitHub 账号上线：** 仓库 `ravenculbertsonzqgqq-ux/sessionharvest` 已建好，
`main` 放完整项目（扩展 / CDP / 工具包 / 测试），`gh-pages` 放站点产物，
Pages 已启用并构建成功。

**重新发布（改了站点源码后）：**

```bash
# 1) 重建便签（让收集台指向你的正式域名）
npm run build:site

# 2) 推到 GitHub Pages
export GH_TOKEN=<你的 PAT>          # 需 repo + workflow 权限
bash site/deploy-github-pages.sh

# 3) 同步到备用站（可选）
export SURGE_LOGIN=... SURGE_TOKEN=...
bash site/deploy-surge.sh
```

---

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

| 能力 | 便签脚本<br>`bookmarklet/` | Chrome 插件 v2<br>`extension/` | CDP<br>`cdp/` |
|---|---|---|---|
| 当前页 localStorage / sessionStorage | ✅ | ✅ | ✅ |
| **所有标签页**的存储 | ❌ | ✅ | ✅ |
| HttpOnly Cookie | ❌ | ✅ `chrome.cookies` | ✅ `Storage.getCookies` |
| **partitioned (CHIPS)** Cookie | ❌ | ✅ | ✅ |
| 请求头 **Authorization** | ❌ | ✅ `webRequest` | ✅ |
| **IndexedDB**（含 Map/Set/BigInt/循环引用） | ❌ | ✅ | ✅ |
| **CacheStorage / ServiceWorker** | ❌ | ✅ | ⚠️ 仅 SW 注册 |
| 环境指纹线索（UA/时区/分辨率/WebGL/Canvas） | ❌ | ✅ | ✅ |
| **网络请求 + 响应体**（F12 Network） | ❌ | ⚠️ 需授权 `debugger` | ✅ |
| **控制台日志**（F12 Console） | ❌ | ⚠️ 需授权 `debugger` | ✅ |
| **导出可迁移包** | ❌ | ✅ 6 种格式 | ✅ 3 种格式 |
| **写回登录态（迁移）** | ❌ | ✅ 插件内导入恢复 | ✅ `restore-state.mjs` |
| 免安装随开随用 | ✅ | ❌ | ❌ |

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
| 端口连不上 | 比特默认开端口扫描保护 | 指纹里设 `"portScanProtect": "0"` |
| CDP 端口连不上 | 用了管理面端口（50325 / 54345）而不是 CDP 端口 | `curl http://host:port/json/version` 能返回 `webSocketDebuggerUrl` 才是 CDP |

---

## 7. 自测

```bash
npm i -D playwright && npx playwright install chromium
npm test              # = cdp + bookmarklet + extension + roundtrip + site
npm run test:cdp
npm run test:bookmarklet
npm run test:extension
npm run test:roundtrip
npm run test:site     # 网页版本地端到端（起静态服务 + fixture 站点）
npm run test:live     # 网页版线上验收（node test/live.test.mjs https://sessionharvest.surge.sh/）
```

已验证通过（全部真实浏览器端到端，非 mock）：

* **CDP**：多标签页 storage、HttpOnly Cookie、请求头、网络请求与 JSON 响应体、控制台回放、token 自动识别
* **插件 v2**：IndexedDB 采集（含库内 token 识别）、跨 iframe storage、环境指纹、Playwright state、Netscape cookies.txt、ZIP 魔数校验、AES 加密往返、脱敏、cURL 生成、恢复写入
* **便签 4 形态**：面板出现、token 命中、cURL 含 Authorization 与请求体
* **迁移闭环**：A 环境登录 → 导出 → B 环境（全新、未登录）导入 → **HttpOnly session cookie 值完全一致**、localStorage token 恢复、IndexedDB 进包
* **网页版本地**（12 项）：无 JS 报错、4 便签就绪、生成器产物 URL 安全且可执行、收集台统计与智能归类、导出下载、便签面板与 IndexedDB/token 采集、跨页投递到收集台
* **网页版线上**（13 项，对着 https://sessionharvest.surge.sh/ 实跑）：上面全部 + 首页 200 + 收集台弹窗真实回传

---

## 8. 文件清单

### 网页版（`site/`，即线上站点的全部源码）

```
site/index.html                 线上首页：安装便签 / 收集台 / 配套工具 / 生成器 / 能力边界
site/assets/formats.js          统一数据模型 + token/JWT 归类 + 有效期识别 + 7 种导出格式
site/assets/collector.js        收集台：接收 / 解析 / 智能归类 / 多格式预览与下载
site/assets/generator.js        自定义便签生成器（实时出码 + URL 安全校验）
site/assets/styles.css          深色响应式主题
site/bookmarklets/src/*.js      4 个便签的源码模板
site/bookmarklets/*.js          构建产物（勿手改）
site/build-bookmarklets.mjs     构建脚本：注入收集台候选 + 敏感字符校验 + 语法校验
site/deploy-github-pages.sh     一键发布到 GitHub Pages
site/push-via-api.py            用 REST API 提交站点文件（不需要 git 凭据助手）
```

### 原有三路线

```
cloud-browser-token-kit/
├── README.md                    ← 本文件
├── package.json
├── extension/                   ← 通用 MV3 插件（可直接"加载已解压"）
│   ├── manifest.json
│   ├── background.js
│   ├── exporter.js
│   ├── popup.html
│   └── popup.js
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
```

---

## 9. 合规提醒

这套工具只适用于**你本人拥有或已获授权**的浏览器环境与账号。抓取会话凭据等同拿到账号权限，
导出文件（cookie.txt / storageState / cURL / 加密包）**必须按密码文件对待**：不要提交到公开仓库、不要贴到聊天记录、不要放进 CI 日志。
用它去绕过第三方站点的安全机制通常违反对方服务条款，也可能触犯法律。
