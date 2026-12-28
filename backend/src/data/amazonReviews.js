// "Reviews from Amazon" on product pages, one entry per family (a key of FAMILIES in seoPages.js).
//
// Rules, because customers read this as the whole picture:
//   - every written review of the model goes in, good or bad, under the model it was written for. Seller Central lists only the
//     past 90 days, so set `days: 90` when that is the source; leave it out once all reviews on the Amazon page are in
//   - short quotes with the buyer's first name, never the full text: the words belong to the buyer
//   - rating, count and checked are copied on the same day (Seller Central > Voice of the Customer has the exact rating); update all three together
//   - these reviews stay out of shop_reviews, the site's own star rating and the data for Google: they were not written on knite.in
const AMAZON_REVIEWS = {
  flux: {
    asin: 'B0H6SNBZTS', rating: 5, count: 5, checked: '2026-12-28', days: 90,
    reviews: [
      { stars: 5, date: '2026-11-26', name: 'Santhosh', colour: 'Black', quote: '…water taste is like a distilled water and value for money…' },
    ],
  },
};

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const day = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const STAR = 'M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77 5.82 21l1.18-6.88-5-4.87 6.91-1.01z';
const stars = (n) => `<span class="stars" role="img" aria-label="${n} out of 5">${[1, 2, 3, 4, 5].map((i) => `<svg viewBox="0 0 24 24" width="17" height="17" fill="${i <= Math.round(n) ? '#c07a4a' : '#dfe3e8'}" aria-hidden="true"><path d="${STAR}"/></svg>`).join('')}</span>`;

function amazonReviews(family) {
  const a = family && AMAZON_REVIEWS[family.key];
  if (!a) return '';
  const link = `https://www.amazon.in/product-reviews/${a.asin}`, list = [...a.reviews].sort((x, y) => (x.date < y.date ? 1 : -1));
  return `<div class="az"><h3>Reviews from Amazon</h3>
      <div class="rv-sum"><b>${a.rating}</b><div>${stars(a.rating)}<span>${a.count} rating${a.count === 1 ? '' : 's'} on Amazon, checked ${day(a.checked)}</span></div><a class="link" href="${link}" target="_blank" rel="noopener" data-track="Amazon reviews">See them on Amazon</a></div>
      <div class="rv-list">${list.map((r) => `<article>${stars(r.stars)}<p>${esc(r.quote)}</p><small>${esc(r.name)}, ${esc(family.name)} in ${esc(r.colour.toLowerCase())} · ${day(r.date)}</small></article>`).join('')}</div>
      <p class="az-n">Quotes are shortened. ${a.days ? `This is every written ${esc(family.name)} review on Amazon from the ${a.days} days before ${day(a.checked)}, good or bad. Any older ones are on Amazon.` : `This is every written ${esc(family.name)} review on Amazon up to ${day(a.checked)}, good or bad.`}</p></div>`;
}

module.exports = { amazonReviews, AMAZON_REVIEWS };
