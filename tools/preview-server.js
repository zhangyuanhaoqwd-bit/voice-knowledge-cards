'use strict';

// Local review only; this server is not included in the production build.
const express = require('express');
const path = require('node:path');
const os = require('node:os');

const app = express();
const port = Number(process.env.PORT) || 4174;
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  next();
});
app.get('/review', (req, res) => res.sendFile(path.join(__dirname, 'preview.html')));
// No cloud credentials or mail requests are used in this local review server.
app.get('/config.js', (req, res) => res.type('js').send(
  "window.VOICE_CARD_API_BASE = '';\nwindow.VOICE_CARD_LOCAL_CARD_ONLY = true;\n"
));
app.get('/api/config', (req, res) => res.json({
  ok: true,
  mailConfigured: false,
  aiConfigured: false,
  localCardOnly: true,
}));
app.use('/api', (req, res) => res.status(404).json({
  ok: false,
  error: '本地界面验收不连接云端服务，请在已发布网站测试邮件直发。',
}));
app.use(express.static(path.join(__dirname, '..', 'public')));
app.listen(port, '0.0.0.0', () => {
  console.log(`电脑验收：http://localhost:${port}/review`);
  console.log(`手机预览：http://localhost:${port}/review?device=mobile`);
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) {
        console.log(`同一局域网真机访问：http://${entry.address}:${port}/`);
      }
    }
  }
});
