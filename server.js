// Draw Me a Country: static files plus live matching. Everything lives in memory.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const DRAW_MS = 30000;
const BOT_AFTER_MS = Number(process.env.BOT_AFTER_MS || 8000);
const COUNTRIES = ['Japan','India','Brazil','Egypt','France','Italy','Australia','Canada','Mexico','China','Kenya','Norway','Greece','Peru','Switzerland','Nepal','Netherlands','Spain','Iceland','Thailand','Turkey','South Africa','Argentina','United Kingdom','United States','Germany','Indonesia','Nigeria','Sweden','Jamaica'];
const BOT_COUNTRIES = ['Japan','France','Italy','Germany','Indonesia','Nigeria','Sweden','Switzerland'];
const REACTIONS = ['😂','😍','🔥','👏','🤯','💀'];
const PHRASES = ['Masterpiece!','What is that?','So close!','Hello from me!','One more?'];

const page = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));
const server = http.createServer((req, res) => {
  if (req.url === '/health') return res.end('ok');
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(page);
});

const wss = new WebSocketServer({ server, maxPayload: 200 * 1024 });
let waiting = null;

const send = (p, msg) => { if (p && !p.bot && p.ws.readyState === 1) p.ws.send(JSON.stringify(msg)); };
const shuffle = a => [...a].sort(() => Math.random() - 0.5);
const online = () => { for (const ws of wss.clients) send(ws.player, { type: 'online', n: wss.clients.size }); };

