'use client';

import { useActionState, useEffect } from 'react';
import { Clock3 } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import type { PaymentIntentView } from '@/lib/payments/core';
import { isManualMethod, MANUAL_REFERENCE_MAX } from '@/lib/payments/manual-meta';
import { Button } from '@/components/ui/Button';
import { cancelManualPaymentAction, submitManualReferenceAction, type ManualActionState } from '@/app/[locale]/pay/[intentId]/actions';

type Loose = (key: string, values?: Record<string, string | number>) => string;

/** Where the customer goes after giving up this payment: the screen from which they can choose another method. */
function backHref(view: PaymentIntentView): string {
  if (view.purpose === 'ORDER' && view.orderNumber) return `/orders/${view.orderNumber}`;
  if (view.purpose === 'INSTALLMENT' && view.flexApplicationId) return `/flex/${view.flexApplicationId}`;
  return '/wallet/top-up';
}

/**
 * What the customer sees while a payment is checked by hand: how to pay, an optional reference to help the
 * team find the money, and a way out while nothing has been sent. It never says "paid": only the team's
 * validation (server side) changes the status, and this page then re-reads it.
 */
export function ManualPayPanel({ view, onChanged }: { view: PaymentIntentView; onChanged: () => void }) {
  const t = useTranslations('payments.status.manual') as unknown as Loose;
  const format = useFormatter();
  const router = useRouter();
  const manual = view.manual!;
  const [refState, refAction, refPending] = useActionState<ManualActionState, FormData>(submitManualReferenceAction, { status: 'idle' });
  const [cancelState, cancelAction, cancelPending] = useActionState<ManualActionState, FormData>(cancelManualPaymentAction, { status: 'idle' });

  useEffect(() => {
    if (refState.status === 'success') onChanged();
  }, [refState, onChanged]);

  const cancelled = cancelState.status === 'success';
  useEffect(() => {
    if (cancelled) router.replace(backHref(view));
  }, [cancelled, router, view]);

  const sentReference = manual.reference ?? (refState.status === 'success' ? (refState.reference ?? null) : null);
  const how = manual.note ?? (isManualMethod(view.provider) ? t(`fallback.${view.provider}`) : null);
  const showReserved = view.expiresAt && (view.purpose === 'ORDER' || view.purpose === 'INSTALLMENT');
  const refError = refState.status === 'error' ? t(`errors.${refState.error}`) : null;
  const cancelError = cancelState.status === 'error' ? t(`errors.${cancelState.error}`) : null;

  return (
    <section className="mt-4 rounded-xl border border-border bg-surface/60 p-4" data-testid="manual-pay" aria-labelledby="manual-pay-title">
      <h3 id="manual-pay-title" className="text-base font-bold">
        {t('howTitle')}
      </h3>
      {how ? (
        <p className="mt-2 whitespace-pre-line text-sm leading-relaxed" data-testid="manual-pay-how">
          {how}
        </p>
      ) : null}
      {manual.usdt ? (
        <p className="mt-3 rounded-lg bg-surface-2 px-3 py-2 text-sm font-semibold" dir="auto" data-testid="manual-pay-usdt">
          {t('usdt', { usdt: manual.usdt })}
        </p>
      ) : null}
      {showReserved ? (
        <p className="mt-3 flex items-center gap-2 text-sm text-muted" data-testid="manual-pay-reserved">
          <Clock3 size={16} aria-hidden="true" className="shrink-0" />
          {t('reserved', { time: format.dateTime(new Date(view.expiresAt!), 'long') })}
        </p>
      ) : null}

      <div className="mt-5 border-t border-border pt-4" aria-live="polite">
        {sentReference ? (
          <p className="text-sm font-semibold" data-testid="manual-pay-reference-sent" dir="auto">
            {t('referenceSent', { reference: sentReference })}
          </p>
        ) : (
          <form action={refAction} className="flex flex-col gap-3" data-testid="manual-pay-reference-form" noValidate>
            <input type="hidden" name="intentId" value={view.id} />
            <label className="flex flex-col gap-1.5 text-sm font-semibold">
              {t('referenceLabel')}
              <input
                name="reference"
                dir="auto"
                autoComplete="off"
                maxLength={MANUAL_REFERENCE_MAX}
                className="min-h-11 rounded-xl border border-border-strong bg-surface px-3 text-base font-normal focus-visible:outline-2 focus-visible:outline-ring"
                aria-describedby="manual-pay-ref-hint"
                data-testid="manual-pay-reference-input"
              />
              <span id="manual-pay-ref-hint" className="text-xs font-normal text-muted">
                {t('referenceHint')}
              </span>
            </label>
            {refError ? (
              <p className="rounded-xl border border-error/40 bg-error/10 p-3 text-sm" role="alert" data-testid="manual-pay-error">
                {refError}
              </p>
            ) : null}
            <Button type="submit" variant="accent" size="lg" loading={refPending} loadingLabel={t('referenceSend')} data-testid="manual-pay-reference-send">
              {t('referenceSend')}
            </Button>
          </form>
        )}
      </div>

      {!sentReference ? (
        <form action={cancelAction} className="mt-4 flex flex-col gap-2 border-t border-border pt-4" data-testid="manual-pay-cancel-form">
          <input type="hidden" name="intentId" value={view.id} />
          <p className="text-xs text-muted">{t('cancelHint')}</p>
          {cancelError ? (
            <p className="rounded-xl border border-error/40 bg-error/10 p-3 text-sm" role="alert" data-testid="manual-pay-cancel-error">
              {cancelError}
            </p>
          ) : null}
          <Button type="submit" variant="outline" loading={cancelPending || cancelled} loadingLabel={t('cancel')} data-testid="manual-pay-cancel">
            {t('cancel')}
          </Button>
        </form>
      ) : null}
    </section>
  );
}
