// Temporary relay used by scripts/cloudflare/deploy.sh. It forwards ONE kind of request (a static-asset upload) to the
// Cloudflare API, with the upload-session token that the caller supplies in x-upload-jwt. It holds no Cloudflare
// credential of its own and answers only on a path that contains a random secret. deploy.sh deletes it after the upload.
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const [prefix, secret, kind] = url.pathname.split('/').filter(Boolean);
    if (req.method !== 'POST' || prefix !== 'r' || !env.RELAY_SECRET || secret !== env.RELAY_SECRET) {
      return new Response('Not found', { status: 404 });
    }
    const jwt = req.headers.get('x-upload-jwt');
    if (!jwt) return new Response('missing token', { status: 400 });
    const base = `https://api.cloudflare.com/client/v4/accounts/${env.ACCOUNT_ID}/workers/assets/upload`;
    let target;
    if (kind === 'bulk') target = `${base}?base64=true`;
    else if (/^[0-9a-f]{32}$/.test(kind ?? '')) target = `${base}/${kind}`;
    else return new Response('bad request', { status: 400 });
    const headers = new Headers({ Authorization: `Bearer ${jwt}` });
    const ct = req.headers.get('content-type');
    if (ct) headers.set('Content-Type', ct);
    const res = await fetch(target, { method: 'POST', headers, body: await req.arrayBuffer() });
    return new Response(res.body, { status: res.status, headers: { 'Content-Type': res.headers.get('content-type') ?? 'application/json' } });
  },
};
