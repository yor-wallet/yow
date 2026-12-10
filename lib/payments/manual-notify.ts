import { prisma } from '@/lib/db';
import { can } from '@/lib/rbac';
import { appUrl, sendEmail } from '@/lib/email';
import { manualPaymentAdminMessage } from '@/lib/email/templates';
import { formatBaisa } from '@/lib/money';
import { notifyMoney } from './notify';

/**
 * Staff are told when a payment starts waiting for validation: an in-app notice and an e-mail (when e-mail is
 * set up) to every active staff member who can validate payments (`payments:write`). Contents: customer name,
 * method, amount and a link — nothing secret. Never throws: a notification problem must not undo a payment start.
 */
export async function notifyStaffOfManualPayment(intentId: string): Promise<{ notified: number; emailed: number }> {
  try {
    const intent = await prisma.paymentIntent.findUnique({
      where: { id: intentId },
      select: { id: true, provider: true, amountBaisa: true, createdAt: true, user: { select: { fullName: true } } },
    });
    if (!intent) return { notified: 0, emailed: 0 };
    const staff = (
      await prisma.user.findMany({
        where: { status: 'ACTIVE', role: { in: ['FINANCE', 'ADMIN', 'SUPERADMIN'] } },
        select: { id: true, email: true, fullName: true, role: true, locale: true },
      })
    ).filter((s) => can(s.role, 'payments:write'));
    let emailed = 0;
    for (const member of staff) {
      await notifyMoney(member.id, 'manualPaymentPending', { amountBaisa: intent.amountBaisa, customer: intent.user.fullName }, '/admin/finance/payments');
      const locale = member.locale === 'en' ? 'en' : 'ar';
      const res = await sendEmail(
        manualPaymentAdminMessage({
          locale: member.locale,
          admin: { email: member.email, name: member.fullName },
          customerName: intent.user.fullName,
          method: intent.provider,
          amount: formatBaisa(intent.amountBaisa, locale),
          submittedAt: intent.createdAt,
          url: appUrl(`/${locale}/admin/finance/payments`),
        }),
      );
      if (res.ok) emailed++;
    }
    return { notified: staff.length, emailed };
  } catch (err) {
    console.error('[payments] manual payment staff notification failed', err instanceof Error ? err.message : err);
    return { notified: 0, emailed: 0 };
  }
}
