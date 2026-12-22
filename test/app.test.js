import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/worker.js';

// D1 mínimo sobre el SQLite de Node, con el esquema real.
function makeEnv(code = 'codigo-prueba') {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'));
  const prepare = (sql, args = []) => ({
    bind: (...a) => prepare(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: async () => db.prepare(sql).run(...args),
    all: async () => ({ results: db.prepare(sql).all(...args) }),
  });
  return { FAMILY_CODE: code, DB: { prepare, batch: (l) => Promise.all(l.map((s) => s.all())) } };
}

const pending = [];
let osm = { address: {} };
globalThis.fetch = async () => { if (!osm) throw new Error('caído'); return Response.json(osm); };

const call = (env, path, { body, cookie, type = 'application/json' } = {}) => worker.fetch(new Request(`https://x.test/api/${path}`, {
  method: body ? 'POST' : 'GET',
  headers: { ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': type }) },
  body: body && JSON.stringify(body),
}), env, { waitUntil: (p) => pending.push(p) });

async function enter(env, name) {
  const res = await call(env, 'login', { body: { name, code: 'codigo-prueba' } });
  assert.equal(res.status, 200);
  return res.headers.get('Set-Cookie').split(';')[0];
}
const HERE = { lat: 40.38, lng: -3.77 };
const cars = async (env, cookie) => (await (await call(env, 'state', { cookie })).json()).cars;

test('sin sesión válida no se ve ni se guarda nada', async () => {
  const env = makeEnv();
  assert.equal((await call(env, 'state')).status, 401);
  assert.equal((await call(env, 'park', { body: { car: 'polo', ...HERE } })).status, 401);
  const cookie = await enter(env, 'Ana');
  assert.equal((await call(env, 'state', { cookie: cookie.replace('Ana', 'Eva') })).status, 401);
  assert.equal((await call({ ...env, FAMILY_CODE: 'otro' }, 'state', { cookie })).status, 401);
  assert.equal((await call({ ...env, FAMILY_CODE: undefined }, 'state', { cookie })).status, 503);
});

test('bloquea tras varios códigos erróneos', async () => {
  const env = makeEnv();
  for (let i = 0; i < 8; i++) assert.equal((await call(env, 'login', { body: { name: 'A', code: 'no' } })).status, 401);
  assert.equal((await call(env, 'login', { body: { name: 'A', code: 'codigo-prueba' } })).status, 429);
});

test('lo que apunta uno lo ve el otro, por coche, y se puede deshacer', async () => {
  const env = makeEnv();
  const a = await enter(env, 'Begoña'), b = await enter(env, 'Luis');
  await call(env, 'park', { cookie: a, body: { car: 'polo', lat: 40.1, lng: -3.1 } });
  const { id } = await (await call(env, 'park', { cookie: a, body: { car: 'polo', ...HERE } })).json();
  const [polo, tucson] = await cars(env, b);
  assert.deepEqual([polo.parked.lat, polo.parked.lng, polo.parked.who], [40.38, -3.77, 'Begoña']);
  assert.equal(tucson.parked, null);
  await call(env, 'undo', { cookie: b, body: { id } });
  assert.equal((await cars(env, b))[0].parked.lat, 40.38);
  await call(env, 'undo', { cookie: a, body: { id } });
  assert.equal((await cars(env, b))[0].parked.lat, 40.1);
});

test('añade el nombre de la calle, y guarda igual si el servicio falla', async () => {
  const env = makeEnv(), cookie = await enter(env, 'Ana');
  osm = { address: { road: 'Calle Uno' } };
  await call(env, 'park', { cookie, body: { car: 'polo', ...HERE } });
  osm = null;
  await call(env, 'park', { cookie, body: { car: 'tucson', ...HERE } });
  await Promise.all(pending);
  assert.deepEqual((await cars(env, cookie)).map((c) => c.parked.place), ['Calle Uno', '']);
});

test('rechaza datos no válidos', async () => {
  const env = makeEnv(), cookie = await enter(env, 'Ana');
  assert.equal((await call(env, 'park', { cookie, body: { car: 'seat', ...HERE } })).status, 400);
  assert.equal((await call(env, 'park', { cookie, body: { car: 'polo', lat: 'x', lng: 200 } })).status, 400);
  assert.equal((await call(env, 'park', { cookie, type: 'text/plain', body: { car: 'polo', ...HERE } })).status, 415);
});
