'use server';

import { revalidatePath } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import { getSession } from '@/lib/auth';
import { rateLimit } from '@/lib/rate-limit';
import { submitCryptoTransaction } from '@/lib/payments/crypto-submit';
import { cancelManualPayment, submitManualReference } from '@/lib/payments/manual-review';
import { isMoneyError } from '@/lib/wallet/errors';

export type CryptoSubmitState =
  | { status: 'idle' }
  | { status: 'success'; state: 'confirmed' | 'pending' }
  | { status: 'error'; error: string; details?: { sentUsdt?: string; expectedUsdt?: string } };

/** The customer paid from their own wallet and gives the transaction id: the server checks the blockchain. */
export async function submitCryptoTxAction(_prev: CryptoSubmitState, fd: FormData): Promise<CryptoSubmitState> {
  const session = await getSession();
  if (!session) return { status: 'error', error: 'unauthenticated' };
  const intentId = String(fd.get('intentId') ?? '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(intentId)) return { status: 'error', error: 'invalid_input' };
  try {
    if (!(await rateLimit(`crypto-tx:user:${session.user.id}`, 30, 60 * 60_000)).ok) return { status: 'error', error: 'rate_limited' };
    const res = await submitCryptoTransaction({
      intentId,
      userId: session.user.id,
      network: String(fd.get('network') ?? ''),
      txHash: String(fd.get('txHash') ?? '').slice(0, 100),
    });
    return res.ok ? { status: 'success', state: res.state } : { status: 'error', error: res.error, ...(res.details ? { details: res.details } : {}) };
  } catch (err) {
    unstable_rethrow(err);
    console.error('[pay] crypto transaction check failed', err instanceof Error ? err.message : err);
    return { status: 'error', error: 'generic' };
  }
}

export type ManualActionState = { status: 'idle' } | { status: 'success'; reference?: string } | { status: 'error'; error: string };

const INTENT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The customer tells us what they sent (transfer number, phone used…). Staff still decide; nothing is marked paid. */
export async function submitManualReferenceAction(_prev: ManualActionState, fd: FormData): Promise<ManualActionState> {
  const session = await getSession();
  if (!session) return { status: 'error', error: 'unauthenticated' };
  const intentId = String(fd.get('intentId') ?? '');
  if (!INTENT_ID.test(intentId)) return { status: 'error', error: 'invalid_input' };
  try {
    if (!(await rateLimit(`manual-ref:user:${session.user.id}`, 20, 60 * 60_000)).ok) return { status: 'error', error: 'rate_limited' };
    const res = await submitManualReference({ intentId, userId: session.user.id, reference: String(fd.get('reference') ?? '').slice(0, 300) });
    return { status: 'success', reference: res.reference };
  } catch (err) {
    unstable_rethrow(err);
    if (isMoneyError(err)) return { status: 'error', error: err.code };
    console.error('[pay] manual reference failed', err instanceof Error ? err.message : err);
    return { status: 'error', error: 'generic' };
  }
}

/** The customer gives up a payment they have not sent yet, to choose another method. */
export async function cancelManualPaymentAction(_prev: ManualActionState, fd: FormData): Promise<ManualActionState> {
  const session = await getSession();
  if (!session) return { status: 'error', error: 'unauthenticated' };
  const intentId = String(fd.get('intentId') ?? '');
  if (!INTENT_ID.test(intentId)) return { status: 'error', error: 'invalid_input' };
  try {
    if (!(await rateLimit(`manual-cancel:user:${session.user.id}`, 20, 60 * 60_000)).ok) return { status: 'error', error: 'rate_limited' };
    await cancelManualPayment({ intentId, userId: session.user.id });
    revalidatePath('/', 'layout');
    return { status: 'success' };
  } catch (err) {
    unstable_rethrow(err);
    if (isMoneyError(err)) return { status: 'error', error: err.code };
    console.error('[pay] manual cancel failed', err instanceof Error ? err.message : err);
    return { status: 'error', error: 'generic' };
  }
}
