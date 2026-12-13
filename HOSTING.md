# Hosting the EEG State Simulator

The simulator runs in the visitor's browser. It needs static HTTP or HTTPS hosting and a browser with JavaScript modules and Web Workers.

## Build and preview

From a checkout with Node and the project dependencies installed, run

```sh
npm run build
npx vite preview --host 127.0.0.1
```

Open the local address printed by Vite. Confirm that the EEG scrolls, open the continuous view and change the reference. Opening the HTML directly from disk can block module and worker loading.

## Deploy

Upload the contents of `dist/` together, including the directory structure. A subdirectory such as `/eeg/` works. Keep the HTML and its assets on the same origin. A typical production build contains these files.

| File | Purpose |
| --- | --- |
| `index.html` | Application entry page |
| `assets/index-<hash>.css` | Styling |
| `assets/index-<hash>.js` | Controls, measurements and rendering |
| `assets/signal-worker-<hash>.js` | One script used by two independent workers |
| `assets/*.map` | Optional debugging information |

Serve JavaScript with its correct MIME type. If you use a content security policy, allow same-origin workers (`worker-src 'self'`). Route requests for worker scripts to the actual assets. A fallback that returns HTML will prevent the simulator from starting.

Upload new hashed assets before updating the HTML. Keep old assets available while existing tabs might still request them. The continuous worker starts only when its panel opens. The page and worker can request scripts from the host even after the first screen appears. A cached page alone does not guarantee offline operation.

## Local computation

Generation, filtering and measurement run locally. The simulator requires no account or application backend. It never uploads simulated EEG or asks for human recordings. The web host can log requests for static assets. Check the Network panel while starting, opening the continuous view and changing settings to inspect requests.

The project repository contains code, documentation and verification workflows. Publishing the site is a separate step.
