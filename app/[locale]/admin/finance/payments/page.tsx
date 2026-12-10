import type { Metadata } from 'next';
import { WalletCards } from 'lucide-react';
import { getFormatter, getTranslations, setRequestLocale } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { asLocale } from '@/i18n/routing';
import { requireAdmin } from '@/lib/admin/guard';
import { formatBaisa } from '@/lib/money';
import { MANUAL_TABS, listManualPayments, manualPaymentCounts, type ManualPaymentRow, type ManualTab } from '@/lib/payments/manual-review';
import { cn } from '@/lib/cn';
import { EmptyState } from '@/components/ui/EmptyState';
import { AdminPageHeader, StatusBadge } from '@/components/admin/ui';

type Props = { params: Promise<{ locale: string }>; searchParams: Promise<{ tab?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const t = await getTranslations({ locale: asLocale((await params).locale), namespace: 'admin' });
  return { title: t('payments.title'), robots: { index: false } };
}

/** Badge colour of a tab (see `TONE_BADGE`). */
const BADGE: Record<ManualTab, string> = { awaiting: 'PENDING', approved: 'SUCCEEDED', rejected: 'REJECTED', closed: 'EXPIRED' };

function tabOf(r: ManualPaymentRow): ManualTab {
  if (r.manual.state === 'approved') return 'approved';
  if (r.manual.state === 'rejected') return 'rejected';
  return r.status === 'PENDING' || r.status === 'REQUIRES_ACTION' ? 'awaiting' : 'closed';
}

export default async function AdminPaymentsPage({ params, searchParams }: Props) {
  const locale = asLocale((await params).locale);
  setRequestLocale(locale);
  await requireAdmin('payments:read', '/admin/finance/payments');
  const raw = (await searchParams).tab;
  const tab: ManualTab = MANUAL_TABS.includes(raw as ManualTab) ? (raw as ManualTab) : 'awaiting';
  const [tt, tp, format, rows, counts] = await Promise.all([getTranslations('admin.payments'), getTranslations('payments'), getFormatter(), listManualPayments(tab), manualPaymentCounts()]);
  const t = tt as unknown as (key: string, values?: Record<string, string | number>) => string;
  const method = (id: string) => (tp as unknown as (key: string) => string)(`methods.${id}.label`);

  return (
    <>
      <AdminPageHeader title={t('title')} subtitle={t('subtitle')} />
      <nav aria-label={t('tabsLabel')} className="mb-4 flex flex-wrap gap-2" data-testid="payments-tabs">
        {MANUAL_TABS.map((s) => (
          <Link
            key={s}
            href={`/admin/finance/payments?tab=${s}`}
            aria-current={s === tab ? 'page' : undefined}
            data-testid={`payments-tab-${s}`}
            className={cn(
              'inline-flex min-h-11 items-center gap-2 rounded-xl border px-3 text-sm font-semibold transition-colors duration-(--dur-btn)',
              s === tab ? 'border-night bg-yellow' : 'border-border-strong bg-surface hover:bg-surface-2',
            )}
          >
            {t(`tab.${s}`)}
            <span className="rounded-full bg-surface-2 px-2 text-xs" data-testid={`payments-count-${s}`}>
              {counts[s] ?? 0}
            </span>
          </Link>
        ))}
      </nav>
      {rows.length === 0 ? (
        <EmptyState icon={<WalletCards size={28} aria-hidden="true" />} title={t(`empty.${tab}`)} />
      ) : (
        <ul className="flex flex-col gap-2" data-testid="payments-list">
          {rows.map((r) => (
            <li key={r.id}>
              <Link
                href={`/admin/finance/payments/${r.id}`}
                className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-border bg-surface p-4 hover:bg-surface-2"
                data-testid="payments-row"
                data-intent={r.id}
              >
                <span className="min-w-0">
                  <span className="block font-semibold">
                    {method(r.provider)}
                    <span className="ms-2 text-sm font-normal text-muted">{t(`purpose.${r.purpose}`)}</span>
                  </span>
                  <span className="block text-sm font-semibold">{formatBaisa(r.amountBaisa, locale)}</span>
                  <span className="block text-xs text-muted">
                    {r.user.fullName} · <span dir="ltr">{r.user.email}</span>
                  </span>
                  <span className="block text-xs text-muted">
                    {r.order ? (
                      <span dir="ltr" className="me-2 font-mono">
                        {r.order.number}
                      </span>
                    ) : null}
                    {t('openedAt', { date: format.dateTime(r.createdAt, { dateStyle: 'medium', timeStyle: 'short' }) })}
                  </span>
                  {r.manual.reference ? (
                    <span className="mt-1 block text-xs font-medium" data-testid="payments-row-reference" dir="auto">
                      {t('referenceSent', { reference: r.manual.reference })}
                    </span>
                  ) : null}
                </span>
                <StatusBadge status={BADGE[tabOf(r)]} label={t(`tab.${tabOf(r)}`)} />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {rows.length > 0 && (counts[tab] ?? 0) > rows.length ? (
        <p className="mt-3 text-sm text-muted" data-testid="payments-capped">
          {t(tab === 'awaiting' ? 'cappedOldest' : 'cappedLatest', { shown: rows.length, total: counts[tab] ?? 0 })}
        </p>
      ) : null}
    </>
  );
}
