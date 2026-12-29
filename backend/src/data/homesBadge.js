// "Sold to N+ homes" badge on purifier pages, "N+ bought" line on cards.
//
// The number is products.homes_installed in the database: total units sold in all places (Amazon, Flipkart, stores, knite.in). 0 = no badge, and every product starts at 0.
// Customers read it as a fact, so enter real counts only. Colours of one model share the highest number.
//
// Under the name on each card, like a marketplace listing:
//   rating and (reviews)       from published reviews of the model (shop_reviews). Nothing until there is one.
//   "N+ bought"                the total above. Replaced by the monthly line when there is a fresh monthly number.
//   "N+ bought in past month"  products.sold_month = exact units sold in 30 days (all places), products.sold_month_at = last day counted.
//                              Rounded down to 50+, 100+, 200+ like a marketplace; under 20 shows nothing. Hides by itself after 35 days,
//                              so an old number never stays up. Real counts only, for example from Amazon Business Reports.
//
// SAMPLE is only for checking the layout: shown on a page opened with ?test=1, always with a SAMPLE tag, never to customers.
const SAMPLE = { 'aqua-flux': 300, flux: 200, core: 200, prime: 100, shield: 100, edge: 50, 'edge-max': 50 };

const db = require('../db');
const ensureSchema = () => db.query(`ALTER TABLE products
  ADD COLUMN IF NOT EXISTS homes_installed INT NOT NULL DEFAULT 0 CHECK (homes_installed >= 0),
  ADD COLUMN IF NOT EXISTS sold_month INT NOT NULL DEFAULT 0 CHECK (sold_month >= 0), ADD COLUMN IF NOT EXISTS sold_month_at DATE`);

const ICON = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 11.5 6 7l3 3 5.5-5.5M10.5 4.5h4v4"/></svg>';

// family = an entry of FAMILIES (seoPages.js), by = products by slug
const totalSold = (family, by, test) => (test ? SAMPLE[family.key] || 0 : Math.max(0, ...family.v.map(([slug]) => Number(by[slug]?.homes_installed) || 0)));
function homesBadge(family, by, { test = false } = {}) {
  const n = totalSold(family, by, test);
  if (!n) return '';
  const count = `${n.toLocaleString('en-IN')}+`;
  return `<p class="hb"${test ? ' data-sample' : ''}><i>${ICON}</i><span>Sold to <b>${count}</b> homes</span></p>`;
}

const FRESH_MS = 35 * 864e5;
const roundDown = (n) => (n >= 100 ? Math.floor(n / 100) * 100 : n >= 50 ? 50 : n >= 20 ? Math.floor(n / 10) * 10 : 0);
// Average and number of ratings over a list of products (all colours of a model)
function ratingOf(list) {
  const n = list.reduce((a, p) => a + (Number(p.review_count) || 0), 0);
  return { n, avg: n ? list.reduce((a, p) => a + (Number(p.rating_total) || 0), 0) / n : 0 };
}
function cardProof(family, by, { test = false } = {}) {
  const all = family.v.map(([slug]) => by[slug]).filter(Boolean);
  const month = roundDown(test ? SAMPLE[family.key] || 0 : Math.max(0, ...all.map((p) => (p.sold_month_at && Date.now() - new Date(p.sold_month_at) < FRESH_MS ? Number(p.sold_month) || 0 : 0))));
  const { n: reviews, avg } = test ? { n: 23, avg: 4.4 } : ratingOf(all);
  const total = month ? 0 : totalSold(family, by, test);
  if (!month && !total && !reviews) return '';
  const best = all.reduce((a, p) => ((Number(p.review_count) || 0) > (Number(a.review_count) || 0) ? p : a), all[0]);
  return `<div class="cp"${test ? ' data-sample' : ''}>
        ${reviews ? `<a class="cp-r" href="/product.html?slug=${encodeURIComponent(best.slug)}#reviews" data-slug="${best.slug}" data-name="KNITE ${family.name}" aria-label="KNITE ${family.name}: rated ${avg.toFixed(1)} out of 5, ${reviews} rating${reviews === 1 ? '' : 's'}"><b>${avg.toFixed(1)}</b><i style="--r:${(avg / 5 * 100).toFixed(0)}%" aria-hidden="true"></i><span>(${reviews.toLocaleString('en-IN')})</span></a>` : ''}
        ${month ? `<p class="cp-m">${ICON}<span><b>${month.toLocaleString('en-IN')}+</b> bought <span class="cp-in">in </span>past month</span></p>` : total ? `<p class="cp-m">${ICON}<span><b>${total.toLocaleString('en-IN')}+</b> bought</span></p>` : ''}
      </div>`;
}

module.exports = { homesBadge, cardProof, ratingOf, ensureSchema };
