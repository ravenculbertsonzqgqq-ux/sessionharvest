# SessionHarvest · 网页登录态采集与迁移（站点版）

纯前端、无后端、无追踪。用于把**已登录网页**的登录凭据提取出来，智能整理后导出为
`JSON` / `cookies.txt` / `Playwright storageState` / `tokens.txt` / `CSV` 等格式，迁移复用登录态。

## 目录

```
index.html              主页面（安装便签 + 收集台 + 自定义生成器）
assets/
  formats.js            格式转换与「智能整理」库（token 归类 / JWT 解码 / 有效期）
  collector.js          收集台：解析 → 归类 → 多格式导出
  generator.js          自定义便签生成器
  styles.css
bookmarklets/
  full.js  peek.js  copy.js  curl.js     构建产物（勿手改）
  src/*.js                               源码模板
build-bookmarklets.mjs  构建脚本（含 URL 安全与语法校验）
```

## 构建便签

```bash
node build-bookmarklets.mjs --url https://<你的域名>/<仓库>/ --out bookmarklets
```

构建脚本会自动校验两件事：

1. 产物**不含** `# % " < > & \` 等 URL 敏感字符（否则拖到书签栏会被浏览器截断）
2. 产物**语法正确**

## 使用

1. 打开站点 → 把「① 完整采集」拖到书签栏
2. 在任意已登录站点点一下书签 → 浮层出现
3. 点「发送到收集台」→ 自动弹出收集台窗口并投递数据
4. 在收集台里选格式下载，或点「复制当前预览」

## 边界

* 便签脚本只能读**当前页**，其它标签页 / HttpOnly Cookie / 响应体拿不到
  （需要的话用配套的 Chrome 插件版或 CDP 脚本版）。
* 通行密钥（WebAuthn）、硬件凭据、TLS 绑定状态**任何工具都搬不走**。
* 采集内容等同账号密码，请按密码文件对待。

## 许可

MIT
