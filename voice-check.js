import cron from 'node-cron';
import { generateDayQueue, postTweet, postThread } from './poster.js';
import { scanAndReply, dailyDiscoverySweep, getDatabaseStats } from './replies.js';
import { clearExpiredApprovals } from './state.js';
import { processApprovals } from './approvals.js';
import { pollEngagement } from './engagement.js';
import redis from './redis-client.js';


// ─── PHASED POSTING SCHEDULE ──────────────────────────────────────────────────
// Launch phase (first 14 days): 7 posts/day. Keeps a new account looking
// natural so it doesn't trip X's spam detection out of the gate.
// Ramp phase (day 15+): 16 posts/day for full growth volume.
// The agent stores its launch date on first boot and switches automatically.

const LAUNCH_PHASE_TIMES = {
  '7:30am':  '30 7 * * *',
  '9:30am':  '30 9 * * *',
  '11:30am': '30 11 * * *',
  '1:30pm':  '30 13 * * *',
  '3:30pm':  '30 15 * * *',
  '5:30pm':  '30 17 * * *',
  '7:30pm':  '30 19 * * *',
};

const RAMP_PHASE_TIMES = {
  '7:00am':  '0 7 * * *',
  '8:00am':  '0 8 * * *',
  '9:00am':  '0 9 * * *',
  '10:00am': '0 10 * * *',
  '11:00am': '0 11 * * *',
  '12:00pm': '0 12 * * *',
  '1:00pm':  '0 13 * * *',
  '2:00pm':  '0 14 * * *',
  '3:00pm':  '0 15 * * *',
  '4:00pm':  '0 16 * * *',
  '5:00pm':  '0 17 * * *',
  '6:00pm':  '0 18 * * *',
  '7:00pm':  '0 19 * * *',
  '8:00pm':  '0 20 * * *',
  '9:00pm':  '0 21 * * *',
  '9:45pm':  '45 21 * * *',
};

const RAMP_AFTER_DAYS = 14;

// Records the launch date the first time the agent ever boots
async function getLaunchDate() {
  let launch = await redis.get('launch-date');
  if (!launch) {
    launch = Date.now().toString();
    await redis.set('launch-date', launch);
    console.log('First boot — launch date recorded. Starting in launch phase (7 posts/day).');
  }
  return parseInt(launch);
}

// Returns the active schedule based on how many days since launch
async function getActiveSchedule() {
  const launch = await getLaunchDate();
  const daysSinceLaunch = (Date.now() - launch) / (1000 * 60 * 60 * 24);
  if (daysSinceLaunch >= RAMP_AFTER_DAYS) {
    return { phase: 'ramp', times: RAMP_PHASE_TIMES, count: 16 };
  }
  return { phase: 'launch', times: LAUNCH_PHASE_TIMES, count: 7 };
}

// All possible post times across both phases — every slot is registered as a
// cron job, but each job checks whether it belongs to the currently active
// phase before posting. This avoids needing to restart to change phases.
const ALL_POST_TIMES = { ...LAUNCH_PHASE_TIMES, ...RAMP_PHASE_TIMES };

// Persist day queue to Redis so a restart doesn't wipe it
async function saveDayQueue(queue) {
  await redis.set('day-queue', JSON.stringify(queue));
  await redis.set('day-queue-date', new Date().toDateString());
}

async function loadDayQueue() {
  const raw = await redis.get('day-queue');
  const date = await redis.get('day-queue-date');
  // Only use it if it's from today
  if (raw && date === new Date().toDateString()) {
    return JSON.parse(raw);
  }
  return [];
}

// ─── GENERATE DAY QUEUE — 6:45am ──────────────────────────────────────────────
cron.schedule('45 6 * * *', async () => {
  console.log('Generating day queue...');
  try {
    const { phase, times, count } = await getActiveSchedule();
    const slotLabels = Object.keys(times);
    const queue = await generateDayQueue(slotLabels, count);
    await saveDayQueue(queue);
    console.log(`[${phase} phase] Queue ready: ${queue.length} posts for ${count} slots.`);
  } catch (err) {
    console.error('Failed to generate day queue:', err.message);
  }
}, { timezone: 'America/New_York' });

// ─── POST AT EACH SCHEDULED SLOT ──────────────────────────────────────────────
// Every possible slot across both phases is registered. Before posting, each
// checks whether it belongs to the currently active phase. This lets the agent
// switch from launch to ramp phase automatically without a restart.
Object.entries(ALL_POST_TIMES).forEach(([label, cronExp]) => {
  cron.schedule(cronExp, async () => {
    const { times } = await getActiveSchedule();
    // Skip if this slot isn't part of the active phase
    if (!times[label]) return;

    const queue = await loadDayQueue();
    const post = queue.find(p => p.time === label);
    if (!post) {
      console.log(`No post found for ${label}`);
      return;
    }

    try {
      if (post.isThread && post.threadParts?.length > 0) {
        await postThread(post.threadParts, 'thread');
      } else {
        await postTweet(post.content, post.type);
      }
    } catch (err) {
      console.error(`Post failed at ${label}:`, err.message);
    }
  }, { timezone: 'America/New_York' });
});

// ─── SCAN FOR REPLIES — every 30 min ──────────────────────────────────────────
cron.schedule('*/30 * * * *', async () => {
  console.log('Scanning for reply opportunities...');
  try {
    await scanAndReply();
  } catch (err) {
    console.error('Reply scan failed:', err.message);
  }
}, { timezone: 'America/New_York' });

// ─── PROCESS APPROVALS — every 2 min ──────────────────────────────────────────
cron.schedule('*/2 * * * *', async () => {
  try {
    await processApprovals();
  } catch (err) {
    console.error('Approval processing failed:', err.message);
  }
}, { timezone: 'America/New_York' });

// ─── POLL ENGAGEMENT — hourly ─────────────────────────────────────────────────
cron.schedule('15 * * * *', async () => {
  try {
    await pollEngagement();
  } catch (err) {
    console.error('Engagement poll failed:', err.message);
  }
}, { timezone: 'America/New_York' });

// ─── CLEAR EXPIRED APPROVALS — hourly ─────────────────────────────────────────
cron.schedule('0 * * * *', async () => {
  await clearExpiredApprovals();
}, { timezone: 'America/New_York' });

// ─── DAILY DISCOVERY SWEEP — 2am ──────────────────────────────────────────────
cron.schedule('0 2 * * *', async () => {
  try {
    await dailyDiscoverySweep();
    const stats = await getDatabaseStats();
    console.log(`Account DB: ${stats.total} total (${stats.seedAccounts} seed + ${stats.discoveredAccounts} discovered)`);
  } catch (err) {
    console.error('Discovery sweep failed:', err.message);
  }
}, { timezone: 'America/New_York' });

// ─── WEEKLY REPORT — Sunday 8am ───────────────────────────────────────────────
cron.schedule('0 8 * * 0', async () => {
  try {
    const { generateReport } = await import('./reports.js');
    await generateReport();
  } catch (err) {
    console.error('Report generation failed:', err.message);
  }
}, { timezone: 'America/New_York' });

console.log('Scheduler running. All cron jobs active.');
