/**
 * Database tasks for the e2e fixtures, run in a separate `tsx` process (it resolves the `@/` alias of
 * tsconfig.json; Playwright's own loader does not for files outside the tests folder). Reuses the
 * real library code — hashing, double-entry ledger, order placement — so fixtures obey the real rules.
 *
 *   DATABASE_URL=<test db> npx tsx tests/e2e/support/tasks.ts '{"task":"fundWallet","userId":"…","amountBaisa":1000}'
 * Prints one JSON line on stdout.
 */
import { prisma } from '@/lib/db';
import { createUser } from '@/lib/auth/service';
import { addItem } from '@/lib/cart/store';
import { placeOrder } from '@/lib/orders/place';
import { getPaymentPort } from '@/lib/orders/payments';
import { expectedMicro, formatUsdt } from '@/lib/payments/onchain/amount';
import { emailVerificationUrl } from '@/lib/auth/email-verification';
import { submitGiftCard } from '@/lib/payments/giftcards';
import { applyForFlex } from '@/lib/flex';
import { ensureWallet, getBalance, makeReference, postTransaction, systemAccountId, withLedgerTx } from '@/lib/wallet/ledger';

type Task =
  | { task: 'createUser'; fullName: string; email: string; phone: string; password: string }
  | { task: 'createStaff'; fullName: string; email: string; phone: string; password: string; role: 'SUPPORT' | 'LOGISTICS' | 'FINANCE' | 'CATALOG' | 'ADMIN' }
  | { task: 'fundWallet'; userId: string; amountBaisa: number }
  | { task: 'walletBalance'; userId: string }
  | { task: 'createCryptoIntent'; userId: string }
  | { task: 'createKycSubmission'; userId: string; fullName: string }
  | { task: 'createGiftCard'; userId: string; code: string; value: string }
  | { task: 'createFlexApplication'; userId: string; variantSku: string; months: number }
  | { task: 'emailVerifyUrl'; userId: string }
  | { task: 'placeUnpaidOrder'; userId: string; variantSku: string; qty: number }
  | { task: 'placeManualPaymentOrder'; userId: string; variantSku: string; method: 'CARD' | 'OOREDOO' | 'OMANTEL' | 'CRYPTO' };

