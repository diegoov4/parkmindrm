export const CARS = [
  { id: 'polo', name: 'Polo', brand: 'Volkswagen' },
  { id: 'tucson', name: 'Tucson', brand: 'Hyundai' },
];

// Dónde se abre el mapa si no hay GPS ni coches apuntados: barrio de Las Águilas.
const AREA = { lat: 40.3816, lng: -3.7744 };

const YEAR = 365 * 24 * 3600;
const FAIL_WINDOW = 15 * 60 * 1000;
const MAX_FAILS_IP = 8;
const MAX_FAILS_TOTAL = 40;

const json = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
const fail = (status, error) => json({ error }, status);
const clean = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

const enc = new TextEncoder();
async function hmac(secret, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function same(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// La sesión es "nombre.caducidad.firma"; al cambiar FAMILY_CODE se cierran todas.
async function makeSession(secret, name) {
  const body = `${encodeURIComponent(name)}.${Date.now() + YEAR * 1000}`;
  return `${body}.${await hmac(secret, `session:${body}`)}`;
}

async function readSession(secret, request) {
  const raw = /(?:^|;\s*)pm=([^;]+)/.exec(request.headers.get('Cookie') || '')?.[1];
  if (!raw) return null;
  const cut = raw.lastIndexOf('.');
  const body = raw.slice(0, cut);
  if (!same(raw.slice(cut + 1), await hmac(secret, `session:${body}`))) return null;
  const dot = body.lastIndexOf('.');
  if (Number(body.slice(dot + 1)) < Date.now()) return null;
  return decodeURIComponent(body.slice(0, dot));
}

async function login(request, env, body) {
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const now = Date.now();
  await env.DB.prepare('DELETE FROM login_failures WHERE at < ?').bind(now - FAIL_WINDOW).run();
  const fails = await env.DB.prepare(
    'SELECT COUNT(*) AS total, COALESCE(SUM(ip = ?), 0) AS mine FROM login_failures',
  ).bind(ip).first();
  if (fails.mine >= MAX_FAILS_IP || fails.total >= MAX_FAILS_TOTAL) {
    return fail(429, 'Demasiados intentos. Espera 15 minutos.');
  }
  const name = clean(body.name, 20);
  if (!name) return fail(400, 'Escribe tu nombre.');
  const given = typeof body.code === 'string' ? body.code.trim() : '';
  const [a, b] = await Promise.all([hmac(env.FAMILY_CODE, `code:${given}`), hmac(env.FAMILY_CODE, `code:${env.FAMILY_CODE}`)]);
  if (!same(a, b)) {
    await env.DB.prepare('INSERT INTO login_failures (ip, at) VALUES (?, ?)').bind(ip, now).run();
    return fail(401, 'El código no es correcto.');
  }
  const secure = new URL(request.url).protocol === 'https:' ? ' Secure;' : '';
  return json({ ok: true }, 200, {
    'Set-Cookie': `pm=${await makeSession(env.FAMILY_CODE, name)}; Path=/; Max-Age=${YEAR}; HttpOnly;${secure} SameSite=Lax`,
  });
}

async function state(env, me) {
  const current = await env.DB.batch(
    CARS.map((c) => env.DB.prepare('SELECT * FROM parkings WHERE car = ? ORDER BY id DESC LIMIT 1').bind(c.id)),
  );
  return json({ me, area: AREA, cars: CARS.map((c, i) => ({ ...c, parked: current[i].results[0] || null })) });
}

// Nombre de la calle según OpenStreetMap. Es un extra: si falla, queda el punto del mapa.
async function nameStreet(env, id, lat, lng) {
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&accept-language=es&lat=${lat}&lon=${lng}`,
      { headers: { 'User-Agent': 'family-parking-web/1.0' }, signal: AbortSignal.timeout(5000) },
    );
    const { address = {} } = await res.json();
    const place = clean(address.road || address.pedestrian || address.square || address.neighbourhood, 60);
    if (place) await env.DB.prepare('UPDATE parkings SET place = ? WHERE id = ?').bind(place, id).run();
  } catch (err) {
    console.error('No se pudo averiguar la calle:', err.message);
  }
}

async function park(env, ctx, me, body) {
  if (!CARS.some((c) => c.id === body.car)) return fail(400, 'Coche desconocido.');
  const { lat, lng } = body;
  if (!(Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) {
    return fail(400, 'Falta la posición.');
  }
  const { id } = await env.DB.prepare(
    'INSERT INTO parkings (car, lat, lng, who, at) VALUES (?, ?, ?, ?, ?) RETURNING id',
  ).bind(body.car, lat, lng, me, Date.now()).first();
  ctx.waitUntil(nameStreet(env, id, lat, lng));
  return json({ id });
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (!env.FAMILY_CODE) return fail(503, 'Falta configurar FAMILY_CODE en el servidor.');

    let body = {};
    if (request.method !== 'GET') {
      // Exigir JSON impide que otra web envíe formularios en vuestro nombre.
      if (!request.headers.get('Content-Type')?.startsWith('application/json')) return fail(415, 'Se esperaba JSON.');
      body = await request.json().catch(() => null);
      if (!body || typeof body !== 'object') return fail(400, 'Petición no válida.');
    }

    const route = `${request.method} ${pathname}`;
    if (route === 'POST /api/login') return login(request, env, body);

    const me = await readSession(env.FAMILY_CODE, request);
    if (!me) return fail(401, 'Hay que entrar.');

    if (route === 'GET /api/state') return state(env, me);
    if (route === 'POST /api/park') return park(env, ctx, me, body);
    if (route === 'POST /api/note') {
      await env.DB.prepare('UPDATE parkings SET note = ? WHERE id = ?').bind(clean(body.note, 120), Number(body.id) || 0).run();
      return json({ ok: true });
    }
    if (route === 'POST /api/undo') {
      // Solo quien lo guardó, para no borrar por error lo que acaba de apuntar el otro.
      await env.DB.prepare('DELETE FROM parkings WHERE id = ? AND who = ?').bind(Number(body.id) || 0, me).run();
      return json({ ok: true });
    }
    return fail(404, 'No existe.');
  },
};
