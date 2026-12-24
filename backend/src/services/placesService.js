// ============================================================
// placesService — find RO / water-purifier technicians near a point using the
// Google Places API (New) Text Search, and normalise each business into the
// shape stored in `ro_service_leads`.
//
// Used by the admin "Fetch technicians by pincode" tool: geocode a pincode to a
// centre, then search a few technician-related queries biased to that area and
// de-duplicate the businesses by Google place_id.
//
// Key: GOOGLE_PLACES_KEY (restricted to Places API (New) + the VM IP). This is
// SEPARATE from GOOGLE_GEOCODING_KEY (Geocoding only) — Places is a different,
// billable API that must be enabled on the project.
// ============================================================
const KEY = process.env.GOOGLE_PLACES_KEY || '';
const SEARCH_URL = 'https://places.googleapis.com/v1/places:searchText';

// The search terms we fan out over to maximise recall of local technicians.
// A wider, varied set (incl. common brands) surfaces businesses any single
// phrase misses — matters most in sparse/rural areas. Results are deduped by
// place_id, and pagination early-stops once a page adds nothing new, so dense
// areas don't pay for every term/page.
const QUERIES = [
  'RO water purifier service and repair',
  'water purifier repair',
  'RO service center',
  'water purifier dealer',
  'water purifier installation',
  'RO AMC service',
  'Kent RO service center',
  'Aquaguard service center',
];

// Fields we ask Google for (billed per the most expensive field used — contact
// details put this on the Enterprise SKU). nextPageToken must be listed too.
const FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.location',
  'places.rating',
  'places.userRatingCount',
  'places.nationalPhoneNumber',
  'places.internationalPhoneNumber',
  'places.websiteUri',
  'places.googleMapsUri',
  'places.businessStatus',
  'places.primaryTypeDisplayName',
  'places.types',
  'places.regularOpeningHours.weekdayDescriptions',
  'places.addressComponents',
  'nextPageToken',
].join(',');

const hasKey = () => !!KEY;

function pick(components, ...typesWanted) {
  for (const want of typesWanted) {
    const c = (components || []).find(x => Array.isArray(x.types) && x.types.includes(want));
    if (c) return c.longText || c.shortText || null;
  }
  return null;
}

// Map one Places (New) `place` object → a ro_service_leads row shape.
function toLead(place, fallbackPincode) {
  const comp = place.addressComponents || [];
  const loc = place.location || {};
  const pincode = (pick(comp, 'postal_code') || fallbackPincode || '').replace(/\D/g, '').slice(0, 6) || null;
  return {
    place_id: place.id || null,
    business_name: (place.displayName && place.displayName.text) || null,
    phone: place.nationalPhoneNumber || null,
    intl_phone: place.internationalPhoneNumber || null,
    full_address: place.formattedAddress || null,
    city: pick(comp, 'locality', 'administrative_area_level_3', 'administrative_area_level_2'),
    state: pick(comp, 'administrative_area_level_1'),
    pincode,
    latitude: typeof loc.latitude === 'number' ? loc.latitude : null,
    longitude: typeof loc.longitude === 'number' ? loc.longitude : null,
    rating: typeof place.rating === 'number' ? place.rating : null,
    total_ratings: typeof place.userRatingCount === 'number' ? place.userRatingCount : null,
    website: place.websiteUri || null,
    google_maps_link: place.googleMapsUri || null,
    primary_category: (place.primaryTypeDisplayName && place.primaryTypeDisplayName.text)
      || (Array.isArray(place.types) && place.types[0]) || null,
    all_types: Array.isArray(place.types) ? place.types.join(',') : null,
    opening_hours: (place.regularOpeningHours && Array.isArray(place.regularOpeningHours.weekdayDescriptions))
      ? place.regularOpeningHours.weekdayDescriptions.join(' | ') : null,
    // matching filters on business_status='OPERATIONAL'; absent → assume operational
    business_status: place.businessStatus || 'OPERATIONAL',
  };
}

// One Text Search page. Returns { places:[], nextPageToken }.
async function searchPage(textQuery, center, radius, pageToken, timeoutMs = 8000) {
  const body = {
    textQuery,
    regionCode: 'IN',
    languageCode: 'en',
    pageSize: 20,
    locationBias: { circle: { center: { latitude: center.lat, longitude: center.lng }, radius } },
  };
  if (pageToken) body.pageToken = pageToken;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(SEARCH_URL, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': KEY,
        'X-Goog-FieldMask': FIELD_MASK,
      },
      body: JSON.stringify(body),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (d.error && d.error.message) || `HTTP ${res.status}`;
      const err = new Error(msg);
      err.code = (d.error && d.error.status) || 'PLACES_ERROR';
      throw err;
    }
    return { places: d.places || [], nextPageToken: d.nextPageToken || null };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Search technicians near `center` ({lat,lng}).
 * @returns { leads: [], stats: { requests, raw, queries } }
 * Throws a tagged Error ({code:'NO_KEY'}) when the Places key is missing.
 */
async function searchTechnicians(center, fallbackPincode, opts = {}) {
  if (!KEY) { const e = new Error('GOOGLE_PLACES_KEY is not configured'); e.code = 'NO_KEY'; throw e; }
  const radius = Math.min(50000, Math.max(1000, opts.radius || 15000));
  const maxPages = Math.min(3, Math.max(1, opts.maxPages || 3));
  const byId = new Map();
  let requests = 0, raw = 0;

  for (const q of QUERIES) {
    let token = null;
    for (let page = 0; page < maxPages; page++) {
      const { places, nextPageToken } = await searchPage(q, center, radius, token);
      requests++;
      raw += places.length;
      let newThisPage = 0;
      for (const p of places) {
        if (!p.id) continue;
        if (!byId.has(p.id)) { byId.set(p.id, toLead(p, fallbackPincode)); newThisPage++; }
      }
      // stop paginating this term when there are no more pages, or this page
      // was entirely businesses we've already collected (saves billable calls)
      if (!nextPageToken || newThisPage === 0) break;
      token = nextPageToken;
    }
  }
  return { leads: [...byId.values()], stats: { requests, raw, queries: QUERIES.length } };
}

module.exports = { searchTechnicians, hasKey, QUERIES };
