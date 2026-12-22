import files from './files.gen.js';
import worker from './worker.js';

const TYPES = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
  png: 'image/png', webmanifest: 'application/manifest+json', txt: 'text/plain; charset=utf-8',
};
const HEADERS = {
  'Cache-Control': 'no-cache',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  // OpenStreetMap exige saber de qué web vienen las peticiones del mapa.
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Robots-Tag': 'noindex',
};

function serve(request) {
  const { pathname } = new URL(request.url);
  const path = pathname === '/' ? '/index.html' : pathname;
  if (!Object.hasOwn(files, path)) return new Response('No existe.', { status: 404 });
  const { etag, base64 } = files[path];
  const headers = { ...HEADERS, ETag: etag, 'Content-Type': TYPES[path.split('.').pop()] || 'text/plain; charset=utf-8' };
  // Cloudflare convierte el ETag en débil (W/"...") al comprimir.
  if (request.headers.get('If-None-Match')?.replace('W/', '') === etag) return new Response(null, { status: 304, headers });
  return new Response(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)), { headers });
}

export default {
  fetch: (request, env, ctx) => worker.fetch(request, { DB: env.DB, FAMILY_CODE: env.FAMILY_CODE, ASSETS: { fetch: serve } }, ctx),
};
