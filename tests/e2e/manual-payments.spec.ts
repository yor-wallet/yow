import { expect, test, type Browser, type TestInfo } from '@playwright/test';
import {
  addMuscatAddress,
  createCheckoutProduct,
  createCustomer,
  createStaff,
  dropPayment,
  orderByNumber,
  paymentById,
  placeManualPaymentOrder,
  signIn,
  walletBalance,
  type StaffRole,
} from './fixtures';
import { expectNoHorizontalOverflow, gotoReady, uniqueUser, useUniqueIp } from './helpers';

/**
 * Payments confirmed by hand: card, Ooredoo, Omantel and crypto are offered even when no payment provider is
 * connected. The customer only ever sees "in progress"; the order is paid (or the wallet credited) when the
 * finance team validates the payment in the background. No test server here has a provider connected.
 */
test.beforeEach(async ({ page }) => {
  await useUniqueIp(page);
});

async function customerWithAddress(testInfo: TestInfo) {
  const user = await createCustomer(uniqueUser(testInfo));
  await addMuscatAddress(user.id, user.fullName);
  return user;
}

/** A second, signed-in browser for the team member (the customer keeps the first one). */
async function openAsStaff(browser: Browser, testInfo: TestInfo, role: StaffRole, next: string) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await useUniqueIp(page);
  const staff = await createStaff(uniqueUser(testInfo), role);
  await signIn(page, staff.email, staff.password, next);
  return { ctx, page, staff };
}

type ManualMeta = { manual: { state: string; reference?: string | null; reviewNote?: string | null } };
const manualOf = (metadata: unknown) => (metadata as ManualMeta).manual;

