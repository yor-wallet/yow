// Puts the Worker's static files (.open-next/assets) into Cloudflare's asset store, so that the following
// `wrangler deploy` finds nothing left to upload ("No updated asset files to upload").
//
// Why this exists: the upload of the files itself is authenticated by a short-lived token that Cloudflare returns when
// the upload session is created. A proxy that rewrites the Authorization header of every call to api.cloudflare.com (the
// proxy of the Claude Code cloud container does) replaces that token with the API token, and Cloudflare answers 401. So the
// session is created through the proxy, and the files go through a temporary relay Worker that passes the token intact.
//
// Same manifest and hashes as wrangler (blake3 of base64 + extension, 32 hex chars).
//
// Usage: node seed-assets.mjs [--dir .open-next/assets] [--script doom] [--check]
//   --check : create the session only and exit 0 (nothing to upload) or 10 (files to upload)
// Environment: CLOUDFLARE_ACCOUNT_ID; unless --check: CF_RELAY_URL (https://doom-relay.<subdomain>.workers.dev), CF_RELAY_SECRET_FILE.
// Run with NODE_USE_ENV_PROXY=1 behind a proxy.
import { readdirSync, readFileSync, statSync, lstatSync } from 'node:fs';
import { join, extname, sep } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createBLAKE3 } = require('hash-wasm');
const mime = require('mime');

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : fallback; };
const CHECK = process.argv.includes('--check');
const DIR = arg('--dir', '.open-next/assets');
const SCRIPT = arg('--script', 'doom');
const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!ACCOUNT) throw new Error('CLOUDFLARE_ACCOUNT_ID is not set');
const API = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}`;
const IGNORED = new Set(['/.assetsignore', '/_redirects', '/_headers']); // wrangler reads these as configuration, not as assets

const contentType = (p) => {
  let t = mime.getType(p);
  if (t && t.startsWith('text/') && !t.includes('charset')) t += '; charset=utf-8';
  return t ?? 'application/null';
};
const payloadOf = (jwt) => { try { return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64').toString()); } catch { return {}; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function listFiles(dir, rel = '') {
  const out = [];
  for (const name of readdirSync(join(dir, rel))) {
    const r = rel ? `${rel}${sep}${name}` : name;
    const st = lstatSync(join(dir, r));
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) out.push(...listFiles(dir, r));
    else out.push(r);
  }
  return out;
}

const hasher = await createBLAKE3();
const manifest = {};
const byHash = new Map();
for (const rel of listFiles(DIR)) {
  const key = '/' + rel.split(sep).join('/');
  if (IGNORED.has(key)) continue;
  const abs = join(DIR, rel);
  const size = statSync(abs).size;
  if (size > 26214400) throw new Error(`asset too large (25 MiB max): ${key}`);
  const hash = hasher.init().update(readFileSync(abs).toString('base64')).update(extname(abs).substring(1)).digest('hex').slice(0, 32);
  manifest[key] = { hash, size };
  byHash.set(hash, { key, abs, size });
}
console.log(`manifest: ${Object.keys(manifest).length} files, ${byHash.size} distinct contents`);

async function session() {
  for (let a = 1; a <= 5; a++) {
    const res = await fetch(`${API}/workers/scripts/${SCRIPT}/assets-upload-session`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ manifest }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && body.success) return body.result;
    console.log(`session attempt ${a} failed: HTTP ${res.status} ${JSON.stringify(body.errors ?? []).slice(0, 200)}`);
    await sleep(1500 * a);
  }
  throw new Error('could not create the upload session');
}

const first = await session();
const toUpload = first.buckets.flat();
console.log(`session ok: ${toUpload.length} files to upload in ${first.buckets.length} buckets`);
if (toUpload.length === 0) { console.log('nothing to upload: everything is already in the asset store'); process.exit(0); }
if (CHECK) process.exit(10);

const RELAY = process.env.CF_RELAY_URL;
const SECRET = readFileSync(process.env.CF_RELAY_SECRET_FILE ?? '', 'utf8').trim();
if (!RELAY) throw new Error('CF_RELAY_URL is not set');

const single = payloadOf(first.jwt).wrangler_single_asset_uploads === true;
const conc = single ? Math.min(16, Number(payloadOf(first.jwt).edge_kv_upload_concurrency) || 16) : 3;
console.log(`mode: ${single ? 'single-file' : 'bulk'}, concurrency ${conc}`);

const units = single ? toUpload.map((h) => [h]) : first.buckets;
let done = 0, bytes = 0, completion = '';
const t0 = Date.now();

async function uploadUnit(unit) {
  for (let a = 1; a <= 6; a++) {
    try {
      let res;
      if (single) {
        const f = byHash.get(unit[0]);
        res = await fetch(`${RELAY}/r/${SECRET}/${unit[0]}`, {
          method: 'POST', headers: { 'x-upload-jwt': first.jwt, 'Content-Type': contentType(f.abs) }, body: readFileSync(f.abs),
        });
      } else {
        const form = new FormData();
        for (const h of unit) {
          const f = byHash.get(h);
          form.append(h, new File([readFileSync(f.abs).toString('base64')], h, { type: contentType(f.abs) }), h);
        }
        res = await fetch(`${RELAY}/r/${SECRET}/bulk`, { method: 'POST', headers: { 'x-upload-jwt': first.jwt }, body: form });
      }
      const text = await res.text();
      if (res.ok) {
        try { const j = JSON.parse(text); if (j?.result?.jwt) completion = j.result.jwt; } catch { /* not JSON */ }
        done += unit.length; for (const h of unit) bytes += byHash.get(h).size;
        return;
      }
      console.log(`  unit failed (attempt ${a}): HTTP ${res.status} ${text.slice(0, 120).replace(/eyJ[\w.-]+/g, '<jwt>')}`);
      if (res.status === 401 || res.status === 403) throw new Error(`auth rejected (${res.status})`);
    } catch (e) {
      if (String(e.message).startsWith('auth rejected')) throw e;
      console.log(`  unit error (attempt ${a}): ${e.cause?.code ?? e.message}`);
    }
    await sleep(Math.min(8000, 500 * 2 ** a));
  }
  throw new Error('a file could not be uploaded after 6 attempts');
}

let next = 0;
async function worker() {
  while (next < units.length) {
    const i = next++;
    await uploadUnit(units[i]);
    console.log(`  ${done}/${toUpload.length} files, ${(bytes / 1048576).toFixed(1)} MiB, ${Math.round((Date.now() - t0) / 1000)} s`);
  }
}
await Promise.all(Array.from({ length: conc }, worker));
console.log(`uploaded ${done} files (${(bytes / 1048576).toFixed(1)} MiB) in ${Math.round((Date.now() - t0) / 1000)} s; completion token ${completion ? 'received' : 'NOT received'}`);

// Verify: a fresh session over the same manifest must have nothing left to upload.
const again = await session();
const left = again.buckets.flat().length;
console.log(`verification: ${left} files still to upload`);
process.exit(left === 0 ? 0 : 2);
