import type { Prisma, PaymentProvider, PaymentPurpose, PaymentStatus } from '@prisma/client';
import { prisma } from '@/lib/db';
import { logAudit } from '@/lib/audit';
import { can } from '@/lib/rbac';
import { MoneyError } from '@/lib/wallet/errors';
import { ensureWallet, withLedgerTx } from '@/lib/wallet/ledger';
import { confirmPaymentIntent } from './core';
import { cleanReference, readManualMeta, safePaymentLink, withManualMeta, type ManualMeta, type ManualState } from './manual-meta';
import { notifyMoney } from './notify';
import { getSettings } from '@/lib/admin/settings';
import { manualHoldMs } from './manual-meta';

/**
 * Payments validated by hand (docs/PAYMENTS.md §10).
 *
 * The customer only ever sees "in progress". A finance administrator checks that the money arrived and then
 * validates the payment — through `confirmPaymentIntent`, the single path that marks a payment as succeeded
 * (ledger, order paid / wallet credited, idempotent) — or refuses it with a reason. Every decision is audited.
 * Rules that cannot be bypassed from the screens:
 *  - only `payments:write` (finance, administrators) decides; `payments:read` can look;
 *  - nobody validates their own payment;
 *  - the amount confirmed is always the amount of the payment — there is no way to validate "another amount";
 *  - a refused payment stays refused; a payment that expired or was cancelled can still be validated when the
 *    money really arrived late (the confirmation path credits the wallet if the order can no longer be paid).
 */

async function reviewer(actorId: string) {
  const u = await prisma.user.findUnique({ where: { id: actorId }, select: { id: true, role: true, status: true } });
  if (!u || u.status !== 'ACTIVE' || !can(u.role, 'payments:write')) throw new MoneyError('forbidden', 'Not allowed to validate payments');
  return u;
}

/** The payment is one that staff validate by hand. */
function requireManual(metadata: unknown): ManualMeta {
  const m = readManualMeta(metadata);
  if (!m) throw new MoneyError('invalid_input', 'This payment is not validated by hand');
  return m;
}

const lock = (tx: Prisma.TransactionClient, id: string) => tx.$queryRaw`SELECT "id" FROM "PaymentIntent" WHERE "id" = ${id} FOR UPDATE`;

// ───────────── Staff decisions ─────────────

export type ApproveManualResult = { intentId: string; replayed: boolean; creditedToWallet: boolean };

/** Statuses of a manual payment that staff can still validate (late money included). */
const VALIDATABLE: readonly PaymentStatus[] = ['PENDING', 'REQUIRES_ACTION', 'EXPIRED', 'CANCELLED'];

export async function approveManualPayment(input: { intentId: string; actorId: string }): Promise<ApproveManualResult> {
  const actor = await reviewer(input.actorId);
  const head = await prisma.paymentIntent.findUnique({ where: { id: input.intentId }, select: { userId: true, metadata: true } });
  if (!head) throw new MoneyError('not_found');
  requireManual(head.metadata);
  if (head.userId === actor.id) throw new MoneyError('self_review', 'Staff cannot validate their own payment');
  await ensureWallet(head.userId); // a late payment that cannot be applied is credited to the wallet

  return withLedgerTx(async (tx) => {
    await lock(tx, input.intentId);
    const intent = await tx.paymentIntent.findUniqueOrThrow({ where: { id: input.intentId } });
    const manual = requireManual(intent.metadata);
    if (intent.status === 'SUCCEEDED') {
      return { intentId: intent.id, replayed: true, creditedToWallet: (intent.metadata as { creditedToWallet?: unknown } | null)?.creditedToWallet === true };
    }
    if (manual.state === 'rejected') throw new MoneyError('already_decided', 'This payment was refused');
    if (!VALIDATABLE.includes(intent.status)) throw new MoneyError('payment_not_pending');

    const confirmed = await confirmPaymentIntent(intent.id, { confirmedAmountBaisa: intent.amountBaisa, source: 'manual.review', actorId: actor.id }, tx);
    if (confirmed.outcome === 'failed') throw new MoneyError('ledger_integrity', 'The payment could not be confirmed');

    const after = await tx.paymentIntent.findUniqueOrThrow({ where: { id: intent.id }, select: { metadata: true } });
    await tx.paymentIntent.update({
      where: { id: intent.id },
      data: { metadata: withManualMeta(after.metadata, { state: 'approved', reviewedBy: actor.id, reviewedAt: new Date().toISOString() }) as Prisma.InputJsonValue },
    });
    await logAudit(
      {
        actorId: actor.id,
        actorRole: actor.role,
        action: 'payment.manual.approve',
        entity: 'PaymentIntent',
        entityId: intent.id,
        before: { status: intent.status, state: manual.state },
        after: {
          status: 'SUCCEEDED',
          state: 'approved',
          provider: intent.provider,
          purpose: intent.purpose,
          amountBaisa: intent.amountBaisa,
          reference: manual.reference,
          creditedToWallet: confirmed.creditedToWallet === true,
          late: intent.status !== 'PENDING' && intent.status !== 'REQUIRES_ACTION',
        },
      },
      tx,
    );
    return { intentId: intent.id, replayed: confirmed.outcome === 'already_succeeded', creditedToWallet: confirmed.creditedToWallet === true };
  });
}

