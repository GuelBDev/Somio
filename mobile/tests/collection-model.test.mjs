import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const sourcePath = fileURLToPath(new URL('../src/web/collection-model.ts', import.meta.url));
const compiled = ts.transpileModule(readFileSync(sourcePath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const module = { exports: {} };
new Function('exports', 'module', compiled)(module.exports, module);
const { FAVORITES_PLAYLIST_ID, collectionCover, favoritesPlaylist, isRenderableCover, normalizePlaylistName, parsePlaylistLink } = module.exports;

test('favorites are represented by a stable playlist with artwork and count', () => {
  const tracks = [
    { id: 'one', title: 'First', cover: 'https://images.example/first.jpg' },
    { id: 'two', title: 'Second', cover: 'https://images.example/second.jpg' },
  ];
  assert.deepEqual({ ...favoritesPlaylist(tracks) }, {
    id: FAVORITES_PLAYLIST_ID, provider: 'local', kind: 'playlist', title: 'Músicas favoritas',
    subtitle: 'Somio', count: 2, cover: 'https://images.example/first.jpg',
  });
});

test('cover selection skips unsafe or missing image URLs', () => {
  assert.equal(collectionCover([{ cover: undefined }, { cover: 'file:///private/art.jpg' }, { cover: 'http://images.example/cover.jpg' }, { cover: 'https://images.example/cover.jpg' }]), 'https://images.example/cover.jpg');
  assert.equal(collectionCover([{ cover: 'file:///private/art.jpg' }]), undefined);
  assert.equal(isRenderableCover('data:image/png;base64,AA=='), true);
  assert.equal(isRenderableCover('javascript:alert(1)'), false);
});

test('Spotify playlist URLs and URIs resolve to the same playlist identity', () => {
  assert.deepEqual(parsePlaylistLink('https://open.spotify.com/playlist/AbCd1234?si=abc'), {
    provider: 'spotify', remoteId: 'AbCd1234', title: 'Playlist do Spotify',
  });
  assert.deepEqual(parsePlaylistLink('spotify:playlist:AbCd1234'), {
    provider: 'spotify', remoteId: 'AbCd1234', title: 'Playlist do Spotify',
  });
});

test('YouTube Music links retain playlist ids and add the playlist prefix once', () => {
  assert.deepEqual(parsePlaylistLink('https://music.youtube.com/playlist?list=PL12345678'), {
    provider: 'youtube', remoteId: 'VLPL12345678', title: 'Playlist do YouTube Music',
  });
  assert.deepEqual(parsePlaylistLink('https://music.youtube.com/playlist?list=VL12345678'), {
    provider: 'youtube', remoteId: 'VL12345678', title: 'Playlist do YouTube Music',
  });
});

test('playlist import rejects non-playlist, insecure, and credentialed URLs', () => {
  for (const value of [
    'not a URL',
    'http://open.spotify.com/playlist/AbCd1234',
    'https://open.spotify.com/track/AbCd1234',
    'https://user:pass@open.spotify.com/playlist/AbCd1234',
    'https://music.youtube.com/playlist?list=short',
  ]) assert.throws(() => parsePlaylistLink(value), { message: 'url-invalid' });
});

test('playlist names are trimmed, bounded, and reject an empty title', () => {
  assert.equal(normalizePlaylistName('  Noite calma  '), 'Noite calma');
  assert.equal(normalizePlaylistName('x'.repeat(120)).length, 100);
  assert.throws(() => normalizePlaylistName('   '), { message: 'url-invalid' });
});
