import { Hono } from 'hono';

// ───────────── Roles ─────────────
const ROLES = ['practicas', 'empleado', 'experimentado', 'encargado', 'jefe']; // de menor a mayor
const LEVEL = { ninguno: 0, ...Object.fromEntries(ROLES.map((r, i) => [r, i + 1])) };
const ROLE_LABEL = { practicas: 'En prácticas', empleado: 'Empleado', experimentado: 'Experimentado', encargado: 'Encargado', jefe: 'Jefe' };
const ROLE_ENV = { jefe: 'ROLE_JEFE', encargado: 'ROLE_ENCARGADO', experimentado: 'ROLE_EXPERIMENTADO', empleado: 'ROLE_EMPLEADO', practicas: 'ROLE_PRACTICAS' };

const now = () => Math.floor(Date.now() / 1000);
// Dominio público de la web (Vercel). Sin PUBLIC_URL se usa el del propio Worker (desarrollo local).
const siteUrl = (c) => (c.env.PUBLIC_URL || new URL(c.req.url).origin).replace(/\/+$/, '');
const STALE_SHIFT = 12 * 3600;
const DISCORD = 'https://discord.com/api/v10';

function roleFromDiscord(env, ids = []) {
  for (const r of [...ROLES].reverse()) if (ids.includes(env[ROLE_ENV[r]])) return r;
  return null;
}

// ───────────── DB helpers ─────────────
const all = async (env, sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results;
const one = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).first();
const run = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();

const str = (v, max) => String(v ?? '').trim().slice(0, max);
const int = (v, d = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };

