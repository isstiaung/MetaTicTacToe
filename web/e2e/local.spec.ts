import { cell, expect, playableCells, test } from './fixtures';

test('two players on one device take turns, each sent to the board the last move names', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '2 Players' }).click();
  await expect(playableCells(page)).toHaveCount(81);

  await cell(page, 5, 1).click(); // X plays board 5, cell 1 → O must play in board 1
  await expect(cell(page, 5, 1)).toHaveAccessibleName(/X placed here/);
  await expect(playableCells(page)).toHaveCount(9);
  await expect(cell(page, 1, 9)).toBeEnabled();
  await expect(cell(page, 2, 1)).toBeDisabled();

  await cell(page, 1, 9).click(); // O plays board 1, cell 9 → X must play in board 9
  await expect(cell(page, 1, 9)).toHaveAccessibleName(/O placed here/);
  await expect(cell(page, 9, 5)).toBeEnabled();
  await expect(cell(page, 1, 1)).toBeDisabled();
});

for (const level of ['Easy', 'Medium', 'Hard'] as const) {
  test(`the computer (${level}) answers every move and always hands the board back`, async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: level, exact: true }).click();
    await page.getByRole('button', { name: 'vs Computer' }).click();

    for (let round = 1; round <= 6; round += 1) {
      await playableCells(page).first().click();
      // The computer replies, and it is our move again: the board is never left locked.
      await expect(page.locator('.cell--O')).toHaveCount(round);
      await expect(page.locator('.cell--X')).toHaveCount(round);
      await expect(playableCells(page).first()).toBeEnabled();
      await expect(page.getByText('Computer is thinking')).toHaveCount(0);
    }
  });
}

test('a click during the computer’s turn is never played as its move', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'vs Computer' }).click();
  await cell(page, 5, 5).click();
  // Fire clicks at the computer's cells straight away, without waiting for anything to settle.
  await page.evaluate(() => {
    for (const el of document.querySelectorAll<HTMLButtonElement>('button.cell')) el.click();
  });
  await expect(page.locator('.cell--O')).toHaveCount(1);
  await expect(page.locator('.cell--X')).toHaveCount(1);
  await expect(playableCells(page).first()).toBeEnabled();
});

test('New game clears the board mid-game', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'vs Computer' }).click();
  await cell(page, 5, 5).click();
  await page.getByRole('button', { name: /new game/i }).click();
  await expect(page.locator('.cell--X, .cell--O')).toHaveCount(0);
  await expect(playableCells(page)).toHaveCount(81);
});