async function run(t: Task): Promise<unknown> {
  switch (t.task) {
    case 'createUser': {
      const res = await createUser({ fullName: t.fullName, email: t.email, phone: t.phone, password: t.password, confirmPassword: t.password, acceptTerms: true, locale: 'en' });
      if (!res.ok) throw new Error(`createUser failed: ${res.error}`);
      return { id: res.user.id };
    }
    case 'createStaff': {
      // A staff member is an ordinary account whose role was raised — in the TEST database only.
      const res = await createUser({ fullName: t.fullName, email: t.email, phone: t.phone, password: t.password, confirmPassword: t.password, acceptTerms: true, locale: 'en' });
      if (!res.ok) throw new Error(`createUser failed: ${res.error}`);
      await prisma.user.update({ where: { id: res.user.id }, data: { role: t.role } });
      return { id: res.user.id };
    }
    case 'fundWallet': {
      const wallet = await ensureWallet(t.userId);
      const adjustments = await systemAccountId(prisma, 'ADJUSTMENTS');
      await withLedgerTx((tx) =>
        postTransaction(tx, {
          reference: makeReference('ADJ'),
          type: 'ADJUSTMENT',
          idempotencyKey: `e2e-fund-${t.userId}-${t.amountBaisa}`,
          description: 'E2E test funding',
          entries: [
            { accountId: wallet.ledgerAccountId, amountBaisa: t.amountBaisa },
            { accountId: adjustments, amountBaisa: -t.amountBaisa },
          ],
        }),
      );
      return { ok: true };
    }
    case 'createCryptoIntent': {
      // An open USDT payment as `startTopUp` would create it (test addresses are public test vectors).
      const slot = Math.floor(Math.random() * 100);
      const expected = expectedMicro(5_000, slot);
      const id = `e2e-crypto-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
      const expiresAt = new Date(Date.now() + 3_600_000);
      const intent = await prisma.paymentIntent.create({
        data: {
          userId: t.userId,
          provider: 'CRYPTO',
          purpose: 'TOPUP',
          amountBaisa: 5_000,
          idempotencyKey: id,
          providerRef: `crypto:${id}`,
          status: 'PENDING',
          expiresAt,
          metadata: {
            crypto: {
              token: 'USDT',
              baseCents: 1_301,
              slot,
              expectedMicro: expected,
              amountUsdt: formatUsdt(expected),
              addresses: { TRON: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', BSC: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', ETH: '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359' },
              paymentExpiresAt: expiresAt.toISOString(),
            },
          },
        },
        select: { id: true },
      });
      return { id: intent.id, amountUsdt: formatUsdt(expected) };
    }
    case 'createKycSubmission': {
      // A request waiting for review (no document: the decision screen does not need one).
      const sub = await prisma.kycSubmission.create({ data: { userId: t.userId, fullName: t.fullName, status: 'PENDING' }, select: { id: true } });
      await prisma.user.update({ where: { id: t.userId }, data: { kycStatus: 'PENDING' } });
      return { id: sub.id };
    }
    case 'createGiftCard': {
      // Through the real submission (validation, encryption, duplicate check), like the customer's form.
      const res = await submitGiftCard({ userId: t.userId, data: { brand: 'APPLE', code: t.code, currency: 'OMR', value: t.value } });
      return { id: res.id };
    }
    case 'createFlexApplication': {
      // FLEX needs a verified identity: the test customer is marked verified, then applies like on the site.
      await prisma.user.update({ where: { id: t.userId }, data: { kycStatus: 'VERIFIED' } });
      const variant = await prisma.productVariant.findUniqueOrThrow({ where: { sku: t.variantSku }, select: { id: true, productId: true } });
      const res = await applyForFlex({ userId: t.userId, productId: variant.productId, variantId: variant.id, months: t.months, idempotencyKey: `e2eflex${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}` });
      return { id: res.applicationId };
    }
    case 'emailVerifyUrl': {
      const user = await prisma.user.findUniqueOrThrow({ where: { id: t.userId }, select: { id: true, email: true, locale: true } });
      const url = new URL(await emailVerificationUrl({ ...user, locale: 'en' }));
      return { path: `${url.pathname.replace(/^\/en/, '')}${url.search}` };
    }
    case 'walletBalance':
      return { balanceBaisa: (await getBalance(t.userId)).balanceBaisa };
    case 'placeUnpaidOrder': {
      const variant = await prisma.productVariant.findUniqueOrThrow({ where: { sku: t.variantSku }, select: { id: true } });
      const address = await prisma.address.findFirstOrThrow({ where: { userId: t.userId, isDefault: true } });
      const added = await addItem({ userId: t.userId }, variant.id, t.qty);
      if (!added.ok) throw new Error(`addItem failed: ${added.error}`);
      const placed = await placeOrder({
        userId: t.userId,
        idempotencyKey: `e2e${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`,
        addressId: address.id,
        deliveryType: 'STANDARD',
        paymentMethod: 'WALLET',
        locale: 'en',
      });
      return { number: placed.number };
    }
    case 'placeManualPaymentOrder': {
      // An order whose payment waits for the team, created exactly like the checkout does (place the order, then start the payment).
      const variant = await prisma.productVariant.findUniqueOrThrow({ where: { sku: t.variantSku }, select: { id: true } });
      const address = await prisma.address.findFirstOrThrow({ where: { userId: t.userId, isDefault: true } });
      const added = await addItem({ userId: t.userId }, variant.id, 1);
      if (!added.ok) throw new Error(`addItem failed: ${added.error}`);
      const key = `e2e${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
      const placed = await placeOrder({ userId: t.userId, idempotencyKey: key, addressId: address.id, deliveryType: 'STANDARD', paymentMethod: t.method, locale: 'en' });
      const started = await getPaymentPort().startOrderPayment(placed.orderId, t.method, { userId: t.userId, idempotencyKey: `${key}-pay`, locale: 'en' });
      if (started.status !== 'pending') throw new Error(`expected a payment waiting for the team, got ${started.status}`);
      return { number: placed.number, intentId: started.intentId };
    }
  }
}

run(JSON.parse(process.argv[2] ?? '{}') as Task)
  .then(async (out) => {
    console.log(JSON.stringify(out));
    await prisma.$disconnect();
  })
  .catch(async (err) => {
    console.error(err instanceof Error ? err.stack : err);
    await prisma.$disconnect().catch(() => undefined);
    process.exit(1);
  });
