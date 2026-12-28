#!/usr/bin/env node
/**
 * run-local.js: the full KNITE website on this computer only, at http://localhost:3000
 *
 *   cd ~/knite-platform/backend && npm install && node scripts/run-local.js
 *
 * Has its own small database in ~/.knite-local (delete that folder to start fresh). It never touches knite.in's data,
 * reads no .env file, sends no WhatsApp messages and takes no payments. Products are copied from knite.in on every start.
 * Admin panel: http://localhost:3000/admin   user: admin   password: knite-local
 *
 * Shadowfax: with the TESTING token in ~/.knite-local/shadowfax-testing-token.txt, bookings go to Shadowfax's testing system (no real pickup).
 */
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const { spawn } = require('child_process');
const { Client } = require('pg');

const BACKEND = path.resolve(__dirname, '..'), HOME = path.join(os.homedir(), '.knite-local');
const PORT = 3000, DB_PORT = 5434;          // Google sign-in is allowed on localhost:3000 only
const URL = `postgresql://knite:knite_local@localhost:${DB_PORT}/knite`;
const SQL = ['schema', 'support_schema', 'shop_schema', 'shop_customer_schema', 'shop_invoice_schema', 'shop_payments_schema', 'shop_reviews_schema', 'lead_comments_schema', 'board_schema'];

const busy = (port) => new Promise((ok) => { const s = net.connect(port, 'localhost'); s.on('connect', () => { s.destroy(); ok(true); }); s.on('error', () => ok(false)); });

