import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { createApp } from '../src/index.ts';
import { evaluateAlerts } from '../src/alerts.ts';
import { evaluateMonitor } from '../src/monitor.ts';
import { openDatabase } from './sqlite.mjs';

const root = resolve(process.env.APP_ROOT || '.');
const db = openDatabase(
  resolve(process.env.DB_PATH || root + '/data/family.db'),
  root + '/apps/worker/migrations',
);
const digest = (value) => createHash('sha256').update(value).digest();
if (process.argv[2] === '--login') {
  // Only the local server operator can bootstrap the first admin or rotate a dashboard password.
  const email = (process.argv[3] || '').trim().toLowerCase();
  if (!/^[^\s:@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Error('Specify --login member@example.com');
  const secret = randomBytes(32).toString('base64url');
  db.sqlite.exec('BEGIN IMMEDIATE');
  try {
    if (!db.sqlite.prepare('SELECT id FROM members LIMIT 1').get())
      db.sqlite
        .prepare(
          "INSERT INTO members(id,email,display_name,role,created_at_ms) VALUES(?,?,?,'admin',?)",
        )
        .run(randomUUID(), email, email.split('@')[0], Date.now());
    const member = db.sqlite
      .prepare("SELECT id FROM members WHERE email=? AND status='active'")
      .get(email);
    if (!member) throw Error('Create this active member in the family dashboard first');
    db.sqlite
      .prepare(
        'INSERT INTO dashboard_logins VALUES(?,?) ON CONFLICT(member_id) DO UPDATE SET digest=excluded.digest',
      )
      .run(member.id, digest(secret).toString('hex'));
    db.sqlite.exec('COMMIT');
  } catch (e) {
    db.sqlite.exec('ROLLBACK');
    throw e;
  }
  console.log(secret);
  db.sqlite.close();
} else {
  const origin = process.env.PUBLIC_ORIGIN ? new URL(process.env.PUBLIC_ORIGIN).origin : null;
  async function authenticateDashboard(req) {
    const auth = req.headers.get('authorization') || '';
    if (!auth.startsWith('Basic ')) return null;
    const credentials = Buffer.from(auth.slice(6), 'base64').toString('utf8');
    const split = credentials.indexOf(':');
    if (split < 1) return null;
    const row = db.sqlite
      .prepare(
        "SELECT email,digest FROM dashboard_logins l JOIN members m ON m.id=l.member_id WHERE m.email=? AND m.status='active'",
      )
      .get(credentials.slice(0, split));
    if (
      !row ||
      !timingSafeEqual(digest(credentials.slice(split + 1)), Buffer.from(row.digest, 'hex'))
    )
      return null;
    return row.email;
  }
  const assets = new Hono();
  assets.use('*', serveStatic({ root: root + '/apps/web/dist' }));
  const env = { DB: db, ASSETS: { fetch: (req) => assets.fetch(req) }, authenticateDashboard };
  const app = createApp();
  const server = serve(
    {
      hostname: process.env.LISTEN_HOST || '127.0.0.1',
      port: Number(process.env.PORT || 8787),
      fetch(req) {
        const url = new URL(req.url);
        const headers = new Headers(req.headers);
        headers.delete('cf-connecting-ip');
        // Use the explicitly configured public origin for same-origin writes behind a TLS proxy.
        const target = origin ? origin + url.pathname + url.search : url.href;
        const request = new Request(target, {
          method: req.method,
          headers,
          body: req.body,
          duplex: 'half',
          signal: req.signal,
        });
        return app.fetch(request, env);
      },
    },
    (info) => console.log('Family quota server listening on port ' + info.port),
  );
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await evaluateMonitor(env);
      await evaluateAlerts(db);
    } catch (e) {
      console.error('Maintenance failed:', e.message);
    } finally {
      running = false;
    }
  }, 300000);
  function stop() {
    clearInterval(timer);
    server.close(() => db.sqlite.close());
  }
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
