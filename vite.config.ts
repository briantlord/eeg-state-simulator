import { defineConfig } from 'vite';

export default defineConfig({
  // Support same-origin static hosting at the domain root or under a subdirectory.
  // Serve over HTTP(S) so the page can load both worker scripts.
  base: './',
  // The registry and projection are bundled. Generation requires no backend.
  build: { target: 'es2022', outDir: 'dist', sourcemap: true },
  // Research reports and downloaded corpora are not application entries or HMR inputs.
  optimizeDeps: { entries: ['index.html'] },
  server: {
    // A watcher on a staged directory can block its atomic rename on Windows.
    watch: { ignored: [
      '**/prep/out/**', '**/prep/realdata/**', '**/prep/leadfield/cache/**', '**/.venv*/**',
      '**/mne_data/**', '**/.eegsim-stage-*', '**/.eegsim-stage-*/**', '**/.partial-*', '**/.partial-*/**',
    ] },
    // Honour PORT so a harness that assigns one is obeyed. Without this, vite falls back to
    // its own next-free port and the caller watches the wrong address.
    port: process.env['PORT'] ? Number(process.env['PORT']) : 5173,
    strictPort: Boolean(process.env['PORT']),
  },
});
