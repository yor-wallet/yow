/**
 * The Samsung pack (data/catalogue/samsung-official-2026-12): the manufacturer's own product images, one per
 * colour sold, kept apart from the owner's photos. Photos only: a model gets a DRAFT product with one image per
 * colour and NO variant of its own; when the product already sells a colour, the photo goes to that colour.
 * Nothing here ever writes a price or a stock quantity. Runs against PostgreSQL (doom_test); everything created
 * is removed afterwards.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { prisma } from '@/lib/db';
import type { Actor } from '@/lib/admin/actor';
import { readImportMeta } from '@/lib/admin/catalogue-import';
import { VISUAL_PACKS, importVisualPackModel, loadVisualPack, packImageAlt, visualPackSummary } from '@/lib/admin/visual-pack-import';
import { BRANDS, CATEGORIES } from '@/prisma/seed-data';
import { RUN, cleanup, createUser } from './shop/fixtures';

const KEY = 'samsung-official-2026-12' as const;
const SLUG = 'samsung-galaxy-s23';
const root = path.join(process.cwd(), 'data/catalogue', KEY);
const shipped = path.join(process.cwd(), 'public/photos', KEY);
let catalog: Actor;
let createdCategory = false;

async function removeProduct(slug: string) {
  const p = await prisma.product.findUnique({ where: { slug }, select: { id: true } });
  if (!p) return;
  await prisma.auditLog.deleteMany({ where: { entityId: p.id } });
  await prisma.product.delete({ where: { id: p.id } });
}

beforeAll(async () => {
  const u = await createUser();
  await prisma.user.update({ where: { id: u.id }, data: { role: 'CATALOG' } });
  catalog = { id: u.id, role: 'CATALOG' };
  createdCategory = !(await prisma.category.findUnique({ where: { slug: 'smartphones-samsung' } }));
  await removeProduct(SLUG);
});

afterAll(async () => {
  await removeProduct(SLUG);
  if (createdCategory) {
    const c = await prisma.category.findUnique({ where: { slug: 'smartphones-samsung' }, select: { id: true, _count: { select: { products: true, children: true } } } });
    if (c && c._count.products === 0 && c._count.children === 0) await prisma.category.delete({ where: { id: c.id } });
  }
  await cleanup();
  await prisma.$disconnect();
});

describe('the Samsung official pack', () => {
  it('is registered as a manufacturer pack with Samsung and its shelf as defaults', () => {
    const def = VISUAL_PACKS.find((p) => p.key === KEY);
    expect(def).toMatchObject({ origin: 'manufacturer', brand: { slug: 'samsung' }, categorySlug: 'smartphones-samsung' });
    expect(BRANDS.some((b) => b.slug === 'samsung')).toBe(true);
    expect(CATEGORIES.flatMap((c) => c.children.map((ch) => ch.slug))).toContain('smartphones-samsung');
  });

  it('is well-formed: 15 models, 55 images, one image per colour, rights noted, source named', async () => {
    expect(await visualPackSummary(KEY)).toMatchObject({ models: 15, images: 55, origin: 'manufacturer' });
    const pack = await loadVisualPack(KEY);
    expect(pack.sources.models_and_colors).toMatch(/^https:\/\/www\.samsung\.com\//);
    for (const m of pack.models) {
      expect(m.storage_fr, m.id).toEqual([]); // capacities, prices and stock are the shop's to set
      expect(m.to_verify, m.id).toMatch(/Droits d'usage/);
      expect(new Set(m.variants.map((v) => v.color_en.toLowerCase())).size, m.id).toBe(m.variants.length);
      for (const v of m.variants) {
        expect(v.id, v.id).toBe(`${m.id}-${v.color_en.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`);
        await expect(fs.access(path.join(root, v.webp)), v.webp).resolves.toBeUndefined();
      }
    }
  });

  it('only holds clean product shots: square, white all round, never enlarged past 1000 px', async () => {
    const pack = await loadVisualPack(KEY);
    for (const m of pack.models) {
      for (const v of m.variants) {
        const { data, info } = await sharp(path.join(root, v.webp)).raw().toBuffer({ resolveWithObject: true });
        expect(info.width, v.id).toBe(info.height);
        expect(info.width, v.id).toBeGreaterThanOrEqual(600);
        expect(info.width, v.id).toBeLessThanOrEqual(1000);
        const px = (x: number, y: number) => [0, 1, 2].map((c) => data[(y * info.width + x) * info.channels + c]!);
        for (const [x, y] of [[0, 0], [info.width - 1, 0], [0, info.height - 1], [info.width - 1, info.height - 1], [info.width >> 1, 0], [info.width >> 1, info.height - 1]] as const) {
          expect(Math.min(...px(x, y)), `${v.id} @${x},${y}`).toBeGreaterThanOrEqual(250);
        }
      }
    }
  });

  it('ships every photo with the application: webp, avif and the 480 px copies', async () => {
    const pack = await loadVisualPack(KEY);
    for (const m of pack.models) {
      for (const v of m.variants) {
        for (const file of [`${v.id}.webp`, `${v.id}.avif`, `${v.id}-480.webp`, `${v.id}-480.avif`]) {
          await expect(fs.access(path.join(shipped, m.id, file)), `${m.id}/${file}`).resolves.toBeUndefined();
        }
      }
    }
  });

  it('gives every photo of a product its own alt text, across the iPhone, owner and Samsung packs', async () => {
    const seen = new Map<string, string>();
    const add = (productSlug: string, alt: string, origin: string) => {
      const k = `${productSlug}|${alt}`;
      expect(seen.has(k), `${k} (${origin} vs ${seen.get(k)})`).toBe(false);
      seen.set(k, origin);
    };
    for (const def of VISUAL_PACKS) {
      const pack = await loadVisualPack(def.key);
      for (const m of pack.models) {
        const brand = m.brand ?? def.brand;
        for (const v of m.variants) add(`${brand!.slug}-${m.id}`, packImageAlt(m.name, v.color_en, v.view).en, def.key);
      }
    }
    expect(seen.size).toBeGreaterThan(55);
  });
});

describe('importing a Samsung model', () => {
  it('creates a draft with one photo per colour, no variant, no price, no stock; a second run adds nothing', async () => {
    const pack = await loadVisualPack(KEY);
    const index = pack.models.findIndex((m) => m.id === 'galaxy-s23');
    const first = await importVisualPackModel(catalog, KEY, index, { bundled: true });
    expect(first).toMatchObject({ productCreated: true, variantsCreated: 0, imagesCreated: 4, total: 15 });

    const p = await prisma.product.findUniqueOrThrow({ where: { slug: SLUG }, include: { variants: true, images: true, brand: true, category: true } });
    expect(p.status).toBe('DRAFT');
    expect(p.brand?.slug).toBe('samsung');
    expect(p.category.slug).toBe('smartphones-samsung');
    expect(p.variants).toHaveLength(0);
    expect(p.images).toHaveLength(4);
    expect(p.images.map((i) => i.key).sort()).toEqual(pack.models[index]!.variants.map((v) => `bundled/${KEY}/galaxy-s23/${v.id}.webp`).sort());
    expect(p.images.every((i) => i.variantId === null && i.width === i.height && i.width > 0)).toBe(true);
    const meta = readImportMeta(p.importMeta);
    expect(meta?.batch).toBe(KEY);
    expect(meta?.specsStatus).toMatch(/manufacturer's own product page/);
    expect(meta?.specsStatus).toMatch(/commercial-use rights still to be confirmed/);
    expect(meta?.toVerify).toMatch(/Droits d'usage/);
    expect(meta?.sourceUrl).toBe('https://www.samsung.com/ae/smartphones/');

    const again = await importVisualPackModel(catalog, KEY, index, { bundled: true });
    expect(again).toMatchObject({ productCreated: false, variantsCreated: 0, imagesCreated: 0 });
    expect(await prisma.productImage.count({ where: { productId: p.id } })).toBe(4);
  }, 120_000);

  it('attaches the photo to the colour the product already sells and leaves price, stock and status alone', async () => {
    await removeProduct(SLUG);
    const category = await prisma.category.findUniqueOrThrow({ where: { slug: 'smartphones-samsung' } });
    const brand = await prisma.brand.upsert({ where: { slug: 'samsung' }, update: {}, create: { slug: 'samsung', name: 'Samsung' }, select: { id: true } });
    const product = await prisma.product.create({
      data: {
        slug: SLUG,
        sku: `${RUN}-S23`,
        categoryId: category.id,
        brandId: brand.id,
        name: { ar: 'جالاكسي S23', en: 'Galaxy S23', fr: 'Galaxy S23' },
        status: 'ACTIVE',
        warrantyMonths: 24,
        weightGrams: 170,
        volumeCm3: 400,
        variants: { create: [{ sku: `${RUN}-S23-CREAM`, color: 'Cream', capacity: '256 GB', storageGb: 256, priceBaisa: 199000, stock: 3, isDefault: true, sort: 0 }] },
      },
      select: { id: true },
    });
    const pack = await loadVisualPack(KEY);
    const index = pack.models.findIndex((m) => m.id === 'galaxy-s23');
    const step = await importVisualPackModel(catalog, KEY, index, { bundled: true });
    expect(step).toMatchObject({ productCreated: false, variantsCreated: 0, imagesCreated: 4 });

    const after = await prisma.product.findUniqueOrThrow({ where: { id: product.id }, include: { variants: true, images: true } });
    expect(after.status).toBe('ACTIVE');
    expect(after.variants).toHaveLength(1);
    expect(after.variants[0]).toMatchObject({ priceBaisa: 199000, stock: 3, color: 'Cream' });
    const cream = after.images.find((i) => i.key.endsWith('galaxy-s23-cream.webp'));
    expect(cream?.variantId).toBe(after.variants[0]!.id);
    expect(after.images.filter((i) => i.variantId === null)).toHaveLength(3);
  }, 120_000);
});
