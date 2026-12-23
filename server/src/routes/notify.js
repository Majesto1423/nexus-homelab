import express from 'express';
import { adminOnly, isAdmin } from '../access.js';
import { testMessage } from '../mailer.js';
import { deleteGroup, groupList, saveGroup, testGroup } from '../notify.js';
import { ah } from '../util.js';

// Notification groups (Einstellungen → Meldungen). Admins decide who is in them; which devices they are about can also be
// changed by those who may edit the network (routes/network.js), so they see the groups, but not the people.
export const notifyRouter = express.Router();

const all = () => groupList({ people: isAdmin() });

notifyRouter.get('/notify-groups', (req, res) => res.json(all()));
notifyRouter.post('/notify-groups', adminOnly, (req, res) => {
  const id = saveGroup(null, req.body || {});
  res.json({ id, groups: all() });
});
notifyRouter.put('/notify-groups/:id(\\d+)', adminOnly, (req, res) => {
  const id = saveGroup(req.params.id, req.body || {});
  res.json({ id, groups: all() });
});
notifyRouter.delete('/notify-groups/:id(\\d+)', adminOnly, (req, res) => {
  deleteGroup(req.params.id);
  res.json({ groups: all() });
});
notifyRouter.post('/notify-groups/:id(\\d+)/test', adminOnly, ah(async (req, res) => {
  let result;
  await testMessage(async () => { result = await testGroup(req.params.id); });
  res.json(result);
}));
