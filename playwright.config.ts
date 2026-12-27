import { defineConfig } from '@playwright/test';

export default defineConfig({
    testDir: './e2e',
    timeout: 30_000,
    use: {
        baseURL: process.env.FEISHIN_WEB_URL ?? 'http://127.0.0.1:4173',
        viewport: { height: 800, width: 1280 },
    },
});
