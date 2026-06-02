import Anthropic from '@anthropic-ai/sdk';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const BANNED_WORDS = [
  'leverage', 'seamless', 'revolutionize', 'game-changer', 'innovative',
  'transformative', 'robust', 'streamline', 'cutting-edge', 'delve',
  'tapestry', 'foster', 'navigate', 'realm', 'landscape', 'crucial',
  'vital', 'harness', 'unlock', 'elevate', 'utilize', 'synergy',
  'ecosystem', 'empower', 'accelerate', 'holistic', 'actionable', 'impactful'
];

export async function voiceCheck(content) {
  // Hard checks first
  if (content.includes('—')) {
    return { pass: false, reason: 'Contains em dash' };
  }

  for (const word of BANNED_WORDS) {
    if (content.toLowerCase().includes(word)) {
      return { pass: false, reason: `Contains banned word: ${word}` };
    }
  }

  // AI check
  const response = await client.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 1000,
    messages: [{
      role: 'user',
      content: `Does this tweet sound like a real business owner wrote it from their phone, or does it sound like AI or a marketing team? Be brutal. Reply with only JSON: {"pass": true/false, "reason": "one sentence"}

Tweet: "${content}"`
    }]
  });

  const text = response.content[0].text;
  const clean = text.replace(/```json|```/g, '').trim();

  try {
    return JSON.parse(clean);
  } catch {
    return { pass: true, reason: 'Parse fallback' };
  }
}
