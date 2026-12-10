/**
 * Payments validated by hand (docs/PAYMENTS.md §10), end to end against PostgreSQL (doom_test).
 *
 * Card, Ooredoo, Omantel and crypto stay available with no provider connected: the payment is opened as
 * "in progress" and a finance administrator validates or refuses it. These tests pin the rules that must never
 * break: nothing is paid before the team decides, validation goes through `confirmPaymentIntent` (exactly once),
 * nobody validates their own payment, the amount cannot be changed, and money that arrives late is never lost.
 *
 * The ledger is append-only, so the customers and reviewers stay in doom_test — uniquely named (`manualpay-…`),
 * balanced and harmless. Settings rows are removed.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { placeOrder, releaseExpiredReservations } from '@/lib/orders';
import { expireStalePaymentIntents, getPaymentIntentView, startOrderPayment, startTopUp } from '@/lib/payments/core';
import { cleanReference, methodMode, readManualMeta, safePaymentLink, withManualMeta } from '@/lib/payments/manual-meta';
import {
  approveManualPayment,
  cancelManualPayment,
  getManualPayment,
  listManualPayments,
  manualPaymentCounts,
  rejectManualPayment,
  setManualPaymentLink,
  submitManualReference,
} from '@/lib/payments/manual-review';
import { getBalance } from '@/lib/wallet/ledger';
import { addToUserCart, cleanup, createAddress, createDeliveryArea, createProduct, RUN } from './shop/fixtures';

const ENV_KEYS = [
  'CRYPTO_ADDRESS_TRON',
  'CRYPTO_ADDRESS_BSC',
  'CRYPTO_ADDRESS_ETH',
  'THAWANI_SECRET_KEY',
  'THAWANI_PUBLISHABLE_KEY',
  'THAWANI_BASE_URL',
  'OOREDOO_API_URL',
  'OOREDOO_MERCHANT_ID',
  'OOREDOO_API_KEY',
  'OOREDOO_WEBHOOK_SECRET',
  'OMANTEL_API_URL',
  'OMANTEL_MERCHANT_ID',
  'OMANTEL_API_KEY',
  'OMANTEL_WEBHOOK_SECRET',
  'BREVO_API_KEY',
] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const SETTING_KEYS = ['manual.enabled', 'manual.holdHours', 'manual.note.CARD', 'manual.note.OOREDOO', 'manual.note.OMANTEL', 'manual.note.CRYPTO', 'crypto.enabled', 'crypto.requireKyc'];

const kept: string[] = [];
let seq = 0;
const key = () => `manualpay${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
const HOUR = 3_600_000;

type Role = 'CUSTOMER' | 'FINANCE' | 'SUPPORT';
async function keptUser(role: Role = 'CUSTOMER', kyc: 'VERIFIED' | 'UNVERIFIED' = 'UNVERIFIED') {
  const n = ++seq;
  const user = await prisma.user.create({
    data: { email: `manualpay-${RUN.toLowerCase()}-${n}@test.doom.local`, fullName: `Manual Pay Tester ${n}`, passwordHash: 'x'.repeat(60), role, kycStatus: kyc, locale: 'en', phone: `+9687${String(Math.floor(Math.random() * 10_000_000)).padStart(7, '0')}` },
    select: { id: true, email: true, fullName: true },
  });
  kept.push(user.id);
  return user;
}

async function setSetting(k: string, value: number | string | null) {
  if (value === null) await prisma.setting.deleteMany({ where: { key: k } });
  else await prisma.setting.upsert({ where: { key: k }, update: { value }, create: { key: k, value } });
}

/** A customer with an order waiting for payment (30 OMR phone, free delivery). */
async function orderOf(role: Role = 'CUSTOMER', kyc: 'VERIFIED' | 'UNVERIFIED' = 'UNVERIFIED') {
  const customer = await keptUser(role, kyc);
  const product = await createProduct({ variants: [{ priceBaisa: 30_000, stock: 5 }] });
  const area = await createDeliveryArea({ standardFeeBaisa: 0 });
  const address = await createAddress(customer.id, area);
  await addToUserCart(customer.id, product.variants[0]!.id, 1);
  const placed = await placeOrder({ userId: customer.id, idempotencyKey: key(), addressId: address.id, deliveryType: 'STANDARD', paymentMethod: 'CARD', locale: 'en' });
  const order = await prisma.order.findUniqueOrThrow({ where: { id: placed.orderId } });
  return { customer, orderId: placed.orderId, number: placed.number, totalBaisa: order.totalBaisa, variantId: product.variants[0]!.id };
}

