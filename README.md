# 音传文

**当前公开链接（无需登录，手机/电脑通用）：**

### <https://zhangyuanhaoqwd-bit.github.io/voice-knowledge-cards/>

> 当前使用 **GitHub Pages 页面 + Cloudflare Worker 邮件服务**：卡片与 Markdown 在浏览器生成，点击发送后由邮箱服务直接投递中文正文和 Markdown 附件。SMTP 已完成真实试发，用户确认收件正常。连接失败时保留邮件草稿入口。最新核查见 [STATUS.md](STATUS.md)。

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/zhangyuanhaoqwd-bit/voice-knowledge-cards) [![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/zhangyuanhaoqwd-bit/voice-knowledge-cards)

一个**公开访问、无需登录**的单页 Web 应用：点击录制 → 浏览器实时转写 → 整理为结构化知识卡片 → 发送到邮箱，并附带可直接归档到笔记知识库的 Markdown 文件。

> 公开仓库：<https://github.com/zhangyuanhaoqwd-bit/voice-knowledge-cards>
>
> 没有信用卡可用 **Vercel 免费 Hobby 方案**（`api/` 已适配 Serverless）；Render 可能要求绑定支付方式。
>
> 服务端版本部署时填写 `MAIL_FROM` 和 `RESEND_API_KEY` 即可启用 Resend 直达发信。

前端是原生 HTML + CSS + JavaScript，后端是一个轻量的 Node.js / Express 转发服务。没有服务器数据库，不保存音频；当前设备浏览器最多持久保存 5 条转写与卡片。

## 功能

- **开始 / 结束录制**：只在用户点击后申请麦克风；最长 4 小时，每 15 分钟自动拆分转写文档并添加序号；页面切到后台、关闭标签页或达到 4 小时会结束。
- **文档、卡片、纪要分开存储**：转写文档 **20** 份、知识卡片 **10** 张、会议纪要 **5** 份，刷新可恢复；存满后新建前询问发送后清空或直接清空，也可取消保留。
- **知识卡片打包**：每封最多 5 张卡片（ZIP 附件），超过 5 张时按 5 张/封分批发送，全部成功后才清空；仅含标题、摘要、标签与时间，不含原始转写。
- **勾选发送**：「卡片」和「文档」菜单的存储区上方有发送操作条：勾选一条即单发、多条即批量，点「发送邮件」直接跳到邮件页并定位邮箱输入框；按卡片格式分组打包，每封最多 10 条，转写文档每份一个 Markdown 文件、多份打 ZIP。
- **浏览器实时转写**：优先使用 Web Speech API（`SpeechRecognition` / `webkitSpeechRecognition`）。
- **结构化知识卡片**：标题、摘要要点、原始转录、录制时间、时区、时长、标签。
- **AI 整理**：后端支持任意 OpenAI Chat Completions 兼容服务（默认示例为 DeepSeek）；未配置或调用失败时自动降级为本地抽取式整理。
- **标准 Markdown**：带 YAML front matter，可直接保存为 `.md` 到 Obsidian、Logseq、Notion 导入目录等知识库。
- **多种知识卡片格式**：录音页生成卡片时选择 **Markdown / Anki 卡片（TSV，可直接导入）/ Zettelkasten 原子笔记（含唯一 ID、标签与关联建议）**，格式随卡片固化，之后只复制、下载或发送不会再变。
- **邮件发送**：服务端模式支持 Resend HTTP API 或 SMTP；按勾选内容发送，多张卡片打包为 ZIP（每张一个文件），转写文档同样打包发送。静态模式只准备卡片摘要草稿。
- **卡片质量（大模型提炼）**：配置 `AI_API_KEY` 后由模型按 `skills/knowledge-card/SKILL.md`（`knowledge-card@1`）产出卡片，再经 `lib/card-validator.js` 校验：每条要点必须附带原文逐字证据（evidence 不出现就丢弃）、禁止「本文介绍了」这类元话语、要点 12–50 字、3–6 条、标签 3–5 个；不合格自动重试一次，仍失败降级本地抽取。长文本先分段抽取候选要点再合并归纳，不会只处理开头。
- **长会议处理**：会议模式每片音频 20 分钟、每 20 分钟自动存一条文档；相邻段重叠 12 秒，用重叠区文本把说话人编号映射到全场统一编号（同一文档内天然一致）。
- **录音页两个出口**：转写完成后可以点「生成纪要」（自动跳到 文档 › 纪要）或「生成卡片」；卡片格式（Markdown / Anki / Zettelkasten）只在生成卡片时使用。
- **会议纪要（不丢信息的提炼）**：独立的「纪要」菜单把一份或多份转写按时间顺序合并，产出 **一句话结论 + 分议题要点 + 决议 + 待办（负责人/期限）+ 完整转写附录**。提炼按 `skills/meeting-minutes/SKILL.md`（`meeting-minutes@1`）产出，长会议先把本地抽取的候选点压缩再交给模型（5 万字约 3 秒），模型不可用时退回本地规则；**完整转写由程序原样追加，永远不删减**，可下载 `.md` 或复制。
- **两种录音模式**：录音页用分段控件切换，会议模式带「推荐」标记。快速模式用浏览器识别、不上传音频；会议模式把录音片段上传到阿里云百炼（paraformer-v2）识别，口音/方言更准，并用 `diarization_enabled` 自动区分说话人，识别完成即删除音频。
- **多人对话**：录音页可在「发言人」之间一键切换（最多 6 位，可改名为真实姓名，按住可拖动或用 `Alt` + 方向键排序），转写自动按「姓名：」分段；会议模式还会按音频自动区分说话人。卡片会保留归属（谁提出、谁负责、谁有异议）。快速模式靠人工点选，不依赖音频。
- **卡片质量（本地兜底）**：无模型或调用失败时，本地抽取会去掉口水词、重复从句与过短残句，要点限制在 80 字内，标签按主题合并。
- **双运行模式**：`server.js` 完整后端；`docs/` 为无需服务器的 GitHub Pages 静态版，自动降级为浏览器本地卡片。
- **异常分支**：麦克风拒绝、无转写内容、邮箱格式错误、邮件服务未配置、发送失败都有中文提示。
- **App 式菜单**：顶层只有首页、录音、文档、邮件四个菜单；纪要、卡片、原文放在「文档」父菜单下用子标签切换，旧链接 `#card` / `#minutes` / `#storage` 会自动落到对应子标签；手机端为底部标签栏，桌面端为顶部胶囊导航，各界面独立展示、互不干扰。首页提供产品说明、状态总览与「开始录音 / 查看卡片」直达入口。
- **响应式与可访问性**：桌面双栏 / 移动端单栏，键盘焦点、`aria-live` 状态播报、减少动态效果偏好；菜单支持方向键切换。

## 处理流程

```text
浏览器                                         Node.js 后端
┌───────────────────────────────┐
│ 点击开始                       │
│  ├─ getUserMedia 获取麦克风    │
│  ├─ Web Speech API 实时转写    │
│  └─ 音量可视化（不保存音频）   │
│                               │
│ 点击结束 / 自动结束            │
│  └─ POST /api/card ───────────┼──> 校验转写
│                               │      ├─ 有 AI Key：调用 AI 整理
│                               │      └─ 无/失败：本地抽取式整理
│  <── card + markdown ─────────┤
│                               │
│ 输入邮箱 → 点击发送            │
│  └─ POST /api/send-email ─────┼──> 校验邮箱与卡片
│                               │      └─ Resend / SMTP
│  <── 成功 / 友好错误 ─────────┤
└───────────────────────────────┘
```

- 没有数据库、文件上传或后台任务。
- 音频不会发送到本应用后端。
- 转写文本只在用户结束录制后（自动）生成卡片时发送到本应用后端；若配置了 AI，后端再转发给所配置的模型服务。
- 邮件内容只在用户点击发送时提交给本应用后端，并由配置的邮件服务投递。
- 浏览器使用 `localStorage` 分别保存最多 20 份转写文档、10 张知识卡片与 5 份会议纪要（不存音频），仅当前设备及当前站点可见；清除浏览器数据会删除。存储失败或多标签页内容冲突时停止覆盖并提示。
- **GitHub Pages 静态模式**不发送转写、不调用后端，卡片在浏览器用 `public/local-card.js` 本地生成。
- 页面设置 `noindex, nofollow` 并禁用 robots 抓取，避免公开链接被搜索引擎收录；链接仍可被任何拿到网址的人访问。

## 项目结构

```text
voice-knowledge-cards/
├─ public/
│  ├─ index.html          # 单页界面
│  ├─ styles.css          # 响应式视觉系统
│  ├─ app.js              # 录音、转写、卡片、邮件交互
│  ├─ favicon.svg
│  └─ 404.html
├─ lib/
│  ├─ card.js             # 卡片归一化、Markdown、邮件 HTML
│  ├─ ai.js               # OpenAI 兼容 AI 调用与本地降级
│  └─ email.js            # Resend / SMTP、邮箱校验
├─ api/                   # Vercel Serverless 入口（card/minutes/config/send-email/health）
├─ worker/                # Cloudflare Worker + worker-mailer SMTP / Resend 邮件 API
├─ docs/                  # GitHub Pages 静态构建产物（已上线）
├─ public/local-card.js   # 无后端时的浏览器本地卡片/摘要生成器
├─ public/local-minutes.js # 会议纪要本地提炼与完整附录 Markdown 生成
├─ lib/minutes.js         # 纪要生成（模型 + 本地兜底，长会议先压缩候选点）
├─ lib/minutes-validator.js # 纪要结构校验
├─ skills/meeting-minutes/ # meeting-minutes@1 规范与提示词
├─ test/                  # Node 内置测试
├─ tools/capture.js       # 可选的 Chrome DevTools 视觉/交互验证脚本
├─ tools/static-check.js  # GitHub Pages 静态模式浏览器验证
├─ server.js              # Express 服务与安全中间件
├─ vercel.json            # Vercel 函数时长与静态安全头
├─ .env.example
├─ Dockerfile
├─ render.yaml            # Render Blueprint
├─ DEPLOYMENT.md
├─ TESTING.md
└─ package.json
```

## 本地运行

要求：Node.js **20.11+**（推荐 22 LTS），npm 10+。

```bash
cd voice-knowledge-cards
npm install
cp .env.example .env      # Windows: copy .env.example .env
# 编辑 .env，至少填写 MAIL_FROM 和一种邮件凭据
npm start
```

打开 <http://localhost:3000>。

> 麦克风在 `localhost` 可直接使用；通过 IP 或线上域名访问必须使用 HTTPS（浏览器安全限制）。
>
> 不配置 AI 时使用本地抽取式整理。不配置服务端邮件时，可以准备邮件草稿，自行下载 Markdown 并在邮箱中附加、发送。

## 环境变量

所有密钥和邮箱只放后端环境变量，浏览器代码中没有任何发件地址或密钥。

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `PORT` | 否 | 服务端口，默认 `3000` |
| `HOST` | 否 | 监听地址，默认 `0.0.0.0` |
| `TRUST_PROXY` | 线上建议 | 反向代理后设为 `true`，否则所有访客共享代理 IP 的限流桶 |
| `ALLOWED_ORIGIN` | 否 | 固定允许的浏览器来源，例如 `https://your-app.vercel.app`；留空时按请求 Host 校验。跨源 POST 一律 403 |
| `NODE_ENV` | 线上建议 | 设为 `production` 启用 HSTS |
| `AI_API_KEY` | 否 | OpenAI 兼容 API Key；不填则使用本地整理 |
| `AI_BASE_URL` | 否 | 默认 `https://api.deepseek.com` |
| `AI_MODEL` | 否 | 默认 `deepseek-chat` |
| `AI_MAX_INPUT_CHARS` | 否 | 送给 AI 的最大转写字数，默认 `24000` |
| `MAIL_FROM` | 邮件必填 | 发件人，必须是已验证地址，如 `VoiceCard <no-reply@your-domain.com>` |
| `MAIL_REPLY_TO` | 否 | 回复地址 |
| `MAIL_PROVIDER` | 否 | `resend` 或 `smtp`；留空则按凭据自动选择 |
| `RESEND_API_KEY` | Resend 必填 | Resend API Key |
| `SMTP_HOST` | SMTP 必填 | SMTP 服务器 |
| `SMTP_PORT` | 否 | 默认 `587`；465 端口通常配 `SMTP_SECURE=true` |
| `SMTP_SECURE` | 否 | `true` / `false`；留空时 465 端口自动视为 true |
| `SMTP_USER` / `SMTP_PASS` | 视服务商 | SMTP 用户名和密码 / 应用专用密码 |
| `SMTP_TLS_REJECT_UNAUTHORIZED` | 否 | 默认 `true`；生产环境不要设为 `false` |

### AI 示例（DeepSeek）

```env
AI_API_KEY=sk-...
AI_BASE_URL=https://api.deepseek.com
AI_MODEL=deepseek-chat
```

也兼容 OpenAI 或其他兼容服务：

```env
AI_API_KEY=...
AI_BASE_URL=https://api.openai.com/v1
AI_MODEL=gpt-4o-mini
```

### 邮件示例（Resend）

```env
MAIL_FROM="VoiceCard <no-reply@your-verified-domain.com>"
RESEND_API_KEY=re_...
```

使用 Resend 前需要在控制台验证发件域名，否则邮件会被拒绝。也可以使用 SMTP：

```env
MAIL_FROM="VoiceCard <your-account@gmail.com>"
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=your-account@gmail.com
SMTP_PASS=your-app-password
```

Gmail 需要开启两步验证并生成“应用专用密码”，不要填写账号登录密码。生产环境建议使用自有域名邮箱或 Resend。

## 新功能的发布边界

一小时录制、五条存储及知识卡片 ZIP 打包已实现并通过 83 项测试。用户已确认发布，新版邮件 Worker 使用版本 `ffd41e15-5a74-4b15-819c-e7e90a291eeb`，本次提交同步 GitHub Pages 静态产物。后续更新需先部署 `worker/` 邮件接口，再发布前端；前端通过 `cardPackageVersion: 1` 检查接口能力。不要在仓库根目录执行 Worker 自动部署，以免静态站覆盖邮件服务。

本地验收：`node tools/preview-server.js`，打开 <http://localhost:4174/review> 或手机预览 <http://localhost:4174/review?device=mobile>。本地默认不真实发邮件；打包的成功、失败和清理逻辑通过模拟接口验证。

## API

### `GET /api/config`

返回前端需要的非敏感能力开关：

```json
{
  "ok": true,
  "mailConfigured": true,
  "mailProvider": "resend",
  "aiConfigured": true,
  "aiModel": "deepseek-chat",
  "maxRecordingSeconds": 14400,
  "segmentSeconds": 900,
  "maxStoredRecords": 20,
  "cardPackageVersion": 1
}
```

### `POST /api/card`

```json
{
  "transcript": "转写文本",
  "recordedAt": "2026-12-08T12:00:00.000Z",
  "timeZone": "Asia/Shanghai",
  "durationSeconds": 42,
  "mode": "recording"
}
```

返回 `card` 与标准 Markdown 字符串，并标注 `engine: "ai" | "local"`。

### `POST /api/minutes`

把一段（可合并多份文档的）会议转写整理成纪要结构，完整转写由前端拼进 Markdown 附录：

```json
{
  "transcript": "说话人1：……\n说话人2：……",
  "recordedAt": "2026-12-12T09:00:00.000Z",
  "timeZone": "Asia/Shanghai",
  "durationSeconds": 3600,
  "speakers": ["说话人1", "说话人2"]
}
```

返回 `minutes: { title, overview, topics[], decisions[], todos[] }` 与 `engine`。单次请求最多约 20 万字；转写超过模型单次上下文时，先把本地抽取的候选点压缩再交给模型归纳（5 万字实测约 3 秒）。未配置模型或调用失败时返回本地规则结果，不报错。

### `POST /api/send-email`

```json
{
  "to": "person@example.com",
  "cards": [{ "title": "知识卡片-01", "summaryPoints": ["知识要点"], "tags": [], "recordedAtLabel": "录制时间", "durationSeconds": 900 }]
}
```

新版支持 1–5 张知识卡片，服务端校验后生成正文及包含编号 Markdown 文件的 ZIP 附件，忽略原始转写字段，不信任客户端提供的附件内容。保留旧版 `{to, card}` 协议用于兼容旧页面；新版页面只调用摘要卡片协议。

### `GET /api/health`

用于平台健康检查，返回 `{ "ok": true }`。

## 安全与隐私设计

- **录音只在点击后开始**；`visibilitychange` / `pagehide` 会停止麦克风和识别。
- `getUserMedia` 仅用于电平可视化和录音状态；不使用 `MediaRecorder`，不生成或上传音频文件。
- 浏览器使用 localStorage 分别保存最多十条转写文档与十张知识卡片；刷新后保留。勾选发送不会自动删除记录，需主动清空。不同设备、浏览器与网站地址不共享存储。
- 后端无数据库、无文件写入；邮件附件在请求内生成。
- 所有卡片内容在插入页面前使用 `textContent`；邮件和 Markdown 均转义用户文本。
- 请求体限制 120 KB、转录限制 30,000 字、AI 超时 45 秒、邮件超时 30 秒。
- CSP、`X-Frame-Options: DENY`、`nosniff`、`Referrer-Policy`、`Permissions-Policy`、`X-Permitted-Cross-Domain-Policies` 等安全头由服务端设置；GitHub Pages 无法下发响应头，改用页面内 `meta` CSP，默认只允许自身资源与邮件 API 域名。
- 浏览器发起的 POST 会校验 `Origin`：同源放行，跨源直接 403；`ALLOWED_ORIGIN` 可把白名单固定为一个显式地址。curl 等服务端调用不带 `Origin`，仍受限流保护。
- Worker 只接受 `application/json`，统一返回安全响应头，并在隔离区内存中额外限流，避免边缘缓存失效时失去保护。
- 生成卡片每 IP 10 分钟最多 40 次；发送邮件每 IP 15 分钟最多 6 次。限流在进程内存中，多实例部署需换成 Redis 等共享存储；限流桶数量有上限，避免伪造转发 IP 撑爆内存。
- 不接受跨域 CORS；邮件和 AI 凭据只存在服务端环境变量。

> **真实边界说明**：Chrome / Edge 等的浏览器内置语音识别可能由浏览器厂商在云端处理音频，具体以其隐私政策为准。本应用自身不会接收或保存音频。完全离线识别取决于浏览器/系统是否提供本地识别能力。

## 浏览器兼容性

| 浏览器 | 录音 + 转写 | 说明 |
| --- | --- | --- |
| Chrome / Edge（桌面与 Android） | 支持 | 推荐；Web Speech API 识别通常需要联网 |
| Safari（macOS / iOS） | 通常支持 | 使用 `webkitSpeechRecognition`；系统版本和地区会影响可用性 |
| Firefox | 通常不支持 | 页面会提示并保留“手动输入文字生成卡片”入口 |
| 其他 WebView | 不确定 | 取决于宿主是否暴露 SpeechRecognition |

麦克风还要求页面处于安全上下文：HTTPS 或 `localhost`。页面会提前检测并给出提示。

## 识别与整理限制

- 识别效果受环境噪音、多人同时说话、语速、口音、麦克风距离和专业术语影响，可能出现错字、漏句。
- 自动生成的摘要可能遗漏细节；原始转录始终完整保留并可编辑。
- 转录为空时不会生成卡片，会提示用户手动输入。
- 本地降级整理是抽取式的，不会编造内容，但标题和要点质量弱于大模型。
- 邮件送达受发件域名信誉、SPF/DKIM、收件方垃圾箱策略影响。

## 测试与部署

- 自动化测试：`npm test`（2026-12-09：64 项测试通过；邮件供应商为模拟验证，未做真实收件验收）。
- 详细测试清单、浏览器兼容性验证与已知限制见 [TESTING.md](TESTING.md)。
- GitHub Pages / Vercel / Render / Docker / VPS 部署与故障排查见 [DEPLOYMENT.md](DEPLOYMENT.md)。

## 公开链接与两种发送模式

### 已上线：GitHub Pages 永久公开版

```text
https://zhangyuanhaoqwd-bit.github.io/voice-knowledge-cards/
```

- 无需登录、无需银行卡、手机/电脑通用；
- 录音、转写、卡片、Markdown 均在浏览器内完成，不依赖服务器；
- 当前公开站已连接 Cloudflare SMTP 邮件服务，可直接打包发送知识卡片 ZIP，成功后清空五条记录；邮件不含原始转写。
- 未配置邮件接口的副本可选择邮件应用、Gmail、Outlook 或复制摘要草稿，由用户自行发送；打包直发需新版 Worker。
- 静态页面不调用 AI，卡片标注“本地抽取整理”；邮件由配置的服务器接口投递。

### 可选：Cloudflare Worker 直达发信（推荐，无需信用卡）

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/zhangyuanhaoqwd-bit/voice-knowledge-cards/tree/main/worker)