// Keep only well-formed, bounded strokes from a client.
function clean(strokes) {
  if (!Array.isArray(strokes)) return [];
  let budget = 6000;
  const out = [];
  for (const s of strokes.slice(0, 300)) {
    if (!s || !/^#[0-9a-f]{6}$/i.test(s.c) || !(s.w >= 1 && s.w <= 40) || !Array.isArray(s.p)) continue;
    const p = s.p.slice(0, budget).filter(q => Array.isArray(q) && q.length === 2 && q.every(n => Number.isFinite(n) && n >= 0 && n <= 1000));
    budget -= p.length;
    if (p.length) out.push({ c: s.c, w: s.w, p });
  }
  return out;
}

// The practice bot draws a simple flag, stroke by stroke.
function botDrawing(country) {
  const s = [];
  const line = (c, x1, y1, x2, y2, w = 36) => s.push({ c, w, p: [[x1, y1], [x2, y2]] });
  const block = (c, x1, y1, x2, y2) => { for (let y = y1; y <= y2; y += 28) line(c, x1, y, x2, y); };
  const dot = (c, cx, cy, r) => { for (let y = -r; y <= r; y += 20) { const h = Math.sqrt(r * r - y * y); line(c, cx - h, cy + y, cx + h, cy + y, 26); } };
  const frame = () => s.push({ c: '#1d2340', w: 8, p: [[100, 200], [900, 200], [900, 800], [100, 800], [100, 200]] });
  const cols = (a, b, c) => { block(a, 120, 220, 350, 780); if (b) block(b, 390, 220, 610, 780); block(c, 650, 220, 880, 780); };
  const rows = (a, b, c) => { block(a, 120, 220, 880, 370); if (b) block(b, 120, 420, 880, 570); block(c, 120, 620, 880, 780); };
  if (country === 'Japan') dot('#e5383b', 500, 500, 170);
  if (country === 'France') cols('#2a56d4', null, '#e5383b');
  if (country === 'Italy') cols('#1f9d55', null, '#e5383b');
  if (country === 'Nigeria') cols('#1f9d55', null, '#1f9d55');
  if (country === 'Germany') rows('#1d2340', '#e5383b', '#ffb703');
  if (country === 'Indonesia') block('#e5383b', 120, 220, 880, 480);
  if (country === 'Sweden') { block('#2a56d4', 120, 220, 880, 780); block('#ffb703', 120, 470, 880, 530); for (const x of [340, 375, 410]) line('#ffb703', x, 220, x, 780); }
  if (country === 'Switzerland') { block('#e5383b', 120, 220, 880, 780); line('#ffffff', 500, 330, 500, 670, 40); line('#ffffff', 470, 330, 470, 670, 40); line('#ffffff', 530, 330, 530, 670, 40); for (const y of [470, 500, 530]) line('#ffffff', 340, y, 660, y, 40); }
  frame();
  return s;
}

function startRound(a, b) {
  const [ca, cb] = b.bot ? (() => { const c = shuffle(BOT_COUNTRIES)[0]; return [shuffle(COUNTRIES.filter(x => x !== c))[0], c]; })() : shuffle(COUNTRIES);
  const room = { players: [a, b], done: false };
  [a.country, b.country] = [ca, cb];
  for (const p of room.players) { p.room = room; p.strokes = null; p.guessed = false; }
  if (b.bot) b.strokes = botDrawing(cb);
  for (const p of room.players) send(p, { type: 'start', country: p.country, ms: DRAW_MS, bot: !!b.bot });
  // 3s for the countdown, plus 2s grace for slow connections.
  room.timer = setTimeout(() => reveal(room), 3000 + DRAW_MS + 2000);
}

function reveal(room) {
  if (room.done) return;
  room.done = true;
  clearTimeout(room.timer);
  const [a, b] = room.players;
  for (const [me, other] of [[a, b], [b, a]]) {
    me.answer = other.country;
    const options = shuffle([other.country, ...shuffle(COUNTRIES.filter(c => c !== other.country && c !== me.country)).slice(0, 3)]);
    me.options = options;
    send(me, { type: 'reveal', strokes: other.strokes || [], options });
  }
}

function leave(p) {
  if (waiting === p) waiting = null;
  clearTimeout(p.botTimer);
  const room = p.room;
  if (!room) return;
  clearTimeout(room.timer);
  for (const q of room.players) { q.room = null; if (q !== p) send(q, { type: 'left' }); }
}

function find(p) {
  leave(p);
  if (waiting && waiting.ws.readyState === 1) {
    const other = waiting;
    waiting = null;
    clearTimeout(other.botTimer);
    return startRound(other, p);
  }
  waiting = p;
  send(p, { type: 'waiting' });
  p.botTimer = setTimeout(() => {
    if (waiting !== p) return;
    waiting = null;
    startRound(p, { bot: true });
  }, BOT_AFTER_MS);
}

wss.on('connection', ws => {
  const p = (ws.player = { ws, hits: 0 });
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));
  ws.on('error', () => {});
  const reset = setInterval(() => (p.hits = 0), 1000);
  ws.on('close', () => { clearInterval(reset); leave(p); online(); });
  ws.on('message', data => {
    if (++p.hits > 12) return;
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (!m) return;
    if (m.type === 'find') return find(p);
    if (m.type === 'leave') return leave(p);
    const room = p.room;
    if (!room) return;
    const other = room.players.find(q => q !== p);
    if (m.type === 'drawing' && !room.done && p.strokes === null) {
      p.strokes = clean(m.strokes);
      send(other, { type: 'partnerDone' });
      if (other.strokes !== null) reveal(room);
    } else if (m.type === 'guess' && room.done && !p.guessed && p.options.includes(m.country)) {
      p.guessed = true;
      const right = m.country === p.answer;
      send(p, { type: 'result', right, answer: p.answer });
      send(other, { type: 'partnerGuessed', right, guess: m.country });
      if (other.bot) setTimeout(() => {
        if (p.room !== room) return;
        const drew = p.strokes && p.strokes.length > 0;
        const hit = drew && Math.random() < 0.6;
        send(p, { type: 'partnerGuessed', right: hit, guess: hit ? p.country : shuffle(COUNTRIES.filter(c => c !== p.country))[0] });
        send(p, { type: 'react', emoji: drew ? shuffle(REACTIONS)[0] : '💀' });
      }, 900);
    } else if (m.type === 'react' && room.done) {
      if (REACTIONS.includes(m.emoji)) send(other, { type: 'react', emoji: m.emoji });
      else if (PHRASES.includes(m.phrase)) send(other, { type: 'react', phrase: m.phrase });
    }
  });
  online();
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);

server.listen(PORT, () => console.log(`Open http://localhost:${PORT}`));
