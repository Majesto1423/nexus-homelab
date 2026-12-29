import express from 'express';
import { ah, where, NUMBER } from '../util.js';
import * as media from '../media.js';
import * as jellyfin from '../jellyfin.js';

const jf = (x) => jellyfin.decorate(x);

export const mediaRouter = express.Router();

mediaRouter.get('/media', (req, res) => {
  const idx = jellyfin.index();
  res.json({ items: media.list().map((m) => jellyfin.decorate(m, idx)), configured: media.isConfigured(), services: media.serviceCount(), imdb: media.imdbStatus(), jellyfin: Boolean(idx) });
});
mediaRouter.get('/media/search', ah(async (req, res) => res.json(await media.search(req.query.q, req.query.kind))));
mediaRouter.get('/media/tmdb/:kind/:tmdbId', ah(async (req, res) => res.json(jf(await media.preview(req.params.kind, req.params.tmdbId)))));
mediaRouter.get('/media/suggestions', ah(async (req, res) => res.json(await media.suggestions(req.query.kind, { onlyMine: req.query.mine === '1' }))));
mediaRouter.get('/media/stats', (req, res) => res.json(media.stats(req.query.year)));
mediaRouter.get('/media/services', ah(async (req, res) => res.json(await media.availableServices())));
mediaRouter.get('/media/providers/:kind/:tmdbId', where({ tmdbId: NUMBER }), ah(async (req, res) => {
  if (!['movie', 'tv'].includes(req.params.kind)) return res.status(400).json({ error: 'Ungültiger Titel' });
  const p = await media.providersOf(req.params.kind, Number(req.params.tmdbId));
  res.json({ ...p, mine: media.mineOf(p) });
}));
mediaRouter.get('/media/img/:size/:file', ah(async (req, res) => {
  const file = await media.cachedImage(req.params.size, req.params.file);
  res.sendFile(file, { headers: { 'Cache-Control': 'private, max-age=2592000, immutable' } });
}));
mediaRouter.post('/media/hidden', (req, res) => {
  media.hide(req.body?.kind, req.body?.tmdb_id);
  res.json({ ok: true });
});
mediaRouter.delete('/media/hidden', (req, res) => {
  media.unhideAll(req.query.kind);
  res.json({ ok: true });
});
mediaRouter.get('/media/watching', (req, res) => res.json(media.watching()));

mediaRouter.post('/media', ah(async (req, res) => {
  const x = await media.add(req.body || {});
  jellyfin.pushChange(null, x);
  res.json(jf(x));
}));
mediaRouter.get('/media/:id', where({ id: NUMBER }), (req, res) => res.json(jf(media.get(req.params.id))));
mediaRouter.put('/media/:id', where({ id: NUMBER }), (req, res) => {
  const before = media.get(req.params.id);
  const x = media.update(req.params.id, req.body || {});
  jellyfin.pushChange(before, x);
  res.json(jf(x));
});
mediaRouter.delete('/media/:id', where({ id: NUMBER }), (req, res) => {
  media.remove(req.params.id);
  res.json({ ok: true });
});
mediaRouter.post('/media/:id/refresh', where({ id: NUMBER }), ah(async (req, res) => res.json(jf(await media.refresh(req.params.id)))));
mediaRouter.get('/media/:id/season/:n', where({ id: NUMBER, n: NUMBER }), ah(async (req, res) => res.json(await media.season(req.params.id, req.params.n))));
mediaRouter.post('/media/:id/episodes', where({ id: NUMBER }), (req, res) => {
  const before = media.get(req.params.id);
  const x = media.markEpisodes(req.params.id, req.body || {});
  jellyfin.pushChange(before, x);
  res.json(jf(x));
});

mediaRouter.get('/media/jellyfin', (req, res) => res.json(jellyfin.status()));
mediaRouter.post('/media/jellyfin/sync', ah(async (req, res) => {
  await jellyfin.sync();
  res.json(jellyfin.status());
}));
mediaRouter.post('/media/jellyfin/push', (req, res) => res.json(jellyfin.pushAll()));