/** The order plus a payment opened with `method`, as the customer would do at checkout. */
async function openPayment(method: 'CARD' | 'OOREDOO' | 'OMANTEL' | 'CRYPTO' = 'CARD', role: Role = 'CUSTOMER', kyc: 'VERIFIED' | 'UNVERIFIED' = 'UNVERIFIED') {
  const o = await orderOf(role, kyc);
  const res = await startOrderPayment(o.orderId, method, o.customer.id, key(), { locale: 'en' });
  if (res.status !== 'pending') throw new Error(`fixture: expected a pending payment, got ${res.status}`);
  return { ...o, intentId: res.intentId };
}

const intentOf = (id: string) => prisma.paymentIntent.findUniqueOrThrow({ where: { id } });
const orderStatus = async (id: string) => (await prisma.order.findUniqueOrThrow({ where: { id } })).status;

let finance: Awaited<ReturnType<typeof keptUser>>;
let finance2: Awaited<ReturnType<typeof keptUser>>;
let support: Awaited<ReturnType<typeof keptUser>>;

beforeAll(async () => {
  for (const k of ENV_KEYS) delete process.env[k];
  await prisma.setting.deleteMany({ where: { key: { in: SETTING_KEYS } } });
  finance = await keptUser('FINANCE');
  finance2 = await keptUser('FINANCE');
  support = await keptUser('SUPPORT');
});

afterAll(async () => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  await prisma.setting.deleteMany({ where: { key: { in: SETTING_KEYS } } });
  // The kept customers' addresses point at the test delivery areas: remove them so the areas can go
  // (orders keep their own copy of the address).
  await prisma.address.deleteMany({ where: { userId: { in: kept } } });
  await cleanup();
  await prisma.$disconnect();
});

describe('the pure rules', () => {
  it('a connected provider always wins; manual validation only covers the four external methods', () => {
    const on = { 'manual.enabled': 1 };
    const off = { 'manual.enabled': 0 };
    for (const id of ['CARD', 'OOREDOO', 'OMANTEL', 'CRYPTO']) {
      expect(methodMode(id, true, on)).toBe('live');
      expect(methodMode(id, true, off)).toBe('live');
      expect(methodMode(id, false, on)).toBe('manual');
      expect(methodMode(id, false, off)).toBe('off');
    }
    for (const id of ['WALLET', 'GIFT_CARD', 'FLEX', 'NOPE']) expect(methodMode(id, false, on)).toBe('off');
  });

  it('cleans what a customer types as a reference and refuses what is not one', () => {
    expect(cleanReference('  TRX   12345 ')).toBe('TRX 12345');
    expect(cleanReference('ab')).toBeNull();
    expect(cleanReference('x'.repeat(121))).toBeNull();
    expect(cleanReference('x'.repeat(120))).toHaveLength(120);
    expect(cleanReference(42)).toBeNull();
    expect(cleanReference('line1\nline2‮evil')).toBe('line1 line2 evil');
  });

  it('accepts only secure payment links without credentials', () => {
    expect(safePaymentLink('https://pay.example.com/checkout?id=1')).toBe('https://pay.example.com/checkout?id=1');
    for (const bad of ['http://pay.example.com', 'javascript:alert(1)', 'https://user:pw@pay.example.com', 'https://localhost', '', `https://a.example.com/${'x'.repeat(500)}`, 'pay.example.com']) {
      expect(safePaymentLink(bad)).toBeNull();
    }
  });

  it('keeps the rest of the metadata when the manual record changes, and ignores anything that is not one', () => {
    expect(readManualMeta(null)).toBeNull();
    expect(readManualMeta({})).toBeNull();
    expect(readManualMeta({ manual: { state: 'nonsense' } })).toBeNull();
    const next = withManualMeta({ flexApplicationId: 'f1', manual: { state: 'awaiting', note: 'x' } }, { reference: 'REF1' });
    expect(next).toMatchObject({ flexApplicationId: 'f1', manual: { state: 'awaiting', note: 'x', reference: 'REF1' } });
  });
});

