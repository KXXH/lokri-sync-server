# Lokri Sync Server

[![CI](https://github.com/KXXH/lokri-sync-server/actions/workflows/ci.yml/badge.svg)](https://github.com/KXXH/lokri-sync-server/actions/workflows/ci.yml)
[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/KXXH/lokri-sync-server)

A single-user reading progress server for Cloudflare Workers and D1. Supports KOReader progress sync and an optional, versioned API for clients that can supply precise anchors. No Lokri account or upstream service required.

[English setup](#english-setup) · [API reference](PROTOCOL.md) · [MIT](LICENSE)

## 个人阅读进度同步

每人部署一套，自己的设备共用同一组凭据。每本书只保留最新位置。服务不托管电子书、笔记或 AI 批注，不依赖 Lokri 私有服务。客户端负责生成和解析位置，跨阅读引擎的精度取决于客户端。

### 部署到自己的 Cloudflare 账户

1. 点击上方 **Deploy to Cloudflare**，登录 Cloudflare，授权创建自己的 Git 仓库和 Worker。
2. 为 `DB` 创建一个独立 D1 数据库。设置两个 **Secret**（密文），不要把值写进 Git。若部署界面未提示，请在 Worker 的 Settings → Variables and Secrets 里添加并重新部署。
   - `SYNC_USERNAME` 使用简单的英文用户名，例如 `reader`。
   - `SYNC_PASSWORD` 使用密码管理器生成的专用随机密码，至少 16 个字符，推荐 32 个以上英文字母与数字。填写原始密码，服务端自行计算兼容摘要。
3. 打开 Worker 的 HTTPS 地址加上 `/healthcheck`，应看到 `{"state":"OK"}`。此检查只确认程序运行。凭据缺失或密码过短时，受保护接口返回 503。
4. 在 KOReader 中打开一本书，进入「进度同步」，把自定义服务器设为 Worker 的 HTTPS 根地址，例如 `https://your-worker.example.workers.dev`。选择**登录**，输入上述用户名和密码。注册已关闭。
5. 两端使用同一份 EPUB 和相同的匹配方式，建议按文件内容匹配。先用测试书手动推送，再在第二台设备拉取。首次读写会自动建表，无需执行 SQL。确认效果后再开启自动同步。

### 维护与隐私

- 避免复用任何账号密码。KOReader 发出的 MD5 摘要本身即可认证。只使用你信任的 HTTPS 服务，切换服务器时重新设置凭据。
- 阅读位置、文档摘要、设备标识和可选锚点存储在自己的 D1 中，持有数据库访问权的人可读取。此服务不提供端到端加密。应用忽略可选书名和作者字段，默认关闭 Worker 日志和链路追踪。平台仍可能处理请求 URL 等信息。
- 标准 KOSync 写入会覆盖上一次位置。扩展客户端可以检查版本。多人请分别部署，修改用户名或密码不会分隔或清空历史数据。
- 更新前在 D1 控制台备份数据，保留同一数据库的绑定。重置凭据时更新 Worker Secrets 并重新部署，再让各设备重新登录。新部署若绑定空库，原位置不会自动迁移。
- 无法登录请确认地址、凭据和设备网络。能登录但读写失败请先检查 D1 绑定。若设备网络无法访问 workers.dev，可以为 Worker 绑定自己的域名。

## English setup

1. Select **Deploy to Cloudflare** and create your own Worker with a dedicated D1 binding named `DB`.
2. Set the Worker secrets `SYNC_USERNAME` (simple ASCII username) and `SYNC_PASSWORD` (a unique random password of 16+ characters, preferably 32+ alphanumeric characters). Use the original password. If needed, add secrets under Settings → Variables and Secrets and redeploy.
3. Check `GET /healthcheck`. In KOReader, open a book, set the progress sync custom server to the HTTPS origin, then **log in**. Registration is disabled. The first authenticated progress access creates the schema.
4. Push a test book, then pull the identical file on another device with the same matching method. Content matching is recommended.

Use a trusted HTTPS endpoint. The legacy MD5 key is a reusable credential. Data is readable by the D1 administrator. Keep the same DB binding on upgrades. Changing credentials gives the new credentials access to all existing rows. Back up D1 before upgrades. See the [protocol](PROTOCOL.md) for last-write-wins behavior and limitations.

## Local development

Use Node.js 24 and npm. No Cloudflare login is required for tests. The test suite runs bundled code in workerd with local D1 and random credentials.

```sh
npm ci
npm run check
npm test
npm run dry-run
cp .dev.vars.example .dev.vars
# Set both values locally before starting the development server.
npm run dev
```

Keep local development on loopback. Never commit credentials or a D1 export. For manual deployment, use the Cloudflare dashboard to configure secrets on the target Worker and verify the DB binding before serving requests. The included template uses Wrangler so the deploy button can prompt for both secrets.

[Cloudflare deploy buttons](https://developers.cloudflare.com/workers/platform/deploy-buttons/) · [KOReader API](https://github.com/koreader/koreader/blob/master/plugins/kosync.koplugin/api.json)
