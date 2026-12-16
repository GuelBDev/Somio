import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const typescript = require('typescript');
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = await readFile(path.join(projectRoot, 'src/web/site.ts'), 'utf8');
const compiled = typescript.transpileModule(source, {
  compilerOptions: { module: typescript.ModuleKind.CommonJS, target: typescript.ScriptTarget.ES2022 },
}).outputText;
const siteModule = { exports: {} };
new Function('exports', 'module', compiled)(siteModule.exports, siteModule);

const serviceWorkerBootstrap = `<script>
(() => {
  if (!('serviceWorker' in navigator)) return;
  let reloading = false;
  const checkForUpdate = () => navigator.serviceWorker.getRegistration('/').then(registration => registration && registration.update()).catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then(registration => {
    if (document.visibilityState === 'visible') registration.update().catch(() => {});
  }).catch(() => {});
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForUpdate();
  });
  window.addEventListener('focus', checkForUpdate);
})();
</script>`;

let html = siteModule.exports.siteHtml;
if (typeof html !== 'string' || !html.startsWith('<!doctype html>')) {
  throw new Error('Could not read the Somio website source.');
}

const restrictiveCsp = "connect-src 'none'; media-src 'none';";
if (!html.includes(restrictiveCsp)) throw new Error('Could not find the website content security policy.');
html = html.replace(restrictiveCsp, "connect-src 'self'; worker-src 'self'; manifest-src 'self'; media-src 'none';");
html = html.replace('<title>Somio</title>', '<title>Somio</title><link rel="manifest" href="/manifest.webmanifest">');
html = html.replace('</body>', `${serviceWorkerBootstrap}</body>`);

const version = createHash('sha256').update(html).digest('hex').slice(0, 16);
const worker = (await readFile(path.join(projectRoot, 'site/sw.js'), 'utf8')).replaceAll('__SITE_VERSION__', version);
if (worker.includes('__SITE_VERSION__')) throw new Error('Could not version the Somio service worker.');

const output = path.join(projectRoot, 'site-dist');
await mkdir(output, { recursive: true });
await Promise.all([
  writeFile(path.join(output, 'index.html'), html),
  writeFile(path.join(output, 'sw.js'), worker),
  writeFile(path.join(output, 'manifest.webmanifest'), await readFile(path.join(projectRoot, 'site/manifest.webmanifest'))),
]);
process.stdout.write(`Exported Somio website ${version} to site-dist/.\n`);
