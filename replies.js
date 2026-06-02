import { TwitterApi } from 'twitter-api-v2';
import { getPostedTweets, logEngagement } from './state.js';

const twitter = new TwitterApi({
  appKey: process.env.TWITTER_API_KEY,
  appSecret: process.env.TWITTER_API_SECRET,
  accessToken: process.env.TWITTER_ACCESS_TOKEN,
  accessSecret: process.env.TWITTER_ACCESS_TOKEN_SECRET,
});

// Polls recently posted tweets and records their engagement metrics.
// Runs hourly. Logs metrics at roughly the 1hr, 6hr, and 24hr marks.
export async function pollEngagement() {
  const posted = await getPostedTweets(48);
  if (posted.length === 0) return;

  // Twitter allows fetching up to 100 tweets by ID at once
  const ids = posted.map(p => p.tweetId).slice(0, 100);

  try {
    const result = await twitter.v2.tweets(ids, {
      'tweet.fields': ['public_metrics', 'created_at']
    });

    if (!result.data) return;

    for (const tweet of result.data) {
      const record = posted.find(p => p.tweetId === tweet.id);
      if (!record) continue;

      const ageHours = (Date.now() - record.postedAt) / (1000 * 60 * 60);
      let interval = null;
      if (ageHours >= 23 && ageHours <= 26) interval = '24h';
      else if (ageHours >= 5 && ageHours <= 7) interval = '6h';
      else if (ageHours >= 0.75 && ageHours <= 1.5) interval = '1h';

      if (interval) {
        await logEngagement(tweet.id, {
          ...tweet.public_metrics,
          type: record.type,
          content: record.content.substring(0, 80)
        }, interval);
        console.log(`Logged ${interval} engagement for ${tweet.id}: ${JSON.stringify(tweet.public_metrics)}`);
      }
    }
  } catch (err) {
    console.error('Engagement poll error:', err.message);
  }
}
