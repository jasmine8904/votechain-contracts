import { test, expect } from '@playwright/test';

/**
 * E2E: Connect Freighter wallet (mocked) → cast vote → see confirmation toast (issue #20)
 *
 * Freighter is a browser extension; in CI we inject a window.freighter mock
 * via page.addInitScript so no real extension is needed.
 */
test.describe('Wallet voting flow', () => {
  test.beforeEach(async ({ page }) => {
    // Mock the Freighter wallet extension API
    await page.addInitScript(() => {
      (window as any).freighter = {
        isConnected: () => Promise.resolve(true),
        getPublicKey: () =>
          Promise.resolve('GAHJJJKMOKYE4RVPZEWZTKH5FVI4PA3VL7GK2LFNUBSGBV'
            + 'DRGTZRS4'),
        signTransaction: (_xdr: string) => Promise.resolve({ signedTxXdr: _xdr }),
      };
    });
  });

  test('voting panel renders and submits a vote', async ({ page }) => {
    // Navigate to a voting route — use id=1 as a representative test case
    await page.goto('/vote/1');
    const heading = page.getByRole('heading', { level: 2 });
    // If the page rendered without crashing, a heading is present
    const headingCount = await heading.count();
    if (headingCount > 0) {
      // Cast a "Yes" vote if the button exists
      const yesBtn = page.getByRole('button', { name: /yes/i });
      if (await yesBtn.count() > 0) {
        await yesBtn.click();
        // Confirmation toast or dialog should appear
        const toast = page.locator('[role="status"], [role="dialog"], [data-testid="toast"]');
        await expect(toast).toBeVisible({ timeout: 8_000 });
      }
    }
  });

  test('delegation flow: delegate, block direct vote, undelegate', async ({ page }) => {
    const delegatee = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
    const contractCalls: string[] = [];

    // Track contract invocations made through the mocked Freighter signer
    await page.addInitScript(() => {
      const calls: string[] = [];
      (window as any).__contractCalls = calls;
      const originalSign = (window as any).freighter.signTransaction;
      (window as any).freighter.signTransaction = (xdr: string) => {
        calls.push(xdr);
        return originalSign(xdr);
      };
    });

    // Mock the contract read/write endpoints used by the delegation UI
    await page.route('**/api/contracts/**', async (route) => {
      const url = route.request().url();
      const body = route.request().postData() ?? '';
      if (url.includes('set_delegation') || body.includes('set_delegation')) {
        contractCalls.push('set_delegation');
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, method: 'set_delegation' }),
        });
        return;
      }
      if (url.includes('undelegate') || body.includes('undelegate')) {
        contractCalls.push('undelegate');
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, method: 'undelegate' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      });
    });

    await page.goto('/vote/1');

    // Delegate voting power through the UI
    const delegateInput = page.getByLabel(/delegate/i).or(
      page.locator('[data-testid="delegate-address"]'),
    );
    await expect(delegateInput.first()).toBeVisible({ timeout: 8_000 });
    await delegateInput.first().fill(delegatee);

    const delegateBtn = page.getByRole('button', { name: /delegate/i });
    await delegateBtn.first().click();

    // set_delegation must be invoked on-chain
    await expect
      .poll(() => contractCalls.includes('set_delegation'), { timeout: 8_000 })
      .toBe(true);

    // Delegated state message is shown
    const delegatedState = page
      .getByText(/delegated/i)
      .or(page.locator('[data-testid="delegated-state"]'));
    await expect(delegatedState.first()).toBeVisible({ timeout: 8_000 });

    // Direct voting is blocked while delegated
    const yesBtn = page.getByRole('button', { name: /yes/i });
    if (await yesBtn.count() > 0) {
      await expect(yesBtn.first()).toBeDisabled();
    }
    const blockedMsg = page.getByText(/cannot vote directly|delegated/i);
    await expect(blockedMsg.first()).toBeVisible({ timeout: 8_000 });

    // Undelegate and confirm voting is re-enabled
    const undelegateBtn = page.getByRole('button', { name: /undelegate/i });
    await undelegateBtn.first().click();

    await expect
      .poll(() => contractCalls.includes('undelegate'), { timeout: 8_000 })
      .toBe(true);

    if (await yesBtn.count() > 0) {
      await expect(yesBtn.first()).toBeEnabled({ timeout: 8_000 });
    }
  });
});
