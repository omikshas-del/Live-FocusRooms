const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const sqlite3 = require('sqlite3').verbose();
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '16kb' }));

// ================= DB =================
const db = new sqlite3.Database('./data.sqlite');

db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT,
      room TEXT,
      start INTEGER,
      end INTEGER
    )
  `);
});

const authTokens = new Map();
const authSecret = crypto.randomBytes(32).toString('hex');

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.pbkdf2Sync(password, salt, 120000, 64, 'sha512').toString('hex') };
}

function createToken(user) {
  const payload = `${user.id}:${user.name}:${Date.now()}:${crypto.randomBytes(8).toString('hex')}`;
  const signature = crypto.createHmac('sha256', authSecret).update(payload).digest('hex');
  const token = `${Buffer.from(payload).toString('base64')}.${signature}`;
  authTokens.set(token, user);
  return token;
}

function readToken(req) {
  const cookie = (req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith('focusflow_token='));
  const token = cookie ? decodeURIComponent(cookie.split('=', 2)[1]) : '';
  return authTokens.get(token) || null;
}

app.post('/api/auth/register', (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 24);
  const email = String(req.body.email || '').trim().toLowerCase().slice(0, 120);
  const password = String(req.body.password || '');
  if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 6) {
    return res.status(400).json({ error: 'Use a name, valid email, and password of at least 6 characters.' });
  }

  const credentials = hashPassword(password);
  db.run(`INSERT INTO users(name,email,password_hash,salt,created_at) VALUES (?,?,?,?,?)`,
    [name, email, credentials.hash, credentials.salt, Date.now()],
    function(error) {
      if (error) return res.status(409).json({ error: 'An account with that name or email already exists.' });
      const user = { id: this.lastID, name, email };
      const token = createToken(user);
      res.setHeader('Set-Cookie', `focusflow_token=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}`);
      res.json({ user });
    });
});

app.post('/api/auth/login', (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  db.get(`SELECT * FROM users WHERE email=?`, [email], (error, row) => {
    if (error || !row) return res.status(401).json({ error: 'Email or password is incorrect.' });
    const credentials = hashPassword(password, row.salt);
    if (credentials.hash !== row.password_hash) return res.status(401).json({ error: 'Email or password is incorrect.' });
    const user = { id: row.id, name: row.name, email: row.email };
    const token = createToken(user);
    res.setHeader('Set-Cookie', `focusflow_token=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}`);
    res.json({ user });
  });
});

app.get('/api/auth/me', (req, res) => {
  const user = readToken(req);
  res.json({ user: user || null });
});

app.post('/api/auth/logout', (req, res) => {
  const cookie = (req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith('focusflow_token='));
  if (cookie) authTokens.delete(decodeURIComponent(cookie.split('=', 2)[1]));
  res.setHeader('Set-Cookie', 'focusflow_token=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
  res.json({ ok: true });
});

// ================= STATE =================
const rooms = {};

io.on('connection', (socket) => {

  let currentRoom = null;
  let currentUser = null;

  console.log("Connected:", socket.id);

  socket.on('join-room', ({ roomCode, username }) => {
    roomCode = String(roomCode || '').trim();
    const cookie = (socket.handshake.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith('focusflow_token='));
    const authenticated = cookie ? authTokens.get(decodeURIComponent(cookie.split('=', 2)[1])) : null;
    username = String(authenticated?.name || username || '').trim().slice(0, 24);
    if (!/^\d{4}$/.test(roomCode) || !username) return;

    if (currentRoom && currentRoom !== roomCode) {
      socket.leave(currentRoom);
      cleanup();
    }

    currentRoom = roomCode;
    currentUser = username;

    socket.join(roomCode);

    if (!rooms[roomCode]) {
      rooms[roomCode] = { users: [], timer: null, completionTimer: null };
    }

    const room = rooms[roomCode];
    const existing = room.users.find(u => u.id === socket.id);
    if (!existing) room.users.push({ id: socket.id, username, status: room.timer ? 'idle' : 'idle' });
    else existing.username = username;

    io.to(roomCode).emit('room-update', room.users);

    if (room.timer) {
      socket.emit('timer-start', room.timer);
    }
  });

  socket.on('start-focus', ({ duration }) => {
    if (!currentRoom) return;

    duration = Number(duration);
    if (!Number.isInteger(duration) || duration < 60 || duration > 7200) return;

    const room = rooms[currentRoom];
    if (!room || room.timer) return;

    const now = Date.now();

    room.timer = { startTime: now, duration };

    room.users.forEach(u => {
      if (u.id === socket.id) u.status = 'focused';
    });

    db.run(
      `INSERT INTO sessions(username, room, start) VALUES (?,?,?)`,
      [currentUser, currentRoom, now]
    );

    if (room.completionTimer) clearTimeout(room.completionTimer);
    room.completionTimer = setTimeout(() => {
      if (!rooms[currentRoom] || rooms[currentRoom] !== room) return;
      const end = Date.now();
      room.timer = null;
      room.completionTimer = null;
      room.users.forEach(u => u.status = 'idle');
      db.run(`UPDATE sessions SET end=? WHERE username=? AND room=? AND end IS NULL`, [end, currentUser, currentRoom]);
      io.to(currentRoom).emit('timer-stop');
      io.to(currentRoom).emit('room-update', room.users);
    }, duration * 1000);

    io.to(currentRoom).emit('timer-start', room.timer);
    io.to(currentRoom).emit('room-update', room.users);
  });

  socket.on('stop-focus', () => {
    if (!currentRoom) return;

    const room = rooms[currentRoom];
    if (!room) return;

    room.timer = null;
    if (room.completionTimer) {
      clearTimeout(room.completionTimer);
      room.completionTimer = null;
    }

    const now = Date.now();

    room.users.forEach(u => {
      if (u.id === socket.id) u.status = 'idle';
    });

    db.run(
      `UPDATE sessions SET end=? WHERE id=(
        SELECT id FROM sessions WHERE username=? AND room=? AND end IS NULL
        ORDER BY id DESC LIMIT 1
      )`,
      [now, currentUser, currentRoom]
    );

    io.to(currentRoom).emit('timer-stop');
    io.to(currentRoom).emit('room-update', room.users);
  });

  socket.on('disconnect', () => cleanup());
  socket.on('leave-room', () => cleanup());

  function cleanup() {
    if (!currentRoom || !rooms[currentRoom]) return;

    const room = rooms[currentRoom];

    room.users = room.users.filter(u => u.id !== socket.id);

    db.run(
      `UPDATE sessions SET end=? WHERE username=? AND room=? AND end IS NULL`,
      [Date.now(), currentUser, currentRoom]
    );

    if (room.users.length === 0) delete rooms[currentRoom];

    io.to(currentRoom).emit('room-update', room.users);
  }
});

app.get('/api/stats/:username', (req, res) => {
  db.all(
    `SELECT * FROM sessions WHERE username=?`,
    [req.params.username],
    (err, rows) => {
      if (err) return res.json({ totalSessions: 0, totalMinutes: 0, todayMinutes: 0 });

      let total = 0;
      let today = 0;
      const dayStart = new Date();
      dayStart.setHours(0, 0, 0, 0);

      rows.forEach(r => {
        if (r.end) {
          const duration = r.end - r.start;
          total += duration;
          if (r.start >= dayStart.getTime()) today += duration;
        }
      });

      res.json({
        totalSessions: rows.length,
        totalMinutes: Math.floor(total / 60000),
        todayMinutes: Math.floor(today / 60000)
      });
    }
  );
});

server.listen(5001, () => {
  console.log("Running on http://localhost:5001");
});