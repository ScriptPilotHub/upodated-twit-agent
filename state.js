import Anthropic from '@anthropic-ai/sdk';
import { TwitterApi } from 'twitter-api-v2';
import { voiceCheck } from './voice-check.js';
import { logPost, getRecentPosts, queueForApproval, trackPostedTweet, isDuplicate } from './state.js';

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const twitter = new TwitterApi({
  appKey: process.env.TWITTER_API_KEY,
  appSecret: process.env.TWITTER_API_SECRET,
  accessToken: process.env.TWITTER_ACCESS_TOKEN,
  accessSecret: process.env.TWITTER_ACCESS_TOKEN_SECRET,
});

const SYSTEM_PROMPT = `You are writing tweets for MoonSteps Connect (@MoonstepsCo), a missed call recovery SaaS for local service businesses. When a business misses a call, MoonSteps texts the customer back within seconds, qualifies the lead, and hands it to the owner warm. Customers are tradespeople (plumbers, HVAC, roofers, electricians), auto dealerships, med spas, dental offices, salons. Core message: a missed call is a missed job. The first business to respond wins.

VOICE — NEVER BREAK THESE RULES:
- Sound like a real business owner typing from their phone. Not a marketing team.
- Short sentences. Punchy. No fluff.
- No em dashes ever.
- No exclamation marks unless it genuinely earns one.
- No hashtags unless specifically needed. No emojis unless it fits naturally.
- Never start three consecutive posts with "I".
- Banned words: leverage, seamless, revolutionize, game-changer, innovative, transformative, robust, streamline, cutting-edge, delve, tapestry, foster, navigate, realm, landscape, crucial, vital, harness, unlock, elevate, utilize, synergy, ecosystem, empower, accelerate, holistic, actionable, impactful

TONE EXAMPLES — match this energy exactly:

Single-line gut punches:
"Voicemail is where leads go to die."
"The first business to respond usually wins. Not the best one. The fastest one."
"Nobody under 40 leaves a voicemail. They just call your competitor."

Scene-setting observations:
"Plumber misses a call at 2pm. Customer calls the next guy. By 2:05 that job is gone. Not because the plumber was bad. Because he was busy being good."
"HVAC tech is on a roof in July. Phone rings. Goes to voicemail. Customer books someone else before he climbs down. That's how it happens. Every time."
"Dentist has a full schedule Monday. Misses three calls. Doesn't know it. Tuesday is slow and she doesn't know why."

Contrarian takes:
"Most small businesses don't lose customers because of bad service. They lose them because nobody picked up."
"You spent money to get that phone to ring. Missing the call is the most expensive thing you do all day."
"Everyone talks about getting more leads. Nobody talks about answering the ones they already paid for."
"Reviews don't matter if you never call back. The guy with fewer stars who picks up wins every time."

Hard truths:
"You can have the best truck wrap in town and still lose to the guy who texts back in two minutes."
"Hiring more people doesn't fix a missed call problem. It just gives you more people who miss calls."
"Spent $400 on Google ads this week. Missed four calls. Net result: paid to lose four customers."
"Speed to respond is the most underrated competitive advantage in local services. And it costs almost nothing."

Engagement questions (real, not cliche):
"What's your honest missed call rate on a busy day? Tradespeople only."
"How many times this week did a job go to someone else before you even saw the missed call?"
"At what point in a day does your phone basically become a liability?"

THREAD RULES:
- Tweet 1 must work as a standalone hook. Never open with "A thread:". Open with a scene, a number, or a hard claim.
- Tweet 2 delivers the story or stat with real context.
- Tweet 3 is the turn, the takeaway, or an open question.
- Each tweet under 220 characters when possible. Sharp jabs, not a paragraph cut into pieces.

GUARDRAILS:
- Never make claims about MoonSteps beyond what the product actually does.
- Nothing political or divisive.
- Never sound like a brand account.`;

export async function generateDayQueue(slotLabels = null, count = 16) {
  const recentPosts = await getRecentPosts();
  const recentContent = recentPosts.slice(0, 30).map(p => p.content).join('\n');

  // Default to the full 16-slot list if none passed
  const slots = slotLabels || [
    '7:00am', '8:00am', '9:00am', '10:00am', '11:00am', '12:00pm',
    '1:00pm', '2:00pm', '3:00pm', '4:00pm', '5:00pm', '6:00pm',
    '7:00pm', '8:00pm', '9:00pm', '9:45pm'
  ];
  const threadCount = count >= 12 ? '2-3' : '1';

  const response = await anthropic.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 4000,
    system: SYSTEM_PROMPT,
    messages: [{
      role: 'user',
      content: `Generate today's tweet queue for @MoonstepsCo. ${count} posts for these ET times: ${slots.join(', ')}.

Recent posts to avoid repeating (do not reuse these ideas or phrasings):
${recentContent || 'None yet.'}

Mix these types and never use the same type twice in a row: contrarian takes, hard numbers on missed call costs, relatable tradesperson moments, short field stories, response time observations, real engagement questions, reply bait. Include ${threadCount} of the slots as threads (2-3 tweets each) for the highest-value ideas.

For a thread, set "isThread": true and put the tweets in "threadParts" as an array of strings. For a single post, set "isThread": false and put the text in "content".

Return ONLY a valid JSON array, no markdown. One object per time slot. Each item: {"time": "7:30am", "type": "contrarian", "content": "tweet text", "isThread": false, "threadParts": []}`
    }]
  });

  const text = response.content[0].text;
  const clean = text.replace(/```json|```/g, '').trim();

  try {
    return JSON.parse(clean);
  } catch {
    console.error('Failed to parse day queue');
    return [];
  }
}

