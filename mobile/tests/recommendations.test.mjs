import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');
function compileModule(path, dependencies = {}) {
  const source = readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  new Function('exports', 'module', 'require', compiled)(module.exports, module, name => dependencies[name] || require(name));
  return module.exports;
}
const types = compileModule('../src/music/types.ts');
const { makeTasteProfile, rankForTaste, radioQueue, scoreTasteTrack } = compileModule('../src/music/recommendations.ts', { './types': types });

const tracks = [
  { id: 'youtube:a', provider: 'youtube', remoteId: 'a', title: 'Solar', artist: 'Lua Nova', album: '', duration: 180, tasteTags: ['Pop'] },
  { id: 'youtube:b', provider: 'youtube', remoteId: 'b', title: 'Maré', artist: 'Azul', album: '', duration: 180, tasteTags: ['Rock'] },
  { id: 'youtube:c', provider: 'youtube', remoteId: 'c', title: 'Brilho', artist: 'Lua Nova', album: '', duration: 180, tasteTags: ['Pop'] },
];

test('quiz input is bounded, de-duplicated, and records completion', () => {
  const profile = makeTasteProfile({ genres: ['Pop', 'Pop', 'Rock'], artists: [' Lua Nova ', 'Lua Nova'], songs: ['Solar'] }, 123);
  assert.deepEqual(profile, { completed: true, genres: ['Pop', 'Rock'], artists: ['Lua Nova'], songs: ['Solar'], updatedAt: 123 });
  assert.equal(makeTasteProfile({ genres: [], artists: [], songs: [] }).completed, false);
});

test('home ranking gives matching artists and styles earlier places', () => {
  const profile = makeTasteProfile({ genres: ['Pop'], artists: ['Lua Nova'], songs: [] });
  assert.ok(scoreTasteTrack(tracks[0], profile) > scoreTasteTrack(tracks[1], profile));
  assert.deepEqual(rankForTaste([tracks[1], tracks[0], tracks[2]], profile).map(track => track.id), ['youtube:a', 'youtube:c', 'youtube:b']);
});

test('radio queue excludes the current track and never repeats a candidate', () => {
  const profile = makeTasteProfile({ genres: ['Pop'], artists: ['Lua Nova'], songs: [] });
  const queue = radioQueue(tracks, tracks[0], profile, () => 0, 24);
  assert.deepEqual(queue.map(track => track.id), ['youtube:c', 'youtube:b']);
  assert.equal(new Set(queue.map(track => track.id)).size, queue.length);
});
