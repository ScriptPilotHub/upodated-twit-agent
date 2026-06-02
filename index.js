import Anthropic from '@anthropic-ai/sdk';
import { getAllEngagement, getRecentPosts } from './state.js';

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

export async function generateReport() {
  const recentPosts = await getRecentPosts();
  const engagementData = await getAllEngagement();

  const summary = recentPosts.slice(0, 50).map(p => ({
    type: p.type,
    content: p.content.substring(0, 80),
    timestamp: new Date(p.timestamp).toISOString()
  }));

  const response = await anthropic.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 1000,
    messages: [{
      role: 'user',
      content: `Generate a weekly performance report for @MoonstepsCo Twitter agent.

Posts this week: ${JSON.stringify(summary)}
Engagement data: ${JSON.stringify(engagementData.slice(0, 20))}

Write a plain, direct report covering:
1. Which content types performed best
2. Which types underperformed
3. Best posting times based on engagement
4. Recommended content mix adjustments for next week
5. Any patterns worth noting

Keep it short. Owner-to-owner tone. No fluff.`
    }]
  });

  const report = response.content[0].text;
  console.log('\n========= WEEKLY REPORT =========\n');
  console.log(report);
  console.log('\n=================================\n');

  return report;
}
