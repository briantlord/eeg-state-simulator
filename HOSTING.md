# Hosting the EEG State Simulator

The simulator runs locally in a browser with JavaScript modules and Web Workers. Choose the standalone file for desktop use or the static build for a website.

## Standalone file

Run `npm run standalone` from the project with dependencies installed. Open `prep/out/phase22/EEG-Simulator-1.1.0.html` in Chrome. This version embeds its stylesheet and application scripts, including the worker script, and can run with the network disconnected. Keep the file with your saved experiment reports if you need to reproduce a comparison. Browser math can vary by version.

Select **Examples** for a guided experiment, **Compose** to edit a recording or **Compare** for shared-sample scoring. Direct links accept `#live`, `#fixed`, `#mixer`, `#inspect`, `#lab`, `#compare` and `#export`. The project file holds branches and settings. Select **Export → Experiment ZIP** to preserve the exact active signals and reports. Reopen the original ZIP in the app. The [guide](docs/validation/release-v1/README.md) explains independent analysis.

The full `npm run verify` sequence also checks the exported recordings with MNE and SciPy, then builds `prep/out/phase22/EEG-Simulator-1.1.0-desktop.zip`. Extract this desktop package before opening the HTML file. It includes import examples, validation results, licenses and checksums.

Keep prior standalone versions available when upgrading a hosted installation. Version 1.1 uses a new ICA solver and replay version 2. A 1.0 experiment ZIP requires its original app for exact replay. See [replay compatibility](docs/validation/release-v1/README.md#replay-compatibility) for settings and reports.

Run `node tools/build/check-release.mjs` to exercise the current standalone file offline, or supply a candidate HTML path as its argument. Verification checks the SHA-256 digest throughout all six workflows. The last one writes four sets of test recordings under `prep/out/phase22/verification/`.

The standalone build uses an embedded worker data URL. Use the separate hosted build for deployments with a same-origin worker policy.

## Build and preview

From a checkout with Node and the project dependencies installed, run

```sh
npm run build
npx vite preview --host 127.0.0.1
```

Open the local address printed by Vite. Confirm that the EEG scrolls, open the continuous view and change the reference. Opening the hosted build directly from disk can block module and worker loading. The standalone file is designed for that case.

## Deploy

Use HTTPS or localhost. Experiment ZIP creation and verification require Web Crypto in the worker. Other downloads are available independently.

Upload the contents of `dist/` together, including the directory structure. A subdirectory such as `/eeg/` works. Keep the HTML and its assets on the same origin. A typical production build contains these files.

| File | Purpose |
| --- | --- |
| `index.html` | Application entry page |
| `assets/index-<hash>.css` | Styling |
| `assets/index-<hash>.js` | Controls, measurements and rendering |
| `assets/signal-worker-<hash>.js` | One script for all worker roles. Compose, Inspect and Process share a worker and source cache. Preview, continuous view, Fixed, comparison and project jobs run separately. |
| `assets/*.map` | Optional debugging information |

Serve JavaScript with its correct MIME type. If you use a content security policy, allow same-origin workers (`worker-src 'self'`). Route requests for worker scripts to the actual assets. A fallback that returns HTML will prevent the simulator from starting.

Upload new hashed assets before updating the HTML. Keep old assets available while existing tabs might still request them. Continuous and fixed workers start on demand. Use HTTPS or localhost so the fixed worker can compute SHA-256 with Web Crypto. The page and worker can request scripts from the host even after the first screen appears. A cached page alone does not guarantee offline operation.

## Local computation

Generation, filtering and measurement run locally. The simulator requires no account or application backend. It never uploads simulated EEG or asks for human recordings. The web host can log requests for static assets. Check the Network panel while starting, opening the continuous view and changing settings to inspect requests.

The project repository contains code, documentation and verification workflows. See [Publishing](docs/Publishing.md) for release assets and checksums.
