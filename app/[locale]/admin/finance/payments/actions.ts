'use server';

import { revalidatePath } from 'next/cache';
import { currentActor, errorState, type ActionState } from '@/lib/admin/action';
import { approveManualPayment, rejectManualPayment, setManualPaymentLink } from '@/lib/payments/manual-review';
import { can } from '@/lib/rbac';
import { isMoneyError } from '@/lib/wallet/errors';

/** Money errors with a payment-specific text under `admin.errors.manualpay`. */
const MANUAL_ERRORS: ReadonlySet<string> = new Set(['self_review', 'already_decided', 'payment_not_pending', 'invalid_input', 'not_found', 'forbidden']);

const fail = (code: string, fieldErrors?: Record<string, string[]>): ActionState => ({ status: 'error', code, ...(fieldErrors ? { fieldErrors } : {}), at: Date.now() });

/**
 * Finance decision on a payment the customer sees as "in progress": validate it (the order is paid or the wallet
 * credited, exactly once, through `confirmPaymentIntent`) or refuse it with a reason shown to the customer.
 * Permission, self-review block, ledger and audit all live in `lib/payments/manual-review.ts`.
 */
export async function decideManualPaymentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const actor = await currentActor();
  if (!actor || !can(actor.role, 'payments:write')) return fail('forbidden');
  const intentId = String(fd.get('id') ?? '').slice(0, 64);
  const decision = String(fd.get('decision') ?? '');
  if (decision !== 'approve' && decision !== 'reject') return fail('validation', { decision: ['required'] });
  const note = String(fd.get('note') ?? '').slice(0, 500);
  if (decision === 'approve' && fd.get('confirmed') !== 'on') return fail('validation', { confirmed: ['confirm_required'] });
  if (decision === 'reject' && note.trim().length < 3) return fail('validation', { note: ['notes_required'] });
  try {
    if (decision === 'approve') await approveManualPayment({ intentId, actorId: actor.id });
    else await rejectManualPayment({ intentId, actorId: actor.id, note });
  } catch (err) {
    if (isMoneyError(err) && MANUAL_ERRORS.has(err.code)) return fail(`manualpay.${err.code}`);
    return errorState(err);
  }
  revalidatePath('/', 'layout');
  return { status: 'success', code: decision === 'approve' ? 'manualApproved' : 'manualRejected', at: Date.now() };
}

/** Attach a secure https payment link (for example a hosted card page) to a payment that is still in progress. */
export async function setManualPaymentLinkAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const actor = await currentActor();
  if (!actor || !can(actor.role, 'payments:write')) return fail('forbidden');
  const intentId = String(fd.get('id') ?? '').slice(0, 64);
  const url = String(fd.get('url') ?? '').trim().slice(0, 500);
  if (!url) return fail('validation', { url: ['required'] });
  try {
    await setManualPaymentLink({ intentId, actorId: actor.id, url });
  } catch (err) {
    if (isMoneyError(err, 'invalid_input')) return fail('validation', { url: ['payment_link_invalid'] });
    if (isMoneyError(err) && MANUAL_ERRORS.has(err.code)) return fail(`manualpay.${err.code}`);
    return errorState(err);
  }
  revalidatePath('/', 'layout');
  return { status: 'success', code: 'manualLink', at: Date.now() };
}
