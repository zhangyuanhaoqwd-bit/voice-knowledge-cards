# 测试说明

本项目包含三层验证：

1. **Node 自动化测试**：卡片归一化、Markdown/HTML 转义、AI 解析与降级、邮件校验与 Resend 请求、API 路由、安全头、前端契约。
2. **真实 Chrome 渲染/交互验证**：1440px 桌面、390px 移动端、模拟录音全流程、麦克风拒绝分支、卡片生成、邮箱格式错误。
3. **人工验收**：真实麦克风、真实 AI、真实邮件收件箱、移动设备。

---

## 1. 自动化测试

```bash
npm test
```

或直接：

```bash
node --test
```

本仓库当前测试结果：

```text
tests 64
pass 64
fail 0
```

> 在某些受限执行环境（禁止 Node 测试运行器 spawn 子进程）中，可使用：
>
> ```bash
> node --test --test-isolation=none
> ```
>
> 该参数要求 Node 22.8+；生产运行本身只需要 Node 20.11+。

### 覆盖范围

| 测试文件 | 覆盖内容 |
| --- | --- |
| `test/card.test.js` | 转录清洗、本地卡片生成、时区格式、标签去重、Markdown front matter、HTML/Markdown XSS 转义、邮件卡片校验 |
| `test/ai.test.js` | JSON 围栏解析、AI 配置、OpenAI 兼容请求、原始转录不被模型改写、网络异常/要点不足时本地降级、提示词隔离 |
| `test/email.test.js` | 邮箱格式、Resend/SMTP 配置识别、Header 注入、正文/附件生成、Resend 请求体、供应商错误不泄露细节 |
| `test/server.test.js` | `/api/card`、`/api/send-email`、空转写、超长转写、错误 JSON、404、安全头、错误脱敏、缺少邮件配置、注入发送器成功 |
| `test/ui-contract.test.js` | HTML 中所有 JS 引用 ID、必需文案与状态、无 localStorage/sessionStorage/IndexedDB、无内联脚本/样式、无第三方静态资源、响应式 CSS、脚本可解析 |
| `test/vercel.test.js` | Vercel 四个 Serverless 入口可调用、`vercel.json` 函数时长与静态安全头 |
| `test/local-card.test.js` | GitHub Pages 静态版浏览器本地卡片生成、Markdown、文件名与 HTML 转义 |
| `test/app-state.test.js` | 静态能力检测、配置超时、生成期间锁定、过期卡片导出保护、邮件草稿和转写字数限制 |
| `test/worker.test.js` | Cloudflare Worker 配置、CORS、收件邮箱校验、Resend 请求；worker-mailer SMTP TLS 配置、服务端 Markdown 附件、连接关闭和错误脱敏 |

### 安全断言

- 恶意转录 `<script>` 在 Markdown/邮件 HTML 中被转义。
- 邮箱换行注入被拒绝。
- 邮件服务错误不会把供应商响应正文返回给客户端。
- `/api/config` 不包含邮箱、密钥或 AI Key。
- CSP 禁止内联脚本和内联样式。
- 前端没有持久化 web storage。
- 前端没有 `innerHTML` 写入用户内容。
- 发送接口在服务端重新校验卡片并重新生成附件。

---

## 2. Chrome 真实渲染验证

`tools/capture.js` 是一个可选的验收脚本，使用本机 Chrome 的 DevTools Protocol：

```bash
# 先启动应用
npm start

# 另一个终端（需要安装 Chrome；Windows 默认路径见脚本顶部）
node tools/capture.js
```

它会：

- 以 1440×1000 渲染并截取桌面全页 `screenshots/desktop-full.png`；
- 以 768×1000、390×844、320×700 渲染并检查平板/移动端布局与横向溢出；
- 自动在文本框输入测试文字，点击“生成知识卡片”，断言卡片、摘要、Markdown 已生成；
- 提交非法邮箱，断言出现格式错误；
- 注入模拟 `SpeechRecognition` 和 `getUserMedia`，点击开始 → 停止，验证完整“录制 → 转写 → 自动生成”状态机；
- 注入拒绝麦克风的 `getUserMedia`，验证“权限被拒绝”的友好提示；
- 检查水平溢出与 console error。

