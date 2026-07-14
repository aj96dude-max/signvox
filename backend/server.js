// backend/server.js
// -----------------
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', 'server', 'config.env') });

const ATLAS_URI = (process.env.ATLAS_URI || '').trim();
const DB_NAME   = (process.env.DB_NAME   || 'SignVox').trim();
const jwt = require('jsonwebtoken');
const JWT_SECRET = process.env.JWT_SECRET || 'dev_signvox_secret_please_change';

if (!ATLAS_URI) {
  console.error('ATLAS_URI missing'); process.exit(1);
}

const express       = require('express');
const cors          = require('cors');
const cookieParser  = require('cookie-parser');
const crypto        = require('crypto');
const { MongoClient } = require('mongodb');
const http          = require('http');
const { attachSignaling } = require('../server/signaling.js');

const app  = express();
const server = http.createServer(app);
const io = attachSignaling(server);
const PORT = 4000;

// ---------- CORS ----------
const ORIGINS = ['http://localhost:5500', 'http://127.0.0.1:5500'];
app.use((req, res, next) => {
  const origin = req.headers.origin || '';
  if (!origin || ORIGINS.includes(origin)) {
    res.header('Access-Control-Allow-Origin', origin || ORIGINS[0]);
    res.header('Vary', 'Origin');
    res.header('Access-Control-Allow-Credentials', 'true');
    res.header('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
  }
  next();
});
app.use(cors({ origin: ORIGINS, credentials: true }));

// ---------- Parsers ----------
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

// ---------- MongoDB ----------
let Users = null;
let mongoReady = false;

(async () => {
  try {
    const client = new MongoClient(ATLAS_URI);
    await client.connect();
    const db = client.db(DB_NAME);
    Users = db.collection('Users');
    mongoReady = true;
    console.log('Mongo connected:', db.namespace);
  } catch (e) {
    console.error('Mongo connect error:', e.message);
    process.exit(1);
  }
})();

// gate until DB is ready
app.use((req, res, next) => {
  if (!mongoReady) return res.status(503).json({ error: 'DB not ready' });
  next();
});

// ---------- Session helpers ----------
const sessions = new Map();
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const sid  = () => crypto.randomBytes(16).toString('hex');

function setSid(res, email) {
  const id = sid();
  sessions.set(id, email);
  res.cookie('sid', id, { httpOnly: true, sameSite: 'lax', secure: false, path: '/' });
}
function makeToken(email){ return jwt.sign({ email }, JWT_SECRET, { expiresIn: '7d' }); }

function authBearer(req, _res, next){
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if(!token){ req.userEmail = null; return next(); }
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.userEmail = payload.email;
  } catch { req.userEmail = null; }
  next();
}

// ---------- Routes ----------
app.get('/api/health', (_req, res) => res.json({ ok: true }));

app.post('/api/auth/register', async (req, res) => {
  try {
    const { name, email, password } = req.body || {};
    if (!name || !email || !password) return res.status(400).json({ error: 'Missing fields' });

    const emailNorm = String(email).toLowerCase().trim();
    const exists = await Users.findOne({ email: emailNorm });
    if (exists) return res.status(409).json({ error: 'Email already exists' });

    await Users.insertOne({
      name: String(name).trim(),
      email: emailNorm,
      hash: hash(String(password)),
      createdAt: new Date(),
    });
    setSid(res, emailNorm);
    res.status(201).json({ message: 'Registered', user: { name: String(name).trim(), email: emailNorm } });
  } catch (e) {
    res.status(500).json({ error: 'Server error' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) return res.status(400).json({ error: 'Missing fields' });

    const emailNorm = String(email).toLowerCase().trim();
    const passHash  = hash(String(password));

    const u = await Users.findOne({ email: emailNorm }, { projection: { _id: 0, name: 1, email: 1, hash: 1 } });
    if (!u || u.hash !== passHash) return res.status(401).json({ error: 'Invalid credentials' });

    setSid(res, emailNorm);
    return res.json({ message: 'Logged in', user: { name: u.name, email: u.email } });
  } catch (e) {
    return res.status(500).json({ error: 'Server error' });
  }
});


app.post('/api/auth/logout', (req, res) => {
  const id = req.cookies?.sid;
  if (id) sessions.delete(id);
  res.clearCookie('sid', { sameSite: 'lax', secure: false, path: '/' });
  res.json({ message: 'Logged out' });
});

app.get('/api/me', async (req, res) => {
  try {
    const id = req.cookies?.sid;
    const email = id && sessions.get(id);
    const u = email && (await Users.findOne(
      { email },
      { projection: { _id: 0, name: 1, email: 1 } }
    ));
    if (!u) return res.status(401).json({ error: 'Not authenticated' });
    res.json({ user: u });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// token login (mobile)
app.post('/api/auth/token-login', async (req, res) => {
  const { email, password } = req.body || {};
  const u = await Users.findOne({ email: String(email).toLowerCase().trim() });
  if (!u || u.hash !== hash(password)) return res.status(401).json({ error: 'Invalid credentials' });
  const token = makeToken(u.email);
  res.json({ token, user: { name: u.name, email: u.email } });
});

// token me (mobile)
app.get('/api/token/me', authBearer, async (req, res) => {
  if(!req.userEmail) return res.status(401).json({ error: 'Not authenticated' });
  const u = await Users.findOne({ email: req.userEmail }, { projection: { _id:0, name:1, email:1 } });
  if(!u) return res.status(401).json({ error: 'Not authenticated' });
  res.json({ user: u });
});

// ---------- Fallback for unknown /api routes (no path-to-regexp error) ----------
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

// ---------- Start ----------
server.listen(PORT, () => console.log(`API + WebRTC Signaling listening on ${PORT}`));
