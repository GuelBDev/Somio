import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const htmlPath = path.join(root, 'site-dist', 'index.html');
const coverPath = path.join(root, 'tests', 'fixtures', 'playlist-cover.png');
const cover = `data:image/png;base64,${(await readFile(coverPath)).toString('base64')}`;
const html = await readFile(htmlPath, 'utf8');
const fixture = `
<script>
(() => {
  const cover = ${JSON.stringify(cover)};
  const favorite = { id: 'spotify:favorite-one', provider: 'spotify', remoteId: 'favorite-one', title: 'Canção favorita', artist: 'Somio Teste', album: 'Sessão de teste', duration: 181, cover };
  const second = { id: 'youtube:playlist-one', provider: 'youtube', remoteId: 'playlist-one', title: 'Outra música', artist: 'Artista teste', album: 'Álbum teste', duration: 193, cover };
  const favoritesId = 'somio:favorites';
  const favoritesPlaylist = { id: favoritesId, provider: 'local', kind: 'playlist', title: 'Músicas favoritas', subtitle: 'Somio', count: 1, cover };
  const seededPlaylist = { id: 'playlist:seed', provider: 'local', kind: 'playlist', title: 'Noite tranquila', subtitle: '1 música', count: 1, cover };
  const feed = { tracks: [favorite, second], collections: [seededPlaylist] };
  const state = {
    accounts: [], liked: [favorite.id], favorites: [favorite], recent: [favorite], popular: [favorite],
    library: { tracks: [favorite, second], collections: [] }, playlists: [favoritesPlaylist, seededPlaylist],
    home: feed, hasYouTube: false, hasSubsonic: false,
    tasteProfile: { completed: true, genres: ['Pop'], artists: [], songs: [], updatedAt: Date.now() },
    player: { current: null, playing: false, buffering: false, position: 0, duration: 0, queue: [] },
  };
  let playlistNumber = 0;
  const reply = request => {
    const data = request.data || {};
    switch (request.action) {
      case 'init': case 'snapshot': return state;
      case 'home': return feed;
      case 'search': return { tracks: [favorite, second], collections: [seededPlaylist] };
      case 'library': return { feed, ...state };
      case 'collection': {
        const item = data.item || favoritesPlaylist;
        const tracks = item.id === favoritesId || item.id === seededPlaylist.id ? [favorite] : [];
        return { item, detail: null, tracks };
      }
      case 'create-playlist': {
        playlistNumber += 1;
        const item = { id: 'playlist:test-' + playlistNumber, provider: 'local', kind: 'playlist', title: String(data.name || 'Minha playlist'), count: 0 };
        state.playlists.push(item);
        return { id: item.id };
      }
      case 'add-to-playlist': return null;
      case 'favorite': return null;
      default: return null;
    }
  };
  window.ReactNativeWebView = { postMessage(raw) {
    const request = JSON.parse(raw);
    queueMicrotask(() => window.SomioBridge.receive({ id: request.id, ok: true, data: reply(request) }));
  } };
})();
</script>`;
const harness = html.replace('<script>', fixture + '\n<script>');
if (harness === html) throw new Error('Could not inject the native bridge fixture.');

createServer((request, response) => {
  const url = new URL(request.url || '/', 'http://127.0.0.1:4173');
  if (url.pathname === '/' || url.pathname === '/index.html') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    response.end(url.searchParams.get('mode') === 'browser' ? html : harness);
    return;
  }
  if (url.pathname === '/sw.js' || url.pathname === '/browser-runtime.js' || url.pathname === '/manifest.webmanifest') {
    const file = path.join(root, 'site-dist', url.pathname.slice(1));
    readFile(file).then(buffer => {
      response.writeHead(200, { 'content-type': url.pathname.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'application/manifest+json' });
      response.end(buffer);
    }, () => { response.writeHead(404); response.end(); });
    return;
  }
  response.writeHead(404);
  response.end();
}).listen(4173, '127.0.0.1');
