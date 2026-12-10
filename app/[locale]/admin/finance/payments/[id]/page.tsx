import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations, setRequestLocale } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { asLocale } from '@/i18n/routing';
import { requireAdmin } from '@/lib/admin/guard';
import { formatBaisa } from '@/lib/money';
import { getManualPayment } from '@/lib/payments/manual-review';
import { baseCents } from '@/lib/payments/onchain/amount';
import { AdminForm, FCheckbox, FInput, FTextarea } from '@/components/admin/AdminForm';
import { AdminPageHeader, StatusBadge } from '@/components/admin/ui';
import { decideManualPaymentAction, setManualPaymentLinkAction } from '../actions';

type Props = { params: Promise<{ locale: string; id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const t = await getTranslations({ locale: asLocale((await params).locale), namespace: 'admin' });
  return { title: t('payments.detailTitle'), robots: { index: false } };
}

export default async function AdminPaymentDetailPage({ params }: Props) {
  const { locale: raw, id } = await params;
  const locale = asLocale(raw);
  setRequestLocale(locale);
  const ctx = await requireAdmin('payments:read', `/admin/finance/payments/${id}`);
  const p = await getManualPayment(id);
  if (!p) notFound();
  const [tt, tp, tk, format] = await Promise.all([getTranslations('admin.payments'), getTranslations('payments'), getTranslations('admin.kyc'), getFormatter()]);
  const t = tt as unknown as (key: string, values?: Record<string, string | number>) => string;
  const methodLabel = (tp as unknown as (key: string) => string)(`methods.${p.provider}.label`);
  const kycLabel = tk as unknown as (key: string) => string;
  const date = (d: Date) => format.dateTime(d, { dateStyle: 'medium', timeStyle: 'short' });
  const amount = formatBaisa(p.amountBaisa, locale);
  const decided = p.manual.state === 'approved' || p.manual.state === 'rejected';
  const open = p.status === 'PENDING' || p.status === 'REQUIRES_ACTION';
  const canWrite = ctx.can('payments:write');
  const own = p.user.id === ctx.actor.id;
  const usdt = p.provider === 'CRYPTO' && p.amountBaisa > 0 ? (baseCents(p.amountBaisa) / 100).toFixed(2) : null;
  const badge = p.manual.state === 'approved' ? 'SUCCEEDED' : p.manual.state === 'rejected' ? 'REJECTED' : open ? 'PENDING' : 'EXPIRED';
  const badgeLabel = p.manual.state === 'approved' ? t('tab.approved') : p.manual.state === 'rejected' ? t('tab.rejected') : open ? t('tab.awaiting') : t('tab.closed');

  return (
    <>
      <AdminPageHeader title={`${methodLabel} · ${amount}`} subtitle={t('detailTitle')} backHref="/admin/finance/payments" />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <section className="flex flex-col gap-4">
          <div className="rounded-card border border-border bg-surface p-4" data-testid="payment-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold">{t('payment')}</h2>
              <StatusBadge status={badge} label={badgeLabel} testId="payment-state" />
            </div>
            <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
              <div><dt className="text-muted">{t('method')}</dt><dd className="font-semibold">{methodLabel}</dd></div>
              <div><dt className="text-muted">{t('amount')}</dt><dd className="font-semibold" data-testid="payment-amount">{amount}</dd></div>
              <div><dt className="text-muted">{t('purposeLabel')}</dt><dd className="font-semibold">{t(`purpose.${p.purpose}`)}</dd></div>
              {p.order ? (
                <div>
                  <dt className="text-muted">{t('order')}</dt>
                  <dd className="font-semibold" dir="ltr">
                    <Link href={`/admin/orders/${p.order.number}`} className="underline underline-offset-4">{p.order.number}</Link>
                    <span className="ms-2 text-xs font-normal text-muted">{formatBaisa(p.order.totalBaisa, locale)}</span>
                  </dd>
                </div>
              ) : null}
              <div><dt className="text-muted">{t('openedLabel')}</dt><dd>{date(p.createdAt)}</dd></div>
              {p.expiresAt ? <div><dt className="text-muted">{t('expiresLabel')}</dt><dd>{date(p.expiresAt)}</dd></div> : null}
              {usdt ? <div><dt className="text-muted">{t('usdtLabel')}</dt><dd className="font-semibold" dir="ltr" data-testid="payment-usdt">{usdt} USDT</dd></div> : null}
              <div className="sm:col-span-2">
                <dt className="text-muted">{t('referenceLabel')}</dt>
                <dd className="font-semibold" dir="auto" data-testid="payment-reference">
                  {p.manual.reference ? p.manual.reference : <span className="font-normal text-muted">{t('noReference')}</span>}
                  {p.manual.referenceAt ? <span className="ms-2 text-xs font-normal text-muted">{date(new Date(p.manual.referenceAt))}</span> : null}
                </dd>
              </div>
              {p.redirectUrl ? (
                <div className="sm:col-span-2">
                  <dt className="text-muted">{t('linkCurrent')}</dt>
                  <dd className="break-all font-mono text-xs" dir="ltr">{p.redirectUrl}</dd>
                </div>
              ) : null}
            </dl>
          </div>

          <div className="rounded-card border border-border bg-surface p-4" data-testid="payment-customer">
            <h2 className="text-base font-bold">{t('customer')}</h2>
            <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
              <div><dt className="text-muted">{t('name')}</dt><dd className="font-semibold">{p.user.fullName}</dd></div>
              <div><dt className="text-muted">{t('email')}</dt><dd className="break-all font-semibold" dir="ltr">{p.user.email}</dd></div>
              <div><dt className="text-muted">{t('phone')}</dt><dd className="font-semibold" dir="ltr">{p.user.phone ?? '—'}</dd></div>
              <div><dt className="text-muted">{t('identity')}</dt><dd className="font-semibold">{kycLabel(`status.${p.user.kycStatus}`)}</dd></div>
              <div><dt className="text-muted">{t('accountSince')}</dt><dd>{date(p.user.createdAt)}</dd></div>
            </dl>
          </div>
        </section>

        <aside className="flex flex-col gap-4 self-start">
          <div className="rounded-card border border-border bg-surface p-4" data-testid="payment-decision">
            <h2 className="text-base font-bold">{t('decision')}</h2>
            {decided ? (
              <dl className="mt-3 flex flex-col gap-2 text-sm" data-testid="payment-outcome">
                {p.manual.reviewedAt ? (
                  <div>
                    <dt className="text-muted">{t('decidedBy')}</dt>
                    <dd>{date(new Date(p.manual.reviewedAt))}{p.reviewedBy ? ` — ${p.reviewedBy.fullName}` : ''}</dd>
                  </div>
                ) : null}
                {p.manual.reviewNote ? <div><dt className="text-muted">{t('reviewNote')}</dt><dd>{p.manual.reviewNote}</dd></div> : null}
                {p.creditedToWallet ? <p className="rounded-lg bg-surface-2 p-2" data-testid="payment-credited">{t('creditedToWallet')}</p> : null}
                <p className="text-muted">{t('alreadyDecided')}</p>
              </dl>
            ) : own ? (
              <p className="mt-2 text-sm text-muted" data-testid="payment-own">{t('own')}</p>
            ) : !canWrite ? (
              <p className="mt-2 text-sm text-muted" data-testid="payment-readonly">{t('readOnly')}</p>
            ) : (
              <div className="mt-3 flex flex-col gap-5">
                {!open ? <p className="rounded-lg border border-border bg-surface-2 p-3 text-sm" data-testid="payment-late">{t('late')}</p> : null}
                <AdminForm action={decideManualPaymentAction} hidden={{ id: p.id, decision: 'approve' }} submitLabel={t('approve')} testId="payment-approve-form" className="flex flex-col gap-3">
                  <p className="text-sm text-muted">{t('approveText', { amount })}</p>
                  <FCheckbox name="confirmed" label={t('confirmedLabel', { amount })} />
                </AdminForm>
                <hr className="border-border" />
                <AdminForm action={decideManualPaymentAction} hidden={{ id: p.id, decision: 'reject' }} submitLabel={t('reject')} submitVariant="danger" testId="payment-reject-form" className="flex flex-col gap-3">
                  <p className="text-sm text-muted">{t('rejectText')}</p>
                  <FTextarea name="note" label={t('noteLabel')} hint={t('noteHint')} rows={3} maxLength={500} />
                </AdminForm>
              </div>
            )}
          </div>

          {open && p.manual.state === 'awaiting' && canWrite && !own ? (
            <div className="rounded-card border border-border bg-surface p-4" data-testid="payment-link-card">
              <h2 className="text-base font-bold">{t('linkTitle')}</h2>
              <AdminForm action={setManualPaymentLinkAction} hidden={{ id: p.id }} submitLabel={t('linkSend')} testId="payment-link-form" className="mt-3 flex flex-col gap-3">
                <p className="text-sm text-muted">{t('linkText')}</p>
                <FInput name="url" label={t('linkLabel')} dir="ltr" inputMode="url" autoComplete="off" placeholder="https://" maxLength={500} />
              </AdminForm>
            </div>
          ) : null}
        </aside>
      </div>
    </>
  );
}
