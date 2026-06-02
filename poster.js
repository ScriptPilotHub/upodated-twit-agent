import { getApprovalQueue, approveItem, clearExpiredApprovals } from './state.js';
import { postApprovedContent } from './poster.js';
import redis from './redis-client.js';


// ─── HOW APPROVAL WORKS ───────────────────────────────────────────────────────
// Content that needs review gets pushed to the 'approval-queue' in Redis.
// You approve items by adding their IDs to the 'approved-ids' set.
// This processor runs every 2 minutes, finds approved items, posts them,
// and removes them from the queue.
//
// THREE WAYS TO APPROVE:
//   1. approveAll()        — approve everything currently queued
//   2. approveById(id)     — approve one specific item
//   3. (later) email/web   — your interface just calls these same functions
// ──────────────────────────────────────────────────────────────────────────────

export async function approveAll() {
  const queue = await getApprovalQueue();
  for (const item of queue) {
    await redis.sadd('approved-ids', item.id);
  }
  console.log(`Approved all ${queue.length} queued items.`);
  return queue.length;
}

export async function approveById(itemId) {
  await redis.sadd('approved-ids', itemId);
  console.log(`Approved item: ${itemId}`);
}

export async function rejectById(itemId) {
  const item = await approveItem(itemId); // removes from queue
  await redis.srem('approved-ids', itemId);
  console.log(`Rejected and removed: ${itemId}`);
  return item;
}

// Runs on a loop — posts anything that's been approved
export async function processApprovals() {
  await clearExpiredApprovals();

  const queue = await getApprovalQueue();
  if (queue.length === 0) return;

  for (const item of queue) {
    const isApproved = await redis.sismember('approved-ids', item.id);
    if (!isApproved) continue;

    // Handle threads stored as joined string
    if (item.type === 'thread') {
      const parts = item.content.split('\n---\n');
      let lastId = null;
      for (const part of parts) {
        const result = await postApprovedContent({ content: part, type: 'thread', tweetId: lastId });
        lastId = result?.data?.id || lastId;
        await new Promise(r => setTimeout(r, 5000));
      }
    } else {
      await postApprovedContent(item);
    }

    // Remove from queue and approved set
    await approveItem(item.id);
    await redis.srem('approved-ids', item.id);
    console.log(`Posted approved item: ${item.id}`);

    // Respect the 25-min minimum gap if posting a batch
    await new Promise(r => setTimeout(r, 3000));
  }
}

// Returns a readable summary of what's waiting — used by email/dashboard later
export async function getPendingSummary() {
  const queue = await getApprovalQueue();
  return queue.map((item, i) => ({
    number: i + 1,
    id: item.id,
    type: item.type,
    target: item.targetHandle || null,
    content: item.content,
    queuedAt: new Date(item.queuedAt).toISOString()
  }));
}
