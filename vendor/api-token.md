# 云浏览器授权 Token 速查表

> 先记住一件事：**云浏览器厂商的 API Token 只有一条获取路径——厂商自己的控制台/客户端**。
> 网页脚本、便签脚本、插件都拿不到它（它不存在于浏览器环境里，而是存在厂商服务端）。

## 三种「token」不要混淆

| # | 名称 | 长什么样 | 在哪 | 怎么取 |
|---|---|---|---|---|
| 1 | **平台 API Token** | `API Key` / `Bearer xxx` / header `token: xxx` | 厂商账号后台 | 厂商控制台「API 服务 / 开放平台 / 开发者」页面生成 |
| 2 | **目标站登录凭据** | `access_token` / `refresh_token` / `session` cookie / JWT | 浏览器环境**内**的 localStorage / sessionStorage / Cookie | 便签脚本 / 插件 / CDP（本工具包三选一） |
| 3 | **CDP 调试地址** | `ws://127.0.0.1:58229/devtools/browser/<uuid>` | 启动浏览器后动态分配 | 用 ① 的 API 调「打开窗口」接口拿 |

链路是：**① 平台 API Token → 调「打开环境」→ ③ CDP 调试地址 → ② 目标站凭据**

---

## 比特浏览器 BitBrowser

**本地 API（免费，客户端开着即可用，通常不要 Token）**

```
POST http://127.0.0.1:54345/browser/open
body: {"id": "窗口ID"}
→ data.ws   = ws://127.0.0.1:<port>/devtools/browser/<uuid>   ← 给 Playwright / Puppeteer
→ data.http = http://127.0.0.1:<port>                        ← 给 Selenium (debuggerAddress)
→ data.driver = chromedriver 路径
```
其它：`/browser/list`、`/browser/detail`、`/browser/close`、`/browser/ports`（拿已开窗口的调试端口）、`/health`。

**开放平台 API（云端，需要 API Key）**

- 位置：比特浏览器客户端 → 账号 / 个人中心 → 设置 → **API 服务**（或 `doc.bitbrowser.net` 的开放平台）
- Base：`https://api.bitbrowser.net`
- 鉴权：HTTP header `token: <你的 API KEY>`
- 路径与本地一致（`/browser/open` 等）

**插件装载**：`/browser/open` 支持
```json
{"id": "xxx", "loadExtensions": true, "args": ["--load-extension=/abs/path/ext"]}
```
`--load-extension` 需要解压目录（不是 .crx/.zip），多个用逗号分隔。

---

## AdsPower

**Local API**

- 位置：客户端 → **账号管理 → 设置 → Local API**
- 状态必须为「正常」，地址默认 `http://local.adspower.net:50325`（以页面显示为准）
- 点 **Generate api-key** 生成 API Key（一个账号只有一个，重新生成旧的立即失效）
- 开启「安全校验」后所有请求带 header `Authorization: Bearer <API_KEY>`
- 自检：`curl http://local.adspower.net:50325/status` → `{"code":0,"msg":"success"}`

**开环境取 CDP**
```
GET http://local.adspower.net:50325/api/v1/browser/start?user_id=<user_id>
→ data.ws.puppeteer = ws://127.0.0.1:<port>/devtools/browser/<uuid>   ← CDP
→ data.ws.selenium  = 127.0.0.1:<port>                                ← Selenium
→ data.debug_port   = <port>
→ data.webdriver   = chromedriver 路径
```
新版还有 v2：`POST /api/v2/browser-profile/start` body `{"profile_id":"..."}`，返回结构一致。

**限制**：免费版不支持 Local API（官方要求付费套餐）；接口有频率限制（200 环境以内约 1~2 次/秒）。
**插件装载**：AdsPower 客户端「插件」页可安装自定义插件；也可在环境配置里加启动参数。

---

## 其它同类型产品（紫鸟 / 飞鱼 / 候鸟 / Hubstudio / GoLogin / MoreLogin / Multilogin / Dolphin Anty）

模式完全一致，只是路径不同：

1. **本地 API**：客户端自带的 HTTP 服务，监听 127.0.0.1 的某个端口；本地调用通常不校验 Token，但需要客户端已登录。
2. **开放平台 API**：官网「开发者 / 开放平台 / API 文档」申请 API Key。
3. **打开环境接口**：返回 `ws`（CDP）/ `http` / `debug_port` / `webdriver` 这类字段名。

> 各家端口、字段名、鉴权头都不相同，用之前先翻该产品的官方 API 文档；
> 本工具包 `vendor/open.mjs` 已内置 bitbrowser / adspower 的适配，其它家照着 `pickCdp()` 的思路加一个分支即可。

---

## 常见坑

| 现象 | 原因 | 处理 |
|---|---|---|
| `browser/list` 返回空 / 未登录 | 客户端没登录 | 先在客户端登录账号 |
| 打开后拿不到 ws | 用了开放平台 API 但没带 `token` 头 | 补上 header |
| CDP 端口连不上 | 端口扫描保护 / 防火墙 | 关闭端口扫描保护（比特：`portScanProtect: "0"`），或用返回的 ws 直连 |
| 端口每次都不一样 | CDP 端口是**每次启动动态分配**的 | 不要写死，每次从接口响应里取 |
| 50325 不是 CDP | 那是管理面 API | 真正 CDP 是启动后返回的 `debug_port` / `ws` |
| Local API 请求 401 | 开了安全校验没带 Key | 加 `Authorization: Bearer <API_KEY>` |
