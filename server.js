const express = require('express'), http = require('http'), crypto = require('crypto'), path = require('path');
const { WebSocketServer } = require('ws'), bcrypt = require('bcryptjs'), { createClient } = require('@supabase/supabase-js');
const { SUPABASE_URL, SUPABASE_SERVICE_KEY, SESSION_SECRET, ADMIN_CODE } = process.env;
if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY || !SESSION_SECRET) { console.error('Set SUPABASE_URL, SUPABASE_SERVICE_KEY, SESSION_SECRET'); process.exit(1); }
const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
const app = express(); app.set('trust proxy', true); app.use(express.json({ limit: '4kb' }));

// Client IP behind Render's proxy (Cloudflare header first, then first X-Forwarded-For hop)
const ipOf = r => String(r.headers['cf-connecting-ip'] || (r.headers['x-forwarded-for'] || '').split(',')[0] || r.socket.remoteAddress || '').trim();
const banned = new Set();
const loadBans = async () => { const { data } = await db.from('bans').select('ip'); banned.clear(); (data || []).forEach(b => banned.add(b.ip)); };
app.get('/healthz', (q, s) => s.send('ok'));
app.use((q, s, n) => banned.has(ipOf(q)) ? s.status(403).send('You are banned from this server.') : n());

// Signed session tokens (HMAC)
const hmac = b => crypto.createHmac('sha256', SESSION_SECRET).update(b).digest('base64url');
const eq = (a, b) => { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const sign = n => { const b = Buffer.from(JSON.stringify({ n, e: Date.now() + 30 * 864e5 })).toString('base64url'); return b + '.' + hmac(b); };
const verify = t => { try { const [b, s] = String(t).split('.'); if (!eq(s, hmac(b))) return null; const p = JSON.parse(Buffer.from(b, 'base64url')); return p.e > Date.now() ? p.n : null; } catch { return null; } };
const getUser = async n => (await db.from('users').select('*').eq('name_lc', String(n).toLowerCase()).maybeSingle()).data;

// Sign up / log in. An admin profile needs the ADMIN_CODE verification code at sign-up.
const attempts = new Map(); setInterval(() => attempts.clear(), 60000);
const NAME = /^[A-Za-z0-9_]{3,20}$/;
const authRoute = kind => async (req, res) => {
  try {
    const ip = ipOf(req), n = (attempts.get(ip) || 0) + 1; attempts.set(ip, n);
    if (n > 10) return res.status(429).json({ error: 'Too many attempts. Wait a minute.' });
    const { name = '', password = '', code = '' } = req.body || {};
    if (!NAME.test(name)) return res.status(400).json({ error: 'Name must be 3-20 letters, numbers or _.' });
    if (typeof password !== 'string' || password.length < 8 || password.length > 100) return res.status(400).json({ error: 'Password must be 8-100 characters.' });
    if (kind === 'signup') {
      let admin = false;
      if (code) { if (!ADMIN_CODE || !eq(code, ADMIN_CODE)) return res.status(403).json({ error: 'Wrong admin verification code.' }); admin = true; }
      const { error } = await db.from('users').insert({ name, name_lc: name.toLowerCase(), pass_hash: await bcrypt.hash(password, 10), is_admin: admin, last_ip: ip });
      if (error) return res.status(error.code === '23505' ? 409 : 500).json({ error: error.code === '23505' ? 'That name is taken.' : 'Could not sign up.' });
      return res.json({ token: sign(name), name, admin });
    }
    const u = await getUser(name);
    if (!u || !(await bcrypt.compare(password, u.pass_hash))) return res.status(401).json({ error: 'Wrong name or password.' });
    res.json({ token: sign(u.name), name: u.name, admin: u.is_admin });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Server error.' }); }
};
app.post('/api/signup', authRoute('signup')); app.post('/api/login', authRoute('login'));
app.use(express.static(path.join(__dirname, 'public')));

// Realtime rooms
const server = http.createServer(app), wss = new WebSocketServer({ server, path: '/ws' });
const rooms = new Map(), clients = new Set();
const roomBots = new Map(), owners = new Map(), roomBans = new Map();   // host-run AI bots, room owners, room-level bans (memory)
const send = (c, o) => c.ws.readyState === 1 && c.ws.send(JSON.stringify(o));
const bcast = (code, o) => (rooms.get(code) || []).forEach(c => send(c, o));
const presence = code => {
  const m = new Map(), bl = (roomBots.get(code) || {}).list || [];
  (rooms.get(code) || []).forEach(c => m.set(c.name, c.admin)); bl.forEach(b => { if (!b.away) m.set(b.name, false); });
  bcast(code, { t: 'users', bots: bl.length > 0, list: [...m].map(([name, admin]) => ({ name, admin })) });
};
const leave = c => { const r = c.room; if (!r) return; c.room = null; const s = rooms.get(r); if (s) s.delete(c);
  if (owners.get(r) === c.name && ![...(s || [])].some(x => x.name === c.name)) roomBots.delete(r);   // bots run in the host's browser: they leave with the host
  presence(r); };
const myRooms = async name => ((await db.from('members').select('rooms(code,name)').eq('user_name', name)).data || []).map(x => x.rooms).filter(Boolean);

async function join(c, code) {
  code = String(code || '').trim().toUpperCase();
  const { data: room } = await db.from('rooms').select('code,name,owner').eq('code', code).maybeSingle();
  if (!room) return send(c, { t: 'err', msg: 'No room with that code.' });
  if ((roomBans.get(code) || new Set()).has(c.name.toLowerCase())) return send(c, { t: 'err', msg: 'You were banned from that room.' });
  await db.from('members').upsert({ room_code: code, user_name: c.name });
  leave(c); c.room = code; owners.set(code, room.owner); if (!rooms.has(code)) rooms.set(code, new Set()); rooms.get(code).add(c);
  const { data } = await db.from('messages').select('id,user_name,body,created_at').eq('room_code', code).eq('deleted', false).order('id', { ascending: false }).limit(100);
  send(c, { t: 'joined', code, name: room.name, owner: room.owner, history: (data || []).reverse() });
  presence(code); send(c, { t: 'rooms', list: await myRooms(c.name) });
}

async function handle(c, m) {
  if (m.t === 'auth') {
    const n = verify(m.token), u = n && await getUser(n);
    if (!u) return send(c, { t: 'authfail' });
    c.name = u.name; c.admin = u.is_admin; db.from('users').update({ last_ip: c.ip }).eq('id', u.id).then(() => {});
    return send(c, { t: 'ready', name: c.name, admin: c.admin, rooms: await myRooms(c.name) });
  }
  if (!c.name) return;
  if (m.t === 'create') {
    const name = String(m.name || '').trim().slice(0, 40); if (!name) return;
    const code = crypto.randomBytes(4).toString('hex').slice(0, 6).toUpperCase();
    const { error } = await db.from('rooms').insert({ code, name, owner: c.name });
    return error ? send(c, { t: 'err', msg: 'Could not create room.' }) : join(c, code);
  }
  if (m.t === 'join') return join(c, m.code);
  if (m.t === 'leave') { leave(c); return send(c, { t: 'left' }); }
  if (m.t === 'msg') {
    const body = String(m.text || '').trim().slice(0, 300); if (!body || !c.room || Date.now() - c.last < 600) return; c.last = Date.now();
    const { data } = await db.from('messages').insert({ room_code: c.room, user_name: c.name, body }).select('id,created_at').single();
    return data && bcast(c.room, { t: 'msg', id: data.id, user_name: c.name, body, created_at: data.created_at });
  }
  // Host-only bot controls: the room owner's browser runs the AI and drives the bots through these messages
  if (c.room && owners.get(c.room) === c.name && m.t[0] === 'b' && m.t !== 'bans') {
    const rb = roomBots.get(c.room);
    if (m.t === 'bset') {
      let list = (Array.isArray(m.bots) ? m.bots : []).slice(0, 24).filter(b => b && NAME.test(String(b.name)));
      const { data } = await db.from('users').select('name_lc').in('name_lc', list.map(b => b.name.toLowerCase()));
      const taken = new Set((data || []).map(x => x.name_lc));
      list = list.filter(b => !taken.has(b.name.toLowerCase())).map(b => ({ name: b.name, mod: !!b.mod, away: !!b.away }));
      if (list.length) roomBots.set(c.room, { list, last: 0 }); else roomBots.delete(c.room);
      presence(c.room); return send(c, { t: 'broster', names: list.map(b => b.name) });
    }
    if (!rb) return;
    if (m.t === 'bmsg') {
      const b = rb.list.find(x => x.name === m.name), body = String(m.text || '').trim().slice(0, 300);
      if (!b || !body || Date.now() - rb.last < 250) return; rb.last = Date.now();
      const { data } = await db.from('messages').insert({ room_code: c.room, user_name: b.name, body }).select('id,created_at').single();
      return data && bcast(c.room, { t: 'msg', id: data.id, user_name: b.name, body, created_at: data.created_at, ref: Number.isInteger(m.ref) ? m.ref : undefined });
    }
    if (m.t === 'bdel') { await db.from('messages').update({ deleted: true }).eq('id', +m.id).eq('room_code', c.room); return bcast(c.room, { t: 'del', id: +m.id }); }
    if (m.t === 'bban') {
      const n = String(m.name || '').toLowerCase(); if (!n || n === c.name.toLowerCase()) return;
      const u = await getUser(n); if (!u || u.is_admin) return;
      if (!roomBans.has(c.room)) roomBans.set(c.room, new Set()); roomBans.get(c.room).add(n);
      [...(rooms.get(c.room) || [])].filter(x => x.name.toLowerCase() === n).forEach(x => { leave(x); send(x, { t: 'kicked' }); });
      return;
    }
  }
  if (!c.admin) return;   // everything below is admin-only
  if (m.t === 'del') { await db.from('messages').update({ deleted: true }).eq('id', +m.id).eq('room_code', c.room); return bcast(c.room, { t: 'del', id: +m.id }); }
  if (m.t === 'ipban') {
    const target = await getUser(m.name); if (!target) return send(c, { t: 'err', msg: 'No such user.' });
    if (target.is_admin) return send(c, { t: 'err', msg: 'Admins cannot be banned.' });
    const live = [...clients].find(x => x.name === target.name), ip = live ? live.ip : target.last_ip;
    if (!ip) return send(c, { t: 'err', msg: 'No IP on record for that user.' });
    if (ip === c.ip) return send(c, { t: 'err', msg: 'That is your own IP.' });
    await db.from('bans').upsert({ ip, user_name: target.name, reason: String(m.reason || '').slice(0, 200), by: c.name });
    banned.add(ip); clients.forEach(x => { if (x.ip === ip) { send(x, { t: 'banned' }); x.ws.close(4003); } });
    return send(c, { t: 'info', msg: target.name + ' was IP banned.' });
  }
  if (m.t === 'bans') return send(c, { t: 'bans', list: (await db.from('bans').select('*').order('created_at', { ascending: false })).data || [] });
  if (m.t === 'unban') { await db.from('bans').delete().eq('ip', String(m.ip)); await loadBans(); return handle(c, { t: 'bans' }); }
}

wss.on('connection', (ws, req) => {
  const c = { ws, ip: ipOf(req), name: null, admin: false, room: null, last: 0, alive: true };
  if (banned.has(c.ip)) return ws.close(4003);
  ws.c = c; clients.add(c);
  ws.on('pong', () => c.alive = true);
  ws.on('message', async raw => { let m; try { m = JSON.parse(raw); } catch { return; } try { await handle(c, m); } catch (e) { console.error(e); send(c, { t: 'err', msg: 'Server error.' }); } });
  ws.on('close', () => { leave(c); clients.delete(c); });
});
setInterval(() => wss.clients.forEach(ws => { if (!ws.c.alive) return ws.terminate(); ws.c.alive = false; ws.ping(); }), 30000);  // keeps Render's proxy from idling out

loadBans().then(() => server.listen(process.env.PORT || 3000, () => console.log('MODDESK up'))).catch(e => { console.error(e); process.exit(1); });