// ───────────── Sesión (cookie firmada) ─────────────
const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}
async function sign(env, payload) {
  const body = b64u(enc.encode(JSON.stringify(payload)));
  return `${body}.${await hmac(env.SESSION_SECRET, body)}`;
}
async function verify(env, token) {
  if (!token || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  if (sig !== (await hmac(env.SESSION_SECRET, body))) return null;
  try {
    const p = JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/')));
    return p.exp > now() ? p : null;
  } catch { return null; }
}
function getCookie(req, name) {
  const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return m ? decodeURIComponent(m[1]) : null;
}
function setCookie(c, name, value, maxAge) {
  const secure = new URL(c.req.url).protocol === 'https:' ? '; Secure' : '';
  c.header('Set-Cookie', `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`, { append: true });
}

// ───────────── Discord (bot) ─────────────
async function bot(env, method, path, body) {
  if (!env.DISCORD_BOT_TOKEN) throw new Error('Falta DISCORD_BOT_TOKEN');
  const r = await fetch((env.DISCORD_API || DISCORD) + path, {
    method,
    headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw Object.assign(new Error(`Discord ${r.status}: ${(await r.text()).slice(0, 200)}`), { status: r.status });
  return r.status === 204 ? null : r.json();
}

// categoría de log → canal
const LOG_CHANNEL = { fichajes: 'fichajes', inventario: 'inventario', coches: 'coches', tiempos: 'coches', tickets: 'tickets', eventos: 'admin', admin: 'admin' };
const LOG_COLOR = { fichajes: 0x2ecc71, inventario: 0xf1c40f, coches: 0xe67e22, tiempos: 0x1f7bff, tickets: 0x9b59b6, eventos: 0x3da0ff, admin: 0xe74c3c };
const LOG_CHANNELS = { fichajes: 'logs-fichajes', inventario: 'logs-inventario', coches: 'logs-coches-y-tiempos', tickets: 'logs-tickets', admin: 'logs-admin' };

async function sendLog(env, category, message, userName) {
  if (!env.DISCORD_BOT_TOKEN) return;
  try {
    const ch = await one(env, 'SELECT value FROM settings WHERE key=?', 'logch_' + LOG_CHANNEL[category]);
    if (!ch) return;
    await bot(env, 'POST', `/channels/${ch.value}/messages`, {
      embeds: [{ description: message.slice(0, 3500), color: LOG_COLOR[category] || 0x1f7bff, footer: { text: userName || 'sistema' }, timestamp: new Date().toISOString() }],
      allowed_mentions: { parse: [] },
    });
  } catch (e) { console.error('log discord:', e.message); }
}

async function logTo(env, wait, category, message, user) {
  await run(env, 'INSERT INTO logs(category,user_id,user_name,message,created_at) VALUES(?,?,?,?,?)', category, user?.id || null, user?.display || null, message, now());
  wait(sendLog(env, category, message, user?.display));
}
const log = (c, category, message, user = c.get('user')) => logTo(c.env, (p) => c.executionCtx.waitUntil(p), category, message, user);

// ───────────── App ─────────────
const app = new Hono();

// Usuario actual
app.use('*', async (c, next) => {
  c.set('user', null);
  const sess = await verify(c.env, getCookie(c.req.raw, 'sid'));
  if (sess) {
    const u = await one(c.env, 'SELECT * FROM users WHERE id=?', sess.uid);
    if (u) {
      // refresco de roles con el bot (como mucho cada 5 min)
      if (c.env.DISCORD_BOT_TOKEN && !u.id.startsWith('dev-') && now() - u.role_checked_at > 300) {
        try {
          const m = await bot(c.env, 'GET', `/guilds/${c.env.DISCORD_GUILD_ID}/members/${u.id}`);
          u.discord_role = roleFromDiscord(c.env, m.roles);
          u.nick = m.nick || null;
        } catch (e) { if (e.status === 404) { u.discord_role = null; u.nick = null; } }
        u.role_checked_at = now();
        await run(c.env, 'UPDATE users SET discord_role=?, nick=?, role_checked_at=? WHERE id=?', u.discord_role, u.nick ?? null, u.role_checked_at, u.id);
      }
      u.role = u.role_override ? (u.role_override === 'ninguno' ? null : u.role_override) : u.discord_role;
      u.level = u.role ? LEVEL[u.role] : 0;
      u.display = u.nick || u.name || u.username; // el apodo del servidor manda sobre el nombre de Discord
      c.set('user', u);
    }
  }
  await next();
});

const needLogin = async (c, next) => (c.get('user') ? next() : c.json({ error: 'Inicia sesión' }, 401));
const needLevel = (min) => async (c, next) => {
  const u = c.get('user');
  if (!u) return c.json({ error: 'Inicia sesión' }, 401);
  if (u.level < min) return c.json({ error: 'No tienes permisos' }, 403);
  return next();
};
const needEmp = needLevel(1);
const needEncargado = needLevel(LEVEL.encargado);
const needJefe = needLevel(LEVEL.jefe);

const publicUser = (u) => u && {
  id: u.id, name: u.display, avatar: u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=64` : null,
  role: u.role, roleLabel: u.role ? ROLE_LABEL[u.role] : null, level: u.level,
};

// ───────────── Auth ─────────────
app.get('/auth/login', async (c) => {
  const origin = siteUrl(c);
  const state = crypto.randomUUID();
  setCookie(c, 'oauth_state', state, 600);
  const p = new URLSearchParams({
    client_id: c.env.DISCORD_CLIENT_ID, response_type: 'code', scope: 'identify guilds.members.read',
    redirect_uri: origin + '/auth/callback', state, prompt: 'none',
  });
  return c.redirect(`https://discord.com/oauth2/authorize?${p}`);
});

app.get('/auth/callback', async (c) => {
  const url = new URL(c.req.url);
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  if (!code || !state || state !== getCookie(c.req.raw, 'oauth_state')) return c.redirect(siteUrl(c) + '/?error=login');
  const tok = await fetch(`${DISCORD}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: c.env.DISCORD_CLIENT_ID, client_secret: c.env.DISCORD_CLIENT_SECRET, grant_type: 'authorization_code',
      code, redirect_uri: siteUrl(c) + '/auth/callback',
    }),
  });
  if (!tok.ok) { console.error('token', tok.status, await tok.text()); return c.redirect(siteUrl(c) + '/?error=login'); }
  const { access_token } = await tok.json();
  const auth = { Authorization: `Bearer ${access_token}` };
  const me = await (await fetch(`${DISCORD}/users/@me`, { headers: auth })).json();
  let role = null, nick = null;
  const mr = await fetch(`${DISCORD}/users/@me/guilds/${c.env.DISCORD_GUILD_ID}/member`, { headers: auth });
  if (mr.ok) { const m = await mr.json(); role = roleFromDiscord(c.env, m.roles); nick = m.nick || null; }
  await upsertUser(c.env, { id: me.id, username: me.username, name: me.global_name, nick, avatar: me.avatar, role });
  return finishLogin(c, me.id, url.searchParams.get('next'));
});

async function upsertUser(env, { id, username, name, nick, avatar, role }) {
  const t = now();
  await run(env,
    `INSERT INTO users(id,username,name,nick,avatar,discord_role,role_checked_at,created_at,last_login) VALUES(?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET username=excluded.username,name=excluded.name,nick=excluded.nick,avatar=excluded.avatar,
       discord_role=excluded.discord_role,role_checked_at=excluded.role_checked_at,last_login=excluded.last_login`,
    id, username, name || null, nick || null, avatar || null, role, t, t, t);
}

async function finishLogin(c, uid, dest) {
  setCookie(c, 'sid', await sign(c.env, { uid, exp: now() + 14 * 86400 }), 14 * 86400);
  setCookie(c, 'oauth_state', '', 0);
  const u = await one(c.env, 'SELECT discord_role, role_override FROM users WHERE id=?', uid);
  const role = u.role_override ? (u.role_override === 'ninguno' ? null : u.role_override) : u.discord_role;
  return c.redirect(siteUrl(c) + (role ? '/panel' : '/'));
}

// Login falso solo para desarrollo local
app.get('/auth/dev', async (c) => {
  const host = new URL(c.req.url).hostname;
  if (c.env.DEV_MODE !== 'true' || !['localhost', '127.0.0.1'].includes(host)) return c.text('No disponible', 404);
  const role = c.req.query('role') || '';
  const id = 'dev-' + (role || 'visitante');
  await upsertUser(c.env, { id, username: 'dev_' + (role || 'visitante'), name: 'Dev ' + (role || 'visitante'), avatar: null, role: role || null });
  await run(c.env, 'UPDATE users SET role_checked_at=? WHERE id=?', now() + 86400, id);
  return finishLogin(c, id);
});

app.post('/auth/logout', (c) => { setCookie(c, 'sid', '', 0); return c.json({ ok: true }); });

// ───────────── Datos públicos ─────────────
app.get('/api/me', (c) => c.json({ user: publicUser(c.get('user')), dev: c.env.DEV_MODE === 'true' && ['localhost', '127.0.0.1'].includes(new URL(c.req.url).hostname) }));

async function onDuty(env) {
  return all(env, `SELECT u.id, COALESCE(u.nick,u.name,u.username) AS name, s.start_at FROM shifts s JOIN users u ON u.id=s.user_id
                   WHERE s.end_at IS NULL AND s.start_at > ? ORDER BY s.start_at`, now() - STALE_SHIFT);
}

app.get('/api/public', async (c) => {
  const env = c.env;
  const [duty, cars, board, events] = await Promise.all([
    onDuty(env),
    all(env, `SELECT c.id,c.name,c.quantity,c.broken,c.photo_url,(c.photo IS NOT NULL) AS has_photo,c.updated_at,
        (SELECT time_ms FROM laps WHERE car_id=c.id ORDER BY time_ms LIMIT 1) AS best_ms,
        (SELECT driver FROM laps WHERE car_id=c.id ORDER BY time_ms LIMIT 1) AS best_driver
      FROM cars c ORDER BY c.name`),
    all(env, `SELECT driver, time_ms, car FROM (
        SELECT l.driver, l.time_ms, c.name AS car, ROW_NUMBER() OVER (PARTITION BY lower(l.driver) ORDER BY l.time_ms) AS rn
        FROM laps l JOIN cars c ON c.id=l.car_id) WHERE rn=1 ORDER BY time_ms LIMIT 10`),
    all(env, `SELECT id,title,description,location,starts_at,(poster IS NOT NULL) AS has_poster,updated_at FROM events
              WHERE starts_at >= ? ORDER BY starts_at LIMIT 12`, now() - 6 * 3600),
  ]);
  c.header('Cache-Control', 'public, max-age=15');
  return c.json({ open: duty.length > 0, onDuty: duty.map((d) => d.name), cars, board, events });
});

// Clasificación. Sin ?car= es la general: el mejor tiempo de cada coche (aunque se repitan pilotos). Con ?car=ID, la de ese coche: mejor tiempo de cada piloto.
app.get('/api/leaderboard', async (c) => {
  const car = int(c.req.query('car'));
  const limit = Math.min(Math.max(int(c.req.query('limit')) || 10, 1), 200);
  const rows = car
    ? await all(c.env, `SELECT driver, time_ms, created_at FROM (
          SELECT driver, time_ms, created_at, ROW_NUMBER() OVER (PARTITION BY lower(driver) ORDER BY time_ms, id) AS rn FROM laps WHERE car_id=?
        ) WHERE rn=1 ORDER BY time_ms LIMIT ?`, car, limit + 1)
    : await all(c.env, `SELECT driver, time_ms, created_at, car FROM (
          SELECT l.driver, l.time_ms, l.created_at, c.name AS car, ROW_NUMBER() OVER (PARTITION BY l.car_id ORDER BY l.time_ms, l.id) AS rn
          FROM laps l JOIN cars c ON c.id=l.car_id
        ) WHERE rn=1 ORDER BY time_ms LIMIT ?`, limit + 1);
  c.header('Cache-Control', 'public, max-age=10');
  return c.json({ rows: rows.slice(0, limit), more: rows.length > limit });
});

// ───────────── Convenios ─────────────
app.get('/api/agreements', async (c) => {
  c.header('Cache-Control', 'public, max-age=15');
  return c.json({ agreements: await all(c.env, 'SELECT id,name,description FROM agreements ORDER BY name COLLATE NOCASE') });
});
app.post('/api/admin/agreements', needEncargado, async (c) => {
  const b = await c.req.json();
  const name = str(b.name, 60), description = str(b.description, 300);
  if (!name) return c.json({ error: 'Pon el nombre del local' }, 400);
  if (await one(c.env, 'SELECT 1 x FROM agreements WHERE lower(name)=lower(?)', name)) return c.json({ error: 'Ese local ya tiene convenio' }, 400);
  await run(c.env, 'INSERT INTO agreements(name,description,created_at) VALUES(?,?,?)', name, description, now());
  await log(c, 'admin', `🤝 **${c.get('user').display}** ha añadido el convenio con **${name}**.`);
  return c.json({ ok: true });
});
app.patch('/api/admin/agreements/:id', needEncargado, async (c) => {
  const b = await c.req.json();
  const name = str(b.name, 60), description = str(b.description, 300);
  if (!name) return c.json({ error: 'Pon el nombre del local' }, 400);
  const r = await run(c.env, 'UPDATE agreements SET name=?, description=? WHERE id=?', name, description, c.req.param('id'));
  if (!r.meta.changes) return c.json({ error: 'No existe' }, 404);
  await log(c, 'admin', `🤝 **${c.get('user').display}** ha editado el convenio con **${name}**.`);
  return c.json({ ok: true });
});
app.delete('/api/admin/agreements/:id', needEncargado, async (c) => {
  const a = await one(c.env, 'SELECT name FROM agreements WHERE id=?', c.req.param('id'));
  if (!a) return c.json({ error: 'No existe' }, 404);
  await run(c.env, 'DELETE FROM agreements WHERE id=?', c.req.param('id'));
  await log(c, 'admin', `🤝 **${c.get('user').display}** ha quitado el convenio con **${a.name}**.`);
  return c.json({ ok: true });
});

function blobResponse(row, field, typeField) {
  if (!row || !row[field]) return new Response('No encontrado', { status: 404 });
  const bin = atob(row[field]);
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  return new Response(bytes, { headers: { 'Content-Type': row[typeField], 'Cache-Control': 'public, max-age=86400' } });
}
app.get('/api/events/:id/poster', async (c) => blobResponse(await one(c.env, 'SELECT poster, poster_type FROM events WHERE id=?', c.req.param('id')), 'poster', 'poster_type'));
app.get('/api/cars/:id/photo', async (c) => blobResponse(await one(c.env, 'SELECT photo, photo_type FROM cars WHERE id=?', c.req.param('id')), 'photo', 'photo_type'));

// ───────────── Subida de imágenes (base64 en D1) ─────────────
const IMG_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
async function readImage(file) {
  if (!file || typeof file === 'string' || !file.size) return null;
  if (!IMG_TYPES.includes(file.type)) throw new HttpErr('La imagen debe ser JPG, PNG o WebP');
  if (file.size > 1_200_000) throw new HttpErr('La imagen es demasiado grande (máx. 1,2 MB)');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { data: btoa(bin), type: file.type };
}
class HttpErr extends Error {}
app.onError((err, c) => {
  if (err instanceof HttpErr) return c.json({ error: err.message }, 400);
  console.error(err);
  return c.json({ error: 'Error interno' }, 500);
});

// ───────────── Fichaje ─────────────
async function hoursOf(env, uid) {
  const r = await one(env, `SELECT COALESCE((SELECT SUM(COALESCE(end_at,?) - start_at) FROM shifts s WHERE s.user_id=u.id AND s.start_at>=u.hours_since),0) + u.adjust_seconds AS seconds
                            FROM users u WHERE u.id=?`, now(), uid);
  return Math.max(0, r?.seconds || 0);
}

app.get('/api/shift', needEmp, async (c) => {
  const u = c.get('user');
  const mine = await one(c.env, 'SELECT id,start_at FROM shifts WHERE user_id=? AND end_at IS NULL ORDER BY id DESC LIMIT 1', u.id);
  const history = await all(c.env, 'SELECT id,start_at,end_at,forced FROM shifts WHERE user_id=? ORDER BY id DESC LIMIT 15', u.id);
  return c.json({ current: mine, seconds: await hoursOf(c.env, u.id), history, onDuty: await onDuty(c.env), now: now() });
});

app.post('/api/shift/start', needEmp, async (c) => {
  const u = c.get('user');
  const open = await one(c.env, 'SELECT id,start_at FROM shifts WHERE user_id=? AND end_at IS NULL', u.id);
  if (open) {
    if (now() - open.start_at < STALE_SHIFT) return c.json({ error: 'Ya tienes un turno abierto' }, 400);
    await run(c.env, 'UPDATE shifts SET end_at=start_at, forced=1 WHERE id=?', open.id); // turno olvidado: no suma horas
  }
  await run(c.env, 'INSERT INTO shifts(user_id,start_at) VALUES(?,?)', u.id, now());
  await log(c, 'fichajes', `🟢 **${u.display}** ha fichado la entrada.`);
  return c.json({ ok: true });
});

app.post('/api/shift/end', needEmp, async (c) => {
  const u = c.get('user');
  const open = await one(c.env, 'SELECT id,start_at FROM shifts WHERE user_id=? AND end_at IS NULL', u.id);
  if (!open) return c.json({ error: 'No tienes ningún turno abierto' }, 400);
  const end = now();
  await run(c.env, 'UPDATE shifts SET end_at=? WHERE id=?', end, open.id);
  await log(c, 'fichajes', `🔴 **${u.display}** ha fichado la salida (${fmtDur(end - open.start_at)}).`);
  return c.json({ ok: true });
});

const fmtDur = (s) => `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}min`;

// ───────────── Coches ─────────────
app.get('/api/cars', needEmp, async (c) => {
  const cars = await all(c.env, `SELECT c.id,c.name,c.quantity,c.broken,c.photo_url,(c.photo IS NOT NULL) AS has_photo,c.updated_at,
      (SELECT time_ms FROM laps WHERE car_id=c.id ORDER BY time_ms LIMIT 1) AS best_ms,
      (SELECT driver FROM laps WHERE car_id=c.id ORDER BY time_ms LIMIT 1) AS best_driver
    FROM cars c ORDER BY c.name`);
  return c.json({ cars });
});

// Marcar una unidad como averiada (+1) o reparada (-1)
app.post('/api/cars/:id/broken', needEmp, async (c) => {
  const u = c.get('user');
  const id = int(c.req.param('id'));
  const { delta, note } = await c.req.json();
  const d = delta > 0 ? 1 : -1;
  const car = await one(c.env, 'SELECT name FROM cars WHERE id=?', id);
  if (!car) return c.json({ error: 'Coche no encontrado' }, 404);
  const r = await run(c.env, 'UPDATE cars SET broken=broken+?, updated_at=? WHERE id=? AND broken+?>=0 AND broken+?<=quantity', d, now(), id, d, d);
  if (!r.meta.changes) return c.json({ error: d > 0 ? 'Ya están todas las unidades averiadas' : 'No hay unidades averiadas' }, 400);
  const n = str(note, 200);
  await log(c, 'coches', d > 0 ? `🔧 **${u.display}** ha marcado un **${car.name}** como averiado${n ? ` — ${n}` : ''}.` : `✅ **${u.display}** ha marcado un **${car.name}** como reparado${n ? ` — ${n}` : ''}.`);
  return c.json({ ok: true });
});

// ───────────── Tiempos ─────────────
function parseLap(v) {
  const m = String(v).trim().match(/^(?:(\d{1,2}):)?(\d{1,3})(?:[.,](\d{1,3}))?$/);
  if (!m) return null;
  const ms = (int(m[1]) * 60 + int(m[2])) * 1000 + int((m[3] || '0').padEnd(3, '0'));
  return ms >= 1000 && ms <= 30 * 60 * 1000 ? ms : null;
}
const fmtLap = (ms) => { const m = Math.floor(ms / 60000); const s = ((ms % 60000) / 1000).toFixed(3).replace('.', ','); return m ? `${m}:${s.padStart(6, '0')}` : s; };

app.get('/api/laps', needEmp, async (c) => c.json({
  laps: await all(c.env, `SELECT l.id,l.driver,l.time_ms,l.created_at,c.name AS car,COALESCE(u.nick,u.name,u.username) AS by_name
    FROM laps l JOIN cars c ON c.id=l.car_id LEFT JOIN users u ON u.id=l.user_id ORDER BY l.id DESC LIMIT 40`),
}));

app.post('/api/laps', needEmp, async (c) => {
  const u = c.get('user');
  const b = await c.req.json();
  const car = await one(c.env, 'SELECT id,name,(SELECT MIN(time_ms) FROM laps WHERE car_id=cars.id) AS best FROM cars WHERE id=?', int(b.car_id));
  const ms = parseLap(b.time);
  const driver = str(b.driver, 40);
  if (!car) return c.json({ error: 'Elige un coche' }, 400);
  if (!driver) return c.json({ error: 'Pon el nombre del piloto' }, 400);
  if (!ms) return c.json({ error: 'Tiempo no válido. Ejemplos: 16,385 · 1:02,345' }, 400);
  await run(c.env, 'INSERT INTO laps(car_id,driver,time_ms,user_id,created_at) VALUES(?,?,?,?,?)', car.id, driver, ms, u.id, now());
  const record = car.best == null || ms < car.best;
  await log(c, 'tiempos', `⏱️ **${driver}** — ${fmtLap(ms)} con **${car.name}**${record ? ' 🏆 **¡nuevo récord del coche!**' : ''} (registrado por ${u.display}).`);
  return c.json({ ok: true, record });
});

app.delete('/api/laps/:id', needEncargado, async (c) => {
  const l = await one(c.env, 'SELECT l.driver,l.time_ms,c.name car FROM laps l JOIN cars c ON c.id=l.car_id WHERE l.id=?', c.req.param('id'));
  if (!l) return c.json({ error: 'No existe' }, 404);
  await run(c.env, 'DELETE FROM laps WHERE id=?', c.req.param('id'));
  await log(c, 'tiempos', `🗑️ **${c.get('user').display}** ha borrado el tiempo de ${l.driver} (${fmtLap(l.time_ms)} con ${l.car}).`);
  return c.json({ ok: true });
});

// ───────────── Inventario ─────────────
app.get('/api/inventory', needEmp, async (c) => c.json({
  items: await all(c.env, 'SELECT id,name,category,qty FROM items ORDER BY category,name'),
  moves: await all(c.env, `SELECT m.id,m.delta,m.note,m.created_at,i.name AS item,COALESCE(u.nick,u.name,u.username) AS by_name
    FROM item_moves m JOIN items i ON i.id=m.item_id LEFT JOIN users u ON u.id=m.user_id ORDER BY m.id DESC LIMIT 30`),
}));

app.post('/api/inventory/move', needEmp, async (c) => {
  const u = c.get('user');
  const b = await c.req.json();
  const delta = int(b.delta);
  const item = await one(c.env, 'SELECT id,name FROM items WHERE id=?', int(b.item_id));
  if (!item) return c.json({ error: 'Objeto no encontrado' }, 404);
  if (!delta || Math.abs(delta) > 100000) return c.json({ error: 'Cantidad no válida' }, 400);
  const r = await run(c.env, 'UPDATE items SET qty=qty+? WHERE id=? AND qty+?>=0', delta, item.id, delta);
  if (!r.meta.changes) return c.json({ error: 'No hay suficiente stock' }, 400);
  const note = str(b.note, 200);
  await run(c.env, 'INSERT INTO item_moves(item_id,user_id,delta,note,created_at) VALUES(?,?,?,?,?)', item.id, u.id, delta, note, now());
  await log(c, 'inventario', `📦 **${u.display}** ${delta > 0 ? 'ha añadido' : 'ha sacado'} **${Math.abs(delta)}× ${item.name}**${note ? ` — ${note}` : ''}.`);
  return c.json({ ok: true });
});

// ───────────── Tickets (web + canal privado de Discord) ─────────────
const TICKET_STATES = ['abierto', 'cerrado'];
const TICKET_CATS = {
  soporte: { label: 'Soporte', emoji: '💬', desc: 'Dudas, incidencias o quejas.' },
  reserva: { label: 'Reservas', emoji: '🏁', desc: 'Reservar pista, coches o plaza en un evento.' },
};
const discordApi = (env) => env.DISCORD_API || DISCORD;
const siteOf = (env) => (env.PUBLIC_URL || '').replace(/\/+$/, '');
const slug = (s) => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20) || 'usuario';
const P_VIEW = 1 << 10, P_SEND = 1 << 11, P_EMBED = 1 << 14, P_HISTORY = 1 << 16;

// Solo ven el canal: jefe, encargado, el bot y (si está en el servidor) quien abrió el ticket
const channelOverwrites = (env, ownerId) => [
  { id: env.DISCORD_GUILD_ID, type: 0, allow: '0', deny: String(P_VIEW) },
  { id: env.ROLE_JEFE, type: 0, allow: String(P_VIEW | P_SEND | P_HISTORY), deny: '0' },
  { id: env.ROLE_ENCARGADO, type: 0, allow: String(P_VIEW | P_SEND | P_HISTORY), deny: '0' },
  { id: env.DISCORD_CLIENT_ID, type: 1, allow: String(P_VIEW | P_SEND | P_EMBED | P_HISTORY), deny: '0' },
  ...(ownerId ? [{ id: ownerId, type: 1, allow: String(P_VIEW | P_SEND | P_HISTORY), deny: '0' }] : []),
];

async function ticketCategory(env, fresh) {
  if (!fresh) {
    const have = await one(env, "SELECT value FROM settings WHERE key='ticketcat'");
    if (have) return have.value;
  }
  const cat = await bot(env, 'POST', `/guilds/${env.DISCORD_GUILD_ID}/channels`, { name: 'TICKETS', type: 4, permission_overwrites: channelOverwrites(env, null) });
  await run(env, "INSERT INTO settings(key,value) VALUES('ticketcat',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", cat.id);
  return cat.id;
}

async function createTicketChannel(env, t, owner) {
  if (!env.DISCORD_BOT_TOKEN) return null;
  const cat = TICKET_CATS[t.category] || TICKET_CATS.soporte;
  const name = `${t.category}-${String(t.id).padStart(4, '0')}-${slug(owner.display)}`;
  const make = async (withOwner, fresh) => bot(env, 'POST', `/guilds/${env.DISCORD_GUILD_ID}/channels`, {
    name, type: 0, parent_id: await ticketCategory(env, fresh), topic: `Ticket #${t.id} · ${t.subject}`.slice(0, 1000),
    permission_overwrites: channelOverwrites(env, withOwner ? owner.id : null),
  });
  let ch, ownerIn = true;
  try { ch = await make(true, false); }
  catch {
    ownerIn = false; // puede que la persona no esté en el servidor, o que la categoría ya no exista
    try { ch = await make(false, false); } catch { ch = await make(false, true); }
  }
  await run(env, 'UPDATE tickets SET channel_id=? WHERE id=?', ch.id, t.id);
  const site = siteOf(env);
  const msg = await bot(env, 'POST', `/channels/${ch.id}/messages`, {
    content: `${ownerIn ? `<@${owner.id}> ` : ''}<@&${env.ROLE_ENCARGADO}> <@&${env.ROLE_JEFE}>`,
    allowed_mentions: { users: ownerIn ? [owner.id] : [], roles: [env.ROLE_ENCARGADO, env.ROLE_JEFE] },
    embeds: [{
      title: `${cat.emoji} Ticket #${t.id} · ${t.subject}`.slice(0, 256), description: t.body.slice(0, 3500), color: 0x1f7bff,
      fields: [{ name: 'Abierto por', value: owner.display, inline: true }, { name: 'Tipo', value: cat.label, inline: true }, { name: 'Desde', value: t.source === 'discord' ? 'Discord' : 'La web', inline: true }],
      footer: { text: `Escribe aquí o responde desde ${site || 'la web'}: la conversación va en los dos sitios.` },
    }],
    components: [{ type: 1, components: [{ type: 2, style: 4, label: 'Cerrar ticket', emoji: { name: '🔒' }, custom_id: `ticket:close:${t.id}` }] }],
  });
  await run(env, 'UPDATE tickets SET last_msg_id=?, synced_at=? WHERE id=?', msg.id, now(), t.id);
  return ch.id;
}

// Crea el ticket, su primer mensaje y el canal de Discord. Lo usan la web y los botones de Discord.
async function openTicket(env, wait, owner, { subject, body, category, source }) {
  if (!TICKET_CATS[category]) category = 'soporte';
  const open = await one(env, "SELECT COUNT(*) n FROM tickets WHERE user_id=? AND status='abierto'", owner.id);
  if (open.n >= 5) throw new HttpErr('Ya tienes 5 tickets abiertos');
  const t = now();
  const r = await run(env, 'INSERT INTO tickets(user_id,subject,category,created_at,updated_at) VALUES(?,?,?,?,?)', owner.id, subject, category, t, t);
  const id = r.meta.last_row_id;
  await run(env, 'INSERT INTO ticket_messages(ticket_id,user_id,body,created_at,source) VALUES(?,?,?,?,?)', id, owner.id, body, t, source);
  let channel_id = null;
  try { channel_id = await createTicketChannel(env, { id, subject, category, body, source }, owner); }
  catch (e) { console.error('canal de ticket:', e.message); }
  await logTo(env, wait, 'tickets', `🎫 Nuevo ticket **#${id}** (${TICKET_CATS[category].label}) de **${owner.display}**: ${subject}${channel_id ? ` → <#${channel_id}>` : ''}`, owner);
  return { id, channel_id };
}

// Trae a la web los mensajes nuevos escritos en el canal de Discord
async function syncTicket(env, t) {
  if (!t.channel_id || !env.DISCORD_BOT_TOKEN) return 0;
  const msgs = await bot(env, 'GET', `/channels/${t.channel_id}/messages?limit=100&after=${t.last_msg_id || '0'}`);
  if (!msgs.length) { await run(env, 'UPDATE tickets SET synced_at=? WHERE id=?', now(), t.id); return 0; }
  msgs.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  let added = 0;
  for (const m of msgs) {
    if (m.author.bot || (m.type !== 0 && m.type !== 19)) continue;
    let body = (m.content || '').trim();
    for (const a of m.attachments || []) body += `${body ? '\n' : ''}📎 ${a.url}`;
    body = body.slice(0, 2000);
    if (!body) continue;
    await ensureDiscordUser(env, m.author);
    const r = await run(env, 'INSERT OR IGNORE INTO ticket_messages(ticket_id,user_id,body,created_at,discord_msg_id,source) VALUES(?,?,?,?,?,?)',
      t.id, m.author.id, body, Math.floor(Date.parse(m.timestamp) / 1000) || now(), m.id, 'discord');
    added += r.meta.changes;
  }
  await run(env, 'UPDATE tickets SET last_msg_id=?, synced_at=?, updated_at=CASE WHEN ?>0 THEN ? ELSE updated_at END WHERE id=?', msgs[msgs.length - 1].id, now(), added, now(), t.id);
  return added;
}

async function ensureDiscordUser(env, author) {
  if (await one(env, 'SELECT id FROM users WHERE id=?', author.id)) return;
  let role = null, nick = null;
  try {
    const m = await bot(env, 'GET', `/guilds/${env.DISCORD_GUILD_ID}/members/${author.id}`);
    role = roleFromDiscord(env, m.roles); nick = m.nick || null;
  } catch { /* no está en el servidor */ }
  await upsertUser(env, { id: author.id, username: author.username, name: author.global_name, nick, avatar: author.avatar, role });
}

async function syncOpenTickets(env) {
  const rows = await all(env, "SELECT * FROM tickets WHERE status='abierto' AND channel_id IS NOT NULL ORDER BY synced_at LIMIT 8");
  for (const t of rows) { try { await syncTicket(env, t); } catch (e) { console.error('sync', t.id, e.message); } }
}

// Lo que la web manda al canal va siempre como un embed pequeño
const avatarUrl = (u) => (u?.avatar && /^\d+$/.test(u.id) ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=64` : undefined);
async function relayToChannel(env, t, embed) {
  if (!t.channel_id || !env.DISCORD_BOT_TOKEN) return null;
  try { return await bot(env, 'POST', `/channels/${t.channel_id}/messages`, { embeds: [embed], allowed_mentions: { parse: [] } }); }
  catch (e) { console.error('relay:', e.message); return null; }
}

const channelUrl = (env, id) => `https://discord.com/channels/${env.DISCORD_GUILD_ID}/${id}`;

app.post('/api/tickets', needLogin, async (c) => {
  const b = await c.req.json();
  const subject = str(b.subject, 100), body = str(b.body, 2000);
  if (!subject || !body) return c.json({ error: 'Rellena asunto y mensaje' }, 400);
  const r = await openTicket(c.env, (p) => c.executionCtx.waitUntil(p), c.get('user'), { subject, body, category: b.category, source: 'web' });
  return c.json({ ok: true, id: r.id });
});

app.get('/api/tickets', needLogin, async (c) => {
  const u = c.get('user');
  const staff = u.level >= 1;
  const all_ = staff && c.req.query('all');
  const rows = await all(c.env, `SELECT t.id,t.subject,t.status,t.category,t.created_at,t.updated_at,COALESCE(x.nick,x.name,x.username) AS owner
      FROM tickets t JOIN users x ON x.id=t.user_id ${all_ ? '' : 'WHERE t.user_id=?'} ORDER BY (t.status='abierto') DESC, t.updated_at DESC LIMIT 100`,
    ...(all_ ? [] : [u.id]));
  return c.json({ tickets: rows });
});

async function ticketFor(c) {
  const u = c.get('user');
  const t = await one(c.env, 'SELECT t.*,COALESCE(x.nick,x.name,x.username) AS owner FROM tickets t JOIN users x ON x.id=t.user_id WHERE t.id=?', c.req.param('id'));
  if (!t || (t.user_id !== u.id && u.level < 1)) return null;
  return t;
}

app.get('/api/tickets/:id', needLogin, async (c) => {
  let t = await ticketFor(c);
  if (!t) return c.json({ error: 'No encontrado' }, 404);
  if (t.channel_id && t.status === 'abierto') {
    try { if (await syncTicket(c.env, t)) t = await ticketFor(c); } catch (e) { console.error('sync', e.message); }
  }
  const messages = await all(c.env, `SELECT m.id,m.body,m.created_at,m.user_id,m.source,COALESCE(u.nick,u.name,u.username) AS name,u.avatar,u.discord_role,u.role_override
      FROM ticket_messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.ticket_id=? ORDER BY m.created_at, m.id`, t.id);
  const { channel_id, last_msg_id, synced_at, ...ticket } = t;
  return c.json({
    ticket: { ...ticket, discord_url: channel_id ? channelUrl(c.env, channel_id) : null },
    messages: messages.map((m) => ({ ...m, name: m.name || 'Usuario', staff: !!(m.role_override ? m.role_override !== 'ninguno' : m.discord_role), discord_role: undefined, role_override: undefined })),
  });
});

app.post('/api/tickets/:id/messages', needLogin, async (c) => {
  const u = c.get('user');
  const t = await ticketFor(c);
  if (!t) return c.json({ error: 'No encontrado' }, 404);
  if (t.status === 'cerrado') return c.json({ error: 'El ticket está cerrado' }, 400);
  const body = str((await c.req.json()).body, 2000);
  if (!body) return c.json({ error: 'Escribe un mensaje' }, 400);
  const r = await run(c.env, 'INSERT INTO ticket_messages(ticket_id,user_id,body,created_at,source) VALUES(?,?,?,?,?)', t.id, u.id, body, now(), 'web');
  await run(c.env, 'UPDATE tickets SET updated_at=? WHERE id=?', now(), t.id);
  const staff = u.level >= 1;
  const sent = await relayToChannel(c.env, t, {
    author: { name: `${u.display}${staff ? ' · equipo' : ''}`, icon_url: avatarUrl(u) },
    description: body.slice(0, 2000), color: staff ? 0x1f7bff : 0xa6b1cf,
    footer: { text: 'Enviado desde la web' }, timestamp: new Date().toISOString(),
  });
  if (sent) await run(c.env, 'UPDATE ticket_messages SET discord_msg_id=? WHERE id=?', sent.id, r.meta.last_row_id);
  await log(c, 'tickets', `💬 **${u.display}** ha respondido en el ticket **#${t.id}** (${t.subject}).`);
  return c.json({ ok: true });
});

async function setTicketStatus(env, wait, t, status, who) {
  await run(env, 'UPDATE tickets SET status=?, updated_at=? WHERE id=?', status, now(), t.id);
  await relayToChannel(env, t, {
    description: status === 'cerrado' ? `🔒 **${who.display}** ha cerrado el ticket.` : `🔓 **${who.display}** ha reabierto el ticket.`,
    color: status === 'cerrado' ? 0xff6b7d : 0x4be08f,
  });
  await logTo(env, wait, 'tickets', `${status === 'cerrado' ? '🔒' : '🔓'} **${who.display}** ha ${status === 'cerrado' ? 'cerrado' : 'reabierto'} el ticket **#${t.id}** (${t.subject}).`, who);
}

app.patch('/api/tickets/:id', needLogin, async (c) => {
  const t = await ticketFor(c);
  if (!t) return c.json({ error: 'No encontrado' }, 404);
  const status = (await c.req.json()).status;
  if (!TICKET_STATES.includes(status)) return c.json({ error: 'Estado no válido' }, 400);
  await setTicketStatus(c.env, (p) => c.executionCtx.waitUntil(p), t, status, c.get('user'));
  return c.json({ ok: true });
});

// ───────────── Discord: botones, formulario y cierre ─────────────
function hexBytes(h) { return Uint8Array.from(h.match(/.{2}/g).map((b) => parseInt(b, 16))); }
async function verifyDiscord(env, req, raw) {
  const sig = req.headers.get('x-signature-ed25519'), ts = req.headers.get('x-signature-timestamp');
  if (!sig || !ts || !env.DISCORD_PUBLIC_KEY) return false;
  try {
    const key = await crypto.subtle.importKey('raw', hexBytes(env.DISCORD_PUBLIC_KEY), { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify('Ed25519', key, hexBytes(sig), enc.encode(ts + raw));
  } catch (e) { console.error('verify:', e.message); return false; }
}

const ticketModal = (cat) => ({
  type: 9,
  data: {
    custom_id: `ticket:modal:${cat}`, title: `Nuevo ticket · ${TICKET_CATS[cat].label}`,
    components: [
      { type: 1, components: [{ type: 4, custom_id: 'subject', label: 'Asunto', style: 1, min_length: 3, max_length: 100, required: true }] },
      { type: 1, components: [{ type: 4, custom_id: 'body', label: 'Cuéntanos qué necesitas', style: 2, min_length: 3, max_length: 1500, required: true }] },
    ],
  },
});

app.post('/discord/interactions', async (c) => {
  const env = c.env;
  const raw = await c.req.text();
  if (!(await verifyDiscord(env, c.req.raw, raw))) return c.text('Firma no válida', 401);
  const it = JSON.parse(raw);
  if (it.type === 1) return c.json({ type: 1 });
  const eph = (content) => c.json({ type: 4, data: { content, flags: 64 } });
  const du = it.member?.user || it.user;
  if (!du) return eph('No he podido identificarte.');
  const wait = (p) => c.executionCtx.waitUntil(p);
  const role = roleFromDiscord(env, it.member?.roles || []);
  const who = { id: du.id, display: it.member?.nick || du.global_name || du.username };

  if (it.type === 3) { // botón
    const id = it.data.custom_id || '';
    if (id.startsWith('ticket:new:')) {
      const cat = id.slice('ticket:new:'.length);
      return TICKET_CATS[cat] ? c.json(ticketModal(cat)) : eph('Botón desconocido.');
    }
    if (id.startsWith('ticket:close:')) {
      const t = await one(env, 'SELECT * FROM tickets WHERE id=?', int(id.slice('ticket:close:'.length)));
      if (!t) return eph('Ese ticket ya no existe.');
      if (t.user_id !== du.id && (role ? LEVEL[role] : 0) < LEVEL.encargado) return eph('Solo quien lo abrió o un encargado puede cerrarlo.');
      if (t.status === 'cerrado') return eph('Ese ticket ya está cerrado.');
      await setTicketStatus(env, wait, t, 'cerrado', who);
      return eph('Ticket cerrado. Puedes reabrirlo desde la web.');
    }
  }

  if (it.type === 5 && (it.data.custom_id || '').startsWith('ticket:modal:')) { // formulario enviado
    const cat = it.data.custom_id.slice('ticket:modal:'.length);
    const v = {};
    for (const row of it.data.components || []) for (const comp of row.components || []) v[comp.custom_id] = comp.value;
    const subject = str(v.subject, 100), body = str(v.body, 2000);
    if (!TICKET_CATS[cat] || !subject || !body) return eph('Faltan datos del ticket.');
    wait((async () => {
      let content;
      try {
        await upsertUser(env, { id: du.id, username: du.username, name: du.global_name, nick: it.member?.nick, avatar: du.avatar, role });
        const r = await openTicket(env, wait, who, { subject, body, category: cat, source: 'discord' });
        const site = siteOf(env);
        content = r.channel_id
          ? `✅ Ticket **#${r.id}** creado: <#${r.channel_id}>\nTambién puedes seguirlo y responder desde ${site || 'la web'}.`
          : `✅ Ticket **#${r.id}** creado, pero no he podido abrir el canal. Sigue la conversación en ${site || 'la web'}.`;
      } catch (e) {
        console.error('ticket discord:', e.message);
        content = '❌ ' + (e instanceof HttpErr ? e.message : 'No he podido crear el ticket. Prueba desde la web.');
      }
      await fetch(`${discordApi(env)}/webhooks/${env.DISCORD_CLIENT_ID}/${it.token}/messages/@original`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content }),
      });
    })());
    return c.json({ type: 5, data: { flags: 64 } });
  }
  return eph('Acción no reconocida.');
});

// ───────────── Admin: coches ─────────────
async function carFields(c) {
  const f = await c.req.formData();
  const name = str(f.get('name'), 40);
  if (!name) throw new HttpErr('Pon un nombre');
  const quantity = Math.max(0, Math.min(999, int(f.get('quantity'), 1)));
  const photo_url = str(f.get('photo_url'), 500);
  if (photo_url && !/^https:\/\//i.test(photo_url)) throw new HttpErr('El enlace de la foto debe empezar por https://');
  return { name, quantity, photo_url, img: await readImage(f.get('photo')), removePhoto: f.get('remove_photo') === '1' };
}

app.post('/api/admin/cars', needEncargado, async (c) => {
  const f = await carFields(c);
  try {
    await run(c.env, 'INSERT INTO cars(name,quantity,photo_url,photo,photo_type,updated_at) VALUES(?,?,?,?,?,?)', f.name, f.quantity, f.photo_url, f.img?.data ?? null, f.img?.type ?? null, now());
  } catch { return c.json({ error: 'Ya existe un coche con ese nombre' }, 400); }
  await log(c, 'admin', `🚗 **${c.get('user').display}** ha añadido el coche **${f.name}** (×${f.quantity}).`);
  return c.json({ ok: true });
});

app.patch('/api/admin/cars/:id', needEncargado, async (c) => {
  const id = int(c.req.param('id'));
  const f = await carFields(c);
  const cur = await one(c.env, 'SELECT name,quantity FROM cars WHERE id=?', id);
  if (!cur) return c.json({ error: 'No existe' }, 404);
  try {
    await run(c.env, 'UPDATE cars SET name=?,quantity=?,photo_url=?,broken=MIN(broken,?),updated_at=? WHERE id=?', f.name, f.quantity, f.photo_url, f.quantity, now(), id);
  } catch { return c.json({ error: 'Ya existe un coche con ese nombre' }, 400); }
  if (f.img) await run(c.env, 'UPDATE cars SET photo=?,photo_type=? WHERE id=?', f.img.data, f.img.type, id);
  else if (f.removePhoto) await run(c.env, 'UPDATE cars SET photo=NULL,photo_type=NULL WHERE id=?', id);
  await log(c, 'admin', `🚗 **${c.get('user').display}** ha editado el coche **${cur.name}**${cur.quantity !== f.quantity ? ` (unidades ${cur.quantity} → ${f.quantity})` : ''}.`);
  return c.json({ ok: true });
});

app.delete('/api/admin/cars/:id', needEncargado, async (c) => {
  const cur = await one(c.env, 'SELECT name FROM cars WHERE id=?', c.req.param('id'));
  if (!cur) return c.json({ error: 'No existe' }, 404);
  await run(c.env, 'DELETE FROM cars WHERE id=?', c.req.param('id'));
  await log(c, 'admin', `🚗 **${c.get('user').display}** ha eliminado el coche **${cur.name}** y sus tiempos.`);
  return c.json({ ok: true });
});

// ───────────── Admin: inventario (catálogo) ─────────────
app.post('/api/admin/items', needEncargado, async (c) => {
  const b = await c.req.json();
  const name = str(b.name, 60);
  if (!name) return c.json({ error: 'Pon un nombre' }, 400);
  try { await run(c.env, 'INSERT INTO items(name,category,qty,created_at) VALUES(?,?,?,?)', name, str(b.category, 40), Math.max(0, int(b.qty)), now()); }
  catch { return c.json({ error: 'Ya existe ese objeto' }, 400); }
  await log(c, 'admin', `📦 **${c.get('user').display}** ha añadido **${name}** al inventario.`);
  return c.json({ ok: true });
});

app.patch('/api/admin/items/:id', needEncargado, async (c) => {
  const b = await c.req.json();
  const cur = await one(c.env, 'SELECT name FROM items WHERE id=?', c.req.param('id'));
  if (!cur) return c.json({ error: 'No existe' }, 404);
  const name = str(b.name, 60);
  if (!name) return c.json({ error: 'Pon un nombre' }, 400);
  try { await run(c.env, 'UPDATE items SET name=?,category=? WHERE id=?', name, str(b.category, 40), c.req.param('id')); }
  catch { return c.json({ error: 'Ya existe ese objeto' }, 400); }
  await log(c, 'admin', `📦 **${c.get('user').display}** ha editado el objeto **${cur.name}**${cur.name !== name ? ` → ${name}` : ''}.`);
  return c.json({ ok: true });
});

app.delete('/api/admin/items/:id', needEncargado, async (c) => {
  const cur = await one(c.env, 'SELECT name FROM items WHERE id=?', c.req.param('id'));
  if (!cur) return c.json({ error: 'No existe' }, 404);
  await run(c.env, 'DELETE FROM items WHERE id=?', c.req.param('id'));
  await log(c, 'admin', `📦 **${c.get('user').display}** ha eliminado **${cur.name}** del inventario.`);
  return c.json({ ok: true });
});

// ───────────── Admin: eventos ─────────────
async function eventFields(c) {
  const f = await c.req.formData();
  const title = str(f.get('title'), 80);
  const starts = Date.parse(str(f.get('starts_at'), 40)); // ISO con zona, lo manda el navegador
  if (!title) throw new HttpErr('Pon un título');
  if (!Number.isFinite(starts)) throw new HttpErr('Pon fecha y hora');
  return { title, description: str(f.get('description'), 1000), location: str(f.get('location'), 80), starts_at: Math.floor(starts / 1000), img: await readImage(f.get('poster')), removePoster: f.get('remove_poster') === '1' };
}

app.get('/api/admin/events', needEncargado, async (c) => c.json({
  events: await all(c.env, 'SELECT id,title,description,location,starts_at,(poster IS NOT NULL) AS has_poster,updated_at FROM events ORDER BY starts_at DESC LIMIT 60'),
}));

app.post('/api/admin/events', needEncargado, async (c) => {
  const f = await eventFields(c);
  const t = now();
  await run(c.env, 'INSERT INTO events(title,description,location,starts_at,poster,poster_type,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
    f.title, f.description, f.location, f.starts_at, f.img?.data ?? null, f.img?.type ?? null, c.get('user').id, t, t);
  await log(c, 'eventos', `📅 **${c.get('user').display}** ha creado el evento **${f.title}** (<t:${f.starts_at}:f>).`);
  return c.json({ ok: true });
});

app.patch('/api/admin/events/:id', needEncargado, async (c) => {
  const id = int(c.req.param('id'));
  const f = await eventFields(c);
  if (!(await one(c.env, 'SELECT id FROM events WHERE id=?', id))) return c.json({ error: 'No existe' }, 404);
  await run(c.env, 'UPDATE events SET title=?,description=?,location=?,starts_at=?,updated_at=? WHERE id=?', f.title, f.description, f.location, f.starts_at, now(), id);
  if (f.img) await run(c.env, 'UPDATE events SET poster=?,poster_type=? WHERE id=?', f.img.data, f.img.type, id);
  else if (f.removePoster) await run(c.env, 'UPDATE events SET poster=NULL,poster_type=NULL WHERE id=?', id);
  await log(c, 'eventos', `📅 **${c.get('user').display}** ha editado el evento **${f.title}**.`);
  return c.json({ ok: true });
});

app.delete('/api/admin/events/:id', needEncargado, async (c) => {
  const cur = await one(c.env, 'SELECT title FROM events WHERE id=?', c.req.param('id'));
  if (!cur) return c.json({ error: 'No existe' }, 404);
  await run(c.env, 'DELETE FROM events WHERE id=?', c.req.param('id'));
  await log(c, 'eventos', `📅 **${c.get('user').display}** ha borrado el evento **${cur.title}**.`);
  return c.json({ ok: true });
});

// ───────────── Admin: personas y horas ─────────────
app.get('/api/admin/users', needEncargado, async (c) => {
  const rows = await all(c.env, `SELECT u.id,u.username,COALESCE(u.nick,u.name,u.username) AS name,u.avatar,u.discord_role,u.role_override,u.last_login,
      COALESCE((SELECT SUM(COALESCE(end_at,?) - start_at) FROM shifts s WHERE s.user_id=u.id AND s.start_at>=u.hours_since),0) + u.adjust_seconds AS seconds,
      EXISTS(SELECT 1 FROM shifts s WHERE s.user_id=u.id AND s.end_at IS NULL AND s.start_at>?) AS on_duty
    FROM users u WHERE u.discord_role IS NOT NULL OR u.role_override IS NOT NULL ORDER BY u.last_login DESC`, now(), now() - STALE_SHIFT);
  return c.json({ users: rows.map((r) => ({ ...r, seconds: Math.max(0, r.seconds), role: r.role_override ? (r.role_override === 'ninguno' ? null : r.role_override) : r.discord_role })) });
});

app.patch('/api/admin/users/:id', needJefe, async (c) => {
  const v = str((await c.req.json()).role, 20);
  if (v && !(v in LEVEL)) return c.json({ error: 'Rol no válido' }, 400);
  const u = await one(c.env, 'SELECT COALESCE(nick,name,username) n FROM users WHERE id=?', c.req.param('id'));
  if (!u) return c.json({ error: 'No existe' }, 404);
  if (c.req.param('id') === c.get('user').id) return c.json({ error: 'No puedes cambiar tu propio rol' }, 400);
  await run(c.env, 'UPDATE users SET role_override=? WHERE id=?', v || null, c.req.param('id'));
  await log(c, 'admin', `🛡️ **${c.get('user').display}** ha puesto el rol de **${u.n}** en: ${v ? ROLE_LABEL[v] || 'sin acceso' : 'el que tenga en Discord'}.`);
  return c.json({ ok: true });
});

app.post('/api/admin/users/:id/hours', needEncargado, async (c) => {
  const b = await c.req.json();
  const u = await one(c.env, 'SELECT id,COALESCE(nick,name,username) n FROM users WHERE id=?', c.req.param('id'));
  if (!u) return c.json({ error: 'No existe' }, 404);
  if (b.action === 'reset') {
    await run(c.env, 'UPDATE users SET hours_since=?, adjust_seconds=0 WHERE id=?', now(), u.id);
    await log(c, 'admin', `⏳ **${c.get('user').display}** ha reiniciado las horas de **${u.n}** a 0.`);
  } else if (b.action === 'adjust') {
    const mins = int(b.minutes);
    if (!mins) return c.json({ error: 'Minutos no válidos' }, 400);
    await run(c.env, 'UPDATE users SET adjust_seconds=adjust_seconds+? WHERE id=?', mins * 60, u.id);
    await log(c, 'admin', `⏳ **${c.get('user').display}** ha ${mins > 0 ? 'sumado' : 'restado'} ${Math.abs(mins)} min a las horas de **${u.n}**.`);
  } else return c.json({ error: 'Acción no válida' }, 400);
  return c.json({ ok: true });
});

app.post('/api/admin/users/:id/endshift', needEncargado, async (c) => {
  const u = await one(c.env, 'SELECT COALESCE(nick,name,username) n FROM users WHERE id=?', c.req.param('id'));
  const r = await run(c.env, 'UPDATE shifts SET end_at=?, forced=1 WHERE user_id=? AND end_at IS NULL', now(), c.req.param('id'));
  if (!r.meta.changes) return c.json({ error: 'No tiene turno abierto' }, 400);
  await log(c, 'fichajes', `⛔ **${c.get('user').display}** ha cerrado a la fuerza el turno de **${u?.n}**.`);
  return c.json({ ok: true });
});

// ───────────── Logs y Discord ─────────────
app.get('/api/logs', needEncargado, async (c) => {
  const cat = c.req.query('category');
  const rows = await all(c.env, `SELECT id,category,user_name,message,created_at FROM logs ${cat ? 'WHERE category=?' : ''} ORDER BY id DESC LIMIT 150`, ...(cat ? [cat] : []));
  return c.json({ logs: rows });
});

app.get('/api/admin/discord', needJefe, async (c) => {
  const rows = await all(c.env, "SELECT key,value FROM settings WHERE key LIKE 'logch_%'");
  return c.json({ bot: !!c.env.DISCORD_BOT_TOKEN, channels: Object.fromEntries(rows.map((r) => [r.key.slice(6), r.value])), wanted: Object.keys(LOG_CHANNELS) });
});

// Crea la categoría y los canales privados de logs (solo Jefe y Encargado los ven)
app.post('/api/admin/discord/setup', needJefe, async (c) => {
  const env = c.env;
  if (!env.DISCORD_BOT_TOKEN) return c.json({ error: 'Falta configurar el token del bot en Cloudflare' }, 400);
  try {
    const me = await bot(env, 'GET', '/users/@me');
    const VIEW = 1 << 10, SEND = 1 << 11, EMBED = 1 << 14, HISTORY = 1 << 16;
    const overwrites = [
      { id: env.DISCORD_GUILD_ID, type: 0, allow: '0', deny: String(VIEW) },
      { id: env.ROLE_JEFE, type: 0, allow: String(VIEW | HISTORY), deny: '0' },
      { id: env.ROLE_ENCARGADO, type: 0, allow: String(VIEW | HISTORY), deny: '0' },
      { id: me.id, type: 1, allow: String(VIEW | SEND | EMBED | HISTORY), deny: '0' },
    ];
    let cat = (await one(env, "SELECT value FROM settings WHERE key='logcat'"))?.value;
    if (!cat) {
      cat = (await bot(env, 'POST', `/guilds/${env.DISCORD_GUILD_ID}/channels`, { name: 'LOGS SPEEDWAY', type: 4, permission_overwrites: overwrites })).id;
      await run(env, "INSERT INTO settings(key,value) VALUES('logcat',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", cat);
    }
    for (const [key, name] of Object.entries(LOG_CHANNELS)) {
      const have = await one(env, 'SELECT value FROM settings WHERE key=?', 'logch_' + key);
      if (have) continue;
      const ch = await bot(env, 'POST', `/guilds/${env.DISCORD_GUILD_ID}/channels`, { name, type: 0, parent_id: cat, permission_overwrites: overwrites });
      await run(env, 'INSERT INTO settings(key,value) VALUES(?,?)', 'logch_' + key, ch.id);
      await bot(env, 'POST', `/channels/${ch.id}/messages`, { content: '✅ Canal de logs de la web conectado.' });
    }
  } catch (e) {
    console.error(e);
    return c.json({ error: 'Discord ha rechazado la petición: ' + e.message }, 502);
  }
  await log(c, 'admin', `🛡️ **${c.get('user').display}** ha configurado los canales de logs.`);
  return c.json({ ok: true });
});

// Canales de texto del servidor (para elegir dónde publicar el panel de tickets)
app.get('/api/admin/discord/channels', needJefe, async (c) => {
  if (!c.env.DISCORD_BOT_TOKEN) return c.json({ error: 'Falta configurar el token del bot' }, 400);
  try {
    const chs = await bot(c.env, 'GET', `/guilds/${c.env.DISCORD_GUILD_ID}/channels`);
    return c.json({ channels: chs.filter((x) => x.type === 0).sort((a, b) => a.position - b.position).map((x) => ({ id: x.id, name: x.name })) });
  } catch (e) { return c.json({ error: 'Discord ha rechazado la petición: ' + e.message }, 502); }
});

// Publica el embed con los dos botones. channel_id = 'new' crea un canal público de solo lectura.
app.post('/api/admin/discord/ticket-panel', needJefe, async (c) => {
  const env = c.env;
  if (!env.DISCORD_BOT_TOKEN) return c.json({ error: 'Falta configurar el token del bot' }, 400);
  let channelId = str((await c.req.json()).channel_id, 30);
  if (!channelId) return c.json({ error: 'Elige un canal' }, 400);
  try {
    if (channelId === 'new') {
      channelId = (await bot(env, 'POST', `/guilds/${env.DISCORD_GUILD_ID}/channels`, {
        name: 'abrir-ticket', type: 0, topic: 'Pulsa un botón para abrir un ticket con el equipo.',
        permission_overwrites: [
          { id: env.DISCORD_GUILD_ID, type: 0, allow: String(P_VIEW | P_HISTORY), deny: String(P_SEND) },
          { id: env.DISCORD_CLIENT_ID, type: 1, allow: String(P_VIEW | P_SEND | P_EMBED | P_HISTORY), deny: '0' },
        ],
      })).id;
    }
    const site = siteOf(env);
    const msg = await bot(env, 'POST', `/channels/${channelId}/messages`, {
      embeds: [{
        title: '🎫 Tickets · Grand Señora Speedway', color: 0x1f7bff,
        description: `Pulsa un botón, rellena el formulario y se abrirá un **canal privado** solo para ti y el equipo (encargados y jefes).\n\nTambién puedes seguir el ticket y responder desde la web${site ? `: ${site}` : ''}. La conversación se ve igual en los dos sitios.`,
        fields: Object.values(TICKET_CATS).map((k) => ({ name: `${k.emoji} ${k.label}`, value: k.desc, inline: true })),
      }],
      components: [{ type: 1, components: Object.entries(TICKET_CATS).map(([key, k], i) => ({ type: 2, style: i ? 2 : 1, label: k.label, emoji: { name: k.emoji }, custom_id: `ticket:new:${key}` })) }],
    });
    await run(env, "INSERT INTO settings(key,value) VALUES('ticketpanel',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", `${channelId}/${msg.id}`);
  } catch (e) {
    console.error(e);
    return c.json({ error: 'Discord ha rechazado la petición: ' + e.message }, 502);
  }
  await log(c, 'admin', `🎫 **${c.get('user').display}** ha publicado el panel de tickets en <#${channelId}>.`);
  return c.json({ ok: true, channel_id: channelId });
});

// ───────────── Cron: trae a la web lo escrito en Discord ─────────────
export default {
  fetch: app.fetch,
  scheduled: (event, env, ctx) => { ctx.waitUntil(syncOpenTickets(env)); },
};

