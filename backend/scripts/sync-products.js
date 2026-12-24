// Upserts KNITE products from amazon-sync-products.json. Run inside the backend container:
//   node scripts/sync-products.js scripts/amazon-sync-products.json [--apply]
// Without --apply it only prints what would change. Always writes a backup of the products table first.
const fs = require('fs');
(function main(){
const { Pool } = require('pg');
const [file, flag] = process.argv.slice(2);
const apply = flag === '--apply';
// Use the app's own DB module so SSL/CA settings match production exactly.
let pool;
try { pool = require('../src/db').pool; } catch (e) { pool = null; }
if (!pool) pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
if (file === '--restore') {
  // node scripts/sync-products.js --restore scripts/products-backup-XXXX.json
  (async () => {
    const rows = JSON.parse(fs.readFileSync(flag, 'utf8'));
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const keep = rows.map(r => r.slug);
      await c.query('UPDATE products SET is_active = FALSE WHERE NOT (slug = ANY($1))', [keep]);
      const cols = ['name','short_desc','long_desc','category','mrp','selling_price','warranty_months','capacity_litres','features','specs','images','sort_order','is_active','stock'];
      for (const r of rows) await c.query(`UPDATE products SET ${cols.map((k,i)=>`${k}=$${i+1}`).join(', ')}, updated_at=NOW() WHERE slug=$${cols.length+1}`,
        [...cols.map(k => ['features','specs','images'].includes(k) ? JSON.stringify(r[k]) : r[k]), r.slug]);
      await c.query('COMMIT'); console.log('RESTORED', rows.length, 'rows; products added later were hidden (is_active=false)');
    } catch (e) { await c.query('ROLLBACK'); console.error('restore failed, nothing changed:', e.message); process.exitCode = 1; }
    finally { c.release(); await pool.end(); }
  })();
  return;
}
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
(async () => {
  const c = await pool.connect();
  try {
    const cur = (await c.query('SELECT * FROM products ORDER BY id')).rows;
    const bak = `scripts/products-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    fs.writeFileSync(bak, JSON.stringify(cur, null, 1));
    console.log('backup:', bak, cur.length, 'rows');
    const bySlug = Object.fromEntries(cur.map(r => [r.slug, r]));
    const cols = ['name','short_desc','long_desc','category','mrp','selling_price','warranty_months','capacity_litres','features','specs','images','sort_order'];
    if (apply) await c.query('BEGIN');
    for (const p of data.update) {
      const r = bySlug[p.slug];
      if (!r) { console.log('MISSING for update:', p.slug); continue; }
      const diffs = cols.filter(k => JSON.stringify(k==='mrp'||k==='selling_price'||k==='capacity_litres'?Number(r[k]):r[k]) !== JSON.stringify(k==='mrp'||k==='selling_price'||k==='capacity_litres'?Number(p[k]):p[k]));
      console.log('UPDATE', p.slug, diffs.map(k => ['mrp','selling_price','warranty_months','capacity_litres','name'].includes(k) ? `${k}: ${r[k]} -> ${p[k]}` : k).join(' | '));
      if (apply) await c.query(`UPDATE products SET ${cols.map((k,i)=>`${k}=$${i+1}`).join(', ')}, is_active=TRUE, updated_at=NOW() WHERE slug=$${cols.length+1}`,
        [...cols.map(k => ['features','specs','images'].includes(k) ? JSON.stringify(p[k]) : p[k]), p.slug]);
    }
    for (const p of data.insert) {
      if (bySlug[p.slug]) { console.log('EXISTS, skipped insert:', p.slug); continue; }
      console.log('INSERT', p.slug, p.selling_price, '/', p.mrp);
      if (apply) await c.query(`INSERT INTO products (slug, sku, ${cols.join(', ')}, stock, is_active) VALUES ($1,$2,${cols.map((_,i)=>`$${i+3}`).join(',')},$${cols.length+3},TRUE)`,
        [p.slug, p.sku, ...cols.map(k => ['features','specs','images'].includes(k) ? JSON.stringify(p[k]) : p[k]), p.stock ?? 20]);
    }
    if (apply) { await c.query('COMMIT'); console.log('APPLIED'); } else console.log('DRY RUN only (add --apply)');
  } catch (e) { try { await c.query('ROLLBACK'); } catch {} console.error('FAILED, nothing changed:', e.message); process.exitCode = 1; }
  finally { c.release(); await pool.end(); }
})();

})();
