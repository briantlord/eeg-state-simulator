import { defineConfig } from '@playwright/test';

const localWindows = process.platform === 'win32' && !process.env['CI'];
const channel = process.env['EEGSIM_BROWSER_CHANNEL'] || (localWindows ? 'msedge' : undefined);

export default defineConfig({
  captureGitInfo: { commit: false, diff: false },
  testDir: './test/browser',
  outputDir: './prep/out/browser-results',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  reporter: [['list'], ['html', { outputFolder: 'prep/out/browser-report', open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:5184',
    viewport: { width: 1280, height: 960 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...(channel ? { channel } : {}),
  },
  // Restricted Windows jobs can launch a server but cannot reliably terminate
  // its process tree. Own the Vite instance and close it in the runner instead.
  ...(localWindows ? { globalSetup: './test/browser/local-vite.ts' } : { webServer: {
    command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5184 --strictPort',
    url: 'http://127.0.0.1:5184',
    reuseExistingServer: false,
    timeout: 60_000,
  } }),
});
