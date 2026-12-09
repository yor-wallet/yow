import { afterEach, describe, expect, it, vi } from 'vitest';
import { cloudflareContext, readPublicAsset, runsOnWorkers } from '@/lib/runtime';
import { isImageUnavailable, storeOptimisedImage } from '@/lib/admin/media';

const CONTEXT = Symbol.for('__cloudflare-context__');
const globals = globalThis as unknown as Record<symbol, unknown>;

/** What workerd reports, and what the OpenNext Cloudflare adapter stores for the request being served. */
function pretendToBeAWorker(env: Record<string, unknown>) {
  vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' });
  globals[CONTEXT] = { env, ctx: {} };
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete globals[CONTEXT];
});

describe('runtime detection', () => {
  it('is Node.js here, and a Worker only when workerd says so', () => {
    expect(runsOnWorkers()).toBe(false);
    expect(cloudflareContext()).toBeUndefined();
    pretendToBeAWorker({});
    expect(runsOnWorkers()).toBe(true);
    expect(cloudflareContext()?.env).toEqual({});
  });
});

describe('readPublicAsset', () => {
  it('reads a file of public/ from disk on Node.js, with or without a leading slash', async () => {
    const png = await readPublicAsset('brand/doom-logo-horizontal-light-640.png');
    expect(png).not.toBeNull();
    expect([...png!.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]); // "PNG"
    expect((await readPublicAsset('/brand/doom-logo-horizontal-light-640.png'))?.length).toBe(png!.length);
  });

  it('answers null for a file that is not there', async () => {
    expect(await readPublicAsset('brand/does-not-exist.png')).toBeNull();
  });

  it('goes through the static-assets binding on a Worker', async () => {
    const asked: string[] = [];
    pretendToBeAWorker({
      ASSETS: {
        fetch: async (request: Request) => {
          asked.push(new URL(request.url).pathname);
          return new Response(new Uint8Array([1, 2, 3]));
        },
      },
    });
    expect([...(await readPublicAsset('brand/logo.png'))!]).toEqual([1, 2, 3]);
    expect([...(await readPublicAsset('/brand/logo.png'))!]).toEqual([1, 2, 3]);
    expect(asked).toEqual(['/brand/logo.png', '/brand/logo.png']);
  });

  it('answers null on a Worker when the asset is missing, the binding fails or there is no binding', async () => {
    pretendToBeAWorker({ ASSETS: { fetch: async () => new Response('nope', { status: 404 }) } });
    expect(await readPublicAsset('brand/missing.png')).toBeNull();
    pretendToBeAWorker({
      ASSETS: {
        fetch: async () => {
          throw new Error('boom');
        },
      },
    });
    expect(await readPublicAsset('brand/logo.png')).toBeNull();
    pretendToBeAWorker({});
    expect(await readPublicAsset('brand/logo.png')).toBeNull();
  });
});

describe('image optimisation on a host without an image library', () => {
  it('says "unavailable" on a Worker rather than calling a valid image unreadable', async () => {
    pretendToBeAWorker({});
    const err = await storeOptimisedImage(Buffer.from('not even looked at'), 'products/x').catch((e: unknown) => e);
    expect(isImageUnavailable(err)).toBe(true);
  });

  it('still calls a broken image "unreadable" on Node.js', async () => {
    const err = await storeOptimisedImage(Buffer.from('this is not an image'), 'products/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(isImageUnavailable(err)).toBe(false);
    expect((err as { code?: string }).code).toBe('bad_image');
  });
});
