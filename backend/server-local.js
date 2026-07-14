// backend/server-local.js
// Local-only dev server — in-memory user store, no MongoDB required.
// Run with: node server-local.js
const path = require('path');
const express      = require('express');
const cors         = require('cors');
const cookieParser = require('cookie-parser');
const crypto       = require('crypto');
const http         = require('http');
const { attachSignaling } = require('../server/signaling.js');

const app  = express();
const server = http.createServer(app);
const io = attachSignaling(server);
const PORT = 4000;

// ── CORS ────────────────────────────────────────────────────────
const ORIGINS = [
  'http://localhost:5500', 'http://127.0.0.1:5500',
  'http://localhost:3000', 'http://127.0.0.1:3000',
  'null', ''  // file:// origin
];
app.use((req, res, next) => {
  const origin = req.headers.origin || '';
  const allow  = !origin || ORIGINS.includes(origin) ? (origin || ORIGINS[0]) : null;
  if (allow) {
    res.header('Access-Control-Allow-Origin', allow);
    res.header('Vary', 'Origin');
    res.header('Access-Control-Allow-Credentials', 'true');
    res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
  }
  next();
});

app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

// ── In-memory stores ─────────────────────────────────────────────
const users    = new Map();   // email → { name, email, hash }
const sessions = new Map();   // sid   → email

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const newSid = ()  => crypto.randomBytes(16).toString('hex');

function setSid(res, email) {
  const id = newSid();
  sessions.set(id, email);
  res.cookie('sid', id, { httpOnly: true, sameSite: 'none', secure: false, path: '/' });
  return id;
}

// ── Routes ───────────────────────────────────────────────────────
app.get('/api/health', (_req, res) => res.json({ ok: true }));

app.post('/api/auth/register', (req, res) => {
  try {
    const { name, email, password } = req.body || {};
    if (!name || !email || !password) return res.status(400).json({ error: 'Missing fields' });
    const key = String(email).toLowerCase().trim();
    if (users.has(key)) return res.status(409).json({ error: 'Email already exists' });
    users.set(key, { name: String(name).trim(), email: key, hash: sha256(String(password)) });
    setSid(res, key);
    res.status(201).json({ message: 'Registered', user: { name: String(name).trim(), email: key } });
  } catch { res.status(500).json({ error: 'Server error' }); }
});

app.post('/api/auth/login', (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) return res.status(400).json({ error: 'Missing fields' });
    const key = String(email).toLowerCase().trim();
    const u   = users.get(key);
    if (!u || u.hash !== sha256(String(password))) return res.status(401).json({ error: 'Invalid credentials' });
    setSid(res, key);
    res.json({ message: 'Logged in', user: { name: u.name, email: u.email } });
  } catch { res.status(500).json({ error: 'Server error' }); }
});

app.post('/api/auth/logout', (req, res) => {
  const id = req.cookies?.sid;
  if (id) sessions.delete(id);
  res.clearCookie('sid', { sameSite: 'none', secure: false, path: '/' });
  res.json({ message: 'Logged out' });
});

app.get('/api/me', (req, res) => {
  const id    = req.cookies?.sid;
  const email = id && sessions.get(id);
  const u     = email && users.get(email);
  if (!u) return res.status(401).json({ error: 'Not authenticated' });
  res.json({ user: { name: u.name, email: u.email } });
});

app.post('/api/auth/forgot', (_req, res) => {
  res.json({ message: 'Reset link sent if account exists.' });
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

// ── Static frontend (optional) ───────────────────────────────────
app.use(express.static(path.join(__dirname, '..')));

// ── Start ────────────────────────────────────────────────────────
server.listen(PORT, () => {
  console.log(`\n  ✅ SIGNVOX local dev server running (API + WebRTC Signaling)`);
  console.log(`  🌐 http://localhost:${PORT}`);
  console.log(`  🔒 In-memory auth — no database required\n`);
});