describe('opening a payment', () => {
  it('opens card, Ooredoo and Omantel as "in progress": nothing is paid, the stock is kept for the hold, the team is told', async () => {
    await setSetting('manual.note.CARD', 'Pay on the secure page we send you.');
    for (const method of ['CARD', 'OOREDOO', 'OMANTEL'] as const) {
      const p = await openPayment(method);
      const intent = await intentOf(p.intentId);
      expect(intent).toMatchObject({ provider: method, purpose: 'ORDER', status: 'PENDING', amountBaisa: p.totalBaisa, orderId: p.orderId, providerRef: null, redirectUrl: null });
      expect(readManualMeta(intent.metadata)).toMatchObject({ state: 'awaiting', reference: null, reviewedBy: null, note: method === 'CARD' ? 'Pay on the secure page we send you.' : null });
      // 48 h by default (not the usual 60 minutes), and the order's stock is held for the same time.
      expect(intent.expiresAt!.getTime() - Date.now()).toBeGreaterThan(47 * HOUR);
      const held = await prisma.stockReservation.findMany({ where: { orderId: p.orderId, status: 'ACTIVE' } });
      expect(held.length).toBeGreaterThan(0);
      for (const r of held) expect(r.expiresAt.getTime() - Date.now()).toBeGreaterThan(47 * HOUR);
      expect(await orderStatus(p.orderId)).toBe('PENDING_PAYMENT');
      // The customer sees it as pending, never as paid.
      const view = await getPaymentIntentView(p.intentId, { id: p.customer.id, role: 'CUSTOMER' });
      expect(view).toMatchObject({ status: 'PENDING', manual: { state: 'awaiting', reference: null }, succeededAt: null, redirectUrl: null });
      // Nobody else can look at it.
      const stranger = await keptUser();
      expect(await getPaymentIntentView(p.intentId, { id: stranger.id, role: 'CUSTOMER' })).toBeNull();
    }
    await setSetting('manual.note.CARD', null);
    // Finance staff were told (in the app).
    expect(await prisma.notification.count({ where: { userId: finance.id, type: 'money.manualPaymentPending' } })).toBeGreaterThanOrEqual(3);
    expect(await prisma.notification.count({ where: { userId: support.id, type: 'money.manualPaymentPending' } })).toBe(0);
  });

  it('shows the same payment when the customer comes back, and replays the same request', async () => {
    const p = await openPayment('OOREDOO');
    const again = await startOrderPayment(p.orderId, 'OOREDOO', p.customer.id, key());
    expect(again).toMatchObject({ status: 'pending', intentId: p.intentId });
    // Tapping another method while one waits shows the waiting one: the customer never sends the money twice.
    const other = await startOrderPayment(p.orderId, 'CARD', p.customer.id, key());
    expect(other).toMatchObject({ status: 'pending', intentId: p.intentId });
    expect(await prisma.paymentIntent.count({ where: { orderId: p.orderId } })).toBe(1);
  });

  it('refuses what cannot be validated by hand, and everything when the owner switches it off', async () => {
    const p = await orderOf();
    await expect(startOrderPayment(p.orderId, 'GIFT_CARD', p.customer.id, key())).rejects.toMatchObject({ code: 'method_unavailable' });
    await expect(startOrderPayment(p.orderId, 'FLEX', p.customer.id, key())).rejects.toMatchObject({ code: 'method_unavailable' });
    await setSetting('manual.enabled', 0);
    for (const method of ['CARD', 'OOREDOO', 'OMANTEL', 'CRYPTO'] as const) {
      await expect(startOrderPayment(p.orderId, method, p.customer.id, key())).rejects.toMatchObject({ code: 'method_unavailable' });
    }
    await expect(startTopUp(p.customer.id, 'OOREDOO', 20_000, key())).rejects.toMatchObject({ code: 'method_unavailable' });
    expect(await prisma.paymentIntent.count({ where: { userId: p.customer.id } })).toBe(0);
    await setSetting('manual.enabled', null);
  });

  it('keeps the crypto rules: its own master switch, then a verified identity, then an exact USDT equivalent', async () => {
    const plain = await orderOf('CUSTOMER', 'UNVERIFIED');
    await expect(startOrderPayment(plain.orderId, 'CRYPTO', plain.customer.id, key())).rejects.toMatchObject({ code: 'method_unavailable' });
    await setSetting('crypto.enabled', 1);
    await expect(startOrderPayment(plain.orderId, 'CRYPTO', plain.customer.id, key())).rejects.toMatchObject({ code: 'kyc_required' });
    const verified = await openPayment('CRYPTO', 'CUSTOMER', 'VERIFIED');
    const view = await getPaymentIntentView(verified.intentId, { id: verified.customer.id, role: 'CUSTOMER' });
    expect(view?.manual?.usdt).toMatch(/^\d+\.\d{2}$/);
    expect(view?.crypto).toBeNull(); // no wallet address is shown: the team gives the details
    await setSetting('crypto.enabled', null);
  });

  it('opens a wallet top-up by hand without touching the balance, and caps the payments waiting at the same time', async () => {
    const user = await keptUser();
    const before = (await getBalance(user.id)).balanceBaisa;
    const first = await startTopUp(user.id, 'OOREDOO', 20_000, key());
    expect(first).toMatchObject({ status: 'pending' });
    expect((await getBalance(user.id)).balanceBaisa).toBe(before);
    for (let i = 1; i < 5; i++) await startTopUp(user.id, 'OMANTEL', 20_000 + i, key());
    await expect(startTopUp(user.id, 'CARD', 20_000, key())).rejects.toMatchObject({ code: 'too_many_pending' });
    // Cancelling one frees a place.
    if (first.status === 'pending') await cancelManualPayment({ intentId: first.intentId, userId: user.id });
    await expect(startTopUp(user.id, 'CARD', 20_000, key())).resolves.toMatchObject({ status: 'pending' });
  });
});

