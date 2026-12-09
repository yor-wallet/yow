import { expect, test } from '@playwright/test';
import { createCustomer, fundWallet, signIn } from './fixtures';
import { gotoReady, uniqueUser, useUniqueIp } from './helpers';

test.beforeEach(async ({ page }) => {
  await useUniqueIp(page);
});

test.describe('PDF receipts', () => {
  test('a wallet receipt downloads as a real PDF with the logo, and only its owner can get it', async ({ page, browser }, testInfo) => {
    const owner = await createCustomer(uniqueUser(testInfo));
    await fundWallet(owner.id, 25_000);
    await signIn(page, owner.email, owner.password, '/wallet');
    await gotoReady(page, '/en/wallet');

    // The movement is in the history; its page offers the PDF.
    await page.getByTestId('wallet-history-item').first().click();
    const link = page.getByTestId('tx-receipt-pdf');
    await expect(link).toBeVisible();
    const href = await link.getAttribute('href');
    expect(href).toMatch(/^\/api\/receipts\/wallet\/[A-Za-z0-9_-]+$/);

    const res = await page.request.get(href!);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toBe('application/pdf');
    expect(res.headers()['content-disposition']).toMatch(/^attachment; filename="doom-receipt-.+\.pdf"$/);
    expect(res.headers()['cache-control']).toContain('no-store');
    const pdf = await res.body();
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(2_000);
    // The logo (a PNG) is embedded as an image XObject, read from the static assets on a Worker and from disk on Node.js.
    expect(pdf.toString('latin1')).toContain('/Subtype /Image');

    // Someone else gets a 404, not the document.
    const stranger = await createCustomer(uniqueUser(testInfo));
    const other = await browser.newContext();
    const otherPage = await other.newPage();
    await useUniqueIp(otherPage);
    await signIn(otherPage, stranger.email, stranger.password, '/wallet');
    const denied = await otherPage.request.get(href!);
    expect(denied.status()).toBe(404);
    expect(denied.headers()['content-type'] ?? '').not.toContain('application/pdf');
    await other.close();

    // Signed out, there is nothing to download either.
    const anonymous = await browser.newContext();
    const anonymousRes = await anonymous.request.get(href!, { maxRedirects: 0 });
    expect([401, 403, 307]).toContain(anonymousRes.status());
    await anonymous.close();
  });
});
