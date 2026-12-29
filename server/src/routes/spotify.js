import express from 'express';
import { ah, imageProxy, where } from '../util.js';
import * as sp from '../spotify.js';

export const spotifyRouter = express.Router();

spotifyRouter.get('/spotify/status', (req, res) => res.json({ ...sp.publicConfig(), playlist: sp.playlistInfo() }));
spotifyRouter.get('/spotify/login', (req, res) => res.json({ url: sp.authUrl() }));
spotifyRouter.post('/spotify/connect', ah(async (req, res) => res.json(await sp.connect(req.body?.url))));
// the state from authUrl() ties the code to a login started in this portal
spotifyRouter.get('/spotify/callback', async (req, res) => {
  const back = (q) => res.redirect(303, `/settings/spotify?${new URLSearchParams(q)}`);
  try {
    const r = await sp.connect(`?${new URLSearchParams(Object.entries(req.query).map(([k, v]) => [k, String(v)]))}`, { requireState: true });
    back({ spotify: 'ok', name: r.user?.name || '' });
  } catch (e) {
    back({ spotify_error: e.message });
  }
});
spotifyRouter.get('/spotify/token', ah(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await sp.playerToken());
}));
spotifyRouter.post('/spotify/disconnect', (req, res) => {
  sp.disconnect();
  res.json(sp.publicConfig());
});

spotifyRouter.get('/spotify/home', ah(async (req, res) => res.json(await sp.home(req.query.range))));
spotifyRouter.get('/spotify/search', ah(async (req, res) => res.json(await sp.search(req.query.q, req.query.type, req.query.offset))));
spotifyRouter.get('/spotify/album/:id', where({ id: /^[a-z0-9]+$/i }), ah(async (req, res) => res.json(await sp.album(req.params.id))));
spotifyRouter.get('/spotify/artist/:id', where({ id: /^[a-z0-9]+$/i }), ah(async (req, res) => res.json(await sp.artist(req.params.id))));
spotifyRouter.get('/spotify/playlists', ah(async (req, res) => res.json(await sp.playlists())));
spotifyRouter.get('/spotify/playlist/:id', where({ id: /^[a-z0-9]+$/i }), ah(async (req, res) => res.json(await sp.playlist(req.params.id))));
spotifyRouter.get('/spotify/saved', ah(async (req, res) => res.json(await sp.saved(req.query.offset))));

spotifyRouter.get('/spotify/player', ah(async (req, res) => res.json(await sp.player())));
spotifyRouter.get('/spotify/devices', ah(async (req, res) => res.json(await sp.devices())));
spotifyRouter.post('/spotify/play', ah(async (req, res) => res.json(await sp.play(req.body || {}))));
spotifyRouter.post('/spotify/player/:action', ah(async (req, res) => {
  await sp.control(req.params.action, req.body?.value);
  res.json({ ok: true });
}));
spotifyRouter.post('/spotify/like', ah(async (req, res) => res.json(await sp.setLiked(req.body?.uri, req.body?.liked))));

spotifyRouter.get('/spotify/lyrics/:id', ah(async (req, res) => {
  const { name, artist, album, duration } = req.query;
  res.json(await sp.lyrics(req.params.id, { name, artist, album, duration }));
}));

spotifyRouter.get('/spotify/queue', ah(async (req, res) => res.json(await sp.queue())));
spotifyRouter.post('/spotify/review/:year/playlist', where({ year: /^\d{4}$/ }), ah(async (req, res) => res.json(await sp.saveYearPlaylist(req.params.year, req.body?.limit))));

spotifyRouter.get('/spotify/ratings', (req, res) => res.json({ items: sp.ratings(), playlist: sp.playlistInfo(), yearPlaylists: sp.yearPlaylists() }));
spotifyRouter.put('/spotify/ratings/:id', ah(async (req, res) => res.json(await sp.rateTrack(req.params.id, req.body || {}))));
spotifyRouter.put('/spotify/best-playlist', (req, res) => res.json(sp.setPlaylistOptions(req.body || {})));
spotifyRouter.post('/spotify/best-playlist/sync', ah(async (req, res) => res.json(await sp.syncPlaylist(req.body || {}))));

// through the portal, so the browser may read their pixels (accent color)
const IMG_HOSTS = /^https:\/\/(i\.scdn\.co|mosaic\.scdn\.co|image-cdn-[a-z0-9-]+\.spotifycdn\.com|[a-z0-9-]+\.spotifycdn\.com)\//;
spotifyRouter.get('/spotify/img', imageProxy(IMG_HOSTS));
