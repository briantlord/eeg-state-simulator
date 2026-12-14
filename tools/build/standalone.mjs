/**
 * node tools/build/standalone.mjs [output.html]
 *
 * Build the real application in memory. A module worker cannot normally load a
 * sibling file from a file: URL. Chrome can also reject a module worker loaded
 * from blob:null there. Use one embedded data URL for the named workers.
 */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import pkg from '../../package.json' with { type: 'json' };

const root = fileURLToPath(new URL('../../', import.meta.url));
const args = process.argv.slice(2);
const destination = args.length
  ? resolve(args[0])
  : resolve(root, 'prep/out/phase20', `EEG-Simulator-${pkg.version}.html`);
if (args.length > 1 || !/\.html$/i.test(destination)) {
  throw new Error('Usage: node tools/build/standalone.mjs [output.html]');
}
assert.notEqual(destination.toLowerCase(), resolve(root, 'index.html').toLowerCase(),
  'Refusing to overwrite the source index.html');

const workers = new Set();
const { output } = await build({
  root,
  configFile: false,
  base: './',
  publicDir: false,
  logLevel: 'warn',
  build: { target: 'es2022', write: false, modulePreload: false },
  experimental: {
    renderBuiltUrl(filename, { hostType }) {
      if (hostType === 'js' && filename.endsWith('.js')) {
        workers.add(filename);
        return { runtime: 'globalThis.EEG_WORKER_URL' };
      }
    },
  },
});

// Fail closed if code splitting or extra assets would leave a partial offline build.
const page = output.find(file => file.fileName === 'index.html');
const app = output.find(file => file.type === 'chunk' && file.isEntry);
const css = output.find(file => file.fileName.endsWith('.css'));
const worker = output.find(file => workers.has(file.fileName));
assert.ok(output.length === 4 && page && app && css && worker && workers.size === 1,
  'Expected one HTML page, one main script, one stylesheet and one shared worker script');
assert.equal(app.imports.length + app.dynamicImports.length, 0, 'Standalone module has unresolved imports');
assert.doesNotMatch(app.code, /<\/script|<!--/i);
assert.doesNotMatch(css.source, /<\/style/i);

// The decoded worker and main module execute exactly the JS emitted by Vite.
const source = Buffer.from(worker.source).toString('base64');
const bootstrap = `globalThis.EEG_WORKER_URL = "data:text/javascript;base64,${source}";`;
const html = page.source
  .replace(/<link\b[^>]*\bhref="([^"]+)"[^>]*>/i, (_, href) => {
    assert.equal(href, './' + css.fileName);
    return `<style>${css.source}</style>`;
  })
  .replace(/<script\b[^>]*\bsrc="([^"]+)"[^>]*><\/script>/i, (_, src) => {
    assert.equal(src, './' + app.fileName);
    return `<script type="module">\n${bootstrap}\n${app.code}\n</script>`;
  });
assert.ok(html.includes(bootstrap) && html.includes(css.source), 'Could not inline the script and stylesheet');
assert.doesNotMatch(html, /<(?:link|script|img)\b[^>]*\b(?:src|href)=/i);

await mkdir(dirname(destination), { recursive: true });
const license = await (await import('node:fs/promises')).readFile(resolve(root, 'LICENSE'), 'utf8');
await writeFile(destination, html.replace('</body>', () => `<!--\n${license}\n-->\n</body>`));
console.log(`Standalone simulator ${pkg.version} written to ${destination}`);