test.describe('payments validated by the team', () => {
  test('card checkout: the customer sees "in progress", the team validates it, then the order is paid', async ({ page, browser }, testInfo) => {
    const product = await createCheckoutProduct(testInfo);
    const user = await customerWithAddress(testInfo);

    await signIn(page, user.email, user.password);
    await gotoReady(page, product.path);
    await page.getByTestId('add-to-cart').click();
    await expect(page.getByText('Added to cart').first()).toBeVisible();

    // Card is offered although no provider is connected, and says it is confirmed by our team.
    await gotoReady(page, '/en/checkout');
    await expect(page.getByTestId('payment-card')).toBeEnabled();
    await expect(page.getByTestId('payment-card-manual')).toHaveText('Confirmed by our team');
    await page.getByTestId('payment-card').click();
    await expect(page.getByTestId('payment-card')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('place-order').click();

    // The customer lands on the payment page and only ever sees "in progress".
    await expect(page).toHaveURL(/\/en\/pay\/[A-Za-z0-9_-]+$/);
    const intentId = new URL(page.url()).pathname.split('/').pop()!;
    await expect(page.getByTestId('payment-status')).toHaveAttribute('data-status', 'PENDING');
    await expect(page.getByTestId('payment-status-title')).toHaveText('In progress');
    await expect(page.getByTestId('manual-pay')).toBeVisible();
    await expect(page.getByTestId('manual-pay-how')).toBeVisible();
    await expect(page.getByTestId('payment-status-amount')).toContainText('101.500');
    await expect(page.getByTestId('manual-rejected')).toHaveCount(0);
    await expectNoHorizontalOverflow(page);

    const number = ((await page.getByTestId('payment-order-link').getAttribute('href')) ?? '').split('/').pop()!;
    expect(number).toMatch(/^DM-/);
    expect((await orderByNumber(number)).status).toBe('PENDING_PAYMENT');
    const waiting = await paymentById(intentId);
    expect(waiting).toMatchObject({ provider: 'CARD', status: 'PENDING', purpose: 'ORDER' });
    expect(manualOf(waiting.metadata).state).toBe('awaiting');

    // The customer sends how they paid; it is final and the cancel option disappears.
    await page.getByTestId('manual-pay-reference-input').fill('OM-123456');
    await page.getByTestId('manual-pay-reference-send').click();
    await expect(page.getByTestId('manual-pay-reference-sent')).toContainText('OM-123456');
    await expect(page.getByTestId('manual-pay-cancel-form')).toHaveCount(0);
    expect(manualOf((await paymentById(intentId)).metadata).reference).toBe('OM-123456');

    // The order page says "payment in progress" and never "paid"; the payment panel is gone while the team checks.
    await gotoReady(page, `/en/orders/${number}`);
    await expect(page.getByTestId('order-payment-in-progress')).toHaveText('Payment in progress');
    await expect(page.getByTestId('payment-in-progress')).toBeVisible();
    await expect(page.getByTestId('pay-panel')).toHaveCount(0);
    await expect(page.getByTestId('paid-banner')).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    await gotoReady(page, '/en/orders');
    await expect(page.getByTestId('order-payment-in-progress')).toHaveText('Payment in progress');

    // The finance team finds it in the queue, with the customer's reference.
    const { ctx, page: staff } = await openAsStaff(browser, testInfo, 'FINANCE', '/admin/finance/payments');
    await expect(staff.getByTestId('admin-title')).toHaveText('Payments to validate');
    const row = staff.locator(`[data-testid="payments-row"][data-intent="${intentId}"]`);
    await expect(row).toBeVisible();
    await expect(row.getByTestId('payments-row-reference')).toContainText('OM-123456');
    await expectNoHorizontalOverflow(staff);
    await row.click();
    await expect(staff).toHaveURL(new RegExp(`/en/admin/finance/payments/${intentId}$`));
    await expect(staff.getByTestId('payment-state')).toHaveText('To validate');
    await expect(staff.getByTestId('payment-reference')).toContainText('OM-123456');
    await expect(staff.getByTestId('payment-amount')).toContainText('101.500');
    await expectNoHorizontalOverflow(staff);

    // Validating needs the box ticked: nothing changes without it.
    const approve = staff.getByTestId('payment-approve-form');
    await staff.getByTestId('payment-approve-form-submit').click();
    await expect(approve).toContainText('Tick the box to confirm that the money was received.');
    expect((await orderByNumber(number)).status).toBe('PENDING_PAYMENT');
    await approve.locator('input[name="confirmed"]').check();
    await staff.getByTestId('payment-approve-form-submit').click();
    await expect(staff.getByTestId('payment-state')).toHaveText('Validated');
    await expect(staff.getByTestId('payment-outcome')).toBeVisible();
    await expect(staff.getByTestId('payment-approve-form')).toHaveCount(0);

    expect((await orderByNumber(number)).status).toBe('PAID');
    expect(await paymentById(intentId)).toMatchObject({ status: 'SUCCEEDED' });

    // Only now does the customer see the payment as confirmed.
    await gotoReady(page, `/en/pay/${intentId}`);
    await expect(page.getByTestId('payment-status')).toHaveAttribute('data-status', 'SUCCEEDED');
    await expect(page.getByTestId('payment-status-title')).toHaveText('Payment confirmed');
    await ctx.close();
  });

  test('a refusal needs a reason, credits nothing, and the customer can pay again', async ({ page, browser }, testInfo) => {
    const product = await createCheckoutProduct(testInfo);
    const user = await customerWithAddress(testInfo);
    const { number, intentId } = placeManualPaymentOrder(user.id, product.sku, 'OMANTEL');

    const { ctx, page: staff } = await openAsStaff(browser, testInfo, 'FINANCE', `/admin/finance/payments/${intentId}`);
    const form = staff.getByTestId('payment-reject-form');
    await staff.getByTestId('payment-reject-form-submit').click();
    await expect(form).toContainText('Write a short note');
    expect(await paymentById(intentId)).toMatchObject({ status: 'PENDING' });

    await form.locator('textarea[name="note"]').fill('We did not receive the transfer.');
    await staff.getByTestId('payment-reject-form-submit').click();
    await expect(staff.getByTestId('payment-state')).toHaveText('Refused');
    expect(await paymentById(intentId)).toMatchObject({ status: 'FAILED' });
    expect(manualOf((await paymentById(intentId)).metadata).state).toBe('rejected');
    expect((await orderByNumber(number)).status).toBe('PENDING_PAYMENT'); // still reserved, nothing paid

    // The customer is told why, and can choose another way to pay while the order is reserved.
    await signIn(page, user.email, user.password, `/pay/${intentId}`);
    await expect(page.getByTestId('payment-status')).toHaveAttribute('data-status', 'FAILED');
    await expect(page.getByTestId('manual-rejected')).toContainText('We did not receive the transfer.');
    await gotoReady(page, `/en/orders/${number}`);
    await expect(page.getByTestId('pay-panel')).toBeVisible();
    await expect(page.getByTestId('order-payment-in-progress')).toHaveCount(0);
    await ctx.close();
  });

  test('a wallet top-up by card waits for the team, then credits the wallet once validated', async ({ page, browser }, testInfo) => {
    const user = await createCustomer(uniqueUser(testInfo));
    await signIn(page, user.email, user.password, '/wallet/top-up');
    await expect(page.getByTestId('topup-method-CARD')).toHaveAttribute('data-available', 'true');
    await page.locator('input[name="amount"]').fill('10.000');
    await page.getByTestId('topup-method-CARD').click();
    await page.getByTestId('topup-submit').click();

    await expect(page).toHaveURL(/\/en\/pay\/[A-Za-z0-9_-]+$/);
    const intentId = new URL(page.url()).pathname.split('/').pop()!;
    await expect(page.getByTestId('payment-status-title')).toHaveText('In progress');
    expect(await walletBalance(user.id)).toBe(0); // nothing is credited before the team decides

    // The wallet lists it as "in progress" (never as confirmed) and links back to the payment page.
    await gotoReady(page, '/en/wallet?filter=pending');
    const waiting = page.getByTestId('wallet-activity-item').first();
    await expect(waiting).toContainText('In progress');
    await expect(waiting).toHaveAttribute('href', new RegExp(`/pay/${intentId}$`));

    const { ctx, page: staff } = await openAsStaff(browser, testInfo, 'FINANCE', `/admin/finance/payments/${intentId}`);
    await staff.getByTestId('payment-approve-form').locator('input[name="confirmed"]').check();
    await staff.getByTestId('payment-approve-form-submit').click();
    await expect(staff.getByTestId('payment-state')).toHaveText('Validated');
    expect(await walletBalance(user.id)).toBe(10_000);
    await ctx.close();
  });

  test('the customer can choose another method until a reference has been sent', async ({ page }, testInfo) => {
    const product = await createCheckoutProduct(testInfo);
    const user = await customerWithAddress(testInfo);
    const { number, intentId } = placeManualPaymentOrder(user.id, product.sku, 'CARD');

    await signIn(page, user.email, user.password, `/pay/${intentId}`);
    await expect(page.getByTestId('manual-pay')).toBeVisible();
    await page.getByTestId('manual-pay-cancel').click();
    await expect(page).toHaveURL(new RegExp(`/en/orders/${number}`));
    await expect(page.getByTestId('pay-panel')).toBeVisible();
    expect(await paymentById(intentId)).toMatchObject({ status: 'CANCELLED' });
    expect((await orderByNumber(number)).status).toBe('PENDING_PAYMENT');
  });

  test('the pending payment reads in Arabic, right to left, without horizontal overflow', async ({ page }, testInfo) => {
    const product = await createCheckoutProduct(testInfo);
    const user = await customerWithAddress(testInfo);
    const { number, intentId } = placeManualPaymentOrder(user.id, product.sku, 'OOREDOO');

    await signIn(page, user.email, user.password);
    await gotoReady(page, `/ar/pay/${intentId}`);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByTestId('payment-status-title')).toHaveText('قيد المعالجة');
    await expect(page.getByTestId('manual-pay')).toBeVisible();
    await expectNoHorizontalOverflow(page);

    await gotoReady(page, `/ar/orders/${number}`);
    await expect(page.getByTestId('order-payment-in-progress')).toHaveText('الدفع قيد المعالجة');
    await expectNoHorizontalOverflow(page);
    await dropPayment(intentId);
  });

  test('team rules: no self-validation, support can only look, others cannot open the screen', async ({ page, browser }, testInfo) => {
    const product = await createCheckoutProduct(testInfo);

    // A finance member who pays their own order cannot validate it.
    const finance = await createStaff(uniqueUser(testInfo), 'FINANCE');
    await addMuscatAddress(finance.id, finance.fullName);
    const own = placeManualPaymentOrder(finance.id, product.sku, 'CARD');
    await signIn(page, finance.email, finance.password, `/admin/finance/payments/${own.intentId}`);
    await expect(page.getByTestId('payment-own')).toBeVisible();
    await expect(page.getByTestId('payment-approve-form')).toHaveCount(0);
    await expect(page.getByTestId('payment-reject-form')).toHaveCount(0);

    // Support sees the payment but has no decision form.
    const customer = await customerWithAddress(testInfo);
    const other = placeManualPaymentOrder(customer.id, product.sku, 'CARD');
    const support = await openAsStaff(browser, testInfo, 'SUPPORT', `/admin/finance/payments/${other.intentId}`);
    await expect(support.page.getByTestId('payment-readonly')).toBeVisible();
    await expect(support.page.getByTestId('payment-approve-form')).toHaveCount(0);
    await support.ctx.close();

    // Staff without any payment right do not even find the screen.
    const catalog = await openAsStaff(browser, testInfo, 'CATALOG', '/admin/products');
    expect((await catalog.page.goto('/en/admin/finance/payments'))?.status()).toBe(404);
    expect((await catalog.page.goto(`/en/admin/finance/payments/${other.intentId}`))?.status()).toBe(404);
    await catalog.ctx.close();
    await dropPayment(own.intentId);
    await dropPayment(other.intentId);
  });
});
