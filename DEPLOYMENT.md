# 部署文档

目标：部署后得到一个**公开 HTTPS 链接**，任何人打开即可录音、转写、生成卡片并发送邮件，无需登录。

## worker-mailer SMTP 方案（新增）

已将 [worker-mailer](https://github.com/zou-yu/worker-mailer) 接入现有 Worker。可使用提供商支持的邮箱 SMTP 授权码直发正文和 Markdown 附件，无需 Resend。此适配使用 465 端口直接 TLS；安装依赖、打包、部署和 Secret 配置见 [Worker 说明](worker/README.md)。不能把带 npm 依赖的未打包源码直接粘贴到 Dashboard。

SMTP 适配已部署到现有 Worker：`https://voice-knowledge-cards.zhangyuanhaoqwd.workers.dev`。公开前端已连接此地址；配置接口返回 `mailConfigured:true`，真实试发及用户收件确认通过。Cloudflare 旧自动构建会将项目根目录误部署为静态资源，现已暂停该自动构建；不要直接重新启用，详见 [状态说明](STATUS.md#自动构建边界)。

推荐路径：

- **GitHub Pages 静态页面 + Cloudflare Worker 邮件 API（无需信用卡，推荐）**
- Vercel 免费 Hobby（完整 Node 服务端；登录可能受限）
- Render Blueprint（界面简单，但可能要求绑定支付方式）
- Docker + 任意支持 HTTPS 的 VPS

静态页面负责录音、转写和卡片；Cloudflare Worker 只负责调用 Resend 发信。

---

## 0. 已上线：GitHub Pages 静态版（无需账号/银行卡）

公开地址：

```text
https://zhangyuanhaoqwd-bit.github.io/voice-knowledge-cards/
```

静态版由仓库 `docs/` 目录发布，包含：

- 浏览器本地生成卡片（`public/local-card.js`）；
- Markdown 下载；
- 邮件草稿：选择邮件应用、Gmail、Outlook 或复制正文；自行下载 `.md` 并在邮箱中附加、发送，本站无法确认投递；
- 无需任何后端、账号或支付方式。

更新静态版：

```bash
npm run build:pages
# 提交 docs/ 到 main 分支后，GitHub Pages 自动重新发布
```

限制：静态版没有服务端 AI 和 Resend 直达发送。若需要“点击后服务器直接发信”，继续看下面的 Cloudflare Worker / Vercel 部署。

---

## 0.1 Cloudflare Worker + Resend 直达发信（无需信用卡）

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/zhangyuanhaoqwd-bit/voice-knowledge-cards/tree/main/worker)

详细步骤见 [`worker/README.md`](worker/README.md)。最短流程：

1. 点击 Deploy to Cloudflare，用 Cloudflare 免费账号登录；
2. 填写 Worker secrets：
   - `RESEND_API_KEY`
   - `MAIL_FROM`（Resend 已验证域名下的发件地址）
   - `ALLOWED_ORIGIN=https://zhangyuanhaoqwd-bit.github.io`
3. 部署后，打开 `https://voice-card-mail.<子域>.workers.dev/api/config`，确认 `mailConfigured:true`；
4. 把 Worker 地址写入 `public/config.js`：

```js
window.VOICE_CARD_API_BASE = 'https://voice-card-mail.<子域>.workers.dev';
window.VOICE_CARD_LOCAL_CARD_ONLY = true;
```

5. `npm run build:pages`，提交 `docs/` 后刷新公开页面。

之后点击发送会由 Worker 调用 Resend，邮件正文含卡片，附件为 Markdown，不再打开本机邮件客户端。

---

## 0.2 部署前准备

你需要准备：

1. 一个可运行 Node 20.11+ 的托管环境（Render、Railway、Fly.io、VPS 等）。
2. 一个**已验证的发件地址**：
   - Resend：在控制台验证域名，`MAIL_FROM` 使用该域名下的地址；
   - 或 SMTP 邮箱：Gmail 应用专用密码、企业邮箱 SMTP 等。
3. 可选但推荐：OpenAI 兼容 AI API Key（默认示例为 DeepSeek）。不配置也能使用本地整理。
4. 代码所在仓库（GitHub / GitLab）或 Docker 构建环境。

> 不要把 `.env` 提交到仓库。所有密钥通过平台的环境变量面板填写。

---

## 1. 配置 AI（可选）

### DeepSeek

1. 登录 <https://platform.deepseek.com/>，创建 API Key。
2. 设置：
   ```env
   AI_API_KEY=sk-...
   AI_BASE_URL=https://api.deepseek.com
   AI_MODEL=deepseek-chat
   ```
3. 不配置时，`/api/card` 会自动使用 `lib/ai.js` 中的本地抽取式整理，页面显示“本地抽取整理”。

### OpenAI 兼容服务

```env
AI_API_KEY=...
AI_BASE_URL=https://api.openai.com/v1
AI_MODEL=gpt-4o-mini
```

只要供应商兼容 `POST {AI_BASE_URL}/chat/completions` 即可。若 `AI_BASE_URL` 已经以 `/chat/completions` 结尾，也会正确识别。

---

## 2. 配置邮件

两种方案二选一。`MAIL_FROM` 都是必填，且必须与已验证域名/邮箱一致。

### 方案 A：Resend（推荐）

1. 注册 <https://resend.com/>。
2. 添加并验证你的域名（DNS 的 SPF / DKIM 记录）。
3. 创建 API Key。
4. 环境变量：
   ```env
   MAIL_FROM="VoiceCard <no-reply@your-domain.com>"
   RESEND_API_KEY=re_...
   MAIL_PROVIDER=resend
   ```
5. 在 Resend 的测试收件人限制下，先向自己的邮箱发送测试。

> `onboarding@resend.dev` 只适合 Resend 账号本人的测试收件箱，不建议作为公开站点发件人。请使用自己的验证域名。

### 方案 B：SMTP

以 Gmail 为例：

1. 开启 Google 账号两步验证。
2. 生成“应用专用密码”。
3. 配置：
   ```env
   MAIL_FROM="VoiceCard <your-account@gmail.com>"
   MAIL_PROVIDER=smtp
   SMTP_HOST=smtp.gmail.com
   SMTP_PORT=465
   SMTP_SECURE=true
   SMTP_USER=your-account@gmail.com
   SMTP_PASS=your-16-char-app-password
   ```
4. 企业邮箱 / 自建 SMTP 按服务商提供的 host、port、TLS 方式填写。`SMTP_SECURE=true` 通常对应 465 端口；587 端口通常为 `false` 并走 STARTTLS。

不配置邮件时，页面仍可录音、转写、生成和下载 Markdown，邮件按钮显示“准备邮件草稿”；直发 API 返回 `503 MAIL_NOT_CONFIGURED`。

---

## 3. 方案一：Vercel 免费部署（无需信用卡，推荐）

### 3.1 一键导入

1. 打开：
   <https://vercel.com/new/clone?repository-url=https://github.com/zhangyuanhaoqwd-bit/voice-knowledge-cards>
2. 使用 GitHub 登录（Free Hobby 计划不需要信用卡）。
3. 选择仓库并创建项目。

### 3.2 配置环境变量

在 Vercel → Project → Settings → Environment Variables 添加：

```env
TRUST_PROXY=true
NODE_ENV=production
MAIL_PROVIDER=resend
MAIL_FROM=VoiceCard <no-reply@你的已验证域名>
RESEND_API_KEY=re_...
AI_API_KEY=可选
AI_BASE_URL=https://api.deepseek.com
AI_MODEL=deepseek-chat
```

选择 Production / Preview / Development 全部适用，保存后重新部署。

### 3.3 获取公开链接

部署成功后会得到：

```text
https://<project-name>.vercel.app
```

Vercel 自动配置 HTTPS，手机和电脑均可直接打开，无需登录。

### 3.4 Vercel 注意事项

- `api/` 下四个 Serverless 函数分别对应 `/api/card`、`/api/send-email`、`/api/config`、`/api/health`。
- `vercel.json` 设置函数最长 60 秒；Hobby 计划通常允许配置到 60 秒。
- 函数实例可能冷启动；首次生成/发送会稍慢。
- 内存限流在每个函数实例内单独计算，不是跨实例共享；公开流量大时建议接 Redis 或 Turnstile。
- 静态页面由 Vercel CDN 提供，安全头由 `vercel.json` 注入。

---

## 3B. 方案二：Render 部署（可能要求绑卡）

> 如果 Render 要求填写银行卡，请改用上面的 Vercel 免费方案。

仓库内已提供 `render.yaml`（Render Blueprint）。

### 3B.1 推送到 Git 仓库

```bash
cd voice-knowledge-cards
git init
git add .
git commit -m "feat: voice knowledge cards"
git branch -M main
git remote add origin <你的仓库地址>
git push -u origin main
```

### 3B.2 在 Render 创建 Blueprint

1. 登录 <https://render.com/>。
2. **New + → Blueprint**。
3. 选择仓库，Render 会读取 `render.yaml`。
4. 在环境变量面板填写 `sync: false` 的变量：
   - `AI_API_KEY`（可选）
   - `MAIL_FROM`（必填才能发邮件）
   - `MAIL_REPLY_TO`（可选）
   - `RESEND_API_KEY` 或全部 `SMTP_*`
5. 点击 **Apply / Create**。

`render.yaml` 已自动设置：

```env
NODE_ENV=production
TRUST_PROXY=true
NODE_VERSION=22
```

- `TRUST_PROXY=true` 很重要：Render 在反向代理后，需要它才能正确识别访客 IP，避免全站共用一个限流桶。
- 健康检查路径为 `/api/health`。
- Free 计划会在无访问时休眠，第一次打开可能需要几十秒冷启动；需要稳定在线请升级付费实例。

### 3B.3 获取公开链接

部署完成后，Render 控制台会显示：

```text
https://voice-knowledge-cards.onrender.com
```

或类似 `https://<service-name>.onrender.com` 的地址。打开后应满足：

- 无需登录；
- 地址是 HTTPS；
- 页面顶部显示“免登录 · 即开即用”；
- 允许麦克风权限后可以开始录制；
- 邮件面板没有“站点尚未配置邮件服务”的提示。

> 如果 `MAIL_FROM` 或邮件凭据没填，公开链接仍然可打开，但发送功能不可用。

### 3B.4 自定义域名（可选）

Render → 服务 → **Settings → Custom Domains**，添加域名并按提示配置 CNAME。HTTPS 证书由 Render 自动签发。

---

## 4. 方案三：Docker / VPS 部署

### 4.1 本地/服务器构建

```bash
docker build -t voice-knowledge-cards .
docker run -d \
  --name voice-cards \
  --restart unless-stopped \
  -p 3000:3000 \
  --env-file .env \
  voice-knowledge-cards
```

容器内应用监听 `0.0.0.0:3000`，健康检查使用 `/api/health`，无持久化卷，因为服务不保存数据。

### 4.2 Nginx + HTTPS 反向代理

麦克风要求 HTTPS。可以用 Caddy/Nginx + Let's Encrypt。

Nginx 示例：

```nginx
server {
  listen 80;
  server_name cards.example.com;
  return 301 https://$host$request_uri;
}

server {
  listen 443 ssl http2;
  server_name cards.example.com;

  ssl_certificate     /etc/letsencrypt/live/cards.example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/cards.example.com/privkey.pem;

  client_max_body_size 200k;

  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 75s;
  }
}
```

对应的 `.env` 中：

```env
HOST=127.0.0.1
PORT=3000
TRUST_PROXY=true
NODE_ENV=production
```

公开链接即 `https://cards.example.com`。

### 4.3 无 Docker 直接运行

```bash
npm install --omit=dev
npm start
```

建议用 systemd / PM2 守护进程，并让 Nginx 终止 TLS。

---

## 5. 方案四：Railway / Fly.io

两者都可以直接运行 Node 服务：

1. 连接 Git 仓库；
2. Build Command：`npm install`；
3. Start Command：`npm start`；
4. 设置环境变量（同 `.env.example`）；
5. 设置 `TRUST_PROXY=true`、`NODE_ENV=production`；
6. 在平台生成公开 HTTPS 域名。

Fly.io 的 `fly.toml` 需把内部端口设为 `3000`，并确保外部 443 终止 TLS。无论哪个平台，**务必开启 HTTPS**，否则浏览器会拒绝 `getUserMedia`。

---

## 6. 部署后验收清单

### 健康检查

```bash
curl -i https://<你的域名>/api/health
# HTTP/2 200，{"ok":true,"service":"voice-knowledge-cards"}
```

### 安全头

```bash
curl -I https://<你的域名>/
```

应看到：

- `Content-Security-Policy`
- `X-Frame-Options: DENY`
- `X-Content-Type-Options: nosniff`
- `X-Permitted-Cross-Domain-Policies: none`
- `Permissions-Policy: microphone=(self), ...`
- `Strict-Transport-Security`（`NODE_ENV=production` 时）

> GitHub Pages 无法自定义响应头，静态页面改用 `<meta http-equiv="Content-Security-Policy">` 提供页面级 CSP（`frame-ancestors` 只支持响应头，因此页面内不声明）。

### 功能验收

- [ ] 打开公开链接，无需登录。
- [ ] 点击“开始录制”才出现麦克风权限请求。
- [ ] 允许后计时器走动、波形变化、实时文字出现。
- [ ] 点击“结束录制”自动生成卡片。
- [ ] 复制 / 下载 Markdown，包含 YAML front matter 和原始转录。
- [ ] 输入错误邮箱，出现“邮箱格式不正确”。
- [ ] 输入正确邮箱并打包发送，收件箱可见知识卡片正文和 ZIP 附件；附件内是编号 `.md` 卡片，不含原始转写。
- [ ] 切到其他标签页时自动结束录制。
- [ ] 手机浏览器打开，布局为单列并可操作。
- [ ] 刷新页面后，存储空间恢复已保存的转写和卡片，最多五条；打包发送成功才清空。

### 邮件验收

- 检查垃圾箱；
- 检查 ZIP 附件内是否包含 `knowledge-card-01.md` 等编号文件，且不含原始转写；
- 用 Obsidian 等打开，确认 front matter 和 `## 摘要要点` / `## 原始转录` 正常。

---

## 7. 故障排查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 页面提示“麦克风需要 HTTPS 环境” | 用 HTTP/IP 访问 | 配置 HTTPS；本机用 `http://localhost:3000` |
| 开始按钮被禁用 | 浏览器不支持 SpeechRecognition 或非安全上下文 | 用最新 Chrome / Edge / Safari；仍可在文本框手动输入 |
| 点击开始后权限被拒绝 | 浏览器/系统拒绝麦克风 | 地址栏权限设置中允许，刷新页面重试 |
| 录制中没有文字 | 无网络、浏览器识别服务不可用、环境太吵 | 检查网络；结束录制后手动输入 |
| 卡片显示“本地抽取整理” | 未配置 AI 或 AI 调用失败 | 检查 `AI_API_KEY`、`AI_BASE_URL`、`AI_MODEL`；查看服务端日志中的错误类别 |
| 发送返回“邮件服务尚未配置” | 没填 `MAIL_FROM` / 邮件凭据 | 配置 Resend 或 SMTP，重启服务 |
| 发送返回“邮件发送失败” | 发件域名未验证、SMTP 认证失败、收件方拒收、额度耗尽 | 查看服务端日志中的 provider status/code；检查 SPF/DKIM、API Key、垃圾箱 |
| 所有访客很快触发限流 | `TRUST_PROXY` 未开，所有人共享代理 IP | 设置 `TRUST_PROXY=true` 并重启 |
| AI 返回慢 / 超时 | 供应商网络或额度 | 检查日志；服务会自动降级本地整理 |
| 按钮显示“准备邮件草稿” | 当前是静态版，或服务端未配置邮件 | 需在自己的邮箱中手动发送；直接投递需要部署邮件后端并配置 Resend/SMTP |

---

## 8. 生产安全建议

- 公开工具必然暴露邮件发送接口，当前内置限流（6 封 / 15 分钟 / IP）只是基础防护。面向大流量公网时建议：
  - 增加 Cloudflare Turnstile 或 hCaptcha；
  - 使用 Redis 做跨实例限流；
  - 为邮件服务设置每日额度与告警；
  - 限制可发送的收件域名（如只允许公司域）；
  - 在网关层限制请求体大小。
- 不要在客户端硬编码任何 API Key 或邮箱。
- `SMTP_TLS_REJECT_UNAUTHORIZED` 保持 `true`；不要在生产环境关闭证书校验。
- 定期轮换 AI / Resend / SMTP 凭据。
- 服务不保存音频、转写、卡片或收件地址，日志中也不记录请求正文。
- 当前限流是单进程内存实现，多实例部署（水平扩容）需要替换为共享存储；否则每个实例分别计数。

---

## 9. 关于“公开链接”

已经上线的永久公开链接：

```text
https://zhangyuanhaoqwd-bit.github.io/voice-knowledge-cards/
```

- GitHub Pages 静态版：无需登录、无需银行卡，任何人可访问；
- 邮件草稿需在用户自己的邮箱中发送，Markdown 附件需自行下载并添加；
- 服务端直达发信（Resend/SMTP）需要 Vercel/自有服务器 + 对应凭据。

如果选择 Docker/VPS，则公开链接是你配置的 HTTPS 域名。