`worker/` 支持 worker-mailer SMTP 和 Resend 两种发信方式。SMTP 模式可使用已有邮箱的应用授权码，无需 Resend；安装、构建、Secret 配置和部署步骤见 [Worker 说明](worker/README.md)。当前线上服务已配置 163 SMTP 并完成既有邮件的真实收件验收；新版 ZIP 打包接口已部署，收件验证进度见 [项目状态](STATUS.md)。

以下为 Resend 模式：

1. 点击上面的 Deploy to Cloudflare，或打开 [配置辅助页](https://zhangyuanhaoqwd-bit.github.io/voice-knowledge-cards/setup.html) 按步骤操作；
2. 填写 `RESEND_API_KEY`、`MAIL_FROM`、`ALLOWED_ORIGIN`；
3. 部署后把 Worker 地址写入 `public/config.js`：

```js
window.VOICE_CARD_API_BASE = 'https://voice-card-mail.<你的子域>.workers.dev';
window.VOICE_CARD_LOCAL_CARD_ONLY = true;
```

4. 运行 `npm run build:pages` 并发布 `docs/`。

之后公开页面仍由 GitHub Pages 提供，但点击发送会调用 Worker，由 Resend 直接投递，不再依赖本机邮件客户端。

### 可选：Vercel 完整服务端

完整 Node 服务端也保留在 `server.js` / `api/` 中。有 Vercel 账号时可导入仓库，配置 `MAIL_PROVIDER=resend`、`MAIL_FROM`、`RESEND_API_KEY`、`TRUST_PROXY=true`、`NODE_ENV=production`。Render 方式同样可用，但可能要求绑定银行卡。

## 许可

本项目代码可用于学习、内部工具和二次开发。使用的第三方服务（DeepSeek、Resend、SMTP 服务商）受其各自条款约束。