历史本地实测结果（2026-12-08，邮件交互已在 12-09 更新）：

```text
desktop: innerWidth 1440, scrollWidth 1440, hero 1180
tablet:  innerWidth 768,  scrollWidth 768,  hero 728
mobile:  innerWidth 390,  scrollWidth 390,  hero 366
mobile S: innerWidth 320, scrollWidth 320,  hero 296
interaction: card visible, 3 summary points, markdown 483 chars,
             invalid email error shown, no horizontal overflow
simulated recording: 录制中 → 转录文字出现 → 卡片就绪，时长 00:02
permission denied: 失败，提示允许麦克风
simulated email success: 拦截 /api/config 与 /api/send-email，
                         状态“成功”、结果文案可见、卡片徽标 SENT
```

截图保存在 `screenshots/`（已被 `.gitignore` 忽略，不属于部署产物）。

> 真实麦克风路径无法在无头 Chrome 中完整验证：Web Speech API 通常依赖浏览器厂商服务。请按下面的手工验收在真实设备上测试。

### 2.1 GitHub Pages 静态版历史实测（2026-12-08）

公开地址：

```text
https://zhangyuanhaoqwd-bit.github.io/voice-knowledge-cards/
```

用 `tools/static-check.js` 对线上地址实测：

```text
initial: 邮件客户端提示可见，发送按钮显示“用邮件客户端发送”
card:    卡片就绪，本地抽取整理，Markdown 435 chars
mail:    状态“邮件已准备”，下载 .md 成功，徽标 MAIL
console: 0 errors
```

脚本命令：

```bash
STATIC_URL=https://zhangyuanhaoqwd-bit.github.io/voice-knowledge-cards/ node tools/static-check.js
```

12-09 本地构建验证：本地生成卡片、邮件草稿入口、编辑后禁用旧卡片导出并清除草稿均通过；1440 / 768 / 390 / 320px 无横向溢出。浏览器验证了下载 Blob 的 front matter、文件名和完整原文；集成浏览器没有返回下载事件，未确认磁盘文件落地。GitHub Pages 自动识别无 API 模式由单元测试覆盖，本次优化尚未发布至线上。

静态版不能调用 AI 或直接发信；“准备邮件草稿”后选择邮件应用、网页邮箱或复制正文，Markdown 需自行下载并添加附件。直接发信需部署邮件后端并配置 Resend/SMTP。

---

## 3. 手工验收清单

### A. 录音安全边界

- [ ] 打开页面，确认没有自动弹出麦克风权限请求。
- [ ] 点击“开始录制”后，浏览器才请求麦克风。
- [ ] 拒绝权限 → 页面显示“麦克风权限被拒绝……”且“开始录制”可再次点击。
- [ ] 允许权限 → 计时器从 `00:00` 开始，波形随声音变化，状态为“录制中”。
- [ ] 录制中切到其他标签页 → 自动结束，状态进入“转写中”。
- [ ] 录制中关闭标签页 → 麦克风指示灯熄灭（系统无残留录音）。
- [ ] 每 15 分钟生成一条带序号的转写文档；达到 1 小时上限自动结束。
- [ ] DevTools → Application → Storage：localStorage 最多保存五条转写与卡片；刷新后可恢复，不保存音频。
- [ ] 存满后新建或保存第六条出现选择弹窗：发送后清空、直接清空、取消保留；录制中存满应停止录制并保留待保存段。
- [ ] 打包邮件 ZIP 只含知识卡片；成功后清空转写与卡片，失败及超时保留。
- [ ] DevTools → Network：没有任何音频 Blob 上传请求（仅 `/api/card` JSON）。

### B. 转写与卡片

