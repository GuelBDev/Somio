import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const screenshots = path.join(root, 'dist', 'test-screenshots');
const testCover = 'https://images.example/levitating.png';
const imageFixture = await readFile(path.join(root, 'tests/fixtures/playlist-cover.png'));
const runtime = await readFile(path.join(root, 'site-dist', 'browser-runtime.js'), 'utf8');
const projectRef = runtime.match(/https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
if (!projectRef) throw new Error('The browser export must include Supabase public configuration.');

test('browser runtime connects YouTube fixtures, saves quiz choices, favorites, and playlists', async ({ page }) => {
  await mkdir(screenshots, { recursive: true });
  await page.setViewportSize({ width: 1365, height: 900 });
  await page.addInitScript(({ authKey }) => {
    const now = Math.floor(Date.now() / 1000);
    const identity = { identity_id: 'google-identity', id: 'listener@example.com', user_id: 'somio-user', identity_data: {}, provider: 'google', created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
    const user = { id: 'somio-user', aud: 'authenticated', role: 'authenticated', email: 'listener@example.com', app_metadata: { provider: 'google', providers: ['google'] }, user_metadata: { full_name: 'Ouvinte teste' }, identities: [identity], created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
    localStorage.setItem(authKey, JSON.stringify({ access_token: 'fixture-session-token', token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'fixture-refresh-token', provider_token: 'fixture-youtube-token', user }));
    localStorage.setItem('somio.browser.v1', JSON.stringify({ liked: [], playlists: [], recent: [], popular: [], tasteProfile: null }));
    localStorage.setItem('somio.browser.youtube.enabled', 'true');
    localStorage.setItem('somio.browser.youtube.token', 'fixture-youtube-token');
    window.YT = { Player: class {
      constructor(element, options) { this.options = options; this.time = 0; this.duration = 210; queueMicrotask(() => options.events.onReady({ target: this })); }
      loadVideoById(videoId) { this.videoId = videoId; this.options.events.onStateChange({ data: 1 }); }
      playVideo() { this.options.events.onStateChange({ data: 1 }); }
      pauseVideo() { this.options.events.onStateChange({ data: 2 }); }
      seekTo(seconds) { this.time = seconds; }
      getCurrentTime() { return this.time; }
      getDuration() { return this.duration; }
      destroy() { }
    } };
  }, { authKey: `sb-${projectRef}-auth-token` });

  await page.route('**/youtube/v3/**', async route => {
    const url = new URL(route.request().url());
    const items = url.pathname.endsWith('/search') ? [
      { id: { kind: 'youtube#video', videoId: 'abc12345678' }, snippet: { title: 'Levitating', channelTitle: 'Dua Lipa', thumbnails: { high: { url: testCover } } } },
      { id: { kind: 'youtube#playlist', playlistId: 'PLfixture123' }, snippet: { title: 'Pop para você', channelTitle: 'Somio', thumbnails: { high: { url: testCover } } } },
    ] : url.pathname.endsWith('/playlistItems') ? [
      { id: 'playlist-item-1', contentDetails: { videoId: 'abc12345678' }, snippet: { title: 'Levitating', channelTitle: 'Dua Lipa', resourceId: { videoId: 'abc12345678' }, thumbnails: { high: { url: testCover } } } },
    ] : [];
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items, pageInfo: { totalResults: items.length, resultsPerPage: 20 } }) });
  });
  await page.route('https://images.example/**', route => route.fulfill({ status: 200, contentType: 'image/png', body: imageFixture }));
  await page.route('**/*.supabase.co/auth/v1/user', async route => {
    const body = { id: 'somio-user', aud: 'authenticated', role: 'authenticated', email: 'listener@example.com', app_metadata: { provider: 'google', providers: ['google'] }, user_metadata: { full_name: 'Ouvinte teste' }, identities: [{ identity_id: 'google-identity', id: 'listener@example.com', user_id: 'somio-user', identity_data: {}, provider: 'google' }] };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });

  await page.goto('/?mode=browser');
  await expect(page.locator('#modal .overlay').last()).toBeVisible();
  await page.getByRole('button', { name: 'Pop', exact: true }).click();
  await page.locator('#taste-artists').fill('Dua Lipa');
  await page.locator('#taste-songs').fill('Levitating');
  await page.getByRole('button', { name: 'Salvar meus gostos' }).click();
  await expect(page.getByText('Suas recomendações foram ajustadas.')).toBeVisible();

  await page.locator('.tabs [data-page="search"]').click();
  await page.locator('#search-input').fill('Levitating');
  await expect(page.locator('.track-name', { hasText: 'Levitating' })).toBeVisible();
  await expect(page.locator('.track-cover').first()).toHaveAttribute('src', testCover);
  await capture(page, 'somio-pc-busca.png');
  await page.locator('.track-actions button[aria-label="Favorita"]').first().click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('somio.browser.v1') || '{}').liked?.length === 1);
  await page.locator('.track-info').first().click();
  await expect(page.locator('#somio-youtube-player')).toBeVisible();
  await expect(page.locator('.mini-title')).toHaveText('Levitating');

  await page.getByRole('button', { name: 'Biblioteca' }).click();
  await page.locator('.chip[data-filter="favorites"]').click();
  await expect(page.locator('.track-name', { hasText: 'Levitating' })).toBeVisible();
  await page.evaluate(() => document.getElementById('somio-youtube-player')?.remove());
  await capture(page, 'somio-pc-favoritas.png');
  await page.locator('.chip[data-filter="playlists"]').click();
  await expect(page.getByRole('button', { name: /Músicas favoritas/ })).toBeVisible();
  await capture(page, 'somio-pc-playlists.png');
  await page.getByRole('button', { name: /Nova playlist/ }).click();
  await page.locator('#playlist-name').fill('Mix da semana');
  await page.getByRole('button', { name: 'Criar', exact: true }).click();
  await expect(page.locator('.collection-hero h1')).toHaveText('Mix da semana');
  await capture(page, 'somio-pc-browser-player-playlist.png');

  await page.locator('.tabs [data-page="library"]').click();
  await page.getByRole('button', { name: 'Importar playlist' }).click();
  await page.locator('#playlist-url').fill('https://music.youtube.com/playlist?list=PLfixture123');
  await page.getByRole('button', { name: 'Importar para o Somio' }).click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('somio.browser.v1') || '{}').playlists?.some(list => list.title === 'Playlist do YouTube Music' && list.tracks.length === 1));

  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('somio.browser.v1') || '{}'));
  expect(saved.tasteProfile.genres).toContain('Pop');
  expect(saved.liked.map(track => track.title)).toContain('Levitating');
  expect(saved.playlists.map(list => list.title)).toContain('Mix da semana');
  expect(saved.playlists.find(list => list.title === 'Playlist do YouTube Music').tracks[0].title).toBe('Levitating');
});

async function capture(page, name) {
  await page.mouse.move(0, 0);
  await page.screenshot({ path: path.join(screenshots, name), fullPage: true, animations: 'disabled' });
}
