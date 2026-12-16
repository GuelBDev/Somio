import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = await readFile(path.join(projectRoot, 'src/web/site.ts'), 'utf8');
const siteSource = source.match(/^\/\*\*[\s\S]*?\*\/\r?\nexport const siteHtml = String\.raw`([\s\S]*)`;\s*$/);
if (!siteSource || source.includes('${')) throw new Error('Could not read the standalone Somio website source.');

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

function envValue(name) {
  if (process.env[name]) return process.env[name].trim();
  return '';
}

const envFile = await readFile(path.join(projectRoot, '.env.local'), 'utf8').catch(() => '');
function localEnvValue(name) {
  const match = envFile.match(new RegExp(`^\\s*${name}\\s*=\\s*(.*)\\s*$`, 'm'));
  return match ? match[1].replace(/^(['"])(.*)\1$/, '$2').trim() : '';
}
const publicConfig = {
  supabaseUrl: envValue('EXPO_PUBLIC_SUPABASE_URL') || localEnvValue('EXPO_PUBLIC_SUPABASE_URL'),
  supabaseKey: envValue('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY') || localEnvValue('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY'),
};
const browserModule = await build({
  entryPoints: [path.join(projectRoot, 'src/web/browser-runtime.ts')],
  bundle: true, format: 'iife', globalName: 'SomioBrowserModule', platform: 'browser', target: 'es2022',
  minify: true, write: false,
});
const browserRuntime = `${browserModule.outputFiles[0].text}\nSomioBrowserModule.installBrowserRuntime(${JSON.stringify(publicConfig)});\n`;

let html = siteSource[1];
if (typeof html !== 'string' || !html.startsWith('<!doctype html>')) {
  throw new Error('Could not read the Somio website source.');
}

const restrictiveCsp = "connect-src 'none'; media-src 'none';";
if (!html.includes(restrictiveCsp)) throw new Error('Could not find the website content security policy.');
let supabaseOrigin = '';
try { supabaseOrigin = new URL(publicConfig.supabaseUrl).origin; } catch { /* OAuth remains disabled without public settings. */ }
const csp = `connect-src 'self' ${supabaseOrigin} https://www.googleapis.com https://oauth2.googleapis.com; worker-src 'self'; manifest-src 'self'; media-src 'none'; frame-src https://www.youtube.com https://www.youtube-nocookie.com;`;
html = html.replace(restrictiveCsp, csp);
html = html.replace("script-src 'unsafe-inline';", "script-src 'self' 'unsafe-inline' https://www.youtube.com https://s.ytimg.com;");
html = html.replace('<title>Somio</title>', '<title>Somio</title><link rel="manifest" href="/manifest.webmanifest">');
html = html.replace('</head>', '<script src="/browser-runtime.js"></script></head>');
html = html.replace('</body>', `${serviceWorkerBootstrap}</body>`);

const version = createHash('sha256').update(html).update(browserRuntime).digest('hex').slice(0, 16);
const worker = (await readFile(path.join(projectRoot, 'site/sw.js'), 'utf8')).replaceAll('__SITE_VERSION__', version);
if (worker.includes('__SITE_VERSION__')) throw new Error('Could not version the Somio service worker.');

const output = path.join(projectRoot, 'site-dist');
await mkdir(output, { recursive: true });
await Promise.all([
  writeFile(path.join(output, 'index.html'), html),
  writeFile(path.join(output, 'browser-runtime.js'), browserRuntime),
  writeFile(path.join(output, 'sw.js'), worker),
  writeFile(path.join(output, 'manifest.webmanifest'), await readFile(path.join(projectRoot, 'site/manifest.webmanifest'))),
]);
process.stdout.write(`Exported Somio website ${version} to site-dist/.\n`);
