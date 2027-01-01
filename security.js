'use strict';
const { isIP } = require('node:net');

function validateOrigin(value, production) {
  if (!production && !value) return '';
  const url = new URL(value);
  if (url.origin !== value || !['https:', 'http:'].includes(url.protocol) ||
      (production && url.protocol !== 'https:')) {
    throw new Error('Configura PUBLIC_URL con el origen HTTPS sin ruta.');
  }
  return url.origin;
}

function headers(req, res, next) {
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'", "base-uri 'none'", "frame-ancestors 'none'",
    "object-src 'none'", "form-action 'self'", "img-src 'self' data:",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "connect-src 'self' " + (process.env.PUBLIC_URL || '').replace(/^http/, 'ws'),
  ].join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next?.();
}

function budget(limit, ms) {
  let until = 0, count = 0;
  return () => {
    const now = Date.now();
    if (now >= until) { count = 0; until = now + ms; }
    return ++count <= limit;
  };
}

function protect(io, origin) {
  // En producción únicamente NPM debe tener acceso al puerto interno.
  const clients = new Map();
  const sweep = setInterval(() => {
    for (const [ip, record] of clients) {
      if (!record.active && Date.now() - record.last > 60000) clients.delete(ip);
    }
  }, 60000);
  sweep.unref();

  io.engine.use((req, res, next) => {
    headers(req, res);
    const expected = origin || 'http://' + req.headers.host;
    const source = req.headers.origin;
    // El GET inicial de polling del mismo sitio puede omitir Origin.
    if ((source || req.headers.upgrade || req.method !== 'GET') && source !== expected)
      return next(new Error('Origen rechazado'));
    if (req._query.sid) return next();
    const ip = process.env.TRUST_NPM === '1' ? req.headers['x-real-ip'] : req.socket.remoteAddress;
    if (!isIP(ip)) return next(new Error('IP inválida'));
    let record = clients.get(ip);
    if (!record) {
      if (clients.size >= 4096) return next(new Error('Servidor ocupado'));
      record = { active: 0, connects: budget(240, 60000), create: budget(10, 60000),
        join: budget(180, 60000) };
      clients.set(ip, record);
    }
    record.last = Date.now();
    if (record.active >= 100 || io.engine.clientsCount >= 1000 || !record.connects())
      return next(new Error('Demasiadas conexiones'));
    req.limits = record;
    req.clientIp = ip;
    next();
  });
  io.engine.on('connection', conn => {
    const record = conn.request.limits;
    record.active++;
    conn.once('close', () => { record.active--; record.last = Date.now(); });
  });

  io.on('connection', socket => {
    const limits = socket.request.limits;
    const events = budget(100, 1000);
    const attempts = budget(10, 10000);
    const claims = budget(2, 3000);
    const changes = budget(10, 1000);
    const qr = budget(5, 60000);
    socket.use(([event, ...args], next) => {
      const cb = args.at(-1);
      const reject = () => {
        if (typeof cb === 'function') cb({ ok: false, error: 'Solicitud rechazada. Espera e intenta de nuevo.' });
      };
      if (!events()) return socket.disconnect(true);
      if (['host:create', 'player:create', 'host:attach', 'player:join'].includes(event)) {
        if (socket.data.role || !attempts() || !(event.endsWith(':create') ? limits.create() : limits.join()))
          return reject();
      }
      if (event === 'host:pair' && !qr()) return reject();
      if (event === 'player:claim' && !claims()) return reject();
      if (['player:reroll', 'player:choice', 'host:settings'].includes(event) && !changes()) return reject();
      next();
    });
  });
}
module.exports = { validateOrigin, headers, protect };
