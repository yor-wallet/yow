import type { CSSProperties } from 'react';
import { ArrowRight, CalendarClock, MessageCircle, PackageSearch, Search, ShieldCheck, Star, Tag, Truck, Zap } from 'lucide-react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { Badge } from '@/components/ui/Badge';
import { buttonClasses } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { CategoryIcon } from '@/components/ui/CategoryIcon';
import { InView } from '@/components/ui/InView';
import type { ShowcaseImage } from '@/lib/catalog/showcase';
import { Reveal } from '@/components/ui/Reveal';
import { SectionHeading } from '@/components/ui/SectionHeading';
import { Skeleton } from '@/components/ui/Skeleton';
import type { PromotionView } from '@/lib/catalog/cache';
import { computeSchedule, FLEX_MONTHS } from '@/lib/catalog/flex-preview';
import { categoryPath, productPath } from '@/lib/catalog/paths';
import type { ReviewView } from '@/lib/catalog/queries';
import type { NavCategory } from '@/lib/nav';
import { localize } from '@/lib/localized';
import { formatBaisa } from '@/lib/money';
import { cn } from '@/lib/cn';
import { PromotionTicket } from './PromotionTicket';
import { Stars } from './Stars';
import { ShopImage } from './ShopImage';

/** Static hero shown only when no campaign is live (the carousel replaces it otherwise). */
export function StaticHero() {
  const t = useTranslations('home');
  return (
    <div data-theme="dark" className="relative overflow-hidden rounded-[28px] bg-gradient-premium px-5 py-6 text-white shadow-float md:px-10 md:py-14 lg:px-14 lg:py-20">
      <div aria-hidden="true" className="pointer-events-none absolute -end-24 -top-24 size-80 rounded-full opacity-60 blur-3xl" style={{ background: 'radial-gradient(circle, rgb(0 217 255 / 0.55), transparent 65%)' }} />
      <div aria-hidden="true" className="pointer-events-none absolute -bottom-28 -start-20 size-72 rounded-full opacity-50 blur-3xl" style={{ background: 'radial-gradient(circle, rgb(255 121 0 / 0.5), transparent 65%)' }} />
      {/* Decorative device showcase (owner-supplied artwork; not a product photo). */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/decor/devices-showcase.webp"
        alt=""
        aria-hidden="true"
        width={736}
        height={350}
        decoding="async"
        className="pointer-events-none absolute -bottom-2 end-0 w-[78%] max-w-[40rem] opacity-55 md:w-[58%] md:opacity-95"
      />
      <div className="relative max-w-2xl">
        <span className="text-sm font-semibold text-yellow">{t('hero.eyebrow')}</span>
        <p className="mt-3 font-display text-[1.5rem] font-extrabold leading-[1.15] md:mt-4 md:text-[clamp(1.85rem,5vw,3.4rem)] md:leading-[1.08]">{t('hero.title')}</p>
        <p className="mt-4 hidden max-w-xl text-base text-mist md:block md:text-lg">{t('hero.subtitle')}</p>
        <div className="mt-4 flex flex-wrap gap-3 md:mt-8">
          <Link href="/categories" className={buttonClasses({ variant: 'accent', size: 'md', className: 'md:min-h-13 md:px-7 md:text-base' })}>
            {t('hero.ctaCategories')}
          </Link>
          <Link href="/search" className={buttonClasses({ variant: 'outline', size: 'lg', className: 'hidden md:inline-flex' })}>
            <Search size={18} aria-hidden="true" />
            {t('hero.ctaSearch')}
          </Link>
        </div>
      </div>
    </div>
  );
}

/** Fixed-size placeholder of the hero while campaigns stream in (no layout shift). */
export function HeroSkeleton() {
  return <Skeleton className="min-h-[36rem] w-full rounded-[28px] md:min-h-[30rem] lg:min-h-[33rem]" />;
}

/**
 * Category shortcuts: round tiles carrying the real photo of the category's best product (the icon when there is none).
 * Phones: one swipeable row with the next tile peeking; desktop: all tiles in one even row.
 */
export function CategoryStrip({ categories, locale, images = {} }: { categories: readonly NavCategory[]; locale: string; images?: Record<string, ShowcaseImage | null> }) {
  const t = useTranslations('home.categories');
  if (categories.length === 0) return null;
  return (
    <section className="page-container mt-5 md:mt-10" aria-labelledby="home-categories-title" data-testid="home-categories">
      <SectionHeading id="home-categories-title" title={t('title')} className="max-md:sr-only" />
      <ul
        data-scroll-x
        className="scrollbar-none -mx-4 flex snap-x gap-3.5 overflow-x-auto scroll-ps-4 px-4 pb-1 md:mx-0 md:grid md:grid-cols-[repeat(auto-fit,minmax(7.5rem,1fr))] md:gap-5 md:overflow-visible md:px-0"
      >
        {categories.map((c) => {
          const image = images[c.id];
          return (
            <li key={c.id} className="w-[4.9rem] shrink-0 snap-start md:w-auto">
              <Link href={categoryPath(c.slug)} className="group flex flex-col items-center gap-2 text-center focus-visible:outline-none">
                <span
                  className="relative grid aspect-square w-full max-w-[4.5rem] place-items-center overflow-hidden rounded-full border border-border bg-surface-2 text-fg transition-[transform,box-shadow] duration-(--dur-card) ease-ios group-hover:-translate-y-0.5 group-hover:shadow-float group-active:scale-95 group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-ring md:max-w-[7rem]"
                  aria-hidden="true"
                >
                  {image ? (
                    <ShopImage src={image.src} width={image.width} height={image.height} alt="" sizes="(min-width: 768px) 7rem, 4.5rem" className="size-full object-contain p-2 mix-blend-multiply transition-transform duration-(--dur-card) ease-premium group-hover:scale-105 md:p-3" />
                  ) : (
                    <CategoryIcon name={c.icon} size={28} />
                  )}
                </span>
                <span className="line-clamp-2 text-xs font-semibold leading-tight text-fg break-words md:text-sm">{localize(c.name, locale)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Live promotions only (loaded from the database; nothing is ever invented). */
export function PromotionStrip({ promotions }: { promotions: readonly PromotionView[] }) {
  const t = useTranslations('home.promoCard');
  if (promotions.length === 0) return null;
  return (
    <div className="mb-6" data-testid="promotion-strip">
      <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {promotions.slice(0, 2).map((p, index) => (
          <li key={p.id} className="min-w-0">
            <InView className="promo-enter h-full" delayMs={index * 70}>
              <PromotionTicket promotion={p} compact />
            </InView>
          </li>
        ))}
      </ul>
      <Link href="/promotions" className="mt-2 inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-accent underline-offset-4 hover:underline">
        {t('view')}
        <ArrowRight size={14} aria-hidden="true" className="flip-rtl" />
      </Link>
    </div>
  );
}

/** DOOM FLEX explainer with a computed illustration (360 OMR, labelled as not an offer). */
export function FlexSection() {
  const t = useTranslations('home.flex');
  const locale = useLocale();
  const ILLUSTRATION_BAISA = 360_000;
  const points = ['transparent', 'noFees', 'wallet'] as const;
  return (
    <section className="page-container mt-16" aria-labelledby="home-flex-title" data-testid="home-flex">
      <Reveal>
        <div data-theme="dark" className="relative overflow-hidden rounded-[28px] bg-night p-6 text-white shadow-float sm:p-10">
          <div aria-hidden="true" className="pointer-events-none absolute -end-24 -top-28 size-96 rounded-full opacity-25 blur-3xl" style={{ background: 'radial-gradient(circle, #fee225, transparent 65%)' }} />
          <div className="relative grid items-center gap-8 lg:grid-cols-2">
            <div className="min-w-0">
              <span className="text-sm font-semibold text-yellow">{t('eyebrow')}</span>
              <h2 id="home-flex-title" className="mt-3 font-display text-[clamp(1.6rem,4vw,2.7rem)] font-extrabold leading-tight">
                {t('title')}
              </h2>
              <p className="mt-3 text-base text-mist sm:text-lg">{t('lead')}</p>
              <ul className="mt-5 space-y-2">
                {points.map((k) => (
                  <li key={k} className="flex items-start gap-2 text-sm">
                    <ShieldCheck size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-yellow" />
                    <span>{t(`points.${k}`)}</span>
                  </li>
                ))}
              </ul>
              <Link href="/flex" className={cn(buttonClasses({ variant: 'accent', size: 'lg' }), 'mt-6')}>
                {t('cta')}
              </Link>
              <p className="mt-3 text-xs text-mist">{t('conditions')}</p>
            </div>
            <figure className="min-w-0">
              <figcaption className="mb-3 flex items-center gap-2">
                <span className="rounded-pill border border-yellow/60 px-2.5 py-0.5 text-xs font-bold text-yellow">{t('example')}</span>
                <span className="text-xs text-mist">{t('exampleCaption')}</span>
              </figcaption>
              <ul className="grid grid-cols-3 items-end gap-2.5 sm:gap-4" aria-label={t('example')}>
                {FLEX_MONTHS.map((m) => {
                  const s = computeSchedule(ILLUSTRATION_BAISA, m);
                  // Bar height proportional to the monthly amount after the first instalment (the 3-month one is the tallest).
                  const height = `${Math.max(12, Math.round((s.monthlyBaisa / computeSchedule(ILLUSTRATION_BAISA, 3).monthlyBaisa) * 100))}%`;
                  return (
                    <li key={m} className="flex min-w-0 flex-col items-stretch">
                      <div className="flex h-40 items-end sm:h-48" aria-hidden="true">
                        <div className="w-full rounded-t-2xl bg-yellow" style={{ height } as CSSProperties} />
                      </div>
                      <div className="rounded-b-2xl border border-white/15 bg-night-2 p-2.5 text-center sm:p-3">
                        <p className="text-xs text-mist">{t('months', { count: m })}</p>
                        <p className="mt-0.5 font-display text-sm font-bold tabular-nums [unicode-bidi:isolate] sm:text-base">{formatBaisa(s.monthlyBaisa, locale)}</p>
                        <p className="text-[11px] text-mist">{t('perMonthUnit')}</p>
                        <p className="mt-0.5 text-[11px] text-mist tabular-nums [unicode-bidi:isolate]">{t('first', { amount: formatBaisa(s.firstBaisa, locale) })}</p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </figure>
          </div>
        </div>
      </Reveal>
    </section>
  );
}

/** DOOM EXPRESS explainer. Targets only: availability and fees are confirmed at checkout. */
export function ExpressSection() {
  const t = useTranslations('home.express');
  return (
    <section className="page-container mt-12" aria-labelledby="home-express-title" data-testid="home-express">
      <Reveal>
        <div data-theme="dark" className="relative overflow-hidden rounded-[28px] bg-night p-6 text-white shadow-float sm:p-10">
          <div className="relative grid items-center gap-8 lg:grid-cols-[1.2fr_0.8fr]">
            <div className="min-w-0">
              <span className="text-sm font-semibold text-yellow">{t('eyebrow')}</span>
              <h2 id="home-express-title" className="mt-3 font-display text-[clamp(1.5rem,3.8vw,2.5rem)] font-extrabold leading-tight">
                {t('title')}
              </h2>
              <p className="mt-3 text-mist">{t('lead')}</p>
              <p className="mt-4 flex items-center gap-2 text-sm font-medium">
                <CalendarClock size={18} aria-hidden="true" className="text-yellow" />
                {t('tracking')}
              </p>
              <p className="mt-2 text-xs text-mist">{t('note')}</p>
              <Link href="/delivery" className={cn(buttonClasses({ variant: 'primary', size: 'md' }), 'mt-5')}>
                {t('cta')}
              </Link>
            </div>
            <dl className="grid grid-cols-2 gap-3">
              <div className="rounded-2xl border border-white/15 bg-night-2 p-4">
                <dt className="flex items-center gap-2 text-sm text-mist">
                  <Truck size={16} aria-hidden="true" />
                  {t('standard')}
                </dt>
                <dd className="mt-1 font-display text-2xl font-extrabold tabular-nums sm:text-3xl">{t('standardTime')}</dd>
              </div>
              <div className="rounded-2xl border-2 border-yellow bg-night-2 p-4">
                <dt className="flex items-center gap-2 text-sm text-mist">
                  <Zap size={16} aria-hidden="true" className="text-yellow" />
                  {t('expressLabel')}
                </dt>
                <dd className="mt-1 font-display text-2xl font-extrabold tabular-nums sm:text-3xl">{t('expressTime')}</dd>
              </div>
            </dl>
          </div>
        </div>
      </Reveal>
    </section>
  );
}

/** Verified-purchase reviews only; an honest empty state when there are none. */
export function ReviewsSection({ reviews }: { reviews: readonly ReviewView[] }) {
  const t = useTranslations('home.reviews');
  const format = useFormatter();
  if (reviews.length === 0) {
    // No review yet: say so in one quiet line (never an invented review, never a big empty box).
    return (
      <section className="page-container mt-12" aria-labelledby="home-reviews-title" data-testid="home-reviews">
        <p id="home-reviews-title" className="flex items-center justify-center gap-2 rounded-2xl border border-border bg-surface px-4 py-3 text-center text-sm text-muted">
          <Star size={16} aria-hidden="true" className="shrink-0 text-fg" />
          {t('emptyNote')}
        </p>
      </section>
    );
  }
  return (
    <section className="page-container mt-14" aria-labelledby="home-reviews-title" data-testid="home-reviews">
      <Reveal>
        <SectionHeading id="home-reviews-title" eyebrow={t('eyebrow')} title={t('title')} className="mb-2 sm:mb-2" />
        <p className="mb-5 max-w-2xl text-sm text-muted">{t('subtitle')}</p>
        {(
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {reviews.map((r) => (
              <li key={r.id} className="min-w-0">
                <Card tone="glass" interactive className="flex h-full flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <Stars rating={r.rating} label={t('rating', { rating: r.rating })} className="drop-shadow-[0_0_6px_rgb(255_174_0/0.6)]" />
                    <Badge variant="success">{t('verified')}</Badge>
                  </div>
                  {r.title ? <p className="font-semibold">{r.title}</p> : null}
                  <p className="line-clamp-4 text-sm text-muted">{r.text}</p>
                  <p className="mt-auto text-xs text-muted">
                    {r.author} · {format.dateTime(new Date(r.createdAt), 'short')}
                  </p>
                  {r.product ? (
                    <Link href={productPath(r.product.slug)} className="relative z-10 text-sm font-semibold text-accent underline-offset-4 hover:underline">
                      {t('about', { product: r.product.name })}
                    </Link>
                  ) : null}
                </Card>
              </li>
            ))}
          </ul>
        )}
      </Reveal>
    </section>
  );
}

export function ReviewsSkeleton() {
  return (
    <section className="page-container mt-14" aria-hidden="true">
      <Skeleton className="h-3 w-28 rounded-md" />
      <Skeleton className="mt-3 h-7 w-52 rounded-lg" />
      <Skeleton className="mb-5 mt-3 h-4 w-80 max-w-full rounded-md" />
      <Skeleton className="h-40 w-full rounded-card" />
    </section>
  );
}

export function SupportSection() {
  const t = useTranslations('home.support');
  const items = [
    { href: '/account/support', icon: MessageCircle, title: t('ticket'), text: t('ticketText') },
    { href: '/orders', icon: PackageSearch, title: t('orders'), text: t('ordersText') },
    { href: '/delivery', icon: Truck, title: t('delivery'), text: t('deliveryText') },
  ] as const;
  return (
    <section className="page-container mt-14" aria-labelledby="home-support-title" data-testid="home-support">
      <Reveal>
        <SectionHeading id="home-support-title" eyebrow={t('eyebrow')} title={t('title')} className="mb-2 sm:mb-2" />
        <p className="mb-5 max-w-2xl text-sm text-muted">{t('subtitle')}</p>
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {items.map(({ href, icon: Icon, title, text }) => (
            <li key={href} className="min-w-0">
              <Link
                href={href}
                className="group flex h-full items-start gap-3 rounded-card border border-border bg-surface p-4 shadow-card transition-[transform,box-shadow] duration-(--dur-card) ease-ios hover:-translate-y-0.5 hover:shadow-float active:scale-[0.985]"
              >
                <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-yellow text-night">
                  <Icon size={20} aria-hidden="true" />
                </span>
                <span className="min-w-0">
                  <span className="block font-display font-semibold">{title}</span>
                  <span className="mt-0.5 block text-sm text-muted">{text}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Reveal>
    </section>
  );
}
