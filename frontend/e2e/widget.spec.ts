import { test, expect, type Page } from '@playwright/test';

const PROPOSALS = [
  {
    id: '1',
    title: 'Increase validator rewards',
    description: 'Raise validator rewards by 10% for the next epoch.',
    state: 'Active',
    votesFor: 120,
    votesAgainst: 30,
    endTime: '2030-01-01T00:00:00.000Z',
  },
  {
    id: '2',
    title: 'Reduce block time',
    description: 'Lower the target block time to 4 seconds.',
    state: 'Passed',
    votesFor: 500,
    votesAgainst: 12,
    endTime: '2029-01-01T00:00:00.000Z',
  },
];

const HOST_HTML = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Widget Host</title>
  </head>
  <body>
    <main>
      <h1>Host page</h1>
      <votechain-proposals api-url="/api/proposals"></votechain-proposals>
    </main>
  </body>
</html>`;

async function setupWidget(page: Page) {
  await page.route('**/api/proposals', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(PROPOSALS),
    });
  });

  await page.route('**/api/proposals/*/vote', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true }),
    });
  });

  await page.route('**/host.html', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: HOST_HTML,
    });
  });

  await page.goto('/host.html');
}

test.describe('embeddable widget', () => {
  test('renders proposals and opens the vote flow', async ({ page }) => {
    await setupWidget(page);

    const widget = page.locator('votechain-proposals');
    await expect(widget).toBeVisible();

    // Widget renders the proposal list with titles, state badges, and vote counts.
    await expect(widget.getByText(PROPOSALS[0].title)).toBeVisible();
    await expect(widget.getByText(PROPOSALS[1].title)).toBeVisible();

    await expect(widget.getByText('Active')).toBeVisible();
    await expect(widget.getByText('Passed')).toBeVisible();

    await expect(widget.getByText(String(PROPOSALS[0].votesFor))).toBeVisible();
    await expect(widget.getByText(String(PROPOSALS[0].votesAgainst))).toBeVisible();

    // Widget is interactive: clicking a proposal/vote action opens the vote flow.
    const voteAction = widget
      .getByRole('button', { name: /vote/i })
      .first();
    await expect(voteAction).toBeVisible();
    await voteAction.click();

    const voteFlow = page.getByRole('dialog').or(page.getByTestId('vote-flow'));
    await expect(voteFlow.first()).toBeVisible();
  });
});