async function copyProducts(db) {
  try {
    const r = await fetch('https://knite.in/api/shop/products', { signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const list = await r.json();
    const cols = ['slug', 'sku', 'name', 'short_desc', 'brand', 'category', 'mrp', 'selling_price', 'gst_rate', 'capacity_litres', 'warranty_months', 'features', 'specs', 'images', 'stock', 'is_featured'];
    for (const [i, p] of list.entries()) {
      const v = cols.map((c) => (['features', 'specs', 'images'].includes(c) ? JSON.stringify(p[c] ?? (c === 'specs' ? {} : [])) : p[c] ?? null));
      await db.query(`INSERT INTO products (${cols.join(',')}, sort_order) VALUES (${cols.map((_, n) => '$' + (n + 1)).join(',')}, $${cols.length + 1})
        ON CONFLICT (slug) DO UPDATE SET ${cols.slice(1).map((c) => `${c} = EXCLUDED.${c}`).join(',')}, sort_order = EXCLUDED.sort_order`, [...v, i + 1]);
    }
    console.log(`Products: ${list.length} copied from knite.in`);
  } catch (e) {
    const have = (await db.query('SELECT count(*)::int AS n FROM products')).rows[0].n;
    if (!have) await db.query(fs.readFileSync(path.join(BACKEND, 'src/db/shop_seed.sql'), 'utf8'));
    console.log(`Products: could not read knite.in (${e.message}), using ${have ? 'the last copy' : 'sample products'}`);
  }
}

// Sample reviews, on this computer only, so the review list can be tried. Added once, when there are none.
async function sampleReviews(db) {
  if ((await db.query('SELECT 1 FROM shop_reviews LIMIT 1')).rowCount) return;
  await db.query(`INSERT INTO shop_reviews (product_id, reviewer_name, reviewer_city, rating, body, status, created_at)
    SELECT p.id, 'Sample ' || i, (ARRAY['Pune','Delhi','Agra','Jaipur'])[1 + i % 4], (ARRAY[5,4,5,3,5,4,2,5,4,1])[1 + i % 10], 'Sample review ' || i || '. Local test text only, not from a customer.', 'published', now() - i * interval '1 day'
      FROM products p, generate_series(1, 33) i WHERE p.slug = 'knite-aqua-flux'`);
}

(async () => {
  if (await busy(PORT)) throw new Error(`port ${PORT} is already in use. Close the other program that uses it, then start again`);
  if (await busy(DB_PORT)) throw new Error('the local website seems to be running already in another window');
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const dir = path.join(HOME, 'db'), fresh = !fs.existsSync(path.join(dir, 'PG_VERSION'));
  fs.mkdirSync(path.join(HOME, 'uploads'), { recursive: true });
  const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'knite', password: 'knite_local', port: DB_PORT, persistent: true, onLog() {}, onError() {}, initdbFlags: ['--encoding=UTF8', '--locale=C'] });
  if (fresh) { console.log('First start: preparing the local database...'); await pg.initialise(); }
  await pg.start();
  const stop = async (code) => { try { await pg.stop(); } catch {} process.exit(code); };
  try {
    const root = new Client({ connectionString: URL.replace(/knite$/, 'postgres') }); await root.connect();
    if (!(await root.query(`SELECT 1 FROM pg_database WHERE datname = 'knite'`)).rowCount) await root.query('CREATE DATABASE knite');
    await root.end();
    const db = new Client({ connectionString: URL }); await db.connect();
    if (!(await db.query(`SELECT to_regclass('public.shop_reviews') AS t`)).rows[0].t) for (const f of SQL) await db.query(fs.readFileSync(path.join(BACKEND, `src/db/${f}.sql`), 'utf8'));
    await copyProducts(db); await sampleReviews(db); await db.end();
  } catch (e) { console.error('Could not prepare the database:', e.message); return stop(1); }

  // The server needs a key for WhatsApp forms to start. The real one is not in the repository, so make a throwaway one for this computer.
  const key = path.join(HOME, 'flow_private_key.pem');
  if (!fs.existsSync(key)) fs.writeFileSync(key, require('crypto').generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } }).privateKey, { mode: 0o600 });

  const sfx = path.join(HOME, 'shadowfax-testing-token.txt');
  const sfxToken = fs.existsSync(sfx) ? fs.readFileSync(sfx, 'utf8').trim() : '';
  console.log('Shadowfax: ' + (sfxToken ? 'testing system' : 'not connected (no testing token)'));

  // A clean environment, and a working folder without a .env file, so no real keys can be picked up
  const keep = Object.fromEntries(['PATH', 'HOME', 'USER', 'LANG', 'TMPDIR', 'SystemRoot'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  const log = fs.createWriteStream(path.join(HOME, 'server.log'));
  const server = spawn(process.execPath, [path.join(BACKEND, 'server.js')], { cwd: HOME, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...keep, NODE_ENV: 'development', HOST: 'localhost', PORT: String(PORT), DATABASE_URL: URL, WHATSAPP_MODE: 'simulator', SHADOWFAX_MODE: 'staging', SHADOWFAX_TOKEN: sfxToken, JWT_SECRET: 'local-only', DEFAULT_ADMIN_PASSWORD: 'knite-local', FLOW_PRIVATE_KEY_PATH: key,
      UPLOAD_DIR: path.join(HOME, 'uploads'), FRONTEND_PATH: path.join(BACKEND, '..', 'frontend') } });
  server.stdout.pipe(log); server.stderr.pipe(log);
  let closing = false;
  const bye = () => { if (closing) return; closing = true; console.log('\nStopping...'); server.kill(); stop(0); };
  process.on('SIGINT', bye); process.on('SIGTERM', bye); process.on('SIGHUP', bye);
  server.on('exit', () => { if (!closing) { console.error(`The website stopped. Details are in ${path.join(HOME, 'server.log')}`); stop(1); } });
  for (let i = 0; i < 120; i++) { try { if ((await fetch(`http://localhost:${PORT}/api/health`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); if (i === 119) { console.error('The website did not start.'); return stop(1); } }
  console.log(`\nReady: http://localhost:${PORT}\nAdmin: http://localhost:${PORT}/admin   (admin / knite-local)\n\nKeep this window open. Press Ctrl+C to stop.\n`);
  if (process.platform === 'darwin') spawn('open', [`http://localhost:${PORT}`], { stdio: 'ignore' });
})().catch((e) => { console.error('Could not start:', e.message); process.exit(1); });
