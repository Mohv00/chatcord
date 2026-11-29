'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(process.env.DATA_DIR || __dirname, 'data.json');
const MAX_HISTORY = 500;

// ---- state -----------------------------------------------------------
let db = {
  users: {},                          // lowercase pseudo -> { pseudo, token }
  channels: ['general', 'random'],
  messages: {},                       // key -> [{id, from, to?, text, ts}]
};
try {
  db = Object.assign(db, JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')));
} catch (_) { /* first run */ }

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFile(DATA_FILE + '.tmp', JSON.stringify(db), (err) => {
      if (!err) fs.rename(DATA_FILE + '.tmp', DATA_FILE, () => {});
    });
  }, 500);
}

const clients = new Set(); // { res, pseudo }
const lastSend = new Map(); // pseudo -> timestamps

// ---- helpers ---------------------------------------------------------
const json = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 10_000) { reject(new Error('too big')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); }
      catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function userByToken(token) {
  if (typeof token !== 'string' || token.length < 16) return null;
  for (const u of Object.values(db.users)) if (u.token === token) return u;
  return null;
}

const onlineList = () => [...new Set([...clients].map((c) => c.pseudo))];

function broadcast(event, data, only) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) {
    if (only && !only.includes(c.pseudo)) continue;
    c.res.write(payload);
  }
}

function dmKey(a, b) {
  return 'd:' + [a.toLowerCase(), b.toLowerCase()].sort().join('|');
}

const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newRecoveryCode() {
  let c = '';
  for (let i = 0; i < 12; i++) c += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return c.match(/.{4}/g).join('-');
}
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const failed = new Map(); // pseudo -> { n, until }
function blocked(key) {
  const f = failed.get(key);
  return !!f && f.n >= 5 && Date.now() < f.until;
}
function fail(key) {
  const f = failed.get(key);
  if (!f || Date.now() > f.until) failed.set(key, { n: 1, until: Date.now() + 10 * 60 * 1000 });
  else f.n++;
}

const PSEUDO_RE = /^[\p{L}\p{N}_.\- ]{2,20}$/u;
const CHAN_RE = /^[a-z0-9_-]{2,24}$/;

function allowed(pseudo) { // 5 messages / 5 s
  const now = Date.now();
  const arr = (lastSend.get(pseudo) || []).filter((t) => now - t < 5000);
  if (arr.length >= 5) { lastSend.set(pseudo, arr); return false; }
  arr.push(now); lastSend.set(pseudo, arr);
  return true;
}

