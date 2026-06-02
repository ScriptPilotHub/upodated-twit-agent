import Anthropic from '@anthropic-ai/sdk';
import { TwitterApi } from 'twitter-api-v2';
import { hasReplied, logReply, getAccountReplyCount, queueForApproval } from './state.js';
import { voiceCheck } from './voice-check.js';
import redis from './redis-client.js';

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const twitter = new TwitterApi({
  appKey: process.env.TWITTER_API_KEY,
  appSecret: process.env.TWITTER_API_SECRET,
  accessToken: process.env.TWITTER_ACCESS_TOKEN,
  accessSecret: process.env.TWITTER_ACCESS_TOKEN_SECRET,
});

// ─── KEYWORD TARGETS ─────────────────────────────────────────────────────────

const TARGET_KEYWORDS = [
  'missed call',
  'too busy to answer',
  'losing customers',
  'slow season',
  'voicemail small business',
  'plumber busy',
  'HVAC calls',
  'roofer phone',
  'missed calls business',
  'lead response time',
  'small business phone',
  'service business leads',
  'contractor busy',
  'auto dealer calls',
  'dental office calls'
];

// ─── NICHE KEYWORDS FOR ACCOUNT SCORING ──────────────────────────────────────

const NICHE_KEYWORDS = [
  'plumber', 'plumbing', 'hvac', 'roofer', 'roofing', 'electrician', 'electrical',
  'contractor', 'construction', 'handyman', 'landscaper', 'landscaping',
  'auto dealer', 'car dealer', 'dealership', 'automotive',
  'med spa', 'medspa', 'dental', 'dentist', 'salon', 'aesthetics',
  'small business', 'local business', 'service business', 'field service',
  'home services', 'home service', 'trades business', 'contractor business',
  'missed calls', 'lead generation', 'customer calls', 'phone leads'
];

// ─── SEED DATABASE — 118 accounts across all niches ──────────────────────────

const TARGET_HANDLES = {

  plumbing: [
    'therogerwakefield', 'plumbinginfo', 'mrplumber', 'phccnational',
    'plumbingtoday', 'ciph_canada', 'plumbingmfrs',
  ],

  hvac: [
    'achrNews', 'hvacschool', 'contractingbusiness', 'refrigerationschool',
    'hvacrschool', 'snipsmag', 'hvacredu', 'acca_hvac', 'ahri_news', 'hpacmag',
  ],

  electrical: [
    'ecmagorg', 'mikeholt_nec', 'electricaltrends', 'iecrational',
    'neca_now', 'ecwmag', 'electricalcontractor',
  ],

  roofing: [
    'rooferscoffeeshop', 'nrca_news', 'roofingcontractor', 'metalroofing',
    'cgaexpo', 'sika_roofing', 'iko_roofing',
  ],

  contractors: [
    'forconstructionpros', 'constructiondive', 'builderonline', 'remodeling_mag',
    'jlconline', 'nahb', 'agcofamerica', 'theconstructor_org',
    'proconstructionguide', 'toolboxbuzz',
  ],

  auto_dealers: [
    'nadaofficial', 'autonews', 'autodealertoday', 'wardsauto',
    'dealermarketing', 'digitaldealer', 'cbtnews', 'drivingsales',
    'autoremarketing', 'fandidealer',
  ],

  medspa: [
    'americanmedspa', 'dermascope', 'milady_edu', 'lesnouvelles',
    'dayspaassociation', 'spatrade', 'americandayspa', 'medicalspanews',
  ],

  dental: [
    'adanews', 'dentalproductsrpt', 'dentistrytoday', 'dentaledu',
    'dentaltown', 'rdhmag', 'dentaleconomics', 'insiderdentistry',
  ],

  salons: [
    'americansalon', 'behindthechair', 'modernsalon', 'saloncentric',
    'beautylaunchpad', 'nailtechmag', 'dayspamagazine',
  ],

  small_business: [
    'smallbiztrends', 'sbagov', 'score_mentors', 'napabusiness',
    'incmagazine', 'entrepreneurmag', 'hbr', 'fastcompany',
    'uschamber', 'nfib',
  ],

  operators: [
    'joelklettke', 'jason_fried', 'dhh', 'paulgraham', 'naval',
    'businessbarista', 'jspector', 'thesamparr', 'asmartbear', 'shl',
  ],

  home_services: [
    'servicetitan', 'housecallpro', 'jobber', 'angi', 'thumbtack',
    'homeadvisor', 'workiz_com', 'servicefusion', 'fieledge', 'coolfront',
  ],

  landscaping: [
    'landscapemgmt', 'lcimag', 'nalp_hq', 'greenindustrypros', 'planteria_co',
  ],

  real_estate: [
    'narrealtors', 'inmanews', 'realtordotcom', 'houselogic', 'redfin',
  ],

  insurance: [
    'insurancejournal', 'iamagazine', 'reagent_connect', 'insurancenoodle',
  ],

};

