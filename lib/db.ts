import { Prisma, PrismaClient } from '@prisma/client';
import { cloudflareContext, runsOnWorkers } from './runtime';

/**
 * Prisma client.
 *
 * Node (Vercel, `next start`, tests, scripts): one singleton on the native query engine. In development the
 * client is cached on `globalThis` so hot reloads do not exhaust connections.
 *
 * Cloudflare Workers (OpenNext): a Worker may not reuse a socket opened during another request, so a module-level
 * client cannot work there. `prisma` is then a thin proxy that hands every caller the client of the request being
 * served (created on first use, over `@prisma/adapter-pg`, on the Hyperdrive binding when there is one, else on
 * DATABASE_URL). The rest of the code base keeps writing `prisma.order.findMany(…)`, unchanged. On Workers
 * `@prisma/client` resolves to Prisma's WebAssembly engine by itself (the `workerd` export condition).
 *
 * `DOOM_DB_DRIVER=pg` runs the same adapter path on Node (a single client): used to check the adapter against the
 * whole test suite without a Workers runtime.
 */
const globalForPrisma = globalThis as unknown as { __doomPrisma?: PrismaClient };

const logLevels: Prisma.LogLevel[] = process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'];

/** True inside workerd (Cloudflare Workers, `wrangler dev`). */
const inWorkers = runsOnWorkers();

/** Connection settings Prisma understands but `pg` does not (kept in DATABASE_URL for the native engine). */
function pgConnectionString(url: string): string {
  const u = new URL(url);
  for (const key of ['pgbouncer', 'connection_limit', 'pool_timeout', 'connect_timeout', 'statement_cache_size', 'schema', 'socket_timeout']) u.searchParams.delete(key);
  return u.toString();
}

function adapterClient(connectionString: string, max: number): PrismaClient {
  // Loaded only on the adapter paths, so a plain Node process never loads `pg`.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PrismaPg } = require('@prisma/adapter-pg') as typeof import('@prisma/adapter-pg');
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: pgConnectionString(connectionString), max }), log: logLevels });
}

const requestClients = new WeakMap<object, PrismaClient>();

function workersClient(): PrismaClient {
  const cf = cloudflareContext();
  if (!cf) throw new Error('The database was used outside of a request (no Cloudflare request context).');
  let client = requestClients.get(cf.ctx);
  if (!client) {
    const hyperdrive = cf.env.HYPERDRIVE as { connectionString?: string } | undefined;
    const url = hyperdrive?.connectionString ?? (typeof cf.env.DATABASE_URL === 'string' ? cf.env.DATABASE_URL : process.env.DATABASE_URL);
    if (!url) throw new Error('DATABASE_URL is not set (and there is no HYPERDRIVE binding).');
    // A Worker invocation may hold at most six connections open at once: stay below it.
    client = adapterClient(url, 5);
    requestClients.set(cf.ctx, client);
  }
  return client;
}

function nodeClient(): PrismaClient {
  if (process.env.DOOM_DB_DRIVER === 'pg') {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set.');
    return adapterClient(url, 10);
  }
  return new PrismaClient({ log: logLevels });
}

export const prisma: PrismaClient = inWorkers
  ? new Proxy({} as PrismaClient, {
      get(_target, prop) {
        const client = workersClient();
        const value = Reflect.get(client, prop, client);
        return typeof value === 'function' ? value.bind(client) : value;
      },
      has: (_target, prop) => prop in workersClient(),
    })
  : (globalForPrisma.__doomPrisma ?? nodeClient());

if (!inWorkers && process.env.NODE_ENV !== 'production') globalForPrisma.__doomPrisma = prisma;

/** Either the root client or an interactive-transaction client. */
export type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Run `fn` in a SERIALIZABLE transaction, retrying on serialization failures
 * (Prisma P2034 / Postgres 40001) with jittered backoff. Use for every money or
 * stock mutation (ledger postings, reservations, order placement).
 */
export async function serializable<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  opts: { maxRetries?: number; timeoutMs?: number } = {},
): Promise<T> {
  const maxRetries = opts.maxRetries ?? 4;
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(fn, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: opts.timeoutMs ?? 15_000,
        maxWait: 5_000,
      });
    } catch (err) {
      if (attempt < maxRetries && isSerializationFailure(err)) {
        await new Promise((r) => setTimeout(r, 25 * 2 ** attempt + Math.random() * 25));
        continue;
      }
      throw err;
    }
  }
}

export function isSerializationFailure(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2034') return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /40001|could not serialize access|deadlock detected|40P01/.test(msg);
}

/** True when `err` is a unique-constraint violation (optionally on a given field). */
export function isUniqueViolation(err: unknown, field?: string): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') return false;
  if (!field) return true;
  const target = (err.meta as { target?: string[] | string } | undefined)?.target;
  return Array.isArray(target) ? target.includes(field) : typeof target === 'string' && target.includes(field);
}