export type RejectManualResult = { intentId: string; replayed: boolean };

export async function rejectManualPayment(input: { intentId: string; actorId: string; note: string }): Promise<RejectManualResult> {
  const actor = await reviewer(input.actorId);
  const note = (input.note ?? '').trim().slice(0, 500);
  if (!note) throw new MoneyError('invalid_input', 'A reason is required to refuse a payment');
  const head = await prisma.paymentIntent.findUnique({ where: { id: input.intentId }, select: { userId: true, metadata: true } });
  if (!head) throw new MoneyError('not_found');
  requireManual(head.metadata);
  if (head.userId === actor.id) throw new MoneyError('self_review', 'Staff cannot refuse their own payment');

  return prisma.$transaction(async (tx) => {
    await lock(tx, input.intentId);
    const intent = await tx.paymentIntent.findUniqueOrThrow({ where: { id: input.intentId } });
    const manual = requireManual(intent.metadata);
    if (intent.status === 'SUCCEEDED') throw new MoneyError('already_decided', 'This payment was already validated');
    if (manual.state === 'rejected') return { intentId: intent.id, replayed: true };
    if (!VALIDATABLE.includes(intent.status)) throw new MoneyError('payment_not_pending');

    await tx.paymentIntent.update({
      where: { id: intent.id },
      data: {
        status: 'FAILED',
        failureCode: 'manual_rejected',
        failureMessage: note,
        metadata: withManualMeta(intent.metadata, { state: 'rejected', reviewedBy: actor.id, reviewedAt: new Date().toISOString(), reviewNote: note }) as Prisma.InputJsonValue,
      },
    });
    await logAudit(
      {
        actorId: actor.id,
        actorRole: actor.role,
        action: 'payment.manual.reject',
        entity: 'PaymentIntent',
        entityId: intent.id,
        before: { status: intent.status, state: manual.state },
        after: { status: 'FAILED', state: 'rejected', provider: intent.provider, purpose: intent.purpose, amountBaisa: intent.amountBaisa, note },
      },
      tx,
    );
    await notifyMoney(intent.userId, 'paymentRejected', {}, `/pay/${intent.id}`, tx);
    return { intentId: intent.id, replayed: false };
  });
}

/**
 * Attach a secure payment link (for example a hosted card page) to a payment that waits for validation. The
 * customer then sees a "Continue to the payment page" button. https only; the money still has to be validated.
 */
export async function setManualPaymentLink(input: { intentId: string; actorId: string; url: string }): Promise<{ intentId: string; url: string; changed: boolean }> {
  const actor = await reviewer(input.actorId);
  const url = safePaymentLink(input.url);
  if (!url) throw new MoneyError('invalid_input', 'Use a secure link starting with https://');
  return prisma.$transaction(async (tx) => {
    await lock(tx, input.intentId);
    const intent = await tx.paymentIntent.findUnique({ where: { id: input.intentId } });
    if (!intent) throw new MoneyError('not_found');
    const manual = requireManual(intent.metadata);
    if (intent.userId === actor.id) throw new MoneyError('self_review');
    if (manual.state !== 'awaiting' || (intent.status !== 'PENDING' && intent.status !== 'REQUIRES_ACTION')) throw new MoneyError('payment_not_pending');
    if (intent.redirectUrl === url) return { intentId: intent.id, url, changed: false };
    await tx.paymentIntent.update({ where: { id: intent.id }, data: { redirectUrl: url } });
    await logAudit(
      { actorId: actor.id, actorRole: actor.role, action: 'payment.manual.link', entity: 'PaymentIntent', entityId: intent.id, before: { redirectUrl: intent.redirectUrl }, after: { redirectUrl: url } },
      tx,
    );
    await notifyMoney(intent.userId, 'paymentLinkReady', {}, `/pay/${intent.id}`, tx);
    return { intentId: intent.id, url, changed: true };
  });
}

