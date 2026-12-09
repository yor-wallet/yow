'use client';

import { useRef, useState, useTransition } from 'react';
import { Heart, Loader2, Plus, Scale, Share2, ShoppingCart } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Link, usePathname, useRouter } from '@/i18n/navigation';
import { flyToCart } from '@/components/ui/fly-to-cart';
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/cn';
import { addToCartAction, toggleCompareAction, toggleFavoriteAction, type CartActionError } from '@/app/[locale]/(shop)/actions';

export type CatalogErrorKey = 'generic' | 'signInRequired' | 'compareLimit' | 'notFound' | 'unavailable' | 'outOfStock' | 'invalidQty' | 'rateLimited';

/** Maps an action error code to the `catalog.errors.*` message key. */
export function cartErrorKey(code: CartActionError | 'signInRequired' | 'limit_reached' | 'invalid'): CatalogErrorKey {
  switch (code) {
    case 'not_found':
      return 'notFound';
    case 'unavailable':
      return 'unavailable';
    case 'out_of_stock':
      return 'outOfStock';
    case 'invalid_qty':
    case 'invalid':
      return 'invalidQty';
    case 'rate_limited':
      return 'rateLimited';
    case 'signInRequired':
      return 'signInRequired';
    default:
      return 'generic';
  }
}

/**
 * One-tap "add to cart" for products with a single purchasable variant. `fab`: a round "+" button laid over the photo
 * (phones); `full`: the labelled button under the card (desktop). The photo flies to the cart icon once added.
 */
export function QuickAddButton({ variantId, name, className, variant = 'full' }: { variantId: string; name: string; className?: string; variant?: 'full' | 'fab' }) {
  const t = useTranslations('catalog');
  const { toast } = useToast();
  const [pending, start] = useTransition();
  const ref = useRef<HTMLButtonElement>(null);
  const fab = variant === 'fab';
  return (
    <button
      ref={ref}
      type="button"
      disabled={pending}
      aria-busy={pending || undefined}
      aria-label={t('card.quickAddNamed', { name })}
      data-testid={fab ? 'quick-add-fab' : 'quick-add'}
      onClick={() =>
        start(async () => {
          const res = await addToCartAction(variantId, 1);
          if (res.ok) {
            flyToCart(ref.current);
            toast({ title: t('card.added'), description: t('card.addedText', { name }), variant: 'success' });
          } else toast({ title: t(`errors.${cartErrorKey(res.error)}`), variant: 'error' });
        })
      }
      className={cn(
        fab
          ? 'relative z-10 grid size-11 place-items-center rounded-full bg-yellow text-night shadow-card'
          : 'relative z-10 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-gradient-primary px-3 text-sm font-semibold text-on-accent shadow-glow-blue',
        'transition-[transform,box-shadow] duration-(--dur-btn) ease-snappy hover:shadow-glow-cyan active:scale-[0.94] disabled:opacity-60',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        className,
      )}
    >
      {pending ? (
        <Loader2 size={18} className="animate-spin" aria-hidden="true" />
      ) : fab ? (
        <Plus size={22} strokeWidth={2.6} aria-hidden="true" />
      ) : (
        <ShoppingCart size={18} aria-hidden="true" className="flip-rtl" />
      )}
      {fab ? null : <span className="truncate">{t('card.quickAdd')}</span>}
    </button>
  );
}