// ---- routes ----------------------------------------------------------
async function api(req, res, url) {
  const p = url.pathname;

  if (req.method === 'POST' && p === '/api/login') {
    const b = await readBody(req);
    if (b.token) {
      const u = userByToken(b.token);
      return u ? json(res, 200, { pseudo: u.pseudo, token: u.token })
               : json(res, 401, { error: 'session inconnue' });
    }
    const pseudo = String(b.pseudo || '').trim().replace(/\s+/g, ' ');
    if (b.code) { // récupération d'un pseudo existant
      const key = pseudo.toLowerCase();
      if (blocked(key)) return json(res, 429, { error: 'Trop d\'essais, réessaie dans 10 minutes' });
      const u = db.users[key];
      const code = normCode(b.code);
      if (!u || !u.recovery || code.length !== 12 || hash(code) !== u.recovery) {
        fail(key);
        return json(res, 401, { error: 'Pseudo ou code incorrect' });
      }
      failed.delete(key);
      return json(res, 200, { pseudo: u.pseudo, token: u.token });
    }
    if (!PSEUDO_RE.test(pseudo)) return json(res, 400, { error: 'Pseudo invalide (2-20 caractères : lettres, chiffres, _ . - espace)' });
    if (db.users[pseudo.toLowerCase()]) return json(res, 409, { error: 'Pseudo déjà pris. Si c\'est le tien, utilise ton code de récupération.' });
    const token = crypto.randomBytes(24).toString('hex');
    const recoveryCode = newRecoveryCode();
    db.users[pseudo.toLowerCase()] = { pseudo, token, recovery: hash(normCode(recoveryCode)) };
    save();
    broadcast('users', { users: Object.values(db.users).map((u) => u.pseudo) });
    return json(res, 200, { pseudo, token, recoveryCode });
  }

  if (req.method === 'GET' && p === '/api/events') {
    const u = userByToken(url.searchParams.get('token'));
    if (!u) return json(res, 401, { error: 'non connecté' });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const client = { res, pseudo: u.pseudo };
    clients.add(client);
    res.write(`event: init\ndata: ${JSON.stringify({
      me: u.pseudo,
      channels: db.channels,
      users: Object.values(db.users).map((x) => x.pseudo),
      online: onlineList(),
    })}\n\n`);
    broadcast('presence', { online: onlineList() });
    const ka = setInterval(() => res.write(': ka\n\n'), 25000);
    req.on('close', () => {
      clearInterval(ka);
      clients.delete(client);
      broadcast('presence', { online: onlineList() });
    });
    return;
  }

  if (req.method === 'GET' && p === '/api/history') {
    const u = userByToken(url.searchParams.get('token'));
    if (!u) return json(res, 401, { error: 'non connecté' });
    const type = url.searchParams.get('type');
    const id = String(url.searchParams.get('id') || '');
    let key;
    if (type === 'channel' && db.channels.includes(id)) key = 'c:' + id;
    else if (type === 'dm' && db.users[id.toLowerCase()]) key = dmKey(u.pseudo, id);
    else return json(res, 404, { error: 'introuvable' });
    return json(res, 200, { messages: db.messages[key] || [] });
  }

  if (req.method === 'POST' && p === '/api/send') {
    const b = await readBody(req);
    const u = userByToken(b.token);
    if (!u) return json(res, 401, { error: 'non connecté' });
    const text = String(b.text || '').trim().slice(0, 2000);
    if (!text) return json(res, 400, { error: 'message vide' });
    if (!allowed(u.pseudo)) return json(res, 429, { error: 'trop vite, doucement' });
    const msg = { id: crypto.randomUUID(), from: u.pseudo, text, ts: Date.now() };
    let key, recipients, evt;
    if (b.type === 'channel' && db.channels.includes(b.id)) {
      key = 'c:' + b.id; evt = { type: 'channel', id: b.id, msg };
    } else if (b.type === 'dm' && db.users[String(b.id).toLowerCase()]) {
      const other = db.users[String(b.id).toLowerCase()].pseudo;
      msg.to = other; key = dmKey(u.pseudo, other);
      recipients = [u.pseudo, other]; evt = { type: 'dm', msg };
    } else return json(res, 404, { error: 'destination inconnue' });
    (db.messages[key] ||= []).push(msg);
    if (db.messages[key].length > MAX_HISTORY) db.messages[key].shift();
    save();
    broadcast('message', evt, recipients);
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p === '/api/channels') {
    const b = await readBody(req);
    const u = userByToken(b.token);
    if (!u) return json(res, 401, { error: 'non connecté' });
    const name = String(b.name || '').trim().toLowerCase().replace(/\s+/g, '-').replace(/^#/, '');
    if (!CHAN_RE.test(name)) return json(res, 400, { error: 'Nom invalide (2-24 : a-z 0-9 - _)' });
    if (db.channels.includes(name)) return json(res, 409, { error: 'Ce canal existe déjà' });
    if (db.channels.length >= 100) return json(res, 400, { error: 'trop de canaux' });
    db.channels.push(name); save();
    broadcast('channels', { channels: db.channels });
    return json(res, 200, { name });
  }

  json(res, 404, { error: 'not found' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      return fs.readFile(path.join(__dirname, 'public', 'index.html'), (err, buf) => {
        if (err) return json(res, 500, { error: 'index.html manquant' });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(buf);
      });
    }
    json(res, 404, { error: 'not found' });
  } catch (e) {
    if (!res.headersSent) json(res, 400, { error: 'requête invalide' });
  }
});

server.listen(PORT, () => console.log(`Chat prêt sur http://localhost:${PORT}`));
