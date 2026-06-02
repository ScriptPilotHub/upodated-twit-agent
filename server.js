import redis from './redis-client.js';

export async function hasReplied(tweetId) {
  return await redis.get(`replied:${tweetId}`);
}

export async function logReply(tweetId, accountHandle) {
  await redis.setex(`replied:${tweetId}`, 86400, accountHandle);
  const count = await redis.incr(`daily-replies:${accountHandle}`);
  await redis.expire(`daily-replies:${accountHandle}`, 86400);
  return count;
}

export async function getAccountReplyCount(handle) {
  return parseInt(await redis.get(`daily-replies:${handle}`) || '0');
}

export async function logPost(content, type) {
  const post = { content, type, timestamp: Date.now() };
  await redis.lpush('recent-posts', JSON.stringify(post));
  await redis.ltrim('recent-posts', 0, 199);
}

export async function getRecentPosts() {
  const posts = await redis.lrange('recent-posts', 0, 199);
  return posts.map(p => JSON.parse(p));
}

export async function logEngagement(tweetId, metrics, interval) {
  await redis.hset(`engagement:${tweetId}`, interval, JSON.stringify(metrics));
}

export async function getAllEngagement() {
  const keys = await redis.keys('engagement:*');
  const data = [];
  for (const key of keys) {
    const metrics = await redis.hgetall(key);
    data.push({ tweetId: key.replace('engagement:', ''), metrics });
  }
  return data;
}

export async function queueForApproval(content, type, targetHandle = null, tweetId = null) {
  const item = {
    id: `approval-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    content,
    type,
    targetHandle,
    tweetId,
    queuedAt: Date.now(),
    expiresAt: Date.now() + (4 * 60 * 60 * 1000)
  };
  await redis.lpush('approval-queue', JSON.stringify(item));
  return item.id;
}

export async function getApprovalQueue() {
  const items = await redis.lrange('approval-queue', 0, -1);
  return items.map(i => JSON.parse(i));
}

export async function approveItem(itemId) {
  const items = await getApprovalQueue();
  const item = items.find(i => i.id === itemId);
  if (item) {
    await redis.lrem('approval-queue', 1, JSON.stringify(item));
  }
  return item;
}

export async function clearExpiredApprovals() {
  const items = await getApprovalQueue();
  const now = Date.now();
  for (const item of items) {
    if (item.expiresAt < now) {
      await redis.lrem('approval-queue', 1, JSON.stringify(item));
      console.log(`Expired approval removed: ${item.id}`);
    }
  }
}

// ─── ENGAGEMENT TRACKING SUPPORT ──────────────────────────────────────────────

// Save a posted tweet so we can fetch its metrics later
export async function trackPostedTweet(tweetId, content, type) {
  const record = { tweetId, content, type, postedAt: Date.now() };
  await redis.lpush('posted-tweets', JSON.stringify(record));
  await redis.ltrim('posted-tweets', 0, 499);
}

// Get tweets posted in a time window so the engagement job can poll them
export async function getPostedTweets(maxAgeHours = 48) {
  const items = await redis.lrange('posted-tweets', 0, 499);
  const cutoff = Date.now() - (maxAgeHours * 60 * 60 * 1000);
  return items
    .map(i => JSON.parse(i))
    .filter(t => t.postedAt >= cutoff);
}

// ─── DEDUP ENFORCEMENT ────────────────────────────────────────────────────────

// Simple similarity check — returns true if too close to a recent post
export async function isDuplicate(content) {
  const recent = await getRecentPosts();
  const normalize = s => s.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
  const target = normalize(content);
  const targetWords = new Set(target.split(/\s+/));

  for (const post of recent.slice(0, 100)) {
    const existing = normalize(post.content);
    if (existing === target) return true;

    const existingWords = new Set(existing.split(/\s+/));
    const overlap = [...targetWords].filter(w => existingWords.has(w)).length;
    const ratio = overlap / Math.max(targetWords.size, 1);
    // More than 70% word overlap = too similar
    if (ratio > 0.7) return true;
  }
  return false;
}