- [ ] 正常说一段话 → 结束录制后自动生成卡片。
- [ ] 转录为空（不说话/静音）→ 显示“没有识别到有效文字”，可手动输入。
- [ ] 录音时间、时区、时长显示正确。
- [ ] 编辑转录后卡片标记为 `EDITED`，发送按钮禁用；点击“重新整理”后恢复。
- [ ] 复制 Markdown；下载 `.md`。
- [ ] Markdown 包含 YAML front matter、`## 摘要要点`、`## 原始转录`。
- [ ] 在 Obsidian / Logseq 打开附件，中文与换行正常。
- [ ] 转录包含 `<script>alert(1)</script>` 时，页面、Markdown、邮件正文都不执行脚本。
- [ ] 未配置 AI 时显示“本地抽取整理”；配置 AI 后显示“AI 整理”。

### C. 邮箱

- [ ] 输入 `abc`、`abc@`、`a@b`、`a b@c.com` → 均提示格式错误。
- [ ] 输入合法地址并发送 → 状态“发送邮件” → “成功”。
- [ ] 收件箱正文为卡片样式，含摘要和原始转录。
- [ ] 附件为 `knowledge-card-YYYY-MM-DD-HHmm.md`。
- [ ] 未配置邮件环境变量时，按钮显示“准备邮件草稿”，不会提示已投递；直接请求邮件 API 返回 503。
- [ ] 配置错误 SMTP/Resend 凭据时，页面只显示通用“邮件发送失败”，服务端日志不包含卡片正文。
- [ ] 连续发送超过 6 次 → 429 限流提示。

### D. 响应式 / 可访问性

- [ ] 1440px、1024px、768px、390px、320px 宽度下无横向滚动。
- [ ] 手机端按钮可点击，输入框不被键盘遮挡。
- [ ] Tab 键可遍历按钮、转录框、邮箱输入框；焦点可见。
- [ ] 屏幕阅读器能播报状态变化（`aria-live`）。
- [ ] 系统开启“减少动态效果”后，波形/圆环动画显著减少。
- [ ] 页面缩放 200% 仍可操作。

### E. 兼容性

在以下环境实测：

| 环境 | 录音 | 转写 | 卡片 | 邮件 |
| --- | --- | --- | --- | --- |
| Chrome 最新版（桌面） | 待真实麦克风验收 | 待验收 | 已验证 | 待真实邮件验收 |
| Edge 最新版（桌面） | 待验收 | 待验收 | 前端契约通过 | 待验收 |
| Safari macOS / iOS | 待验收 | 待验收 | 前端契约通过 | 待验收 |
| Firefox | 不支持识别提示 | 手动输入可用 | 已验证 | 待验收 |

> 表中“待验收”表示当前开发环境没有真实麦克风/收件箱；代码路径已由模拟和接口测试覆盖。上线前请按实际设备逐项打勾。

---

## 4. 邮件送达检查

1. 用 Resend 时确认发件域名 SPF/DKIM 已通过。
2. 用 Gmail SMTP 时确认使用的是应用专用密码，且 `MAIL_FROM` 与登录账号一致。
3. 检查垃圾箱、促销标签。
4. 打开 `.eml` 或邮件源，确认附件是 `text/markdown`，UTF-8 中文正常。
5. 测试多个收件方（Gmail、Outlook、QQ 邮箱、企业邮箱）。
6. 在服务端日志查看 provider status code，但不要把完整错误响应暴露到前端。

---

## 5. 已知限制

- 无头 Chrome 无法完整模拟浏览器厂商的 Web Speech 云识别；真实转写需要真实浏览器与网络。
- 本地降级摘要为抽取式，不会像大模型一样改写；优点是绝不编造。
- 语音识别对噪音、口音、语速、多人重叠敏感。
- 多实例部署时当前内存限流不共享。
- 公开邮件接口存在被滥用的可能，生产环境建议加 Turnstile、共享限流和邮件额度告警。
- 项目没有服务器数据库；历史记录只保存在当前浏览器，最多五条，不跨设备同步。
