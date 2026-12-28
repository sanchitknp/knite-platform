// "Sold to N+ homes" badge on purifier pages, "N+ sold" on cards.
//
// The number is products.homes_installed in the database: total units sold in all places (Amazon, Flipkart, stores, knite.in). 0 = no badge, and every product starts at 0.
// Customers read it as a fact, so enter real counts only. Colours of one model share the highest number.
//
// SAMPLE is only for checking the layout: shown on a page opened with ?test=1, always with a SAMPLE tag, never to customers.
const SAMPLE = { 'aqua-flux': 400, flux: 200, core: 200, prime: 100, shield: 100, edge: 50, 'edge-max': 50 };

const db = require('../db');
const ensureSchema = () => db.query('ALTER TABLE products ADD COLUMN IF NOT EXISTS homes_installed INT NOT NULL DEFAULT 0 CHECK (homes_installed >= 0)');

const ICON = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 11.5 6 7l3 3 5.5-5.5M10.5 4.5h4v4"/></svg>';

// family = an entry of FAMILIES (seoPages.js), by = products by slug, small = the version on product cards
function homesBadge(family, by, { test = false, small = false } = {}) {
  const n = test ? SAMPLE[family.key] || 0 : Math.max(0, ...family.v.map(([slug]) => Number(by[slug]?.homes_installed) || 0));
  if (!n) return '';
  const count = `${n.toLocaleString('en-IN')}+`;
  return `<p class="hb${small ? ' hb-s' : ''}"${test ? ' data-sample' : ''}><i>${ICON}</i><span>${small ? `<b>${count}</b> sold` : `Sold to <b>${count}</b> homes`}</span></p>`;
}

module.exports = { homesBadge, ensureSchema };