/** Heart toggle. Visitors are sent to the login page and come back to where they were. */
export function FavoriteButton({
  productId,
  initial,
  className,
}: {
  productId: string;
  initial: boolean;
  className?: string;
}) {
  const t = useTranslations('catalog');
  const { toast } = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const [favorited, setFavorited] = useState(initial);
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      aria-pressed={favorited}
      aria-label={favorited ? t('card.favoriteRemove') : t('card.favoriteAdd')}
      data-testid="favorite-toggle"
      onClick={() =>
        start(async () => {
          const res = await toggleFavoriteAction(productId);
          if (res.ok) {
            setFavorited(res.favorited);
            toast({ title: t(res.favorited ? 'card.favoriteAdded' : 'card.favoriteRemoved'), variant: 'success', durationMs: 2500 });
          } else if (res.error === 'signInRequired') {
            router.push({ pathname: '/login', query: { next: pathname } });
          } else {
            toast({ title: t(`errors.${cartErrorKey(res.error)}`), variant: 'error' });
          }
        })
      }
      className={cn(
        'relative z-10 grid size-11 place-items-center rounded-full border border-border bg-bg/70 text-fg backdrop-blur',
        'transition-[transform,color,background-color] duration-(--dur-btn) ease-snappy hover:bg-surface-2 active:scale-95 disabled:opacity-60',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        favorited && 'text-error',
        className,
      )}
    >
      <Heart key={favorited ? 'on' : 'off'} size={20} aria-hidden="true" fill={favorited ? 'currentColor' : 'none'} className={favorited ? 'animate-pop' : undefined} />
    </button>
  );
}

/** Share the current page (native share sheet, else copy the link). `iconOnly` for compact title rows. */
export function ShareButton({ title, iconOnly = false, className }: { title: string; iconOnly?: boolean; className?: string }) {
  const t = useTranslations('product.share');
  const { toast } = useToast();
  const share = async () => {
    const url = window.location.href;
    try {
      if (navigator.share) {
        await navigator.share({ title, url });
      } else {
        await navigator.clipboard.writeText(url);
        toast({ title: t('copied'), variant: 'success', durationMs: 2500 });
      }
    } catch (err) {
      if ((err as DOMException)?.name !== 'AbortError') toast({ title: t('failed'), variant: 'error' });
    }
  };
  return (
    <button
      type="button"
      onClick={share}
      aria-label={iconOnly ? t('label') : undefined}
      data-testid="share"
      className={cn(
        'inline-flex min-h-11 items-center justify-center gap-2 rounded-full text-sm font-semibold text-fg transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        iconOnly ? 'size-11' : 'px-4',
        className,
      )}
    >
      <Share2 size={iconOnly ? 20 : 18} aria-hidden="true" />
      {iconOnly ? null : t('label')}
    </button>
  );
}

/** "Compare" toggle on the product page. Visitors are sent to sign in and come back. */
export function CompareButton({ productId, initial, className }: { productId: string; initial: boolean; className?: string }) {
  const t = useTranslations('product.compare');
  const tc = useTranslations('catalog');
  const { toast } = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const [compared, setCompared] = useState(initial);
  const [pending, start] = useTransition();
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-x-3 gap-y-1', className)}>
      <button
        type="button"
        disabled={pending}
        aria-pressed={compared}
        data-testid="compare-toggle"
        onClick={() =>
          start(async () => {
            const res = await toggleCompareAction(productId);
            if (res.ok) {
              setCompared(res.compared);
              toast({ title: t(res.compared ? 'added' : 'removed'), variant: 'success', durationMs: 2500 });
            } else if (res.error === 'signInRequired') {
              router.push({ pathname: '/login', query: { next: pathname } });
            } else {
              toast({ title: tc(`errors.${res.error === 'limit_reached' ? 'compareLimit' : cartErrorKey(res.error)}`), variant: 'error' });
            }
          })
        }
        className={cn(
          'inline-flex min-h-11 items-center gap-2 rounded-pill border px-4 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60',
          compared ? 'border-blue bg-blue/10 text-fg' : 'border-border-strong text-fg hover:bg-surface-2',
        )}
      >
        <Scale size={18} aria-hidden="true" />
        {t(compared ? 'remove' : 'add')}
      </button>
      {compared ? (
        <Link href="/compare" className="inline-flex min-h-11 items-center text-sm font-semibold text-accent underline-offset-4 hover:underline" data-testid="compare-view">
          {t('view')}
        </Link>
      ) : null}
    </span>
  );
}
