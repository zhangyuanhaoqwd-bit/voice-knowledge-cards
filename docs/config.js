/*
 * Public, non-secret front-end configuration.
 *
 * Leave empty for pure GitHub Pages mode (mail client fallback).
 * After deploying worker/ on Cloudflare, set:
 *   window.VOICE_CARD_API_BASE = 'https://voice-card-mail.<subdomain>.workers.dev';
 *   window.VOICE_CARD_LOCAL_CARD_ONLY = true;
 */
window.VOICE_CARD_API_BASE = 'https://voice-knowledge-cards.zhangyuanhaoqwd.workers.dev';
window.VOICE_CARD_LOCAL_CARD_ONLY = true;
