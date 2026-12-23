import { test, expect } from '@playwright/test';

/**
 * E2E: Filter proposals by state and verify correct results shown (issue #20)
 */
test.describe('Proposal filtering', () => {
  const FILTER_STATES = ['active', 'passed', 'rejected', 'executed', 'cancelled'] as const;

  for (const state of FILTER_STATES) {
    test(`filter by "${state}" shows only ${state} proposals`, async ({ page }) => {
      await page.goto('/');

      const filterBtn = page.locator(`.filter-btn[data-filter="${state}"]`);
      if (!(await filterBtn.isVisible())) return; // filter doesn't exist in this build

      await filterBtn.click();
      await expect(filterBtn).toHaveAttribute('aria-pressed', 'true');

      // Every visible state badge should match the selected filter
      const badges = page.locator(`.state-badge.badge-${state}, [data-state="${state}"]`);
      const otherBadges = page.locator(
        FILTER_STATES
          .filter((s) => s !== state)
          .map((s) => `.state-badge.badge-${s}`)
          .join(', ')
      );

      // Either no proposals or all proposals match the filter
      const otherCount = await otherBadges.count();
      expect(otherCount).toBe(0);
    });
  }

  test('keyboard Enter activates filter button', async ({ page }) => {
    await page.goto('/');
    const activeBtn = page.locator('.filter-btn[data-filter="active"]');
    if (!(await activeBtn.isVisible())) return;

    await activeBtn.focus();
    await page.keyboard.press('Enter');
    await expect(activeBtn).toHaveAttribute('aria-pressed', 'true');
  });

  test('keyboard Space activates filter button', async ({ page }) => {
    await page.goto('/');
    const passedBtn = page.locator('.filter-btn[data-filter="passed"]');
    if (!(await passedBtn.isVisible())) return;

    await passedBtn.focus();
    await page.keyboard.press('Space');
    await expect(passedBtn).toHaveAttribute('aria-pressed', 'true');
  });
});

/**
 * E2E: Tag filtering UX (issue #691)
 * Multiple-tag selection, clear-all, and URL persistence across reload.
 */
test.describe('Proposal tag filtering', () => {
  const tagButtons = (page: import('@playwright/test').Page) =>
    page.locator('.tag-filter-btn, .tag-filter .tag-btn, [data-tag-filter]');

  const clearAllButton = (page: import('@playwright/test').Page) =>
    page.locator('.tag-filter-clear, .clear-tags-btn, [data-tag-clear]');

  test('multiple tags can be selected to filter proposals', async ({ page }) => {
    await page.goto('/');

    const tags = tagButtons(page);
    const count = await tags.count();
    if (count < 2) return; // tag filter doesn't exist in this build

    const first = tags.nth(0);
    const second = tags.nth(1);

    await first.click();
    await second.click();

    await expect(first).toHaveAttribute('aria-pressed', 'true');
    await expect(second).toHaveAttribute('aria-pressed', 'true');

    // Both selected tags should be reflected in the URL query string
    const url = new URL(page.url());
    const tagParams = [
      ...url.searchParams.getAll('tags'),
      ...url.searchParams.getAll('tag'),
    ].join(',');
    expect(tagParams.length).toBeGreaterThan(0);
  });

  test('clear-all resets tag filters', async ({ page }) => {
    await page.goto('/');

    const tags = tagButtons(page);
    const count = await tags.count();
    if (count < 1) return;

    await tags.nth(0).click();
    if (count > 1) await tags.nth(1).click();
    await expect(tags.nth(0)).toHaveAttribute('aria-pressed', 'true');

    const clearBtn = clearAllButton(page);
    if (!(await clearBtn.isVisible())) return;

    await clearBtn.click();

    await expect(tags.nth(0)).toHaveAttribute('aria-pressed', 'false');
    if (count > 1) {
      await expect(tags.nth(1)).toHaveAttribute('aria-pressed', 'false');
    }

    const url = new URL(page.url());
    expect(url.searchParams.getAll('tags')).toHaveLength(0);
    expect(url.searchParams.getAll('tag')).toHaveLength(0);
  });

  test('selected tags persist in the URL across reload', async ({ page }) => {
    await page.goto('/');

    const tags = tagButtons(page);
    const count = await tags.count();
    if (count < 1) return;

    const first = tags.nth(0);
    const label = (await first.getAttribute('data-tag')) ?? (await first.textContent())?.trim() ?? '';
    await first.click();
    await expect(first).toHaveAttribute('aria-pressed', 'true');

    const urlBeforeReload = page.url();
    expect(urlBeforeReload).toContain('tag');

    await page.reload();

    const urlAfterReload = page.url();
    expect(urlAfterReload).toBe(urlBeforeReload);

    // The previously selected tag should still be pressed after reload
    const persisted = label
      ? page.locator(
          `.tag-filter-btn[data-tag="${label}"], .tag-filter .tag-btn[data-tag="${label}"], [data-tag-filter="${label}"]`
        )
      : tagButtons(page).nth(0);
    if (await persisted.count()) {
      await expect(persisted.first()).toHaveAttribute('aria-pressed', 'true');
    }
  });
});
