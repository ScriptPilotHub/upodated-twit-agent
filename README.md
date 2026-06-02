import express from 'express';
import { approveAll, approveById, rejectById, getPendingSummary } from './approvals.js';
import { getDatabaseStats } from './replies.js';
import redis from './redis-client.js';

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;

// Simple shared-secret auth so only you can hit these endpoints
const SECRET = process.env.CONTROL_SECRET || 'change-me';
function auth(req, res, next) {
  const key = req.query.key || req.headers['x-control-key'];
  if (key !== SECRET) return res.status(401).json({ error: 'unauthorized' });
  next();
}

// Health check — keeps Railway happy
app.get('/', (req, res) => {
  res.json({ status: 'running', service: 'moonsteps-twitter-agent' });
});

// See what's waiting for approval
app.get('/pending', auth, async (req, res) => {
  const pending = await getPendingSummary();
  res.json({ count: pending.length, items: pending });
});

// Approve everything queued
app.post('/approve-all', auth, async (req, res) => {
  const count = await approveAll();
  res.json({ approved: count });
});

// Approve one item
app.post('/approve/:id', auth, async (req, res) => {
  await approveById(req.params.id);
  res.json({ approved: req.params.id });
});

// Reject one item
app.post('/reject/:id', auth, async (req, res) => {
  const item = await rejectById(req.params.id);
  res.json({ rejected: req.params.id, item });
});

// Database growth stats
app.get('/stats', auth, async (req, res) => {
  const stats = await getDatabaseStats();
  res.json(stats);
});

// Check which posting phase the agent is in
app.get('/phase', auth, async (req, res) => {
  const launch = await redis.get('launch-date');
  if (!launch) return res.json({ phase: 'not-started', message: 'Agent has not booted yet' });
  const days = (Date.now() - parseInt(launch)) / (1000 * 60 * 60 * 24);
  res.json({
    phase: days >= 14 ? 'ramp (16 posts/day)' : 'launch (7 posts/day)',
    daysSinceLaunch: Math.floor(days),
    rampsAtDay: 14,
    daysUntilRamp: Math.max(0, Math.ceil(14 - days))
  });
});

// Force ramp phase early (skip the 14-day wait)
app.post('/ramp-now', auth, async (req, res) => {
  const fifteenDaysAgo = Date.now() - (15 * 24 * 60 * 60 * 1000);
  await redis.set('launch-date', fifteenDaysAgo.toString());
  res.json({ message: 'Ramp phase activated. Tomorrow generates 16 posts.' });
});

// Push the ramp back — reset launch date to now (stay in launch phase 14 more days)
app.post('/extend-launch', auth, async (req, res) => {
  await redis.set('launch-date', Date.now().toString());
  res.json({ message: 'Launch phase extended. 14 more days at 7 posts/day.' });
});

export function startServer() {
  app.listen(PORT, () => {
    console.log(`Control server running on port ${PORT}`);
    console.log(`Approve all: POST /approve-all?key=YOUR_SECRET`);
    console.log(`See pending:  GET /pending?key=YOUR_SECRET`);
    console.log(`Check phase:  GET /phase?key=YOUR_SECRET`);
  });
}
