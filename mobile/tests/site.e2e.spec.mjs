import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const screenshots = path.join(root, 'dist', 'test-screenshots');
const playlistCover = `data:image/png;base64,${(await readFile(path.join(root, 'tests/fixtures/playlist-cover.png'))).toString('base64')}`;

async function capture(page, name) {
  await page.mouse.move(0, 0);
  await page.screenshot({ path: path.join(screenshots, name), fullPage: true, animations: 'disabled' });
}

test('biblioteca, favoritas, capas e criação de playlist funcionam no site', async ({ page }) => {
  await mkdir(screenshots, { recursive: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('.brand')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(page.locator('.brand-mark')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

  await page.getByRole('button', { name: 'Biblioteca' }).click();
  await expect(page.getByRole('heading', { name: 'Sua biblioteca' })).toBeVisible();
  await page.locator('.chip[data-filter="playlists"]').click();
  await expect(page.getByRole('button', { name: /Músicas favoritas/ })).toBeVisible();
  await expect(page.locator('.card img.cover').first()).toHaveAttribute('src', playlistCover);
  await capture(page, 'somio-biblioteca.png');

  await page.getByRole('button', { name: /Músicas favoritas/ }).click();
  await expect(page.locator('.collection-hero h1')).toHaveText('Músicas favoritas');
  await expect(page.locator('.collection-cover')).toHaveAttribute('src', playlistCover);
  await expect(page.locator('.track').first()).toContainText('Canção favorita');
  await expect(page.locator('.track-cover').first()).toHaveAttribute('src', playlistCover);
  await capture(page, 'somio-musicas-favoritas.png');
  await page.locator('.collection-cover').evaluate(image => image.dispatchEvent(new Event('error')));
  await expect(page.locator('.collection-cover')).toHaveJSProperty('tagName', 'DIV');

  await page.getByRole('button', { name: 'Voltar' }).click();
  await page.getByRole('button', { name: /Nova playlist/ }).click();
  await expect(page.getByRole('heading', { name: 'Criar playlist' })).toBeVisible();
  await page.locator('#playlist-name').fill('Playlist de teste');
  await capture(page, 'somio-criar-playlist.png');
  await page.getByRole('button', { name: 'Criar', exact: true }).click();
  await expect(page.locator('.collection-hero h1')).toHaveText('Playlist de teste');
  await capture(page, 'somio-playlist-criada.png');
  await page.evaluate(() => window.SomioBridge.receive({ event: 'android-back' }));
  await expect(page.getByRole('heading', { name: 'Sua biblioteca' })).toBeVisible();
  await page.evaluate(() => window.SomioBridge.receive({ event: 'exit-hint' }));
  await expect(page.locator('.toast')).toHaveText('Para sair do aplicativo, clique para voltar duas vezes.');
});