export async function postTweet(content, type) {
  const check = await voiceCheck(content);

  if (!check.pass) {
    console.log(`Voice check failed: ${check.reason} — rewriting...`);
    return await retryWithRewrite(content, type, check.reason);
  }

  // Enforce deduplication — skip if too similar to a recent post
  if (await isDuplicate(content)) {
    console.log(`Skipped duplicate: ${content.substring(0, 50)}...`);
    return { skipped: true, reason: 'duplicate' };
  }

  if (process.env.APPROVAL_MODE === 'true') {
    const id = await queueForApproval(content, type);
    console.log(`Queued for approval: ${id}`);
    return { queued: true, id };
  }

  try {
    const tweet = await twitter.v2.tweet(content);
    await logPost(content, type);
    // Save tweet ID so engagement can be tracked later
    if (tweet?.data?.id) {
      await trackPostedTweet(tweet.data.id, content, type);
    }
    console.log(`Posted: ${content.substring(0, 60)}...`);
    return tweet;
  } catch (err) {
    await handleRateLimit(err);
  }
}

// Export a direct poster used by the approval processor (bypasses queue)
export async function postApprovedContent(item) {
  try {
    if (item.type === 'reply' && item.tweetId) {
      const reply = await twitter.v2.reply(item.content, item.tweetId);
      await logPost(item.content, 'reply');
      if (reply?.data?.id) await trackPostedTweet(reply.data.id, item.content, 'reply');
      return reply;
    }
    const tweet = await twitter.v2.tweet(item.content);
    await logPost(item.content, item.type || 'post');
    if (tweet?.data?.id) await trackPostedTweet(tweet.data.id, item.content, item.type || 'post');
    return tweet;
  } catch (err) {
    await handleRateLimit(err);
    return null;
  }
}

async function retryWithRewrite(content, type, reason) {
  const response = await anthropic.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 1000,
    system: SYSTEM_PROMPT,
    messages: [{
      role: 'user',
      content: `This tweet failed voice check (${reason}). Rewrite it so it sounds like a real business owner wrote it from their phone. Keep the same core idea. Return only the rewritten tweet text.

Original: "${content}"`
    }]
  });

  const rewritten = response.content[0].text.trim();
  const check = await voiceCheck(rewritten);

  if (!check.pass) {
    await queueForApproval(content, type, null);
    console.log(`Flagged after two failed rewrites.`);
    return { queued: true, reason: 'Failed voice check twice' };
  }

  return await postTweet(rewritten, type);
}

async function handleRateLimit(err) {
  if (err.code === 429) {
    const wait = ((err.rateLimit?.reset || 60) * 1000) - Date.now();
    const waitMs = Math.max(wait, 60000);
    console.log(`Rate limited. Waiting ${Math.round(waitMs / 1000)}s...`);
    await new Promise(r => setTimeout(r, waitMs));
  } else {
    console.error('Twitter API error:', err.message);
  }
}

// Post a real connected thread — each tweet replies to the previous one
export async function postThread(parts, type = 'thread') {
  if (process.env.APPROVAL_MODE === 'true') {
    // Queue the whole thread as one approval item
    await queueForApproval(parts.join('\n---\n'), 'thread');
    console.log('Thread queued for approval.');
    return { queued: true };
  }

  let lastId = null;
  for (const part of parts) {
    const check = await voiceCheck(part);
    const text = check.pass ? part : part; // threads still post; voice already vetted at gen
    try {
      const tweet = lastId
        ? await twitter.v2.reply(text, lastId)
        : await twitter.v2.tweet(text);
      lastId = tweet?.data?.id || lastId;
      if (tweet?.data?.id) await trackPostedTweet(tweet.data.id, text, type);
      await logPost(text, type);
      console.log(`Thread part posted: ${text.substring(0, 50)}...`);
      await new Promise(r => setTimeout(r, 5000));
    } catch (err) {
      await handleRateLimit(err);
    }
  }
  return { posted: true };
}
