import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const file = fileURLToPath(new URL('../src/music/providers/youtube-data.ts', import.meta.url));
const compiled = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const module = { exports: {} };
new Function('exports', 'module', 'require', compiled)(module.exports, module, name => name === '../../auth/supabase' ? { youtubeAccessToken: async () => '' } : require(name));
const { parseYouTubeVideo } = module.exports;

test('YouTube search video ids and artwork become playable Somio tracks', () => {
  const track = parseYouTubeVideo({
    id: { kind: 'youtube#video', videoId: 'abc12345678' },
    snippet: { title: 'Levitating', channelTitle: 'Dua Lipa', thumbnails: { high: { url: 'https://i.ytimg.com/vi/abc12345678/hqdefault.jpg' } } },
  });
  assert.equal(track.id, 'youtube:abc12345678');
  assert.equal(track.remoteId, 'abc12345678');
  assert.equal(track.cover, 'https://i.ytimg.com/vi/abc12345678/hqdefault.jpg');
});

test('YouTube playlist item ids resolve to their underlying video', () => {
  const track = parseYouTubeVideo({
    id: 'playlistItem123', contentDetails: { videoId: 'video12345' },
    snippet: { title: 'Faixa na playlist', channelTitle: 'Artista', thumbnails: {} },
  });
  assert.equal(track.remoteId, 'video12345');
});
