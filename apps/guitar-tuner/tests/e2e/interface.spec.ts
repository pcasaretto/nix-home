import { test, expect } from '@playwright/test';

test('presets change string targets and manual lock can return to auto', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Tuning preset').selectOption('drop-d');
  const lowD = page.getByRole('button', { name: 'Lock string 6: D2', exact: true });
  await expect(lowD).toContainText('73.42');
  await lowD.click();
  await expect(lowD).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Auto detect', exact: true }).click();
  await expect(lowD).toHaveAttribute('aria-pressed', 'false');
  await page.getByLabel('Tuning preset').selectOption('chromatic');
  await expect(page.getByText('All notes. Any instrument.', { exact: true })).toBeVisible();
});

test('settings edit calibration, select processing and persist preferences', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByLabel('A4 reference (Hz)').fill('442');
  await page.getByLabel('Processing preference').selectOption('cpu');
  await expect(page.getByLabel('Microphone')).toBeVisible();
  await page.getByRole('button', { name: 'Close settings' }).click();
  await expect(page.locator('.reference')).toContainText('442');
  await page.reload();
  await expect(page.locator('.reference')).toContainText('442');
  await page.getByRole('button', { name: 'Open settings' }).click();
  await expect(page.getByLabel('Processing preference')).toHaveValue('cpu');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Open settings' })).toBeFocused();
});

test('opens silent without claiming an in-tune signal', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Overtone' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start tuning', exact: true })).toBeVisible();
  await expect(page.getByText('Ready when you are', { exact: true })).toBeVisible();
  await expect(page.getByTestId('detected-frequency')).toHaveText('— Hz');
  await expect(page.getByTestId('tuning-feedback')).not.toHaveText('In tune');
});
