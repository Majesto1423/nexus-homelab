import express from 'express';
import { adminOnly, isAdmin } from '../access.js';
import { mailReady, testMessage } from '../mailer.js';
import { deleteGroup, groupList, people, saveGroup, testGroup } from '../notify.js';
import { ah, where, NUMBER } from '../util.js';

export const notifyRouter = express.Router();

const all = () => groupList({ people: isAdmin() });

notifyRouter.get('/notify-groups', (req, res) => res.json(all()));
notifyRouter.get('/notify-groups/people', adminOnly, (req, res) => res.json({ mail: mailReady(), people: people() }));
notifyRouter.post('/notify-groups', adminOnly, (req, res) => {
  const id = saveGroup(null, req.body || {});
  res.json({ id, groups: all() });
});
notifyRouter.put('/notify-groups/:id', where({ id: NUMBER }), adminOnly, (req, res) => {
  const id = saveGroup(req.params.id, req.body || {});
  res.json({ id, groups: all() });
});
notifyRouter.delete('/notify-groups/:id', where({ id: NUMBER }), adminOnly, (req, res) => {
  deleteGroup(req.params.id);
  res.json({ groups: all() });
});
notifyRouter.post('/notify-groups/:id/test', where({ id: NUMBER }), adminOnly, ah(async (req, res) => {
  let result;
  await testMessage(async () => { result = await testGroup(req.params.id); });
  res.json(result);
}));
