import { prisma } from '@/lib/db';
import { mediaUrl } from '@/lib/storage';
import { categoryScopeIds } from './queries';

/**
 * Real photos to represent a category or a campaign aimed at one (home banner, category tiles).
 * Only products that are published and have a photo qualify; the featured ones come first, then the newest.
 * Nothing is ever drawn or invented: no product with a photo ⇒ no image (the caller shows an icon / no visual).
 */

export type ShowcaseImage = { src: string; width: number; height: number };

/** Featured first, then the newest; a product really on sale (priced, in stock) beats one without a price yet. */
async function bestProduct(categoryIds: string[]) {
  const base = { status: 'ACTIVE' as const, isSellable: true, categoryId: { in: categoryIds }, images: { some: {} } };
  const select = { id: true, images: { orderBy: { sort: 'asc' as const }, take: 1, select: { key: true, width: true, height: true } } };
  const orderBy = [{ isFeatured: 'desc' as const }, { createdAt: 'desc' as const }];
  const onSale = await prisma.product.findFirst({
    where: { ...base, variants: { some: { isActive: true, priceBaisa: { not: null }, stock: { gt: 0 } } } },
    orderBy,
    select,
  });
  return onSale ?? prisma.product.findFirst({ where: base, orderBy, select });
}

/** The product whose photo best represents the category `slug` (and its sub-categories). */
export async function showcaseProductIdForCategory(slug: string): Promise<string | null> {
  const ids = await categoryScopeIds([slug]);
  if (ids.length === 0) return null;
  return (await bestProduct(ids))?.id ?? null;
}

/** One photo per top-level category (by category id), for the home category tiles. */
export async function loadCategoryImages(): Promise<Record<string, ShowcaseImage | null>> {
  const top = await prisma.category.findMany({ where: { parentId: null, isActive: true }, orderBy: { sort: 'asc' }, select: { id: true, slug: true } });
  const out: Record<string, ShowcaseImage | null> = {};
  for (const c of top) {
    const ids = await categoryScopeIds([c.slug]);
    const p = ids.length ? await bestProduct(ids) : null;
    const img = p?.images[0];
    const src = img ? mediaUrl(img.key) : null;
    out[c.id] = img && src ? { src, width: img.width, height: img.height } : null;
  }
  return out;
}
