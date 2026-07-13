// backend/src/routes/auth.js
const express = require('express');
const router = express.Router();

router.get('/health', (_req, res) => res.json({ ok: true }));

module.exports = router;   // ← must export the router itself
