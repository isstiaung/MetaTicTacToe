import type { Page } from '@playwright/test';
import { cell, expect, newPlayer, playableCells, test } from './fixtures';

/** Ann hosts a new room; returns its code once she is seated and waiting. */
async function host(ann: Page): Promise<string> {
  await ann.goto('/');
  await ann.getByRole('button', { name: 'Play Online' }).click();
  await ann.getByRole('button', { name: 'Create game' }).click();
  await expect(ann.getByRole('heading', { name: 'Waiting for opponent…' })).toBeVisible();
  const code = (await ann.locator('.code-chip__value').innerText()).trim();
  expect(code).toMatch(/^[A-Z0-9]{4}$/);
  return code;
}

test('two players play online; a refresh keeps the seat; a third player is turned away', async ({ browser }) => {
  // These two sign in for real: Ann through the online menu, Bo by arriving on a shared link.
  const ann = await newPlayer(browser, 'Ann', { signIn: true });
  const bo = await newPlayer(browser, 'Bo', { signIn: true });
  const code = await host(ann);

  // Bo opens the shared link and the game starts for both.
  await bo.goto(`/?room=${code}`);
  for (const page of [ann, bo]) {
    await expect(page.getByLabel('Players')).toContainText('Ann');
    await expect(page.getByLabel('Players')).toContainText('Bo');
  }
  await expect(ann.getByLabel('Players')).toContainText('Ann (You)');
  await expect(bo.getByLabel('Players')).toContainText('Bo (You)');

  // X (Ann) moves first; Bo's board is locked until she does.
  await expect(playableCells(ann)).toHaveCount(81);
  await expect(playableCells(bo)).toHaveCount(0);

  await cell(ann, 5, 3).click();
  await expect(cell(bo, 5, 3)).toHaveAccessibleName(/X placed here/);
  await expect(playableCells(bo)).toHaveCount(9); // sent to board 3
  await expect(playableCells(ann)).toHaveCount(0);

  await cell(bo, 3, 7).click();
  await expect(cell(ann, 3, 7)).toHaveAccessibleName(/O placed here/);
  await expect(playableCells(ann)).toHaveCount(9); // sent to board 7

  // Bo refreshes mid-game: same seat, same position, no new challenge needed.
  await bo.reload();
  await expect(bo.getByLabel('Players')).toContainText('Bo (You)');
  await expect(cell(bo, 5, 3)).toHaveAccessibleName(/X placed here/);
  await expect(cell(bo, 3, 7)).toHaveAccessibleName(/O placed here/);
  await expect(ann.getByText('offline')).toHaveCount(0);

  // A third person with the link is told the game is full and sees none of it.
  const cy = await newPlayer(browser, 'Cy');
  await cy.goto(`/?room=${code}`);
  await expect(cy.getByRole('heading', { name: 'This game is full' })).toBeVisible();
  await expect(cy.locator('.cell')).toHaveCount(0);
  await expect(cy.getByText('Ann')).toHaveCount(0);
  await cy.getByRole('button', { name: 'Back to online menu' }).click();
  await expect(cy.getByRole('heading', { name: 'Play Online' })).toBeVisible();

  // The game carries on undisturbed.
  await cell(ann, 7, 1).click();
  await expect(cell(bo, 7, 1)).toHaveAccessibleName(/X placed here/);
});

test('when a player leaves, the other is told and can claim the win later', async ({ browser }) => {
  const ann = await newPlayer(browser, 'Ann');
  const bo = await newPlayer(browser, 'Bo');
  const code = await host(ann);
  await bo.goto(`/?room=${code}`);
  await expect(bo.getByLabel('Players')).toContainText('Bo (You)');
  await cell(ann, 5, 5).click();
  await expect(cell(bo, 5, 5)).toHaveAccessibleName(/X placed here/);

  await bo.getByRole('button', { name: 'Leave game' }).click();
  await expect(ann.getByText('Opponent disconnected…')).toBeVisible();
  await expect(ann.getByText(/you can claim the win in \d+s/)).toBeVisible();

  // Bo comes back through the same link and takes his seat again.
  await bo.goto(`/?room=${code}`);
  await expect(bo.getByLabel('Players')).toContainText('Bo (You)');
  await expect(ann.getByText('Opponent disconnected…')).toHaveCount(0);
  await expect(playableCells(bo)).toHaveCount(8); // board 5, minus Ann's centre cell
});

test('a first-time visitor with a shared link is asked for a name, then joins', async ({ browser }) => {
  const ann = await newPlayer(browser, 'Ann');
  const code = await host(ann);

  const guest = await newPlayer(browser, '');
  await guest.goto(`/?room=${code}`);
  await guest.getByRole('textbox').fill('Dee');
  await guest.getByRole('button', { name: /join/i }).click();
  await expect(ann.getByLabel('Players')).toContainText('Dee');
  await expect(guest.getByLabel('Players')).toContainText('Dee (You)');
});

test('a full game ends for both players, and a rematch swaps who moves first', async ({ browser }) => {
  test.slow();
  const ann = await newPlayer(browser, 'Ann');
  const bo = await newPlayer(browser, 'Bo');
  const code = await host(ann);
  await bo.goto(`/?room=${code}`);
  await expect(bo.getByLabel('Players')).toContainText('Bo (You)');

  // Whoever's turn it is plays their first open cell, until the game is over.
  const over = ann.getByRole('dialog');
  for (let move = 0; move < 81 && !(await over.isVisible()); move += 1) {
    const mover = (await playableCells(ann).count()) > 0 ? ann : bo;
    const marks = ann.locator('.cell--X, .cell--O');
    const before = await marks.count();
    await playableCells(mover).first().click();
    await expect(marks).toHaveCount(before + 1);
  }
  await expect(over).toBeVisible();
  await expect(bo.getByRole('dialog')).toBeVisible();
  await expect(playableCells(ann)).toHaveCount(0);
  await expect(playableCells(bo)).toHaveCount(0);

  // Ann asks; Bo is told and accepts; a fresh game starts with the seats swapped.
  await ann.getByRole('dialog').getByRole('button', { name: 'Rematch' }).click();
  await expect(ann.getByText('Waiting for opponent to accept')).toBeVisible();
  await expect(bo.getByText('Ann wants a rematch!')).toBeVisible();
  await bo.getByRole('dialog').getByRole('button', { name: 'Accept rematch' }).click();

  for (const page of [ann, bo]) {
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('.cell--X, .cell--O')).toHaveCount(0);
  }
  // Bo was O and now opens as X.
  await expect(playableCells(bo)).toHaveCount(81);
  await expect(playableCells(ann)).toHaveCount(0);
});
