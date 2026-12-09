import { useLocale, useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { Badge } from '@/components/ui/Badge';
import { Price } from '@/components/ui/Price';
import { Ltr } from '@/components/ui/Ltr';
import { flexMonthlyFrom } from '@/lib/catalog/flex-preview';
import { productPath } from '@/lib/catalog/paths';
import type { ProductCardData } from '@/lib/catalog/types';
import { formatBaisa } from '@/lib/money';
import { cn } from '@/lib/cn';
import { FavoriteButton, QuickAddButton } from './ProductCardActions';
import { ShopImage } from './ShopImage';
import { NoImage } from './NoImage';

/**
 * Product card used by rails, grids, search results and favourites. Works in server and
 * client trees (no server-only imports). The whole card is one link (stretched name link);
 * the heart and the quick-add button sit above it.
 */
export function ProductCard({
  product,
  favorite = false,
  showFavorite = true,
  priority = false,
  className,
}: {
  product: ProductCardData;
  favorite?: boolean;
  showFavorite?: boolean;
  /** First images of a page (above the fold) load eagerly. */
  priority?: boolean;
  className?: string;
}) {
  const t = useTranslations('catalog.card');
  const locale = useLocale();
  const purchasable = product.availability === 'in_stock' || product.availability === 'low_stock';
  const stockLabel = {
    in_stock: t('inStock'),
    low_stock: t('lowStock'),
    out_of_stock: t('outOfStock'),
    unavailable: t('unavailable'),
  }[product.availability];
  const flexMonthly = flexMonthlyFrom(product.priceBaisa);
  const promoLabel = product.promo
    ? product.promo.type === 'PERCENT'
      ? t('promoPercent', { value: Number((product.promo.value / 100).toFixed(2)) })
      : t('promoFixed', { amount: formatBaisa(product.promo.value, locale) })
    : null;

  const lowOrOut = product.availability !== 'in_stock';
  return (
    <article
      data-testid="product-card"
      className={cn(
        'group relative flex h-full min-w-0 flex-col overflow-hidden rounded-card border border-border bg-surface shadow-card',
        'transition-[transform,box-shadow] duration-(--dur-card) ease-ios hover:-translate-y-0.5 hover:shadow-float active:scale-[0.985]',
        className,
      )}
    >
      {/* White plate: studio photos melt into it (multiply), whatever the theme. */}
      <div className="relative m-1.5 aspect-square overflow-hidden rounded-xl bg-white">
        {product.image ? (
          <ShopImage
            src={product.image.src}
            width={product.image.width}
            height={product.image.height}
            alt={product.image.alt}
            sizes="(min-width: 1280px) 22vw, (min-width: 768px) 30vw, 46vw"
            priority={priority}
            className="size-full object-contain p-3 mix-blend-multiply transition-transform duration-(--dur-card) ease-premium group-hover:scale-[1.04]"
          />
        ) : (
          // No photo supplied yet: say so (owner's specification §4). No drawing stands in for the product.
          <NoImage />
        )}
        <div className="pointer-events-none absolute inset-x-2 top-2 flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col items-start gap-1">
            {promoLabel ? <Badge variant="secondary">{promoLabel}</Badge> : null}
            {product.isNew ? <Badge variant="primary">{t('new')}</Badge> : null}
          </div>
          {showFavorite ? (
            <div className="pointer-events-auto">
              <FavoriteButton productId={product.id} initial={favorite} />
            </div>
          ) : null}
        </div>
        {purchasable && product.quickAddVariantId ? (
          <div className="absolute bottom-2 end-2 lg:hidden">
            <QuickAddButton variantId={product.quickAddVariantId} name={product.name} variant="fab" />
          </div>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-1 px-3 pb-3 pt-1.5 sm:px-4 sm:pb-4">
        {product.brand ? <p className="truncate text-xs font-semibold text-muted">{product.brand}</p> : null}
        <h3 className="line-clamp-2 min-h-[2.6em] text-sm font-bold leading-snug sm:text-[15px]">
          <Link
            href={productPath(product.slug)}
            className="outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:outline-2 focus-visible:after:outline-offset-[-2px] focus-visible:after:outline-ring"
          >
            <Ltr>{product.name}</Ltr>
          </Link>
        </h3>

        <div className="mt-auto flex flex-col gap-1 pt-1">
          <div className="flex flex-wrap items-baseline gap-x-1.5">
            {product.priceBaisa !== null && product.priceFrom ? <span className="text-xs text-muted">{t('from')}</span> : null}
            <Price baisa={product.priceBaisa} compareAtBaisa={product.compareAtBaisa} size="md" className="font-display" />
          </div>
          {flexMonthly !== null ? <p className="text-xs text-muted">{t('flexFrom', { amount: formatBaisa(flexMonthly, locale) })}</p> : null}
          {/* "In stock" is the normal state: only a limited or missing stock is worth saying. */}
          {lowOrOut ? <StockChip availability={product.availability} label={stockLabel} /> : null}
        </div>

        <div className="mt-2 hidden lg:block">
          {purchasable && product.quickAddVariantId ? (
            <QuickAddButton variantId={product.quickAddVariantId} name={product.name} />
          ) : purchasable ? (
            <Link
              href={productPath(product.slug)}
              aria-label={t('chooseOptionsNamed', { name: product.name })}
              className="relative z-10 inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-border-strong px-3 text-sm font-semibold transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {t('chooseOptions')}
            </Link>
          ) : null}
        </div>
      </div>
    </article>
  );
}

const STOCK_DOT = {
  in_stock: 'bg-success',
  low_stock: 'bg-amber',
  out_of_stock: 'bg-error',
  unavailable: 'bg-muted',
} as const;

/** Availability chip: a small status dot and the label. */
export function StockChip({ availability, label }: { availability: ProductCardData['availability']; label: string }) {
  return (
    <p
      className={cn(
        'inline-flex items-center gap-1.5 text-xs font-semibold',
        availability === 'low_stock' ? 'text-fg' : availability === 'in_stock' ? 'text-muted' : 'text-muted',
      )}
      data-availability={availability}
    >
      <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', STOCK_DOT[availability])} />
      {label}
    </p>
  );
}