const ALL_TARGET_HANDLES = Object.values(TARGET_HANDLES).flat();

// ─── ACCOUNT DISCOVERY ENGINE ─────────────────────────────────────────────────

async function evaluateAndAddAccount(user) {
  try {
    if (!user?.username || !user?.public_metrics) return;

    const followers = user.public_metrics.followers_count || 0;
    const description = (user.description || '').toLowerCase();
    const username = user.username.toLowerCase();

    // Minimum bar
    if (followers < 500) return;

    // Skip if already known
    const inSeed = ALL_TARGET_HANDLES.map(h => h.toLowerCase()).includes(username);
    if (inSeed) return;

    const exists = await redis.sismember('dynamic-handles', username);
    if (exists) return;

    // Score relevance
    let score = 0;
    for (const keyword of NICHE_KEYWORDS) {
      if (description.includes(keyword)) score += 2;
      if (username.includes(keyword.replace(/\s+/g, ''))) score += 1;
    }

    if (followers >= 1000)  score += 1;
    if (followers >= 5000)  score += 2;
    if (followers >= 10000) score += 3;
    if (followers >= 50000) score += 4;

    // Must hit relevance threshold
    if (score < 3) return;

    await redis.sadd('dynamic-handles', username);
    await redis.hset(`handle-meta:${username}`, {
      username: user.username,
      followers,
      score,
      description: (user.description || '').substring(0, 200),
      addedAt: Date.now()
    });

    console.log(`Discovered: @${user.username} (score: ${score}, followers: ${followers})`);

  } catch (err) {
    console.error('Account evaluation error:', err.message);
  }
}

export async function getDynamicHandles() {
  try {
    return await redis.smembers('dynamic-handles') || [];
  } catch {
    return [];
  }
}

export async function getDatabaseStats() {
  const dynamicCount = await redis.scard('dynamic-handles');
  return {
    seedAccounts: ALL_TARGET_HANDLES.length,
    discoveredAccounts: parseInt(dynamicCount) || 0,
    total: ALL_TARGET_HANDLES.length + (parseInt(dynamicCount) || 0)
  };
}

// ─── DAILY DISCOVERY SWEEP ────────────────────────────────────────────────────

export async function dailyDiscoverySweep() {
  console.log('Running daily discovery sweep...');

  const dynamicHandles = await getDynamicHandles();
  const allHandles = [...ALL_TARGET_HANDLES, ...dynamicHandles];

  // Sample 20 random accounts for deep discovery each day
  const sample = allHandles.sort(() => Math.random() - 0.5).slice(0, 20);

  for (const handle of sample) {
    try {
      const user = await twitter.v2.userByUsername(handle, {
        'user.fields': ['public_metrics', 'description']
      });
      if (!user.data) continue;

      // Scan their recent tweets for engaged users
      const tweets = await twitter.v2.userTimeline(user.data.id, {
        max_results: 5,
        'tweet.fields': ['public_metrics', 'author_id'],
        expansions: ['author_id'],
        'user.fields': ['public_metrics', 'description', 'username']
      });

      if (tweets.data?.includes?.users) {
        for (const u of tweets.data.includes.users) {
          await evaluateAndAddAccount(u);
        }
      }

      // Scan mentions of this account to find their engaged community
      const mentions = await twitter.v2.search(`@${handle}`, {
        max_results: 10,
        'tweet.fields': ['author_id'],
        'user.fields': ['public_metrics', 'description', 'username'],
        expansions: ['author_id']
      });

      if (mentions.data?.includes?.users) {
        for (const u of mentions.data.includes.users) {
          await evaluateAndAddAccount(u);
        }
      }

      await new Promise(r => setTimeout(r, 3000));

    } catch (err) {
      console.error(`Discovery sweep error for @${handle}:`, err.message);
    }
  }

  const stats = await getDatabaseStats();
  console.log(`Sweep done. Database: ${stats.total} total (${stats.discoveredAccounts} discovered)`);
}

