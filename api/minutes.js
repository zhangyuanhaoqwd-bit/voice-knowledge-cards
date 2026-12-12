'use strict';

// Vercel Serverless Function: POST /api/minutes
// Express app implements the actual route and shared validation/security.
module.exports = require('../server').createApp();