// ───────────── Customer actions ─────────────

/** The customer says what they sent (transfer number, phone used…). Only while the payment is "in progress". */
export async function submitManualReference(input: { intentId: string; userId: string; reference: string }): Promise<{ reference: string }> {
  const reference = cleanReference(input.reference);
  if (!reference) throw new MoneyError('invalid_input', 'Reference must be 3 to 120 characters');
  return prisma.$transaction(async (tx) => {
    await lock(tx, input.intentId);
    const intent = await tx.paymentIntent.findUnique({ where: { id: input.intentId } });
    if (!intent || intent.userId !== input.userId) throw new MoneyError('not_found');
    const manual = requireManual(intent.metadata);
    if (manual.state !== 'awaiting' || (intent.status !== 'PENDING' && intent.status !== 'REQUIRES_ACTION')) throw new MoneyError('payment_not_pending');
    // A reference is final: sending the same one again is harmless, a different one is refused (no endless hold extensions).
    if (manual.reference) {
      if (manual.reference === reference) return { reference };
      throw new MoneyError('forbidden', 'A reference was already sent');
    }
    // The customer says the money is on its way: the team gets a fresh window (and the order keeps its stock) to check it.
    const until = new Date(Date.now() + manualHoldMs(await getSettings(tx)));
    const orderId =
      intent.orderId ??
      (await tx.flexInstallment.findFirst({ where: { paymentIntentId: intent.id }, select: { application: { select: { orderId: true } } } }))?.application.orderId ??
      null;
    await tx.paymentIntent.update({
      where: { id: intent.id },
      data: {
        metadata: withManualMeta(intent.metadata, { reference, referenceAt: new Date().toISOString() }) as Prisma.InputJsonValue,
        ...(!intent.expiresAt || intent.expiresAt < until ? { expiresAt: until } : {}),
      },
    });
    if (orderId) await tx.stockReservation.updateMany({ where: { orderId, status: 'ACTIVE', expiresAt: { lt: until } }, data: { expiresAt: until } });
    return { reference };
  });
}

/**
 * The customer gives up a payment that has not been sent yet, to choose another method. Once they have declared
 * a reference the payment can only be settled by staff (the money may already be on its way).
 */
export async function cancelManualPayment(input: { intentId: string; userId: string }): Promise<{ intentId: string; replayed: boolean }> {
  return prisma.$transaction(async (tx) => {
    await lock(tx, input.intentId);
    const intent = await tx.paymentIntent.findUnique({ where: { id: input.intentId } });
    if (!intent || intent.userId !== input.userId) throw new MoneyError('not_found');
    const manual = requireManual(intent.metadata);
    if (manual.state === 'cancelled') return { intentId: intent.id, replayed: true };
    if (manual.state !== 'awaiting' || (intent.status !== 'PENDING' && intent.status !== 'REQUIRES_ACTION')) throw new MoneyError('payment_not_pending');
    if (manual.reference) throw new MoneyError('forbidden', 'A reference was already sent: staff must settle this payment');
    await tx.paymentIntent.update({
      where: { id: intent.id },
      data: { status: 'CANCELLED', failureCode: 'cancelled', metadata: withManualMeta(intent.metadata, { state: 'cancelled' }) as Prisma.InputJsonValue },
    });
    await logAudit({ actorId: input.userId, action: 'payment.manual.cancel', entity: 'PaymentIntent', entityId: intent.id, before: { status: intent.status }, after: { status: 'CANCELLED' } }, tx);
    return { intentId: intent.id, replayed: false };
  });
}

// ───────────── Admin queue ─────────────