// ─── MAIN SCAN AND REPLY ──────────────────────────────────────────────────────

export async function scanAndReply() {
  const dynamicHandles = await getDynamicHandles();
  const allHandles = [...new Set([...ALL_TARGET_HANDLES, ...dynamicHandles])];

  // Keyword scan — also harvest new accounts from results
  for (const keyword of TARGET_KEYWORDS) {
    try {
      const results = await twitter.v2.search(keyword, {
        max_results: 10,
        'tweet.fields': ['author_id', 'created_at', 'public_metrics'],
        'user.fields': ['public_metrics', 'username', 'description'],
        expansions: ['author_id']
      });

      if (!results.data?.data) continue;

      for (const tweet of results.data.data) {
        await processTweetForReply(tweet, results.data.includes?.users);
      }

      // Opportunistic discovery from search results
      if (results.data?.includes?.users) {
        for (const user of results.data.includes.users) {
          await evaluateAndAddAccount(user);
        }
      }

      await new Promise(r => setTimeout(r, 2000));

    } catch (err) {
      console.error(`Search error for "${keyword}":`, err.message);
    }
  }

  // Handle scan — static seeds + all discovered accounts
  for (const handle of allHandles) {
    try {
      const user = await twitter.v2.userByUsername(handle, {
        'user.fields': ['public_metrics', 'description', 'username']
      });
      if (!user.data) continue;

      const tweets = await twitter.v2.userTimeline(user.data.id, {
        max_results: 5,
        'tweet.fields': ['created_at', 'public_metrics', 'author_id'],
        'user.fields': ['public_metrics', 'username', 'description'],
        expansions: ['author_id']
      });

      if (!tweets.data?.data) continue;

      for (const tweet of tweets.data.data) {
        await processTweetForReply(tweet, [{ ...user.data }]);
      }

      // Discover new accounts from who's in their timeline
      if (tweets.data?.includes?.users) {
        for (const u of tweets.data.includes.users) {
          await evaluateAndAddAccount(u);
        }
      }

      await new Promise(r => setTimeout(r, 2000));

    } catch (err) {
      console.error(`Handle scan error for @${handle}:`, err.message);
    }
  }
}

// ─── REPLY PROCESSING ─────────────────────────────────────────────────────────

async function processTweetForReply(tweet, users) {
  if (await hasReplied(tweet.id)) return;

  const author = users?.find(u => u.id === tweet.author_id);
  if (!author) return;

  const replyCount = await getAccountReplyCount(author.username);
  if (replyCount >= 2) return;

  // Skip tweets older than 30 minutes
  const tweetAge = Date.now() - new Date(tweet.created_at).getTime();
  if (tweetAge > 30 * 60 * 1000) return;

  const reply = await generateReply(tweet.text, author.username);
  if (!reply) return;

  const check = await voiceCheck(reply);
  if (!check.pass) return;

  const followerCount = author.public_metrics?.followers_count || 0;

  // Tier 2 — always flag high-follower accounts
  if (followerCount >= 10000) {
    await queueForApproval(reply, 'reply', author.username, tweet.id);
    console.log(`Flagged for approval — @${author.username} (${followerCount} followers)`);
    return;
  }

  // Approval mode — queue everything
  if (process.env.APPROVAL_MODE === 'true') {
    await queueForApproval(reply, 'reply', author.username, tweet.id);
    return;
  }

  // Tier 1 — auto post
  try {
    await twitter.v2.reply(reply, tweet.id);
    await logReply(tweet.id, author.username);
    console.log(`Replied to @${author.username}: ${reply.substring(0, 60)}...`);
  } catch (err) {
    console.error('Reply error:', err.message);
  }
}

async function generateReply(tweetText, handle) {
  try {
    const response = await anthropic.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1000,
      messages: [{
        role: 'user',
        content: `Write a reply to this tweet from @${handle}. You represent MoonSteps Connect — a missed call recovery tool for service businesses. Sound like a real founder who lives in this space. Add something real. Never just agree. Under 200 characters. No em dashes. No banned words (leverage, seamless, game-changer, innovative, etc).

Tweet: "${tweetText}"

Return only the reply text, nothing else.`
      }]
    });

    return response.content[0].text.trim();
  } catch (err) {
    console.error('Reply generation error:', err.message);
    return null;
  }
}
