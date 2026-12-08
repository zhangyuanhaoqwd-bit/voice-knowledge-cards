'use strict';

// Vercel Serverless Function: POST /api/card
// Express app implements the actual route and shared validation/security.
module.exports = require('../server').createApp();