/** Tabs of the admin screen: waiting, validated, refused, and closed without a decision (expired or cancelled). */
export const MANUAL_TABS = ['awaiting', 'approved', 'rejected', 'closed'] as const;
export type ManualTab = (typeof MANUAL_TABS)[number];

const stateIs = (state: ManualState): Prisma.PaymentIntentWhereInput => ({ metadata: { path: ['manual', 'state'], equals: state } });

function tabWhere(tab: ManualTab): Prisma.PaymentIntentWhereInput {
  switch (tab) {
    case 'awaiting':
      return { AND: [stateIs('awaiting'), { status: { in: ['PENDING', 'REQUIRES_ACTION'] } }] };
    case 'approved':
      return stateIs('approved');
    case 'rejected':
      return stateIs('rejected');
    case 'closed':
      return { AND: [{ status: { in: ['EXPIRED', 'CANCELLED'] } }, { OR: [stateIs('awaiting'), stateIs('cancelled')] }] };
  }
}

export async function manualPaymentCounts(): Promise<Record<ManualTab, number>> {
  const entries = await Promise.all(MANUAL_TABS.map(async (tab) => [tab, await prisma.paymentIntent.count({ where: tabWhere(tab) })] as const));
  return Object.fromEntries(entries) as Record<ManualTab, number>;
}

export type ManualPaymentRow = {
  id: string;
  provider: PaymentProvider;
  purpose: PaymentPurpose;
  status: PaymentStatus;
  amountBaisa: number;
  createdAt: Date;
  expiresAt: Date | null;
  redirectUrl: string | null;
  manual: ManualMeta;
  order: { number: string; status: string } | null;
  user: { id: string; fullName: string; email: string; phone: string | null };
};

export async function listManualPayments(tab: ManualTab, take = 100): Promise<ManualPaymentRow[]> {
  const rows = await prisma.paymentIntent.findMany({
    where: tabWhere(tab),
    // Waiting payments: oldest first (first in, first served). Decided or closed ones: latest first.
    orderBy: { createdAt: tab === 'awaiting' ? 'asc' : 'desc' },
    take: Math.min(take, 200),
    select: {
      id: true,
      provider: true,
      purpose: true,
      status: true,
      amountBaisa: true,
      createdAt: true,
      expiresAt: true,
      redirectUrl: true,
      metadata: true,
      order: { select: { number: true, status: true } },
      user: { select: { id: true, fullName: true, email: true, phone: true } },
    },
  });
  return rows.flatMap((r) => {
    const manual = readManualMeta(r.metadata);
    if (!manual) return [];
    const { metadata: _metadata, ...rest } = r;
    return [{ ...rest, manual }];
  });
}

export type ManualPaymentDetail = Omit<ManualPaymentRow, 'order' | 'user'> & {
  confirmedAmountBaisa: number | null;
  succeededAt: Date | null;
  creditedToWallet: boolean;
  order: { number: string; status: string; totalBaisa: number } | null;
  user: { id: string; fullName: string; email: string; phone: string | null; kycStatus: string; createdAt: Date };
  reviewedBy: { fullName: string } | null;
};

/** One payment validated by hand, with the customer and the order it pays (admin detail screen). */
export async function getManualPayment(id: string): Promise<ManualPaymentDetail | null> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
  const r = await prisma.paymentIntent.findUnique({
    where: { id },
    select: {
      id: true,
      provider: true,
      purpose: true,
      status: true,
      amountBaisa: true,
      confirmedAmountBaisa: true,
      createdAt: true,
      expiresAt: true,
      succeededAt: true,
      redirectUrl: true,
      metadata: true,
      order: { select: { number: true, status: true, totalBaisa: true } },
      user: { select: { id: true, fullName: true, email: true, phone: true, kycStatus: true, createdAt: true } },
    },
  });
  if (!r) return null;
  const manual = readManualMeta(r.metadata);
  if (!manual) return null;
  const reviewedBy = manual.reviewedBy ? await prisma.user.findUnique({ where: { id: manual.reviewedBy }, select: { fullName: true } }) : null;
  const { metadata, ...rest } = r;
  return { ...rest, manual, reviewedBy, creditedToWallet: (metadata as { creditedToWallet?: unknown } | null)?.creditedToWallet === true };
}