describe('the customer side', () => {
  it('can send a reference once; it extends the hold and it can no longer be changed or cancelled', async () => {
    const p = await openPayment('OMANTEL');
    // The hold was running out: sending the reference gives the team a fresh window and keeps the stock.
    await prisma.paymentIntent.update({ where: { id: p.intentId }, data: { expiresAt: new Date(Date.now() + HOUR) } });
    await prisma.stockReservation.updateMany({ where: { orderId: p.orderId, status: 'ACTIVE' }, data: { expiresAt: new Date(Date.now() + HOUR) } });
    await expect(submitManualReference({ intentId: p.intentId, userId: p.customer.id, reference: 'ab' })).rejects.toMatchObject({ code: 'invalid_input' });
    const stranger = await keptUser();
    await expect(submitManualReference({ intentId: p.intentId, userId: stranger.id, reference: 'TRANSFER 123' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(cancelManualPayment({ intentId: p.intentId, userId: stranger.id })).rejects.toMatchObject({ code: 'not_found' });

    expect(await submitManualReference({ intentId: p.intentId, userId: p.customer.id, reference: '  TRANSFER   123 ' })).toEqual({ reference: 'TRANSFER 123' });
    const intent = await intentOf(p.intentId);
    expect(readManualMeta(intent.metadata)).toMatchObject({ state: 'awaiting', reference: 'TRANSFER 123' });
    expect(intent.expiresAt!.getTime() - Date.now()).toBeGreaterThan(47 * HOUR);
    for (const r of await prisma.stockReservation.findMany({ where: { orderId: p.orderId, status: 'ACTIVE' } })) expect(r.expiresAt.getTime() - Date.now()).toBeGreaterThan(47 * HOUR);
    // The same reference again is harmless; another one is refused.
    expect(await submitManualReference({ intentId: p.intentId, userId: p.customer.id, reference: 'TRANSFER 123' })).toEqual({ reference: 'TRANSFER 123' });
    await expect(submitManualReference({ intentId: p.intentId, userId: p.customer.id, reference: 'SOMETHING ELSE' })).rejects.toMatchObject({ code: 'forbidden' });
    // The money may be on its way: only staff can settle this payment now.
    await expect(cancelManualPayment({ intentId: p.intentId, userId: p.customer.id })).rejects.toMatchObject({ code: 'forbidden' });
    expect((await intentOf(p.intentId)).status).toBe('PENDING');
  });

  it('can give up a payment that was not sent, and choose another method for the same order', async () => {
    const p = await openPayment('CARD');
    expect(await cancelManualPayment({ intentId: p.intentId, userId: p.customer.id })).toEqual({ intentId: p.intentId, replayed: false });
    expect(await cancelManualPayment({ intentId: p.intentId, userId: p.customer.id })).toEqual({ intentId: p.intentId, replayed: true });
    expect(await intentOf(p.intentId)).toMatchObject({ status: 'CANCELLED', failureCode: 'cancelled' });
    expect(await orderStatus(p.orderId)).toBe('PENDING_PAYMENT');
    const next = await startOrderPayment(p.orderId, 'OOREDOO', p.customer.id, key());
    expect(next).toMatchObject({ status: 'pending' });
    expect(next.status === 'pending' && next.intentId).not.toBe(p.intentId);
    // A cancelled payment cannot receive a reference.
    await expect(submitManualReference({ intentId: p.intentId, userId: p.customer.id, reference: 'TOO LATE' })).rejects.toMatchObject({ code: 'payment_not_pending' });
  });
});

describe('the team decides', () => {
  it('validating pays the order exactly once, for the exact amount, and is audited', async () => {
    const p = await openPayment('CARD');
    const res = await approveManualPayment({ intentId: p.intentId, actorId: finance.id });
    expect(res).toEqual({ intentId: p.intentId, replayed: false, creditedToWallet: false });
    const intent = await intentOf(p.intentId);
    expect(intent).toMatchObject({ status: 'SUCCEEDED', confirmedAmountBaisa: p.totalBaisa });
    expect(readManualMeta(intent.metadata)).toMatchObject({ state: 'approved', reviewedBy: finance.id });
    expect(await orderStatus(p.orderId)).toBe('PAID');
    const view = await getPaymentIntentView(p.intentId, { id: p.customer.id, role: 'CUSTOMER' });
    expect(view).toMatchObject({ status: 'SUCCEEDED', creditedToWallet: false });
    expect(await prisma.ledgerTransaction.count({ where: { idempotencyKey: `pi:${p.intentId}` } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'payment.manual.approve', entityId: p.intentId, actorId: finance.id } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: p.customer.id, type: 'money.orderPaid' } })).toBe(1);
    // Validating again (double click, second administrator) changes nothing.
    expect(await approveManualPayment({ intentId: p.intentId, actorId: finance2.id })).toMatchObject({ replayed: true });
    expect(await prisma.ledgerTransaction.count({ where: { idempotencyKey: `pi:${p.intentId}` } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: p.customer.id, type: 'money.orderPaid' } })).toBe(1);
    // A decided payment cannot be refused afterwards.
    await expect(rejectManualPayment({ intentId: p.intentId, actorId: finance.id, note: 'changed my mind' })).rejects.toMatchObject({ code: 'already_decided' });
  });

  it('is open only to finance staff, and nobody decides on their own payment', async () => {
    const p = await openPayment('OOREDOO');
    await expect(approveManualPayment({ intentId: p.intentId, actorId: support.id })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(approveManualPayment({ intentId: p.customer.id, actorId: p.customer.id })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(rejectManualPayment({ intentId: p.intentId, actorId: support.id, note: 'no' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(setManualPaymentLink({ intentId: p.intentId, actorId: support.id, url: 'https://pay.example.com/x' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(approveManualPayment({ intentId: 'does-not-exist', actorId: finance.id })).rejects.toMatchObject({ code: 'not_found' });
    expect((await intentOf(p.intentId)).status).toBe('PENDING');

    // A finance administrator who is also a customer cannot validate their own payment…
    const own = await openPayment('CARD', 'FINANCE');
    await expect(approveManualPayment({ intentId: own.intentId, actorId: own.customer.id })).rejects.toMatchObject({ code: 'self_review' });
    await expect(rejectManualPayment({ intentId: own.intentId, actorId: own.customer.id, note: 'mine' })).rejects.toMatchObject({ code: 'self_review' });
    await expect(setManualPaymentLink({ intentId: own.intentId, actorId: own.customer.id, url: 'https://pay.example.com/x' })).rejects.toMatchObject({ code: 'self_review' });
    expect(await orderStatus(own.orderId)).toBe('PENDING_PAYMENT');
    // …another one can.
    await expect(approveManualPayment({ intentId: own.intentId, actorId: finance.id })).resolves.toMatchObject({ replayed: false });
    expect(await orderStatus(own.orderId)).toBe('PAID');
  });

  it('refusing needs a reason, tells the customer, keeps the order payable and is final', async () => {
    const p = await openPayment('CARD');
    await expect(rejectManualPayment({ intentId: p.intentId, actorId: finance.id, note: '   ' })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await rejectManualPayment({ intentId: p.intentId, actorId: finance.id, note: 'We did not receive the transfer' })).toEqual({ intentId: p.intentId, replayed: false });
    expect(await rejectManualPayment({ intentId: p.intentId, actorId: finance.id, note: 'again' })).toEqual({ intentId: p.intentId, replayed: true });
    const intent = await intentOf(p.intentId);
    expect(intent).toMatchObject({ status: 'FAILED', failureCode: 'manual_rejected', failureMessage: 'We did not receive the transfer' });
    const view = await getPaymentIntentView(p.intentId, { id: p.customer.id, role: 'CUSTOMER' });
    expect(view).toMatchObject({ status: 'FAILED', failureCode: 'manual_rejected', manual: { state: 'rejected', reviewNote: 'We did not receive the transfer' } });
    expect(await prisma.notification.count({ where: { userId: p.customer.id, type: 'money.paymentRejected' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'payment.manual.reject', entityId: p.intentId } })).toBe(1);
    // Final: it cannot be validated afterwards, and nothing was paid.
    await expect(approveManualPayment({ intentId: p.intentId, actorId: finance2.id })).rejects.toMatchObject({ code: 'already_decided' });
    expect(await orderStatus(p.orderId)).toBe('PENDING_PAYMENT');
    // The customer can still pay the order, by hand again or another way.
    const again = await startOrderPayment(p.orderId, 'CARD', p.customer.id, key());
    expect(again).toMatchObject({ status: 'pending' });
    expect(again.status === 'pending' && again.intentId).not.toBe(p.intentId);
  });

  it('credits a manual top-up with the exact amount, once', async () => {
    const user = await keptUser();
    const started = await startTopUp(user.id, 'OMANTEL', 25_000, key());
    if (started.status !== 'pending') throw new Error('fixture: top-up not pending');
    const before = (await getBalance(user.id)).balanceBaisa;
    await approveManualPayment({ intentId: started.intentId, actorId: finance.id });
    expect((await getBalance(user.id)).balanceBaisa).toBe(before + 25_000);
    await approveManualPayment({ intentId: started.intentId, actorId: finance2.id });
    expect((await getBalance(user.id)).balanceBaisa).toBe(before + 25_000);
    expect(await prisma.notification.count({ where: { userId: user.id, type: { startsWith: 'money.' } } })).toBeGreaterThanOrEqual(1);
  });

  /** A payment nobody looked at in time: it expired and its order was released, then the customer's reference is on file. */
  async function expiredAndReleased() {
    const p = await openPayment('OOREDOO');
    await submitManualReference({ intentId: p.intentId, userId: p.customer.id, reference: 'PAID BY PHONE 91234567' });
    await prisma.paymentIntent.update({ where: { id: p.intentId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const sweep = await expireStalePaymentIntents();
    expect(sweep.expired).toBeGreaterThanOrEqual(1);
    expect(await intentOf(p.intentId)).toMatchObject({ status: 'EXPIRED', failureCode: 'expired' });
    await releaseExpiredReservations(new Date(Date.now() + 3 * 24 * HOUR));
    expect(await orderStatus(p.orderId)).toBe('CANCELLED');
    // It is listed under "closed" for the team.
    expect((await listManualPayments('closed', 200)).some((r) => r.id === p.intentId)).toBe(true);
    return p;
  }

  it('never loses money that arrives late: an expired payment can still be validated and the order is revived while the stock lasts', async () => {
    const p = await expiredAndReleased();
    const before = (await getBalance(p.customer.id)).balanceBaisa;
    expect(await approveManualPayment({ intentId: p.intentId, actorId: finance.id })).toMatchObject({ replayed: false, creditedToWallet: false });
    expect(await orderStatus(p.orderId)).toBe('PAID');
    expect((await getBalance(p.customer.id)).balanceBaisa).toBe(before);
    expect(await intentOf(p.intentId)).toMatchObject({ status: 'SUCCEEDED', confirmedAmountBaisa: p.totalBaisa });
    expect(await prisma.ledgerTransaction.count({ where: { idempotencyKey: `pi:${p.intentId}` } })).toBe(1);
  });

  it('never loses money that arrives late: when the order can no longer be served, the amount goes to the customer’s wallet', async () => {
    const p = await expiredAndReleased();
    await prisma.productVariant.update({ where: { id: p.variantId }, data: { stock: 0 } });
    const before = (await getBalance(p.customer.id)).balanceBaisa;
    expect(await approveManualPayment({ intentId: p.intentId, actorId: finance.id })).toMatchObject({ replayed: false, creditedToWallet: true });
    expect((await getBalance(p.customer.id)).balanceBaisa).toBe(before + p.totalBaisa);
    expect(await orderStatus(p.orderId)).toBe('CANCELLED');
    expect(await intentOf(p.intentId)).toMatchObject({ status: 'SUCCEEDED', confirmedAmountBaisa: p.totalBaisa });
    // Validating again does not credit twice.
    await approveManualPayment({ intentId: p.intentId, actorId: finance2.id });
    expect((await getBalance(p.customer.id)).balanceBaisa).toBe(before + p.totalBaisa);
    expect(await prisma.ledgerTransaction.count({ where: { idempotencyKey: `pi:${p.intentId}` } })).toBe(1);
  });

  it('lets staff attach a secure payment link while the payment is in progress', async () => {
    const p = await openPayment('CARD');
    await expect(setManualPaymentLink({ intentId: p.intentId, actorId: finance.id, url: 'http://pay.example.com/x' })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(setManualPaymentLink({ intentId: p.intentId, actorId: finance.id, url: 'javascript:alert(1)' })).rejects.toMatchObject({ code: 'invalid_input' });
    const url = 'https://pay.example.com/checkout/abc';
    expect(await setManualPaymentLink({ intentId: p.intentId, actorId: finance.id, url })).toMatchObject({ url, changed: true });
    expect(await setManualPaymentLink({ intentId: p.intentId, actorId: finance.id, url })).toMatchObject({ changed: false });
    const view = await getPaymentIntentView(p.intentId, { id: p.customer.id, role: 'CUSTOMER' });
    expect(view).toMatchObject({ status: 'PENDING', redirectUrl: url });
    expect(await prisma.notification.count({ where: { userId: p.customer.id, type: 'money.paymentLinkReady' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'payment.manual.link', entityId: p.intentId } })).toBe(2 - 1);
    // Once decided the link can no longer change.
    await approveManualPayment({ intentId: p.intentId, actorId: finance.id });
    await expect(setManualPaymentLink({ intentId: p.intentId, actorId: finance.id, url: 'https://pay.example.com/other' })).rejects.toMatchObject({ code: 'payment_not_pending' });
  });
});

describe('the admin queue', () => {
  it('lists waiting, validated, refused and closed payments, with the customer and the order', async () => {
    const waiting = await openPayment('CARD');
    const approved = await openPayment('OMANTEL');
    const refused = await openPayment('OOREDOO');
    await approveManualPayment({ intentId: approved.intentId, actorId: finance.id });
    await rejectManualPayment({ intentId: refused.intentId, actorId: finance.id, note: 'No money received' });

    const ids = async (tab: Parameters<typeof listManualPayments>[0]) => (await listManualPayments(tab, 200)).map((r) => r.id);
    expect(await ids('awaiting')).toContain(waiting.intentId);
    expect(await ids('awaiting')).not.toContain(approved.intentId);
    expect(await ids('approved')).toContain(approved.intentId);
    expect(await ids('rejected')).toContain(refused.intentId);
    expect(await ids('rejected')).not.toContain(waiting.intentId);
    const counts = await manualPaymentCounts();
    expect(counts.awaiting).toBeGreaterThanOrEqual(1);
    expect(counts.approved).toBeGreaterThanOrEqual(1);
    expect(counts.rejected).toBeGreaterThanOrEqual(1);

    const row = (await listManualPayments('awaiting', 200)).find((r) => r.id === waiting.intentId)!;
    expect(row).toMatchObject({ provider: 'CARD', purpose: 'ORDER', amountBaisa: waiting.totalBaisa, order: { number: waiting.number }, user: { id: waiting.customer.id, email: waiting.customer.email } });

    const detail = await getManualPayment(refused.intentId);
    expect(detail).toMatchObject({ status: 'FAILED', manual: { state: 'rejected', reviewNote: 'No money received', reviewedBy: finance.id }, reviewedBy: { fullName: finance.fullName }, user: { id: refused.customer.id } });
    expect(await getManualPayment('../etc/passwd')).toBeNull();
    expect(await getManualPayment('does-not-exist')).toBeNull();
    // A payment that is not validated by hand never shows up here.
    const walletIntent = await prisma.paymentIntent.create({ data: { userId: waiting.customer.id, provider: 'WALLET', purpose: 'ORDER', amountBaisa: 1000, idempotencyKey: key(), status: 'CREATED', metadata: {} } });
    expect(await getManualPayment(walletIntent.id)).toBeNull();
    await prisma.paymentIntent.delete({ where: { id: walletIntent.id } });
  });
});
