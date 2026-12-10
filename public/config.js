/*
 * Public, non-secret front-end configuration.
 *
 * Leave empty for pure GitHub Pages mode (mail client fallback).
 * After deploying worker/ on Cloudflare, set:
 *   window.VOICE_CARD_API_BASE = 'https://voice-card-mail.<subdomain>.workers.dev';
 *   window.VOICE_CARD_LOCAL_CARD_ONLY = false;  // false = 允许调用后端大模型提炼
 */
window.VOICE_CARD_API_BASE = 'https://voice-knowledge-cards.zhangyuanhaoqwd.workers.dev';
window.VOICE_CARD_LOCAL_CARD_ONLY = false; // 后端已接入大模型提炼，失败时前端自动降级为本地抽取
// 该后端已配置邮件直发。开启后即使页面内能力检测超时，也保留「发送到邮箱」入口，
// 真正发送失败时再提示降级为邮件草稿。自建部署若未配置邮件请设为 false。
window.VOICE_CARD_MAIL_AVAILABLE = true;
