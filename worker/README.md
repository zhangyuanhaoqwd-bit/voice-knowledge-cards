# VoiceCard 邮件 Worker（Resend）

这是公开 GitHub Pages 页面专用的轻量邮件 API。它只做一件事：把已经生成好的知识卡片通过 **Resend** 发到用户填写的邮箱，并在邮件中附带 Markdown 文件。

**不需要 Vercel，不需要信用卡，不需要把 Resend Key 放进前端。**

---

## 一键部署（推荐）

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/zhangyuanhaoqwd-bit/voice-knowledge-cards/tree/main/worker)

1. 点击按钮，用 Cloudflare 账号登录（可邮箱注册，免费 Hobby，无需绑卡）。
2. 按页面提示创建 Worker，名称可用 `voice-card-mail`。
3. 页面会提示填写：
   - `RESEND_API_KEY`：Resend 控制台创建的 API Key
   - `MAIL_FROM`：`VoiceCard <no-reply@你的已验证域名>`
   - `ALLOWED_ORIGIN`：`https://zhangyuanhaoqwd-bit.github.io`
4. 部署完成后，在 Worker 详情页复制 `https://voice-card-mail.<你的子域>.workers.dev` 地址。
5. 把该 Worker 地址发给我，我把公开页面的 `config.js` 指向它，并做真实收件验证。

配置辅助页（部署后可在里面检测 Worker 是否已生效）：

<https://zhangyuanhaoqwd-bit.github.io/voice-knowledge-cards/setup.html>

> Cloudflare 可能会先把仓库克隆到你的 GitHub 账号；如果该 OAuth 流程不可用，直接使用下面的手工粘贴方式。

---

## 手工部署（不依赖 GitHub 登录）

1. 登录 <https://dash.cloudflare.com/>。
2. 左侧 **Workers & Pages → Create → Worker**，命名 `voice-card-mail`，创建。
3. 点击 **Edit code**，删除模板代码，把 [`src/index.js`](src/index.js) 全部内容粘贴进去。
4. **Deploy**。
5. 进入 **Settings → Variables and Secrets**：
   - Secret：`RESEND_API_KEY` = `re_...`
   - Secret：`MAIL_FROM` = `VoiceCard <no-reply@your-verified-domain.com>`
   - Text：`ALLOWED_ORIGIN` = `https://zhangyuanhaoqwd-bit.github.io`
   - 可选 Secret：`MAIL_REPLY_TO`
6. 再次 **Deploy**。
7. 打开 `https://voice-card-mail.<你的子域>.workers.dev/api/health`，应返回：

```json
{"ok":true,"service":"voice-card-mail-worker"}
```

8. 打开 `/api/config`，应返回 `"mailConfigured":true`。

如果 `mailConfigured` 是 false，说明 `RESEND_API_KEY` 或 `MAIL_FROM` 没有保存成 Secret，或还没有重新部署。

---

## 配置 Resend

1. 登录 <https://resend.com/>。
2. **Domains** 中确认你的域名状态是 **Verified**。
3. **API Keys** 创建 Key，建议使用 **Sending access**，并限制到该域名。
4. Worker 的 `MAIL_FROM` 必须使用该已验证域名下的地址，例如：
   `VoiceCard <no-reply@mail.your-domain.com>`。
5. 先在 Resend 控制台发送测试邮件，确认域名与 DNS 记录正常。

---

## 接口与安全

- `GET /api/config`：返回 `mailConfigured` 与 `localCardOnly:true`。
- `GET /api/health`：健康检查。
- `POST /api/send-email`：校验收件邮箱和卡片，调用 Resend，返回成功/失败。
- 只允许 `ALLOWED_ORIGIN` 的跨域请求；不返回 Resend Key 或发件地址。
- 每个 IP 15 分钟最多 6 封（Cloudflare Cache API 的轻量限流，按边缘节点计数）。
- 邮件正文和 Markdown 附件均在 Worker 内重新生成，不信任客户端传入的附件内容。
- 卡片最多 30,000 字，摘要最多 6 条。

> 这是一个公开的邮件发送入口，基础限流不能完全防止滥用。面向大量公开流量时，建议在 Cloudflare WAF 增加 Rate Limiting 规则，或加 Turnstile。Resend 侧也要设置每日额度和告警。

---

## 部署完成后

把 Worker 地址发给我。我会更新：

```js
// public/config.js
window.VOICE_CARD_API_BASE = 'https://voice-card-mail.<你的子域>.workers.dev';
window.VOICE_CARD_LOCAL_CARD_ONLY = true;
```

然后重新构建 `docs/` 并发布 GitHub Pages。之后公开页面的发送按钮会直接调用 Worker，由 Resend 投递，不再打开本机邮件客户端。
