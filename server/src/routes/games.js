import express from 'express';
import { ah, where, NUMBER } from '../util.js';
import * as games from '../games.js';

export const gamesRouter = express.Router();

gamesRouter.get('/games', (req, res) => res.json({
  items: games.list(),
  igdb: games.igdbConfigured(),
  steam: games.syncStatus(),
  platforms: games.PLATFORMS,
}));
gamesRouter.get('/games/search', ah(async (req, res) => res.json(await games.search(req.query.q))));
gamesRouter.get('/games/igdb/:igdbId', where({ igdbId: NUMBER }), ah(async (req, res) => res.json(await games.preview(req.params.igdbId))));
gamesRouter.get('/games/suggestions', ah(async (req, res) => res.json(await games.suggestions({ onlyOwned: req.query.owned === '1' }))));
gamesRouter.get('/games/stats', (req, res) => res.json(games.stats(req.query.year)));
gamesRouter.get('/games/playing', (req, res) => res.json(games.playing()));
gamesRouter.post('/games/hidden', (req, res) => {
  games.hide(req.body?.igdb_id);
  res.json({ ok: true });
});
gamesRouter.delete('/games/hidden', (req, res) => {
  games.unhideAll();
  res.json({ ok: true });
});

gamesRouter.get('/games/img/:size/:file', ah(async (req, res) => {
  const file = await games.igdbImage(req.params.size, req.params.file);
  res.sendFile(file, { headers: { 'Cache-Control': 'private, max-age=2592000, immutable' } });
}));
gamesRouter.get('/games/steamimg/:appid/:file', where({ appid: NUMBER }), ah(async (req, res) => {
  const file = await games.steamImage(req.params.appid, req.params.file);
  res.sendFile(file, { headers: { 'Cache-Control': 'private, max-age=604800' } });
}));

gamesRouter.get('/games/steam/library', (req, res) => res.json(games.library()));
gamesRouter.post('/games/steam/sync', ah(async (req, res) => {
  await games.syncSteam();
  res.json(games.syncStatus());
}));
gamesRouter.get('/games/steam/import', (req, res) => res.json(games.importStatus()));
gamesRouter.post('/games/steam/import', (req, res) => res.json(games.startImport(req.body?.items)));

gamesRouter.post('/games', ah(async (req, res) => res.json(await games.add(req.body || {}))));
gamesRouter.get('/games/:id', where({ id: NUMBER }), ah(async (req, res) => res.json(await games.getFull(req.params.id))));
gamesRouter.put('/games/:id', where({ id: NUMBER }), (req, res) => res.json(games.update(req.params.id, req.body || {})));
gamesRouter.delete('/games/:id', where({ id: NUMBER }), (req, res) => {
  games.remove(req.params.id);
  res.json({ ok: true });
});
gamesRouter.post('/games/:id/refresh', where({ id: NUMBER }), ah(async (req, res) => res.json(await games.refresh(req.params.id))));
