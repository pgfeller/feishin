import { expect, test } from '@playwright/test';

// Unauthenticated web smoke: no persisted server, so the app must land on
// the add-server form without page or console errors. Covers the state the
// Docker image serves on first run.
test('fresh web client shows add-server form without errors', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    page.on('console', (message) => {
        // Favicon 404s are not app errors.
        if (message.type() === 'error' && !message.text().includes('404')) {
            errors.push(message.text());
        }
    });

    await page.goto('/');
    await expect(page.getByText('Server required')).toBeVisible();
    await expect(page.getByRole('textbox', { exact: true, name: 'URL' })).toBeVisible();
    expect(errors).toEqual([]);
});
