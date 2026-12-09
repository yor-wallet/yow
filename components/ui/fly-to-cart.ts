/**
 * "Added to cart" feedback: a copy of the product photo leaves the card (or the gallery), arcs to the cart icon
 * and the icon gives a small bounce. Compositor-only (transform + opacity, Web Animations API), ~0.6 s, nothing
 * stays in the DOM afterwards. Skipped entirely under reduced motion, in lite performance mode, in a hidden tab,
 * and when there is no visible cart icon (`[data-cart-target]`) or no photo to fly. Client-side use only.
 */

const EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';

function visibleCartTarget(): HTMLElement | null {
  const all = document.querySelectorAll<HTMLElement>('[data-cart-target]');
  for (const el of all) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight) return el;
  }
  return null;
}

function bump(target: HTMLElement) {
  target.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.3)', offset: 0.45 }, { transform: 'scale(1)' }], { duration: 380, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' });
}

/** `from`: the control that was pressed; the photo is searched in its product card, else in `[data-fly-source]`. */
export function flyToCart(from: Element | null): void {
  if (typeof window === 'undefined' || document.hidden) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.perf === 'lite') return;
  const target = visibleCartTarget();
  if (!target) return;
  const photo = (from?.closest('[data-testid="product-card"]')?.querySelector('img') ?? document.querySelector('[data-fly-source] img')) as HTMLImageElement | null;
  const src = photo?.currentSrc || photo?.src;
  const box = photo?.getBoundingClientRect();
  if (!photo || !src || !box || box.width < 24 || box.height < 24) return bump(target);

  const to = target.getBoundingClientRect();
  const size = Math.min(box.width, box.height, 220);
  const startX = box.left + (box.width - size) / 2;
  const startY = box.top + (box.height - size) / 2;
  const dx = to.left + to.width / 2 - (startX + size / 2);
  const dy = to.top + to.height / 2 - (startY + size / 2);
  const end = Math.max(0.16, Math.min(0.3, 26 / size));

  const ghost = document.createElement('img');
  ghost.src = src;
  ghost.alt = '';
  ghost.setAttribute('aria-hidden', 'true');
  Object.assign(ghost.style, {
    position: 'fixed',
    left: `${startX}px`,
    top: `${startY}px`,
    width: `${size}px`,
    height: `${size}px`,
    objectFit: 'contain',
    background: '#fff',
    borderRadius: '16px',
    boxShadow: '0 12px 28px -10px rgb(10 25 55 / 0.45)',
    pointerEvents: 'none',
    zIndex: '90',
    willChange: 'transform, opacity',
  } as Partial<CSSStyleDeclaration>);
  document.body.appendChild(ghost);

  const animation = ghost.animate(
    [
      { transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1, easing: EASE },
      { transform: `translate3d(${dx * 0.5}px, ${dy * 0.5 - 36}px, 0) scale(${(1 + end) / 2})`, opacity: 0.95, offset: 0.5, easing: EASE },
      { transform: `translate3d(${dx}px, ${dy}px, 0) scale(${end})`, opacity: 0.35 },
    ],
    { duration: 640, fill: 'forwards' },
  );
  const done = () => {
    ghost.remove();
    bump(target);
  };
  animation.onfinish = done;
  animation.oncancel = () => ghost.remove();
}
