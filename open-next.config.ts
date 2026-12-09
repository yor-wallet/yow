import { defineCloudflareConfig } from '@opennextjs/cloudflare';

/**
 * OpenNext (Cloudflare) build settings for DOOM. Every page is rendered on demand and nothing relies on the
 * incremental cache for correctness, so the cache is left at its default (none): the catalogue helpers
 * (`unstable_cache`) then read the database on each request, which is slower but always right. A KV incremental
 * cache plus a tag cache can be added later without touching the application code.
 */
export default defineCloudflareConfig();
