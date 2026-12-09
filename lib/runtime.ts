import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * Where the server code is running: Node.js (Vercel, `next start`, tests, scripts) or a Cloudflare Worker
 * (OpenNext, `wrangler dev`). A Worker has no real file system and no native image library, so the few features
 * that rely on them (pack import, image optimisation) check this and answer clearly instead of failing.
 */

/** True inside workerd (Cloudflare Workers). */
export function runsOnWorkers(): boolean {
  return typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';
}

/** The per-request context the OpenNext Cloudflare adapter stores on `globalThis` (see `getCloudflareContext`). */
export type CloudflareRequestContext = { env: Record<string, unknown>; ctx: object };

export function cloudflareContext(): CloudflareRequestContext | undefined {
  return (globalThis as unknown as Record<symbol, CloudflareRequestContext | undefined>)[Symbol.for('__cloudflare-context__')];
}

/**
 * Bytes of a file shipped in `public/` (`brand/logo.png`, not `public/brand/logo.png`): through the static-assets
 * binding on a Worker, from disk on Node.js. `null` when the file is not there.
 */
export async function readPublicAsset(relativePath: string): Promise<Uint8Array | null> {
  const clean = relativePath.replace(/^\/+/, '');
  if (runsOnWorkers()) {
    const assets = cloudflareContext()?.env.ASSETS as { fetch(request: Request): Promise<Response> } | undefined;
    if (!assets) return null;
    try {
      const res = await assets.fetch(new Request(`https://assets.local/${clean}`));
      return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
    } catch {
      return null;
    }
  }
  try {
    return await fs.readFile(path.join(process.cwd(), 'public', clean));
  } catch {
    return null;
  }
}
