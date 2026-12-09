'use client';

import type { CSSProperties } from 'react';
import { Heart, House, LayoutGrid, ShoppingCart, UserRound, type LucideIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Link, usePathname } from '@/i18n/navigation';
import { CountBubble } from '@/components/ui/Badge';
import { cn } from '@/lib/cn';

type Item = { key: 'home' | 'categories' | 'favorites' | 'cart' | 'profile'; href: string; icon: LucideIcon; match: RegExp };

const ITEMS: Item[] = [
  { key: 'home', href: '/', icon: House, match: /^\/$/ },
  { key: 'categories', href: '/categories', icon: LayoutGrid, match: /^\/(categories|category)(\/|$)/ },
  { key: 'favorites', href: '/favorites', icon: Heart, match: /^\/favorites(\/|$)/ },
  { key: 'cart', href: '/cart', icon: ShoppingCart, match: /^\/(cart|checkout)(\/|$)/ },
  // Orders, wallet and the rest of the account live under the account page.
  { key: 'profile', href: '/account', icon: UserRound, match: /^\/(account|login|register|wallet|flex|orders)(\/|$)/ },
];

/**
 * Mobile tab bar (< lg), iOS style: a floating capsule of frosted glass above the home indicator, the page
 * visibly scrolling underneath. The current tab sits on a yellow capsule that glides from tab to tab with a
 * spring (`.tab-indicator`, transform only). Home — Categories — Favourites — Cart — Account; ≥44px targets.
 */
export function MobileBottomNav({ cartCount }: { cartCount: number }) {
  const t = useTranslations('nav');
  const pathname = usePathname();
  const activeIndex = ITEMS.findIndex((i) => i.match.test(pathname));
  return (
    <nav
      aria-label={t('bottomNavigation')}
      className="pointer-events-none fixed inset-x-0 bottom-0 z-40 px-3 lg:hidden"
      style={{ paddingBottom: 'calc(var(--safe-bottom) + 8px)', paddingLeft: 'max(12px, var(--safe-left))', paddingRight: 'max(12px, var(--safe-right))' }}
      data-testid="bottom-nav"
    >
      <div className="material pointer-events-auto relative mx-auto max-w-xl rounded-[28px]">
        <ul className="relative grid h-(--bottom-nav-h) grid-cols-5 p-1.5">
          {/* The selection capsule: one column wide, moved by whole columns. */}
          <li
            aria-hidden="true"
            className={cn('tab-indicator pointer-events-none absolute inset-y-1.5 start-1.5 w-[calc((100%-0.75rem)/5)] rounded-[22px] bg-yellow', activeIndex < 0 && 'opacity-0')}
            style={{ '--tab-i': Math.max(activeIndex, 0) } as CSSProperties}
          />
          {ITEMS.map(({ key, href, icon: Icon }, index) => {
            const active = index === activeIndex;
            const label = key === 'profile' ? t('profile') : t(key);
            return (
              <li key={key} className="relative min-w-0">
                <Link
                  href={href}
                  aria-current={active ? 'page' : undefined}
                  aria-label={key === 'cart' ? t('cartCount', { count: cartCount }) : undefined}
                  className={cn(
                    'press flex h-full min-h-11 flex-col items-center justify-center gap-0.5 rounded-[22px] text-[11px] font-semibold',
                    active ? 'text-on-accent' : 'text-muted hover:text-fg',
                  )}
                >
                  <span className="relative grid h-6 w-10 place-items-center" data-cart-target={key === 'cart' ? '' : undefined}>
                    <Icon size={22} aria-hidden="true" strokeWidth={active ? 2.4 : 1.9} />
                    {key === 'cart' ? <CountBubble count={cartCount} className="-top-1.5 end-0" /> : null}
                  </span>
                  <span className="max-w-full truncate px-0.5" aria-hidden={key === 'cart' ? true : undefined}>
                    {label}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </nav>
  );
}
