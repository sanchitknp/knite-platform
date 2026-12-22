// ============================================================
// Google Cloud Storage — minimal client (no SDK, no extra deps).
//   Auth: a dedicated service-account key (knite-storage), mounted into the
//   container at /app/secrets/knite-storage-key.json. We mint an OAuth token
//   from it via the standard JWT-bearer flow (Node crypto, global fetch). This
//   SA has objectAdmin on ONLY the invoices bucket, so a leak can touch nothing
//   else. We use a key (not the VM metadata token) because this VM's service
//   account has a read-only storage scope — writes would be refused.
//
//   Fallback: if no key file is present, use the VM metadata token (reads only
//   on this VM). Override the key path with GCS_SA_KEY_FILE, the bucket with
//   GCS_INVOICE_BUCKET. The bucket is PRIVATE (public access prevented); objects
//   are only ever read back through our own auth-gated endpoints.
// ============================================================

const crypto = require('crypto');
const fs = require('fs');

const BUCKET = process.env.GCS_INVOICE_BUCKET || 'knite-invoices';
const KEY_FILE = process.env.GCS_SA_KEY_FILE || '/app/secrets/knite-storage-key.json';

const METADATA_HOSTS = [
  'http://metadata.google.internal/computeMetadata/v1/instance/service-account/default/token',
  'http://169.254.169.254/computeMetadata/v1/instance/service-account/default/token',
];

const b64url = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

let _key; // parsed SA key JSON, or false when none is present
function loadKey() {
  if (_key !== undefined) return _key;
  try { _key = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8')); }
  catch (e) { _key = false; }
  return _key;
}

let _tok = { value: null, exp: 0 };

// Mint a Google access token from a service-account key (JWT-bearer grant).
async function tokenFromKey(key) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({
    iss: key.client_email,
    scope: 'https://www.googleapis.com/auth/devstorage.read_write',
    aud: key.token_uri,
    iat: now, exp: now + 3600,
  }));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(header + '.' + claim);
  const assertion = header + '.' + claim + '.' + b64url(signer.sign(key.private_key));
  const r = await fetch(key.token_uri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  if (!r.ok) throw new Error('SA token ' + r.status + ': ' + (await r.text().catch(() => '')).slice(0, 200));
  const d = await r.json();
  return { value: d.access_token, exp: Date.now() + (Number(d.expires_in) || 3600) * 1000 };
}

async function tokenFromMetadata() {
  let lastErr;
  for (const url of METADATA_HOSTS) {
    try {
      const r = await fetch(url, { headers: { 'Metadata-Flavor': 'Google' } });
      if (!r.ok) { lastErr = new Error('metadata ' + r.status); continue; }
      const d = await r.json();
      return { value: d.access_token, exp: Date.now() + (Number(d.expires_in) || 3600) * 1000 };
    } catch (e) { lastErr = e; }
  }
  throw new Error('GCS auth failed: ' + (lastErr ? lastErr.message : 'no metadata server'));
}

async function accessToken() {
  if (_tok.value && Date.now() < _tok.exp - 60000) return _tok.value;
  const key = loadKey();
  _tok = key ? await tokenFromKey(key) : await tokenFromMetadata();
  return _tok.value;
}

// Upload bytes to gs://BUCKET/objectName. Returns { bucket, name, gsUri }.
async function uploadObject(objectName, buffer, contentType) {
  const t = await accessToken();
  const url = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(BUCKET)}/o`
            + `?uploadType=media&name=${encodeURIComponent(objectName)}`;
  const r = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + t, 'Content-Type': contentType || 'application/octet-stream' },
    body: buffer,
  });
  if (!r.ok) throw new Error('GCS upload ' + r.status + ': ' + (await r.text().catch(() => '')).slice(0, 300));
  return { bucket: BUCKET, name: objectName, gsUri: `gs://${BUCKET}/${objectName}` };
}

// Download an object's bytes. Returns { buffer, contentType }.
async function downloadObject(objectName) {
  const t = await accessToken();
  const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(BUCKET)}`
            + `/o/${encodeURIComponent(objectName)}?alt=media`;
  const r = await fetch(url, { headers: { Authorization: 'Bearer ' + t } });
  if (!r.ok) throw new Error('GCS download ' + r.status);
  const buffer = Buffer.from(await r.arrayBuffer());
  return { buffer, contentType: r.headers.get('content-type') || 'application/octet-stream' };
}

// Delete an object (best-effort; a missing object is treated as success).
async function deleteObject(objectName) {
  const t = await accessToken();
  const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(BUCKET)}`
            + `/o/${encodeURIComponent(objectName)}`;
  const r = await fetch(url, { method: 'DELETE', headers: { Authorization: 'Bearer ' + t } });
  if (!r.ok && r.status !== 404) throw new Error('GCS delete ' + r.status);
}

module.exports = { BUCKET, uploadObject, downloadObject, deleteObject, accessToken };
