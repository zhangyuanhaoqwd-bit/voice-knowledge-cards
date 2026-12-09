# VoiceCard 邮件 Worker：SMTP / Resend

现有 GitHub Pages 页面调用此 API，即可直接提交邮件，无需打开本机邮件客户端。卡片仍在浏览器本地生成，授权码只保存在 Cloudflare。

SMTP 集成使用 [zou-yu/worker-mailer](https://github.com/zou-yu/worker-mailer)，支持 UTF-8 正文、HTML 和 Markdown 附件。不需要 Resend，也不要求自有发件域名；仍需拥有允许 SMTP 发信的邮箱账号，并遵守该服务商的限制。

## 1. 准备邮箱

在邮箱服务商设置中启用 SMTP，生成应用授权码。不要使用网页登录密码，也不要把授权码放进前端、GitHub 或聊天记录。

当前适配仅允许 **465 端口直接 TLS**。上游库支持 587 STARTTLS，但其升级行为是机会式的；为避免认证降级为明文，本适配不启用此方式。Cloudflare 也禁止 SMTP 25 端口。主机名以你的服务商官方说明为准。

## 2. 安装并构建

要求 Node 20.11+；建议使用当前 LTS。

```bash
cd worker
npm ci
npm run build
```

[wrangler.toml](wrangler.toml) 已启用 `nodejs_compat`。SMTP 依赖需要打包，**不能把未打包的源码直接粘贴到 Dashboard**。

本地预览时复制 [.dev.vars.example](.dev.vars.example) 为 `.dev.vars` 并填入本地凭据；该文件已被忽略。

## 3. 部署与 Secret

```bash
npx wrangler login
npx wrangler deploy
npx wrangler secret put SMTP_USER
npx wrangler secret put SMTP_PASS
npx wrangler secret put MAIL_FROM
```

以上命令会逐项交互输入；不要把授权码写在命令行参数中。也可在 Cloudflare Worker → Settings → Variables and Secrets → Add 中选择 Secret 填写。

在 Dashboard 中配置以下非敏感变量：

| 变量 | 值 |
| --- | --- |
| `MAIL_PROVIDER` | `smtp` |
| `SMTP_HOST` | 发件邮箱服务商提供的 SMTP 主机名 |
| `SMTP_PORT` | `465` |
| `SMTP_SECURE` | `true` |
| `ALLOWED_ORIGIN` | `https://zhangyuanhaoqwd-bit.github.io` |

Secret：

| Secret | 值 |
| --- | --- |
| `SMTP_USER` | SMTP 登录名，通常为完整邮箱地址 |
| `SMTP_PASS` | 邮箱应用授权码 |
| `MAIL_FROM` | 该服务商允许的发件人，例如 `VoiceCard <your-account@example.com>` |
| `MAIL_REPLY_TO` | 可选回复邮箱 |

若使用 Dashboard 手工上传，上传 `npm run build` 生成的完整代码和相应模块，确保运行时启用 `nodejs_compat`。不可用依赖缺失的裸源码替代。

配置发布后，访问 `/api/config` 应返回 `mailConfigured: true`、`mailProvider: "smtp"`。这只确认配置字段完整，**不能证明登录成功或实际送达**；真实发送必须另做收件验收。

## 4. 连接 GitHub Pages

部署完成后，把真实 Worker 地址填入 [前端配置](../public/config.js)：

```js
window.VOICE_CARD_API_BASE = 'https://实际部署名称.实际子域.workers.dev';
window.VOICE_CARD_LOCAL_CARD_ONLY = true;
```

然后在项目根目录运行：

```bash
npm run build:pages
```

将更新后的前端和 `docs/` 发布到 GitHub Pages。不要填入未经部署和验证的占位地址。也可使用 [配置辅助页](../public/setup.html) 检测健康和能力接口。

## 5. 保留 Resend 模式

配置 `MAIL_PROVIDER=resend`，以及 Secret `RESEND_API_KEY`、`MAIL_FROM`。发件人必须满足 Resend 的域名验证要求。显式选择 SMTP 后，缺少 SMTP 凭据时不会偷偷切换成 Resend。

## 接口和边界

- `GET /api/health`：接口存活状态。
- `GET /api/config`：返回配置完整性和提供商，不包含邮箱、SMTP 主机或授权码。
- `POST /api/send-email`：新版请求为 `{to, cards}`，支持 1–5 张知识卡片，服务端只接收标题、摘要、标签与时间，生成一封邮件及 ZIP 附件，不打包原始转写。保留旧版 `{to, card}` 协议兼容既有页面。
- 新版配置接口返回 `cardPackageVersion: 1`；先部署此 Worker，再更新前端，否则新版页面会提示接口需要更新。构建依赖仓库根目录的 `lib/card-package.cjs`，请从完整仓库进入 `worker/` 构建。
- 回滚后更新时，`keep_vars` 继承的最新上传版本可能与实际接收流量的版本不同。须核对配置来源；本次使用 [Worker Versions API](https://developers.cloudflare.com/api/workers/versions/methods/create/) 的 `inherit` 绑定并指定已验证的 `version_id`，在 Cloudflare 内部保留 Secret。上线后必须确认公开配置为 `mailConfigured: true` 且 `cardPackageVersion: 1`。
- 发送成功表示 SMTP 服务商已经接受邮件，不保证进入收件箱；请检查垃圾邮件和服务商退信。
- SMTP 命令日志禁用，供应商异常不直接返回客户端；发送完成或失败都会尝试关闭连接。
- 保留来源限制和按边缘节点计数的基础限流；来源限制不是身份认证，面向公众大量开放时仍需更强的限流或验证。

测试：在项目根目录运行 `node --test test/worker.test.js`。SMTP 请求结构与错误分支使用模拟连接验证；实际 TCP、邮箱登录和收件必须在 Cloudflare 环境另行验证。
